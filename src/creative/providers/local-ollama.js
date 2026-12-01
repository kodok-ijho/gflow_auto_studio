import { DomainError } from "../../domain/errors.js";
import { canonicalizeJson } from "../canonical-json.js";
import { redactSensitive } from "../../infrastructure/redact.js";

export function assertLoopbackEndpoint(urlStr) {
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new DomainError("INVALID_LOCAL_ENDPOINT", `Invalid local LLM URL: '${urlStr}'.`, 400);
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
    throw new DomainError(
      "NON_LOOPBACK_LOCAL_ENDPOINT",
      `Local LLM endpoint must bind to loopback (127.0.0.1/localhost/[::1]), refused '${host}'.`,
      403
    );
  }
  return parsed.origin;
}

function parseJsonStrict(text) {
  const trimmed = String(text || "").trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

export function createLocalOllamaCreativeAdapter({
  baseUrl = process.env.STUDIO_LOCAL_LLM_URL || "http://127.0.0.1:11434",
  fetchImpl = globalThis.fetch,
  logger = null,
  models = ["qwen2.5:7b", "llama3.1:8b"]
} = {}) {
  return {
    id: "local",
    models: [...models],
    requiresRemoteConsent: false,
    isLocal: true,
    isFlowAgent: false,

    async generate({ brief, priorPlan = null, section = null, targetShotId = null, lockedFields = [], instructions = "", model, maxInputTokens = 16000, maxOutputTokens = 8000, now }) {
      const origin = assertLoopbackEndpoint(baseUrl);
      const chosenModel = model || models[0];
      const payload = canonicalizeJson({
        schema_version: 1,
        brief,
        ...(section ? { target_section: section } : {}),
        ...(targetShotId ? { target_shot_id: targetShotId } : {}),
        ...(lockedFields?.length ? { locked_fields: lockedFields } : {}),
        ...(instructions ? { instructions } : {}),
        ...(priorPlan ? { prior_plan: priorPlan } : {})
      });
      const prompt = `Return ONE valid StoryPlan JSON object (schema_version 1), no markdown, preserve locked fields.\n\nDATA_JSON:\n${payload}`;
      const estInputTokens = Math.ceil(prompt.length / 4);
      if (estInputTokens > maxInputTokens) {
        throw new DomainError("LOCAL_INPUT_LIMIT_EXCEEDED", `Estimated input tokens (${estInputTokens}) exceeds cap (${maxInputTokens}).`, 422);
      }

      const started = Date.now();
      logger?.info("creative.local.request", {
        phase: "P6",
        provider: "local",
        operation: section ? `refine:${section}` : "plan",
        summary: `Calling loopback local LLM (${origin}, model=${chosenModel})`
      });

      try {
        const res = await fetchImpl(`${origin}/api/generate`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: chosenModel,
            prompt,
            format: "json",
            stream: false,
            options: { num_predict: maxOutputTokens }
          }),
          signal: AbortSignal.timeout(120000)
        });
        if (!res.ok) {
          throw new DomainError("LOCAL_LLM_HTTP_ERROR", `Local LLM returned HTTP ${res.status}.`, 502);
        }
        const data = await res.json();
        const rawStructuredJson = parseJsonStrict(data.response || "");
        const usage = {
          status: data.prompt_eval_count !== undefined ? "reported" : "estimated",
          inputTokens: data.prompt_eval_count ?? estInputTokens,
          outputTokens: data.eval_count ?? Math.ceil(String(data.response || "").length / 4)
        };
        logger?.info("creative.local.complete", {
          phase: "P6",
          provider: "local",
          operation: section ? `refine:${section}` : "plan",
          durationMs: Date.now() - started,
          summary: `Local LLM response parsed (model=${chosenModel})`
        });
        return {
          kind: "proposal",
          rawStructuredJson,
          usage,
          evidence: {
            state: "complete",
            observedAt: now || new Date().toISOString(),
            redactedSummary: `Local Ollama model ${chosenModel} returned JSON proposal`
          }
        };
      } catch (err) {
        logger?.error("creative.local.error", {
          phase: "P6",
          provider: "local",
          operation: section ? `refine:${section}` : "plan",
          durationMs: Date.now() - started,
          errorCode: err?.code || "LOCAL_LLM_UNAVAILABLE",
          summary: String(redactSensitive(err?.message || err))
        });
        throw err;
      }
    }
  };
}

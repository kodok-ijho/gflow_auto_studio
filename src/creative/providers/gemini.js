import { readFileSync } from "node:fs";
import { DomainError } from "../../domain/errors.js";
import { canonicalizeJson, strictParseJsonObject } from "../canonical-json.js";
import { redactSensitive } from "../../infrastructure/redact.js";

const STORY_PLAN_SCHEMA = JSON.parse(readFileSync(new URL("../../../contracts/story-plan.schema.json", import.meta.url), "utf8"));

function buildPromptText({ brief, priorPlan, section, targetShotId, lockedFields, instructions }) {
  const header = [
    "You are a text-only film planning assistant for AI Video Studio.",
    "Return strictly ONE valid JSON object matching StoryPlan schema_version 1.",
    "Do NOT output markdown fences or prose outside JSON.",
    "Do NOT include script tags or provider execution commands.",
    "Preserve locked fields verbatim when refining a prior plan."
  ].join(" ");
  const payload = canonicalizeJson({
    schema_version: 1,
    story_plan_schema: STORY_PLAN_SCHEMA,
    brief,
    ...(section ? { target_section: section } : {}),
    ...(targetShotId ? { target_shot_id: targetShotId } : {}),
    ...(lockedFields?.length ? { locked_fields: lockedFields } : {}),
    ...(instructions ? { instructions } : {}),
    ...(priorPlan ? { prior_plan: priorPlan } : {})
  });
  return `${header}\n\nDATA_JSON:\n${payload}`;
}

export function createGeminiCreativeAdapter({
  env = process.env,
  clientFactory = null,
  logger = null,
  enabled = true,
  models = ["gemini-2.5-flash", "gemini-2.5-pro"]
} = {}) {
  return {
    id: "gemini",
    models: [...models],
    requiresRemoteConsent: true,
    isLocal: false,
    isFlowAgent: false,
    enabled,

    previewRequest(request) {
      return { text: buildPromptText(request) };
    },

    async generate({ brief, priorPlan = null, section = null, targetShotId = null, lockedFields = [], instructions = "", model, maxInputTokens = 16000, maxOutputTokens = 8000, now }) {
      if (!enabled) throw new DomainError("PROVIDER_DISABLED", "Cloud planning is disabled in mock mode.", 422);
      const apiKey = (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || "").trim();
      if (!apiKey && !clientFactory) {
        throw new DomainError("PROVIDER_UNCONFIGURED", "GEMINI_API_KEY is not configured in operator environment.", 422);
      }

      const { text: promptText } = this.previewRequest({ brief, priorPlan, section, targetShotId, lockedFields, instructions });
      const estInputTokens = Math.ceil(promptText.length / 4);
      if (estInputTokens > maxInputTokens) {
        throw new DomainError("LOCAL_INPUT_LIMIT_EXCEEDED", `Estimated input tokens (${estInputTokens}) exceeds cap (${maxInputTokens}).`, 422);
      }

      const chosenModel = model || models[0];
      const started = Date.now();
      logger?.info("creative.gemini.request", {
        phase: "P6",
        provider: "gemini",
        operation: section ? `refine:${section}` : "plan",
        summary: `Dispatching 1 bounded Gemini creative request (model=${chosenModel}, maxOut=${maxOutputTokens}, estIn=${estInputTokens})`
      });

      try {
        let client;
        if (clientFactory) {
          client = await clientFactory({ apiKey: apiKey || "injected-test" });
        } else {
          const { GoogleGenAI } = await import("@google/genai");
          client = new GoogleGenAI({ apiKey });
        }

        const resp = await client.models.generateContent({
          model: chosenModel,
          contents: promptText,
          config: {
            responseMimeType: "application/json",
            maxOutputTokens
          }
        });

        const text = typeof resp?.text === "function" ? resp.text() : (resp?.text || resp?.candidates?.[0]?.content?.parts?.[0]?.text || "");
        const rawStructuredJson = strictParseJsonObject(text);
        const meta = resp?.usageMetadata || {};
        const usage = {
          status: meta.promptTokenCount !== undefined ? "reported" : "estimated",
          inputTokens: meta.promptTokenCount ?? estInputTokens,
          outputTokens: meta.candidatesTokenCount ?? Math.ceil(text.length / 4)
        };

        logger?.info("creative.gemini.complete", {
          phase: "P6",
          provider: "gemini",
          operation: section ? `refine:${section}` : "plan",
          durationMs: Date.now() - started,
          summary: `Gemini response parsed (model=${chosenModel}, in=${usage.inputTokens}, out=${usage.outputTokens})`
        });

        return {
          kind: "proposal",
          rawStructuredJson,
          usage,
          evidence: {
            state: "complete",
            observedAt: now || new Date().toISOString(),
            redactedSummary: `Gemini model ${chosenModel} returned JSON proposal`
          }
        };
      } catch (err) {
        logger?.error("creative.gemini.error", {
          phase: "P6",
          provider: "gemini",
          operation: section ? `refine:${section}` : "plan",
          durationMs: Date.now() - started,
          errorCode: err?.code || "GEMINI_ERROR",
          summary: String(redactSensitive(err?.message || err))
        });
        throw err;
      }
    }
  };
}

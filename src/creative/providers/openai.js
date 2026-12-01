import { readFileSync } from "node:fs";
import { DomainError } from "../../domain/errors.js";
import { canonicalizeJson, strictParseJsonObject } from "../canonical-json.js";
import { redactSensitive } from "../../infrastructure/redact.js";

const STORY_PLAN_SCHEMA = JSON.parse(readFileSync(new URL("../../../contracts/story-plan.schema.json", import.meta.url), "utf8"));

function buildPlanningSystemPrompt() {
  return [
    "You are a text-only film planning assistant for AI Video Studio.",
    "Return strictly ONE valid JSON object conforming to StoryPlan schema_version 1.",
    "Do NOT output markdown fences or explanatory prose outside JSON.",
    "Do NOT include script tags, tool commands, or provider execution instructions.",
    "Preserve locked fields verbatim when refining a prior plan.",
    "Ensure total shot duration matches target_duration_ms within +/-10% (or +/-2000ms)."
  ].join(" ");
}

function buildUserPayload({ brief, priorPlan, section, targetShotId, lockedFields, instructions }) {
  return canonicalizeJson({
    schema_version: 1,
    story_plan_schema: STORY_PLAN_SCHEMA,
    brief,
    ...(section ? { target_section: section } : {}),
    ...(targetShotId ? { target_shot_id: targetShotId } : {}),
    ...(lockedFields?.length ? { locked_fields: lockedFields } : {}),
    ...(instructions ? { instructions } : {}),
    ...(priorPlan ? { prior_plan: priorPlan } : {})
  });
}

export function createOpenAiCreativeAdapter({
  env = process.env,
  clientFactory = null,
  logger = null,
  enabled = true,
  models = ["gpt-4o-mini", "gpt-4.1-mini"]
} = {}) {
  return {
    id: "openai",
    models: [...models],
    requiresRemoteConsent: true,
    isLocal: false,
    isFlowAgent: false,
    enabled,

    previewRequest(request) {
      return { messages: [{ role: "system", content: buildPlanningSystemPrompt() }, { role: "user", content: buildUserPayload(request) }] };
    },

    async generate({ brief, priorPlan = null, section = null, targetShotId = null, lockedFields = [], instructions = "", model, maxInputTokens = 16000, maxOutputTokens = 8000, now }) {
      if (!enabled) throw new DomainError("PROVIDER_DISABLED", "Cloud planning is disabled in mock mode.", 422);
      const apiKey = (env.OPENAI_API_KEY || "").trim();
      if (!apiKey && !clientFactory) {
        throw new DomainError("PROVIDER_UNCONFIGURED", "OPENAI_API_KEY is not configured in operator environment.", 422);
      }

      const { messages } = this.previewRequest({ brief, priorPlan, section, targetShotId, lockedFields, instructions });
      const estInputTokens = Math.ceil(messages.reduce((length, message) => length + message.content.length, 0) / 4);
      if (estInputTokens > maxInputTokens) {
        throw new DomainError("LOCAL_INPUT_LIMIT_EXCEEDED", `Estimated input tokens (${estInputTokens}) exceeds cap (${maxInputTokens}).`, 422);
      }

      const chosenModel = model || models[0];
      const started = Date.now();
      logger?.info("creative.openai.request", {
        phase: "P6",
        provider: "openai",
        operation: section ? `refine:${section}` : "plan",
        summary: `Dispatching 1 bounded OpenAI creative request (model=${chosenModel}, maxOut=${maxOutputTokens}, estIn=${estInputTokens})`
      });

      try {
        let client;
        if (clientFactory) {
          client = await clientFactory({ apiKey: apiKey || "injected-test" });
        } else {
          const { default: OpenAI } = await import("openai");
          client = new OpenAI({ apiKey, maxRetries: 0, timeout: 60000 });
        }

        const resp = await client.chat.completions.create({
          model: chosenModel,
          messages,
          response_format: { type: "json_object" },
          max_completion_tokens: maxOutputTokens
        });

        const text = resp?.choices?.[0]?.message?.content || "";
        const rawStructuredJson = strictParseJsonObject(text);
        const usage = {
          status: resp?.usage ? "reported" : "estimated",
          inputTokens: resp?.usage?.prompt_tokens ?? estInputTokens,
          outputTokens: resp?.usage?.completion_tokens ?? Math.ceil(text.length / 4)
        };

        logger?.info("creative.openai.complete", {
          phase: "P6",
          provider: "openai",
          operation: section ? `refine:${section}` : "plan",
          durationMs: Date.now() - started,
          summary: `OpenAI response parsed (model=${chosenModel}, in=${usage.inputTokens}, out=${usage.outputTokens})`
        });

        return {
          kind: "proposal",
          rawStructuredJson,
          usage,
          evidence: {
            state: "complete",
            observedAt: now || new Date().toISOString(),
            responseId: resp?.id || null,
            redactedSummary: `OpenAI model ${chosenModel} returned JSON proposal`
          }
        };
      } catch (err) {
        logger?.error("creative.openai.error", {
          phase: "P6",
          provider: "openai",
          operation: section ? `refine:${section}` : "plan",
          durationMs: Date.now() - started,
          errorCode: err?.code || "OPENAI_ERROR",
          summary: String(redactSensitive(err?.message || err))
        });
        throw err;
      }
    }
  };
}

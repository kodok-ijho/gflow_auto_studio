import { DomainError } from "../../domain/errors.js";

export function createStubCloudCreativeAdapter({
  id,
  models = [],
  requiresRemoteConsent = id !== "local",
  isLocal = id === "local",
  handler
}) {
  if (!id || typeof id !== "string") {
    throw new DomainError("INVALID_INPUT", "Creative stub adapter requires an id.", 400);
  }
  if (typeof handler !== "function") {
    throw new DomainError("INVALID_INPUT", `Creative stub adapter '${id}' requires a handler function.`, 400);
  }

  return {
    id,
    models: [...models],
    requiresRemoteConsent,
    isLocal,
    isFlowAgent: false,

    async generate(req) {
      if (models.length > 0 && req.model && !models.includes(req.model)) {
        throw new DomainError(
          "UNSUPPORTED_MODEL",
          `Model '${req.model}' is not supported by provider '${id}'.`,
          422
        );
      }
      const estimatedInputTokens = Math.ceil(JSON.stringify({ brief: req.brief, priorPlan: req.priorPlan }).length / 4);
      if (req.maxInputTokens && estimatedInputTokens > req.maxInputTokens) {
        throw new DomainError(
          "LOCAL_INPUT_LIMIT_EXCEEDED",
          `Estimated input tokens (${estimatedInputTokens}) exceeds cap (${req.maxInputTokens}).`,
          422
        );
      }
      const result = await handler(req);
      if (result?.usage?.outputTokens && req.maxOutputTokens && result.usage.outputTokens > req.maxOutputTokens) {
        throw new DomainError(
          "LOCAL_OUTPUT_LIMIT_EXCEEDED",
          `Output tokens (${result.usage.outputTokens}) exceeds cap (${req.maxOutputTokens}).`,
          422
        );
      }
      return result;
    }
  };
}

export function createMcpHandoffAdapter() {
  return {
    id: "mcp_handoff",
    models: ["manual-import"],
    requiresRemoteConsent: false,
    isLocal: true,
    isFlowAgent: false,
    importOnly: true,

    async generate() {
      throw new DomainError(
        "IMPORT_ONLY_PROVIDER",
        "Provider 'mcp_handoff' is import-only; use importProposal() instead of generate().",
        422
      );
    }
  };
}

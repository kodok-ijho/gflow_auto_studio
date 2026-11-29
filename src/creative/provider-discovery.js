import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));

function readInstalledPkgVersion(pkgName) {
  const pkgPath = resolve(REPO_ROOT, "node_modules", pkgName, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    return JSON.parse(readFileSync(pkgPath, "utf8")).version ?? null;
  } catch {
    return null;
  }
}

function isLoopbackUrl(urlStr) {
  if (!urlStr) return true;
  try {
    const parsed = new URL(urlStr);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1" || parsed.hostname === "[::1]";
  } catch {
    return false;
  }
}

export async function discoverCreativeProviders(config, env = process.env) {
  const openaiVersion = readInstalledPkgVersion("openai");
  const geminiVersion = readInstalledPkgVersion("@google/genai");

  const hasOpenAiKey = Boolean(env.OPENAI_API_KEY?.trim());
  const hasGeminiKey = Boolean((env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY)?.trim());
  const localEndpoint = env.STUDIO_LOCAL_LLM_URL?.trim() || "http://127.0.0.1:11434";
  const localLoopbackOk = isLoopbackUrl(localEndpoint);

  return {
    mock: {
      id: "mock",
      ready: true,
      configured: true,
      models: ["mock-story-v1"],
      tokenEnforcement: "none",
      requiresGoogleFlowLogin: false,
      requiresSeparateApiKey: false,
      status: "MOCK",
      reason: "Deterministic local offline mock provider"
    },
    flow_agent: {
      id: "flow_agent",
      ready: false,
      configured: config.enableFlowAgent,
      models: [],
      modelMarker: "flow-agent-managed",
      tokenEnforcement: "local_bounds_only",
      requiresGoogleFlowLogin: true,
      requiresSeparateApiKey: false,
      status: config.enableFlowAgent ? "NOT_LIVETESTED" : "MOCK",
      reason: config.enableFlowAgent
        ? "Flow Agent requires G6A/G6B verification, verified Always policy, and explicit session binding."
        : "Disabled by default (STUDIO_ENABLE_FLOW_AGENT=false); manual Copy Prompt + JSON import available."
    },
    openai: {
      id: "openai",
      ready: false,
      configured: hasOpenAiKey,
      models: [],
      sdkPinnedVersion: openaiVersion,
      tokenEnforcement: "sdk_param",
      requiresGoogleFlowLogin: false,
      requiresSeparateApiKey: true,
      status: hasOpenAiKey ? (config.mode === "mock" ? "DISABLED_IN_MOCK" : "NOT_LIVETESTED") : "UNCONFIGURED",
      reason: hasOpenAiKey
        ? "Key present in runtime env (redacted); remote requests require live mode, explicit model selection, and per-request consent."
        : "No OPENAI_API_KEY configured in operator secret store/env."
    },
    gemini: {
      id: "gemini",
      ready: false,
      configured: hasGeminiKey,
      models: [],
      sdkPinnedVersion: geminiVersion,
      tokenEnforcement: "sdk_param",
      requiresGoogleFlowLogin: false,
      requiresSeparateApiKey: true,
      status: hasGeminiKey ? (config.mode === "mock" ? "DISABLED_IN_MOCK" : "NOT_LIVETESTED") : "UNCONFIGURED",
      reason: hasGeminiKey
        ? "Key present in runtime env (redacted); separate from Google Flow login; requires live mode and per-request consent."
        : "No GEMINI_API_KEY configured in operator secret store/env."
    },
    local: {
      id: "local",
      ready: false,
      configured: Boolean(env.STUDIO_LOCAL_LLM_MODEL?.trim()),
      models: env.STUDIO_LOCAL_LLM_MODEL?.trim() ? [env.STUDIO_LOCAL_LLM_MODEL.trim()] : [],
      endpoint: localLoopbackOk ? localEndpoint : "BLOCKED_NON_LOOPBACK",
      loopbackOnly: true,
      tokenEnforcement: "local_bounds_only",
      requiresGoogleFlowLogin: false,
      requiresSeparateApiKey: false,
      status: localLoopbackOk ? "OFFLINE_NOT_PROBED" : "BLOCKED_NON_LOOPBACK",
      reason: localLoopbackOk
        ? "Loopback Ollama-compatible endpoint; offline in P0 mock mode without live runtime probe."
        : "Refused non-loopback local provider URL."
    },
    mcp_handoff: {
      id: "mcp_handoff",
      ready: true,
      configured: true,
      models: ["external-agent-handoff"],
      tokenEnforcement: "none",
      requiresGoogleFlowLogin: false,
      requiresSeparateApiKey: false,
      status: "READY_IMPORT_ONLY",
      reason: "Brief/schema export and validated proposal import only; Studio performs zero outbound calls."
    }
  };
}

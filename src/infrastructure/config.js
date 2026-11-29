import { homedir } from "node:os";
import { join } from "node:path";

const ALLOWED_LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1"]);
const ALLOWED_MODES = new Set(["mock", "live"]);
const ALLOWED_CREATIVE_PROVIDERS = new Set(["mock", "flow_agent", "openai", "gemini", "local", "mcp_handoff"]);

function parseBoolean(value, defaultValue) {
  if (value === undefined || value === null || value === "") return defaultValue;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new Error(`Invalid boolean configuration value: ${value}`);
}

function parseInteger(value, defaultValue, name, min, max) {
  if (value === undefined || value === null || value === "") return defaultValue;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || String(parsed) !== String(value).trim()) {
    throw new Error(`Invalid integer for ${name}: ${value}`);
  }
  if (min !== undefined && parsed < min) {
    throw new Error(`${name} must be between ${min} and ${max}; got ${parsed}`);
  }
  if (max !== undefined && parsed > max) {
    throw new Error(`${name} must be between ${min} and ${max}; got ${parsed}`);
  }
  return parsed;
}

export function loadStudioConfig(env = process.env) {
  const mode = (env.STUDIO_MODE ?? "mock").trim().toLowerCase();
  if (!ALLOWED_MODES.has(mode)) {
    throw new Error(`Unsupported STUDIO_MODE '${mode}'; expected 'mock' or 'live'.`);
  }

  const host = (env.STUDIO_HOST ?? "127.0.0.1").trim();
  if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {
    throw new Error(`STUDIO_HOST must be loopback ('127.0.0.1' or '::1'); refusing '${host}'.`);
  }

  const rawPort = env.STUDIO_PORT ?? env.FLOW_STUDIO_PORT ?? "8765";
  const port = parseInteger(rawPort, 8765, "STUDIO_PORT", 0, 65535);
  const approvalTtlSec = parseInteger(env.STUDIO_APPROVAL_TTL_SEC, 300, "STUDIO_APPROVAL_TTL_SEC", 60, 900);
  const localWorkers = parseInteger(env.STUDIO_LOCAL_WORKERS, 2, "STUDIO_LOCAL_WORKERS", 1, 8);
  const accountConcurrency = parseInteger(env.STUDIO_ACCOUNT_CONCURRENCY, 1, "STUDIO_ACCOUNT_CONCURRENCY", 1, 1);
  if (accountConcurrency !== 1) {
    throw new Error("STUDIO_ACCOUNT_CONCURRENCY must be 1 in v1.");
  }
  const maxUploadMb = parseInteger(env.STUDIO_MAX_UPLOAD_MB, 500, "STUDIO_MAX_UPLOAD_MB", 1, 2048);
  const logRetentionDays = parseInteger(env.STUDIO_LOG_RETENTION_DAYS, 7, "STUDIO_LOG_RETENTION_DAYS", 1, 90);
  const creativeMaxInputTokens = parseInteger(env.STUDIO_CREATIVE_MAX_INPUT_TOKENS, 16000, "STUDIO_CREATIVE_MAX_INPUT_TOKENS", 256, 200000);
  const creativeMaxOutputTokens = parseInteger(env.STUDIO_CREATIVE_MAX_OUTPUT_TOKENS, 8000, "STUDIO_CREATIVE_MAX_OUTPUT_TOKENS", 256, 64000);

  const creativeProvider = (env.STUDIO_CREATIVE_PROVIDER ?? "mock").trim().toLowerCase();
  if (!ALLOWED_CREATIVE_PROVIDERS.has(creativeProvider)) {
    throw new Error(`Unsupported STUDIO_CREATIVE_PROVIDER '${creativeProvider}'.`);
  }

  return Object.freeze({
    mode,
    host,
    port,
    home: env.STUDIO_HOME?.trim() || join(homedir(), ".ai-video-studio"),
    gflowBin: env.GFLOW_BIN?.trim() || "",
    ffmpegBin: env.FFMPEG_BIN?.trim() || env.FLOW_STUDIO_FFMPEG?.trim() || "ffmpeg",
    ffprobeBin: env.FFPROBE_BIN?.trim() || env.FLOW_STUDIO_FFPROBE?.trim() || "ffprobe",
    enableGflow: parseBoolean(env.STUDIO_ENABLE_GFLOW, false),
    enableLegacy: parseBoolean(env.STUDIO_ENABLE_LEGACY, false),
    enableNativeExtend: parseBoolean(env.STUDIO_ENABLE_NATIVE_EXTEND, false),
    enableFlowAgent: parseBoolean(env.STUDIO_ENABLE_FLOW_AGENT, false),
    approvalTtlSec,
    localWorkers,
    accountConcurrency,
    maxUploadMb,
    logRetentionDays,
    telemetry: parseBoolean(env.STUDIO_TELEMETRY, false),
    creativeProvider,
    creativeMaxInputTokens,
    creativeMaxOutputTokens
  });
}

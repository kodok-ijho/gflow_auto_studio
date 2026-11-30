import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { redactSensitive } from "./redact.js";

const MAX_LOG_BYTES = 5 * 1024 * 1024; // 5 MB rotation threshold

function deepRedact(value) {
  if (typeof value === "string") {
    let out = String(redactSensitive(value));
    // Also scrub query-string signatures / cookies / bearer secrets if any slipped through
    out = out
      .replace(/([?&](?:token|key|sig|signature|auth|x-goog-signature|x-amz-signature)=)[^&\s"'<>]+/gi, "$1[REDACTED]")
      .replace(/\b((?:SAPISID|HSID|SSID|APISID|SID|__Secure-[\w-]+)=)[^;\s"']+/gi, "$1[REDACTED]");
    return out;
  }
  if (Array.isArray(value)) return value.map(deepRedact);
  if (value && typeof value === "object") {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      if (/(?:password|passwd|secret|cookie|authorization|api[_-]?key|token|otp|credential)/i.test(k)) {
        clean[k] = "[REDACTED]";
      } else {
        clean[k] = deepRedact(v);
      }
    }
    return clean;
  }
  return value;
}

export function createLiveLogger({ workspaceRoot, filename = "studio-live.jsonl" }) {
  const logDir = join(workspaceRoot, "logs");
  const logPath = join(logDir, filename);

  function ensureDir() {
    if (!existsSync(logDir)) {
      mkdirSync(logDir, { recursive: true, mode: 0o700 });
    }
  }

  function rotateIfLarge() {
    try {
      if (existsSync(logPath) && statSync(logPath).size >= MAX_LOG_BYTES) {
        const rotated = `${logPath}.${Date.now()}.bak`;
        renameSync(logPath, rotated);
      }
    } catch {
      // non-fatal rotation guard
    }
  }

  function log(event, fields = {}) {
    ensureDir();
    rotateIfLarge();
    const record = deepRedact({
      timestamp_utc: new Date().toISOString(),
      event: String(event || "studio.event"),
      level: fields.level || "info",
      phase: fields.phase || "runtime",
      provider: fields.provider || null,
      operation: fields.operation || null,
      exit_code: fields.exitCode ?? fields.exit_code ?? null,
      error_code: fields.errorCode ?? fields.error_code ?? null,
      duration_ms: fields.durationMs ?? fields.duration_ms ?? null,
      summary: fields.summary || "",
      details: fields.details ?? null
    });
    appendFileSync(logPath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(logPath, 0o600);
    } catch {
      // ignore on filesystems that ignore chmod
    }
    return record;
  }

  function readRecent(limit = 50) {
    if (!existsSync(logPath)) return [];
    const capped = Math.max(1, Math.min(500, Number(limit) || 50));
    const lines = readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean);
    return lines.slice(-capped).map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { timestamp_utc: null, event: "parse_error", summary: line.slice(0, 200) };
      }
    });
  }

  return {
    logPath,
    logDir: dirname(logPath),
    log,
    info(event, fields = {}) {
      return log(event, { ...fields, level: "info" });
    },
    warn(event, fields = {}) {
      return log(event, { ...fields, level: "warn" });
    },
    error(event, fields = {}) {
      return log(event, { ...fields, level: "error" });
    },
    readRecent
  };
}

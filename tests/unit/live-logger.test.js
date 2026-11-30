import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLiveLogger } from "../../src/infrastructure/live-logger.js";

test("LiveLogger writes structured JSONL and strictly redacts tokens, API keys, cookies, signed URLs, and sensitive object keys", () => {
  const dir = mkdtempSync(join(tmpdir(), "live-logger-"));
  try {
    const logger = createLiveLogger({ workspaceRoot: dir });
    logger.error("p6.gflow.failed", {
      phase: "P6",
      provider: "gflow",
      operation: "doctor",
      exitCode: 33,
      errorCode: "AUTH_EXPIRED",
      summary: "Bearer sk-1234567890abcdef1234567890 AIzaSyA1234567890123456789012345678901 Cookie: SAPISID=mysecretcookie123 https://storage.example/v.mp4?Signature=topsecret999",
      details: {
        apiKey: "sk-live-super-secret",
        authorization: "Bearer secret-jwt",
        cookie: "SID=abc123",
        safeNote: "Status code 401 from flow.google.com"
      }
    });

    const raw = readFileSync(logger.logPath, "utf8");
    assert.equal(raw.includes("sk-1234567890"), false);
    assert.equal(raw.includes("AIzaSyA1234567890"), false);
    assert.equal(raw.includes("mysecretcookie123"), false);
    assert.equal(raw.includes("topsecret999"), false);
    assert.equal(raw.includes("sk-live-super-secret"), false);
    assert.equal(raw.includes("secret-jwt"), false);
    assert.equal(raw.includes("SID=abc123"), false);
    assert.match(raw, /Status code 401 from flow\.google\.com/);

    const recent = logger.readRecent(10);
    assert.equal(recent.length, 1);
    assert.equal(recent[0].details.apiKey, "[REDACTED]");
    assert.equal(recent[0].details.authorization, "[REDACTED]");
    assert.equal(recent[0].details.cookie, "[REDACTED]");
    assert.equal(recent[0].error_code, "AUTH_EXPIRED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

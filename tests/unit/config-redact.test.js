import test from "node:test";
import assert from "node:assert/strict";
import { loadStudioConfig } from "../../src/infrastructure/config.js";
import { redactSensitive } from "../../src/infrastructure/redact.js";

test("UC-P0-04: loadStudioConfig enforces safe mock-first loopback defaults", () => {
  const cfg = loadStudioConfig({});
  assert.equal(cfg.mode, "mock");
  assert.equal(cfg.host, "127.0.0.1");
  assert.equal(cfg.port, 8765);
  assert.equal(cfg.enableGflow, false);
  assert.equal(cfg.enableLegacy, false);
  assert.equal(cfg.enableNativeExtend, false);
  assert.equal(cfg.enableFlowAgent, false);
  assert.equal(cfg.telemetry, false);
  assert.equal(cfg.creativeProvider, "mock");
  assert.equal(cfg.approvalTtlSec, 300);
  assert.equal(cfg.accountConcurrency, 1);
  assert.equal(cfg.creativeMaxInputTokens, 16000);
  assert.equal(cfg.creativeMaxOutputTokens, 8000);
});

test("UC-P0-04: loadStudioConfig rejects non-loopback host, invalid TTL, and invalid concurrency", () => {
  assert.throws(() => loadStudioConfig({ STUDIO_HOST: "0.0.0.0" }), /loopback/i);
  assert.throws(() => loadStudioConfig({ STUDIO_HOST: "192.168.1.10" }), /loopback/i);
  assert.throws(() => loadStudioConfig({ STUDIO_APPROVAL_TTL_SEC: "30" }), /60.*900/);
  assert.throws(() => loadStudioConfig({ STUDIO_APPROVAL_TTL_SEC: "1200" }), /60.*900/);
  assert.throws(() => loadStudioConfig({ STUDIO_ACCOUNT_CONCURRENCY: "2" }), /concurrency/i);
  assert.throws(() => loadStudioConfig({ STUDIO_MODE: "production" }), /mode/i);
  const ipv6 = loadStudioConfig({ STUDIO_HOST: "::1", STUDIO_PORT: "8799" });
  assert.equal(ipv6.host, "::1");
  assert.equal(ipv6.port, 8799);
});

test("UC-P0-04: redactSensitive strips tokens, cookies, API keys, emails, and signed URL params", () => {
  const dirty = {
    authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.secret.payload",
    cookie: "SID=abc123; HSID=xyz989",
    message: "Failed with key sk-proj-supersecretkey12345 and AIzaSyDummyKeyValue1234567890 for operator@example.com",
    url: "https://storage.googleapis.com/bucket/clip.mp4?X-Goog-Signature=deadbeef1234&token=topsecret",
    safeField: "project-uuid-1234"
  };

  const clean = redactSensitive(dirty);
  const serialized = JSON.stringify(clean);

  assert.equal(clean.safeField, "project-uuid-1234");
  assert.equal(serialized.includes("eyJhbGciOi"), false);
  assert.equal(serialized.includes("SID=abc123"), false);
  assert.equal(serialized.includes("sk-proj-supersecretkey12345"), false);
  assert.equal(serialized.includes("AIzaSyDummyKeyValue1234567890"), false);
  assert.equal(serialized.includes("operator@example.com"), false);
  assert.equal(serialized.includes("deadbeef1234"), false);
  assert.equal(serialized.includes("topsecret"), false);
  assert.match(serialized, /\[REDACTED\]/);
});

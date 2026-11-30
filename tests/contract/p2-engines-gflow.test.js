import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEngineRouter } from "../../src/engines/router.js";
import { createMockEngineAdapter } from "../../src/engines/mock.js";
import { createGflowEngineAdapter } from "../../src/engines/gflow.js";
import { createLegacyFlowEngineAdapter } from "../../src/engines/legacy-flow.js";

test("UC-P2-01: EngineRouter reports per-mode capabilities read-only with 0 paid invocations and blocks unsupported modes", async () => {
  const mock = createMockEngineAdapter({ unsupportedModes: ["upscale"] });
  const gflow = createGflowEngineAdapter({ enabled: false, binPath: "" });
  const legacy = createLegacyFlowEngineAdapter({ enabled: false });
  const router = createEngineRouter({ adapters: [mock, gflow, legacy] });

  const binding = { id: "b1", projectId: "p1", accountId: "acc1", engine: "mock", profileKey: "mock", externalProjectId: "ext1" };
  const caps = await router.capabilities(binding);
  assert.equal(caps.engine, "mock");
  assert.equal(caps.source, "mock");
  assert.equal(caps.modes.find((m) => m.operation === "t2v").status, "available");
  assert.equal(caps.modes.find((m) => m.operation === "upscale").status, "unavailable");
  assert.equal(mock.invocationCount, 0);

  const gflowBinding = { ...binding, engine: "gflow" };
  const gCaps = await router.capabilities(gflowBinding);
  assert.equal(gCaps.modes.every((m) => m.status !== "available"), true);
});

test("UC-P2-07: GflowEngineAdapter uses argv array (no shell injection), rejects malformed JSON/version drift, and never auto-retries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "p2-fake-gflow-"));
  const stagingDir = join(dir, "staging");
  const fakeBin = join(dir, "fake-gflow.mjs");
  const argvLog = join(dir, "argv.json");

  writeFileSync(
    fakeBin,
    `#!/usr/bin/env node
import { writeFileSync, readFileSync, existsSync } from "node:fs";
const args = process.argv.slice(2);
const mode = process.env.FAKE_GFLOW_MODE || "ok";
const prev = existsSync(${JSON.stringify(argvLog)}) ? JSON.parse(readFileSync(${JSON.stringify(argvLog)}, "utf8")) : [];
prev.push(args);
writeFileSync(${JSON.stringify(argvLog)}, JSON.stringify(prev));
if (args[0] === "--version") {
  console.log(mode === "version_mismatch" ? "gflow, version 9.9.9" : "gflow, version 0.108.0");
  process.exit(0);
}
if (mode === "malformed_json") {
  console.log("{broken-json");
  process.exit(0);
}
if (mode === "nonzero_unknown") {
  console.error("connection reset after submit");
  process.exit(1);
}
if (mode === "provider_denied") {
  console.error("POLICY_DENIED: content restriction");
  process.exit(36);
}
console.log(JSON.stringify({ status: "ok", external_id: "media-1", credits_charged: 5 }));
`,
    "utf8"
  );
  chmodSync(fakeBin, 0o755);

  try {
    const adapter = createGflowEngineAdapter({
      enabled: true,
      binPath: fakeBin,
      expectedVersion: "0.108.0",
      envOverrides: {}
    });

    // 1. Version mismatch disables adapter
    process.env.FAKE_GFLOW_MODE = "version_mismatch";
    const discBad = await adapter.discover();
    assert.equal(discBad.ready, false);
    assert.match(discBad.reason, /VERSION_MISMATCH/);

    // 2. Shell metacharacters in prompt/filename stay literal argv (never executed by shell)
    process.env.FAKE_GFLOW_MODE = "malformed_json";
    const dangerousPrompt = 'hello $(touch /tmp/pwned); rm -rf / "quoted"';
    const snapshot = {
      planId: "pl1",
      requestHash: "rh1",
      capabilityHash: "ch1",
      projectId: "p1",
      binding: { id: "b1", projectId: "p1", accountId: "acc1", engine: "gflow", profileKey: "prof1", externalProjectId: "fp1" },
      operation: "t2v",
      prompt: dangerousPrompt,
      model: "veo-test",
      count: 1,
      inputs: []
    };
    const auth = { jobId: "j1", attemptId: "a1", approvalId: "ap1", requestHash: "rh1", capabilityHash: "ch1", maxCredits: 5, expiresAt: "2099-01-01T00:00:00Z", leaseEpoch: 1, stagingDir };
    const malformed = await adapter.execute(snapshot, auth, async () => {}, new AbortController().signal);
    assert.equal(malformed.kind, "unknown");
    assert.equal(malformed.evidence.chargeStatus, "unknown");

    // Nonzero exit after invocation is NEVER assumed free -> SUBMIT_UNKNOWN, 0 retries
    process.env.FAKE_GFLOW_MODE = "nonzero_unknown";
    const unknownRes = await adapter.execute(snapshot, auth, async () => {}, new AbortController().signal);
    assert.equal(unknownRes.kind, "unknown");
    assert.equal(unknownRes.code, "SUBMIT_UNKNOWN");

    // Verified pre-accept refusal (exit 36) maps cleanly without retry
    process.env.FAKE_GFLOW_MODE = "provider_denied";
    const deniedRes = await adapter.execute(snapshot, auth, async () => {}, new AbortController().signal);
    assert.equal(deniedRes.code, "PROVIDER_DENIED");

    const recorded = JSON.parse(await import("node:fs").then((fs) => fs.readFileSync(argvLog, "utf8")));
    // Verify prompt was passed intact as a single literal argv element and --max-credits=5 included
    const execArgs = recorded.find((a) => a.includes(dangerousPrompt));
    assert.ok(execArgs, "Dangerous prompt must be passed intact via argv array");
    assert.ok(execArgs.includes("--max-credits") && execArgs.includes("5"));
  } finally {
    delete process.env.FAKE_GFLOW_MODE;
    rmSync(dir, { recursive: true, force: true });
  }
});

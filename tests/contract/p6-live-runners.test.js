import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildG6bArgv } from "../../scripts/p6-live-smoke.mjs";
import { assertLoopbackCdpUrl, probeLoopbackCdp } from "../../scripts/p6-flow-agent-probe.mjs";
import { createLiveLogger } from "../../src/infrastructure/live-logger.js";

test("P6 live runners enforce cap-guarded operations, loopback-only CDP, 0 paid invocations in self-check, and redacted logging", async () => {
  const dir = mkdtempSync(join(tmpdir(), "p6-runners-"));
  try {
    // 1. Cap-guarded argv builder accepts verified ops and rejects unguarded ops (t2i / upscale)
    const okArgv = buildG6bArgv({ operation: "t2v", prompt: "Sunny porch", projectId: "fp1", profile: "default", maxCredits: 5 });
    assert.ok(okArgv.includes("--max-credits"));
    assert.ok(okArgv.includes("5"));
    assert.ok(okArgv.includes("--json"));
    assert.throws(() => buildG6bArgv({ operation: "t2i", prompt: "test", maxCredits: 5 }), /UNSUPPORTED_G6B_OP/);
    assert.throws(() => buildG6bArgv({ operation: "upscale", prompt: "test", maxCredits: 5 }), /UNSUPPORTED_G6B_OP/);
    assert.throws(() => buildG6bArgv({ operation: "native_extend", prompt: "test", maxCredits: 5 }), /sourceMediaId/);

    // 2. Non-interactive --check runs cleanly with 0 paid invocations and logs to STUDIO_HOME
    const out = execFileSync(process.execPath, ["scripts/p6-live-smoke.mjs", "--check"], {
      shell: false,
      encoding: "utf8",
      env: { ...process.env, STUDIO_HOME: dir, STUDIO_MODE: "mock" }
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.paid_invocations, 0);

    // 3. Flow Agent read-only probe rejects non-loopback CDP URL and logs clean redacted page metadata on loopback
    assert.throws(() => assertLoopbackCdpUrl("http://192.168.1.50:9222"), /FORBIDDEN_NON_LOOPBACK_CDP/);
    const logger = createLiveLogger({ workspaceRoot: dir });
    const probed = await probeLoopbackCdp({
      cdpUrl: "http://127.0.0.1:9222",
      logger,
      fetchImpl: async (url) => ({
        ok: true,
        async json() {
          if (url.endsWith("/json/version")) return { Browser: "Chrome/134.0" };
          return [{ type: "page", title: "Google Flow", url: "https://flow.google.com/project/p1?token=secret123" }];
        }
      })
    });
    assert.equal(probed.ok, true);
    assert.equal(probed.queries_sent, 0);
    assert.equal(probed.clicks_sent, 0);
    assert.equal(probed.flow_pages_detected, 1);
    assert.equal(JSON.stringify(probed).includes("secret123"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

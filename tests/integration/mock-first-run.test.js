import test from "node:test";
import assert from "node:assert/strict";
import { loadStudioConfig } from "../../src/infrastructure/config.js";
import { createStudioHttpServer } from "../../src/server.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

test("UC-P0-02: mock first-run boots on loopback without Google login or gflow binary and makes zero outbound calls", async () => {
  const egress = installNoEgressGuard();
  const config = loadStudioConfig({
    STUDIO_MODE: "mock",
    STUDIO_HOST: "127.0.0.1",
    STUDIO_PORT: "0",
    GFLOW_BIN: "/nonexistent/gflow-binary-for-p0-test"
  });

  const fakeStudio = { working: false, jobs: new Map() };
  const { server, token } = createStudioHttpServer({ studio: fakeStudio, config });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const panelRes = await fetch(`${baseUrl}/`);
    assert.equal(panelRes.status, 200);
    const html = await panelRes.text();
    assert.match(html, /<!doctype html>|<html/i);

    const legacyHealth = await fetch(`${baseUrl}/api/health`);
    assert.equal(legacyHealth.status, 200);
    const legacyJson = await legacyHealth.json();
    assert.equal(legacyJson.mode, "mock");

    const v1Health = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(v1Health.status, 200);
    const health = await v1Health.json();
    assert.equal(health.status, "ok");
    assert.equal(health.mode, "mock");
    assert.equal(health.gflow.enabled, false);
    assert.equal(health.gflow.ready, false);
    assert.equal(health.flow_agent.enabled, false);
    assert.equal(health.flow_agent.status, "MOCK");
    assert.equal(health.paid_paths_enabled, false);

    // Panel UI calls POST /api/status on boot and reads narration.google_key_saved & motion_transfer.kie_key_saved
    const statusRes = await fetch(`${baseUrl}/api/status`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-flow-token": token, origin: baseUrl },
      body: "{}"
    });
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.mode, "mock");
    assert.equal(statusBody.narration.google_key_saved, false);
    assert.equal(statusBody.motion_transfer.kie_key_saved, false);
    assert.equal(typeof statusBody.output_dir, "string");
    assert.match(statusBody.hint, /MOCK/i);

    assert.equal(egress.blockedAttempts.length, 0);
  } finally {
    server.close();
    server.closeAllConnections?.();
    egress.restore();
  }
});

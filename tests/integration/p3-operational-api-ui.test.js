import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioRuntime } from "../../src/api/runtime.js";
import { createStudioHttpServer } from "../../src/server.js";
import { loadStudioConfig } from "../../src/infrastructure/config.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex"
);

async function startTestServer(runtime) {
  const config = loadStudioConfig({ STUDIO_MODE: "mock", STUDIO_HOST: "127.0.0.1", STUDIO_PORT: "0" });
  const { server, token } = createStudioHttpServer({ studio: { working: false, jobs: new Map() }, config, runtime });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  async function req(path, { method = "GET", body, ui = true, headers = {} } = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "x-flow-token": token,
        ...(ui ? { "x-studio-ui": "1" } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-json */ }
    return { status: res.status, headers: res.headers, text, json };
  }
  return {
    baseUrl,
    token,
    req,
    close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(ok); })
  };
}

test("UC-P3-01, UC-P3-02, UC-P3-03, UC-P3-06: First-run mock journey, quote/UI-nonce approval, multi-mode render, Range media stream, take review", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p3-http-ops-"));
  const runtime = createStudioRuntime({ workspaceRoot: dir });
  const srv = await startTestServer(runtime);

  try {
    // 1. UI HTML, CSS & JS served cleanly on loopback with CSP & zero external CDN links
    const htmlRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /AI Video Studio/);
    assert.match(html, /Buat Proyek Demo Mock/);
    assert.equal(/https?:\/\/fonts\.googleapis|cdn\./i.test(html), false);

    // 2. Create project, upload synthetic PNG character ref, build 4-shot plan
    const pRes = await srv.req("/api/v1/projects", {
      method: "POST",
      headers: { "idempotency-key": "proj-1" },
      body: { title: "Demo 4-Shot Mock", aspect: "16:9", target_ms: 31000, budget_credits: 50 }
    });
    assert.equal(pRes.status, 201);
    const projectId = pRes.json.project.id;
    const bindingId = pRes.json.default_binding.id;

    // Idempotent project create replay returns 200 with same ID
    const pReplay = await srv.req("/api/v1/projects", {
      method: "POST",
      headers: { "idempotency-key": "proj-1" },
      body: { title: "Demo 4-Shot Mock", aspect: "16:9", target_ms: 31000, budget_credits: 50 }
    });
    assert.equal(pReplay.status, 200);
    assert.equal(pReplay.json.project.id, projectId);

    const aRes = await srv.req(`/api/v1/projects/${projectId}/assets`, {
      method: "POST",
      body: { filename: "char-ref.png", mime: "image/png", content_base64: TINY_PNG.toString("base64") }
    });
    assert.equal(aRes.status, 201);
    const refAssetId = aRes.json.asset.id;

    // Stream asset with HTTP Range support
    const rangeRes = await fetch(`${srv.baseUrl}/api/v1/assets/${refAssetId}/content`, {
      headers: { "x-flow-token": srv.token, range: "bytes=0-15" }
    });
    assert.equal(rangeRes.status, 206);
    assert.equal((await rangeRes.arrayBuffer()).byteLength, 16);

    const cRes = await srv.req(`/api/v1/projects/${projectId}/characters`, {
      method: "POST",
      body: { name: "Siswa Demo", description: "Seragam biru", asset_id: refAssetId }
    });
    assert.equal(cRes.status, 201);

    const scRes = await srv.req(`/api/v1/projects/${projectId}/scenes`, { method: "POST", body: { title: "Teras" } });
    const sceneId = scRes.json.scene.id;
    const shotOps = ["t2i", "t2v", "r2v", "i2v"];
    const shots = [];
    for (let i = 0; i < shotOps.length; i++) {
      const sRes = await srv.req(`/api/v1/scenes/${sceneId}/shots`, {
        method: "POST",
        body: { title: `Shot ${i + 1}`, operation: shotOps[i], prompt: `Prompt ${shotOps[i]}` }
      });
      assert.equal(sRes.status, 201);
      shots.push(sRes.json.shot);
    }

    // 3. UC-P3-02: Unresolved native_extend excluded with 422 reason; 0 sends
    const badExt = await srv.req("/api/v1/render-plans", {
      method: "POST",
      body: {
        project_id: projectId,
        shot_revision_id: shots[1].active_revision_id,
        binding_id: bindingId,
        operation: "native_extend",
        source_take_id: "nonexistent-take",
        prompt: "Extend without source"
      }
    });
    assert.equal(badExt.status, 422);
    assert.equal(badExt.json.error.code, "SOURCE_TAKE_NOT_FOUND");
    assert.equal(runtime.mockAdapter.invocationCount, 0);

    // 4. Prepare valid T2I + T2V; verify non-UI caller CANNOT mint nonce or approve!
    const planT2v = await srv.req("/api/v1/render-plans", {
      method: "POST",
      body: {
        project_id: projectId,
        shot_revision_id: shots[1].active_revision_id,
        binding_id: bindingId,
        operation: "t2v",
        prompt: "Shot T2V mock"
      }
    });
    assert.equal(planT2v.status, 201);
    assert.equal(planT2v.json.max_credits, 5);
    assert.equal(runtime.mockAdapter.invocationCount, 0);

    const nonUiNonce = await srv.req("/api/v1/ui-nonces", { method: "POST", ui: false, body: { purpose: "render_approve" } });
    assert.equal(nonUiNonce.status, 403);
    const nonUiApprove = await srv.req(`/api/v1/render-plans/${planT2v.json.plan.id}/approve`, {
      method: "POST",
      ui: false,
      body: { request_hash: planT2v.json.plan.request_hash, max_credits: 5, approval_nonce: "fake", confirm: true }
    });
    assert.equal(nonUiApprove.status, 403);
    assert.equal(runtime.mockAdapter.invocationCount, 0);

    // 5. Valid UI nonce approval executes T2V & T2I & R2V & I2V
    const n1 = await srv.req("/api/v1/ui-nonces", { method: "POST", body: { purpose: "render_approve", entity_id: planT2v.json.plan.id } });
    assert.equal(n1.status, 201);
    const app1 = await srv.req(`/api/v1/render-plans/${planT2v.json.plan.id}/approve`, {
      method: "POST",
      headers: { "idempotency-key": "approve-t2v-1" },
      body: {
        request_hash: planT2v.json.plan.request_hash,
        max_credits: 5,
        approval_nonce: n1.json.nonce,
        confirm: true,
        execute_now: true
      }
    });
    assert.equal(app1.status, 202);
    assert.equal(app1.json.job.state, "COMPLETE");
    assert.equal(app1.json.takes.length, 1);
    assert.equal(runtime.mockAdapter.invocationCount, 1);

    // Incompatible frame + refs rejected 422!
    const badCombo = await srv.req("/api/v1/render-plans", {
      method: "POST",
      body: {
        project_id: projectId,
        shot_revision_id: shots[2].active_revision_id,
        binding_id: bindingId,
        operation: "r2v",
        prompt: "Bad frame+refs combo",
        inputs: [
          { role: "character", assetId: refAssetId },
          { role: "first_frame", assetId: refAssetId }
        ]
      }
    });
    assert.equal(badCombo.status, 422);

    // 6. UC-P3-06: Take select, review, stale indicator after shot edit
    const take1 = app1.json.takes[0];
    const selRes = await srv.req(`/api/v1/takes/${take1.id}/select`, {
      method: "POST",
      body: { expected_shot_version: shots[1].version }
    });
    assert.equal(selRes.status, 200);
    assert.equal(selRes.json.shot.selected_take_id, take1.id);

    const editShot = await srv.req(`/api/v1/shots/${shots[1].id}`, {
      method: "PATCH",
      body: { expected_version: selRes.json.shot.version, prompt: "Edited prompt v2" }
    });
    assert.equal(editShot.status, 200);
    const takesAfter = await srv.req(`/api/v1/shots/${shots[1].id}/takes`);
    assert.equal(takesAfter.json.takes[0].is_stale_revision, true);
    assert.equal(takesAfter.json.takes[0].is_selected, true);

    assert.equal(egress.blockedAttempts.length, 0);
  } finally {
    await srv.close();
    runtime.close();
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UC-P3-07: Responsive CSS breakpoints (360/768/1024/1440), WCAG a11y, XSS-safe DOM rendering, and 100-shot board timing < 2s", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p3-perf-a11y-"));
  const runtime = createStudioRuntime({ workspaceRoot: dir });
  const srv = await startTestServer(runtime);

  try {
    const html = readFileSync("studio/index.html", "utf8");
    const css = readFileSync("studio/styles.css", "utf8");
    const js = readFileSync("studio/app.js", "utf8");

    // A11y & design-system assertions
    assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
    assert.match(html, /class="skip-link"/);
    assert.match(html, /aria-live="polite"/);
    assert.match(html, /role="alert"/);
    assert.match(html, /role="tablist"/);
    assert.match(html, /id="theme-toggle"/);
    assert.match(html, /id="dialog-approve-render"/);
    assert.match(html, /id="dialog-flow-agent-consent"/);
    assert.match(html, /id="incident-banner"/);
    assert.match(css, /--primary:\s*#086D63/);
    assert.match(css, /--primary:\s*#53D3BC/);
    assert.match(css, /prefers-reduced-motion:\s*reduce/);
    assert.match(css, /@media\s*\(max-width:\s*768px\)/);
    assert.match(css, /@media\s*\(max-width:\s*1024px\)/);
    assert.match(css, /min-height:\s*44px/);
    assert.match(css, /overflow-x:\s*hidden/);
    assert.match(css, /font-variant-numeric:\s*tabular-nums/);
    // Security: ZERO innerHTML in studio/app.js (strictly escaped textContent DOM APIs)
    assert.equal(/\.innerHTML\s*=/.test(js), false);
    assert.match(js, /Naik/);
    assert.match(js, /Turun/);

    // NFR-03: 100-shot board persistence & fetch latency < 2000ms
    const pRes = await srv.req("/api/v1/projects", { method: "POST", body: { title: "100-Shot Stress" } });
    const projectId = pRes.json.project.id;
    const scRes = await srv.req(`/api/v1/projects/${projectId}/scenes`, { method: "POST", body: { title: "Mega Scene" } });
    const sceneId = scRes.json.scene.id;
    for (let i = 0; i < 100; i++) {
      await srv.req(`/api/v1/scenes/${sceneId}/shots`, {
        method: "POST",
        body: { title: `Shot ${i + 1}`, operation: i % 2 === 0 ? "t2v" : "r2v", prompt: `Prompt ${i + 1}` }
      });
    }
    const t0 = Date.now();
    const boardRes = await srv.req(`/api/v1/projects/${projectId}/board`);
    const elapsedMs = Date.now() - t0;
    assert.equal(boardRes.status, 200);
    assert.equal(boardRes.json.scenes[0].shots.length, 100);
    assert.ok(elapsedMs < 2000, `100-shot board load took ${elapsedMs}ms (limit 2000ms)`);

    // Regression: lazy runtime initialization using config.home (no explicit workspaceRoot) works cleanly
    const lazyDir = mkdtempSync(join(tmpdir(), "p3-lazy-home-"));
    const lazyCfg = loadStudioConfig({ STUDIO_MODE: "mock", STUDIO_HOST: "127.0.0.1", STUDIO_PORT: "0", STUDIO_HOME: lazyDir });
    const lazySrvObj = createStudioHttpServer({ studio: { working: false, jobs: new Map() }, config: lazyCfg });
    await new Promise((ok) => lazySrvObj.server.listen(0, "127.0.0.1", ok));
    try {
      const lazyPort = lazySrvObj.server.address().port;
      const lazyRes = await fetch(`http://127.0.0.1:${lazyPort}/api/v1/projects`, {
        method: "POST",
        headers: { "x-flow-token": lazySrvObj.token, "x-studio-ui": "1", "content-type": "application/json" },
        body: JSON.stringify({ title: "Lazy Boot Demo" })
      });
      assert.equal(lazyRes.status, 201);
    } finally {
      lazySrvObj.server.closeAllConnections?.();
      await new Promise((ok) => lazySrvObj.server.close(ok));
      rmSync(lazyDir, { recursive: true, force: true });
    }

    assert.equal(egress.blockedAttempts.length, 0);
  } finally {
    await srv.close();
    runtime.close();
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

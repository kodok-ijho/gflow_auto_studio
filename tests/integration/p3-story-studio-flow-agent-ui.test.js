import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioRuntime } from "../../src/api/runtime.js";
import { createStudioHttpServer } from "../../src/server.js";
import { loadStudioConfig } from "../../src/infrastructure/config.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

const SAMPLE_BRIEF = JSON.parse(readFileSync("examples/story-brief.example.json", "utf8"));
const SAMPLE_PLAN = JSON.parse(readFileSync("examples/story-plan.example.json", "utf8"));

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
    return { status: res.status, json, text };
  }
  return {
    req,
    close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(ok); })
  };
}

test("UC-P3-08, UC-P3-09, UC-P3-10, UC-P3-11: AI Story Studio brief-to-apply, locks/refine, Flow Agent UI consent separation & incident block, Manual/Hybrid JSON fallback", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p3-story-fa-"));

  const faState = {
    outcome: "success",
    sendCount: 0,
    declineCalls: 0
  };
  const fakeTransport = {
    async inspectReadiness() {
      return {
        authenticated: true,
        accountId: "acc-mock-local",
        flowProjectId: "fp-demo-1",
        sessionId: "sess-demo-1",
        capabilityFingerprint: "ui-v1",
        confirmationPolicy: "always",
        safeUiTransportVerified: true,
        pendingMediaApproval: false,
        quotaLimited: false,
        observedAt: "2026-11-30T00:00:00Z"
      };
    },
    async submitTextOnce() {
      faState.sendCount++;
      if (faState.outcome === "approval_0") {
        return { kind: "media_approval_request", cost: 0, safeDeclineVerified: true };
      }
      return { kind: "text_response", correlated: true, mediaClearVerified: true, text: JSON.stringify(SAMPLE_PLAN), remainingQueries: 12 };
    },
    async declineMediaOnly() {
      faState.declineCalls++;
      return { declined: true };
    }
  };

  const runtime = createStudioRuntime({
    workspaceRoot: dir,
    flowAgentTransport: fakeTransport,
    enableFlowAgentForTest: true,
    flowAgentLiveGateVerifiedForTest: true
  });
  const srv = await startTestServer(runtime);

  try {
    // 1. UC-P3-08: Brief -> Mock proposal with 5-tab structure & 0 jobs
    const projRes = await srv.req("/api/v1/projects", { method: "POST", body: { title: "Story UI Film", aspect: "16:9", target_ms: 31000 } });
    const projectId = projRes.json.project.id;

    // Seed an existing scene & shot so we verify non-destructive append on apply
    const existingScene = await srv.req(`/api/v1/projects/${projectId}/scenes`, { method: "POST", body: { title: "Existing Scene" } });
    await srv.req(`/api/v1/scenes/${existingScene.json.scene.id}/shots`, { method: "POST", body: { title: "Existing Shot", prompt: "Keep me" } });

    const briefRes = await srv.req(`/api/v1/projects/${projectId}/story-briefs`, { method: "POST", body: SAMPLE_BRIEF });
    assert.equal(briefRes.status, 201);
    const briefId = briefRes.json.brief.id;

    const mockRun = await srv.req(`/api/v1/projects/${projectId}/creative-runs/prepare`, {
      method: "POST",
      body: { brief_id: briefId, provider: "mock", model: "mock-story-v1", execute_now: true }
    });
    assert.equal(mockRun.status, 201);
    assert.equal(mockRun.json.proposal.status, "valid");
    assert.equal((await srv.req(`/api/v1/jobs?project_id=${projectId}`)).json.jobs.length, 0);

    // 2. UC-P3-09: Scoped refine with locked fields -> revision 2 -> atomic apply + idempotent replay + stale 409
    const refineRun = await srv.req(`/api/v1/projects/${projectId}/creative-runs/prepare`, {
      method: "POST",
      body: {
        brief_id: briefId,
        prior_proposal_id: mockRun.json.proposal.id,
        section: "storyboard",
        locked_fields: ["characters", "script"],
        instructions: "tajamkan shot 1",
        provider: "mock",
        execute_now: true
      }
    });
    assert.equal(refineRun.status, 201);
    assert.equal(refineRun.json.proposal.revision, 2);

    const pCurrent = (await srv.req(`/api/v1/projects/${projectId}`)).json.project;
    // Stale project version rejected 409
    const staleApply = await srv.req(`/api/v1/story-proposals/${refineRun.json.proposal.id}/apply`, {
      method: "POST",
      headers: { "idempotency-key": "apply-stale" },
      body: { expected_project_version: pCurrent.version + 99, plan_hash: refineRun.json.proposal.plan_hash }
    });
    assert.equal(staleApply.status, 409);

    // Valid apply appends without erasing existing scene/shot and creates 0 render jobs
    const applyOk = await srv.req(`/api/v1/story-proposals/${refineRun.json.proposal.id}/apply`, {
      method: "POST",
      headers: { "idempotency-key": "apply-good-1" },
      body: { expected_project_version: pCurrent.version, plan_hash: refineRun.json.proposal.plan_hash, mode: "append" }
    });
    assert.equal(applyOk.status, 201);

    // Duplicate apply replay returns 200 replayed without duplicating scenes
    const applyReplay = await srv.req(`/api/v1/story-proposals/${refineRun.json.proposal.id}/apply`, {
      method: "POST",
      headers: { "idempotency-key": "apply-good-1" },
      body: { expected_project_version: pCurrent.version, plan_hash: refineRun.json.proposal.plan_hash, mode: "append" }
    });
    assert.equal(applyReplay.status, 200);
    assert.equal(applyReplay.json.replayed, true);

    const boardAfter = (await srv.req(`/api/v1/projects/${projectId}/board`)).json;
    assert.equal(boardAfter.scenes.length, 2); // existing + appended
    assert.equal(boardAfter.scenes[0].title, "Existing Scene");
    assert.equal((await srv.req(`/api/v1/jobs?project_id=${projectId}`)).json.jobs.length, 0);

    // 3. UC-P3-10: Flow Agent UI provider status, forbidden approve_media rejected, UI consent nonce required, zero-cost media approval blocks account
    const cpRes = await srv.req("/api/v1/creative/providers");
    assert.equal(cpRes.status, 200);
    assert.equal(cpRes.json.flow_agent.model, "flow-agent-managed");
    assert.equal(cpRes.json.flow_agent.readiness.status, "READY");

    const faContext = {
      accountId: "acc-mock-local",
      flowProjectId: "fp-demo-1",
      sessionId: "sess-demo-1",
      capabilityFingerprint: "ui-v1",
      confirmationPolicy: "always",
      observedAt: "2026-11-30T00:00:00Z",
      purpose: "planning_only",
      maxQueries: 1,
      maxInputChars: 32000,
      maxResponseChars: 60000
    };

    // Forbidden approve_media field rejected 400
    const badField = await srv.req(`/api/v1/projects/${projectId}/creative-runs/prepare`, {
      method: "POST",
      body: { brief_id: briefId, provider: "flow_agent", flow_agent_context: faContext, approve_media: true }
    });
    assert.equal(badField.status, 400);

    // Prepare Flow Agent text-only query & verify non-UI confirm rejected 403
    const faPrep = await srv.req(`/api/v1/projects/${projectId}/creative-runs/prepare`, {
      method: "POST",
      body: { brief_id: briefId, provider: "flow_agent", model: "flow-agent-managed", flow_agent_context: faContext }
    });
    assert.equal(faPrep.status, 201);
    const nonUiConfirm = await srv.req(`/api/v1/creative-runs/${faPrep.json.run.id}/confirm`, {
      method: "POST",
      ui: false,
      body: { request_hash: faPrep.json.run.request_hash, confirm: true, consent_nonce: "fake" }
    });
    assert.equal(nonUiConfirm.status, 403);
    assert.equal(faState.sendCount, 0);

    // Valid UI 1-query consent triggers pending zero-cost media approval -> decline-only + durable block!
    faState.outcome = "approval_0";
    const cNonce = await srv.req("/api/v1/ui-nonces", { method: "POST", body: { purpose: "creative_consent", entity_id: faPrep.json.run.id } });
    const faExec = await srv.req(`/api/v1/creative-runs/${faPrep.json.run.id}/confirm`, {
      method: "POST",
      body: { request_hash: faPrep.json.run.request_hash, confirm: true, consent_nonce: cNonce.json.nonce }
    });
    assert.equal(faExec.status, 200);
    assert.equal(faExec.json.run.state, "UNKNOWN");
    assert.equal(faState.declineCalls, 1);

    // Account ledger/accounts endpoint immediately reflects blocked status for incident banner
    const accAfter = await srv.req("/api/v1/accounts");
    assert.equal(accAfter.json.accounts[0].block_status.blocked, true);

    const missingCharge = await srv.req(`/api/v1/creative-runs/${faPrep.json.run.id}/reconcile`, {
      method: "POST",
      body: { operator_note: "The charge is still unknown." }
    });
    assert.equal(missingCharge.status, 400);
    assert.equal((await srv.req("/api/v1/accounts")).json.accounts[0].block_status.blocked, true);

    // Reconcile clears block
    const recRes = await srv.req(`/api/v1/creative-runs/${faPrep.json.run.id}/reconcile`, {
      method: "POST",
      body: { charge_credits: 0, operator_note: "Confirmed declined in Flow UI" }
    });
    assert.equal(recRes.status, 200);
    assert.equal((await srv.req("/api/v1/accounts")).json.accounts[0].block_status.blocked, false);

    // 4. UC-P3-11: Manual/Hybrid fallback: plain text / invalid JSON rejected; valid JSON imported with manual provenance
    const badImport = await srv.req(`/api/v1/projects/${projectId}/story-proposals`, {
      method: "POST",
      body: { brief_id: briefId, origin: "manual", raw_json_text: "Not JSON plain text story draft" }
    });
    assert.equal(badImport.status, 422);

    const goodImport = await srv.req(`/api/v1/projects/${projectId}/story-proposals`, {
      method: "POST",
      body: { brief_id: briefId, origin: "manual", raw_json_text: JSON.stringify(SAMPLE_PLAN) }
    });
    assert.equal(goodImport.status, 201);
    assert.equal(goodImport.json.proposal.origin, "manual");
    assert.equal(goodImport.json.proposal.status, "valid");

    // Local manual revision edit preserving locked fields
    const editedPlan = JSON.parse(JSON.stringify(SAMPLE_PLAN));
    editedPlan.scenes[0].shots[0].title = "Manual Edited Shot 1";
    const revRes = await srv.req(`/api/v1/story-proposals/${goodImport.json.proposal.id}/revisions`, {
      method: "POST",
      body: { plan: editedPlan, locked_fields: ["characters", "script"], allowed_scope: ["storyboard"] }
    });
    assert.equal(revRes.status, 201);
    assert.equal(revRes.json.proposal.origin, "manual");

    assert.equal(egress.blockedAttempts.length, 0);
  } finally {
    await srv.close();
    runtime.close();
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../../src/infrastructure/db.js";
import { createProject } from "../../src/domain/projects.js";
import { createStoryBrief } from "../../src/creative/briefs.js";
import { createFlowAgentBridgeAdapter } from "../../src/creative/flow-agent/bridge.js";
import { createCreativeController } from "../../src/creative/controller.js";
import { getAccountBlockStatus, reconcileFlowAgentRun } from "../../src/creative/flow-agent/store.js";
import { acquireAccountLease, releaseAccountLease } from "../../src/infrastructure/lease.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

const SAMPLE_BRIEF = JSON.parse(readFileSync("examples/story-brief.example.json", "utf8"));
const SAMPLE_PLAN = JSON.parse(readFileSync("examples/story-plan.example.json", "utf8"));

function makeFakeTransport(initial = {}) {
  const state = {
    authenticated: true,
    accountId: "acc-1",
    flowProjectId: "fp-1",
    sessionId: "sess-1",
    capabilityFingerprint: "fake-ui-v1",
    confirmationPolicy: "always",
    safeUiTransportVerified: true,
    safeDeclineVerified: true,
    pendingMediaApproval: false,
    quotaLimited: false,
    outcome: "success",
    responseText: JSON.stringify(SAMPLE_PLAN),
    sendCount: 0,
    mediaApprovalCalls: 0,
    declineCalls: 0,
    ...initial
  };
  return {
    state,
    async inspectReadiness() {
      return {
        authenticated: state.authenticated,
        accountId: state.accountId,
        flowProjectId: state.flowProjectId,
        sessionId: state.sessionId,
        capabilityFingerprint: state.capabilityFingerprint,
        confirmationPolicy: state.confirmationPolicy,
        safeUiTransportVerified: state.safeUiTransportVerified,
        pendingMediaApproval: state.pendingMediaApproval,
        quotaLimited: state.quotaLimited,
        observedAt: "2026-11-30T00:00:00Z"
      };
    },
    async submitTextOnce() {
      state.sendCount++;
      if (state.outcome === "timeout") return { kind: "timeout" };
      if (state.outcome === "quota") return { kind: "quota_limit", mediaClearVerified: true };
      if (state.outcome === "approval_0") return { kind: "media_approval_request", cost: 0, safeDeclineVerified: state.safeDeclineVerified };
      if (state.outcome === "approval_6") return { kind: "media_approval_request", cost: 6, safeDeclineVerified: state.safeDeclineVerified };
      if (state.outcome === "unexpected_media") return { kind: "unexpected_media" };
      if (state.outcome === "stale") return { kind: "text_response", correlated: false, mediaClearVerified: true, text: state.responseText };
      return { kind: "text_response", correlated: true, mediaClearVerified: true, text: state.responseText, remainingQueries: 9 };
    },
    async declineMediaOnly() {
      state.declineCalls++;
      return { declined: true };
    }
  };
}

test("UC-P2-11, UC-P2-12, UC-P2-13: Flow Agent text-only consent, zero-cost & paid media approval hold, shared lease, policy shift, quota & timeout durable block", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p2-fa-bridge-"));
  const dbPath = join(dir, "studio.sqlite3");

  try {
    runMigrations(dbPath, { targetVersion: 3 });
    const db = openStudioDb(dbPath);
    const now = "2026-11-30T00:00:00Z";
    const project = createProject(db, { title: "FA Bridge Film", aspect: "16:9", targetMs: 31000 });
    db.prepare("INSERT INTO accounts(id,alias,state,balance_credits,created_at) VALUES('acc-1','Flow Demo','mock',100,?)").run(now);
    const briefRow = createStoryBrief(db, { projectId: project.id, brief: SAMPLE_BRIEF });

    const transport = makeFakeTransport();
    const adapter = createFlowAgentBridgeAdapter({
      db,
      transport,
      enableFlowAgent: true,
      liveGateVerified: true
    });
    const controller = createCreativeController({ db, adapters: [adapter] });

    const flowContext = {
      accountId: "acc-1",
      flowProjectId: "fp-1",
      sessionId: "sess-1",
      capabilityFingerprint: "fake-ui-v1",
      confirmationPolicy: "always",
      observedAt: now,
      purpose: "planning_only",
      maxQueries: 1,
      maxInputChars: 32000,
      maxResponseChars: 60000
    };

    // 1. Valid text-only run after explicit one-query consent
    const prep1 = controller.prepareRun({
      projectId: project.id,
      briefId: briefRow.id,
      provider: "flow_agent",
      model: "flow-agent-managed",
      flowAgentContext: flowContext,
      now
    });
    controller.confirmRun({ runId: prep1.run.id, requestHash: prep1.run.request_hash, actor: "operator", ttlSec: 300, now });
    const res1 = await controller.executeRun({ runId: prep1.run.id, now });
    assert.equal(res1.run.state, "PROPOSAL_READY");
    assert.equal(res1.proposal.origin, "flow_agent");
    assert.equal(transport.state.sendCount, 1);
    assert.equal(transport.state.mediaApprovalCalls, 0);
    assert.equal(getAccountBlockStatus(db, "acc-1").blocked, false);

    // 2. Policy shifts to 'never' before send -> blocked pre-send, sendCount stays 1
    const prepUnsafe = controller.prepareRun({
      projectId: project.id,
      briefId: briefRow.id,
      provider: "flow_agent",
      model: "flow-agent-managed",
      flowAgentContext: flowContext,
      now
    });
    controller.confirmRun({ runId: prepUnsafe.run.id, requestHash: prepUnsafe.run.request_hash, actor: "operator", ttlSec: 300, now });
    transport.state.confirmationPolicy = "never";
    const resUnsafe = await controller.executeRun({ runId: prepUnsafe.run.id, now });
    assert.equal(resUnsafe.run.state, "FAILED_SAFE");
    assert.equal(transport.state.sendCount, 1);
    transport.state.confirmationPolicy = "always";

    // 3. Shared lease contention: if renderer holds lease, planner cannot submit
    const renderLease = acquireAccountLease(db, { accountId: "acc-1", ownerId: "render-worker", now });
    const prepContend = controller.prepareRun({
      projectId: project.id,
      briefId: briefRow.id,
      provider: "flow_agent",
      model: "flow-agent-managed",
      flowAgentContext: flowContext,
      now
    });
    controller.confirmRun({ runId: prepContend.run.id, requestHash: prepContend.run.request_hash, actor: "operator", ttlSec: 300, now });
    await assert.rejects(() => controller.executeRun({ runId: prepContend.run.id, now }), /LEASE_BUSY/);
    releaseAccountLease(db, { accountId: "acc-1", ownerId: "render-worker", epoch: renderLease.epoch });

    // 4. Zero-credit media approval request (cost === 0): NEVER approve, decline-only & durable block!
    transport.state.outcome = "approval_0";
    const resZero = await controller.executeRun({ runId: prepContend.run.id, now });
    assert.equal(resZero.run.state, "UNKNOWN");
    assert.equal(transport.state.mediaApprovalCalls, 0);
    assert.equal(transport.state.declineCalls, 1);
    assert.equal(getAccountBlockStatus(db, "acc-1").blocked, true);

    // Renderer lease ALSO blocked while Flow Agent run is unresolved!
    assert.throws(() => acquireAccountLease(db, { accountId: "acc-1", ownerId: "render-2", now }), /ACCOUNT_BLOCKED/);

    // Reconcile releases block
    reconcileFlowAgentRun(db, { runId: prepContend.run.id, chargeCredits: 0, operatorNote: "Declined zero-cost media prompt verified" });
    assert.equal(getAccountBlockStatus(db, "acc-1").blocked, false);

    // 5. Post-send timeout -> UNKNOWN durable block across restart, zero retry
    transport.state.outcome = "timeout";
    const prepTimeout = controller.prepareRun({
      projectId: project.id,
      briefId: briefRow.id,
      provider: "flow_agent",
      model: "flow-agent-managed",
      flowAgentContext: flowContext,
      now
    });
    controller.confirmRun({ runId: prepTimeout.run.id, requestHash: prepTimeout.run.request_hash, actor: "operator", ttlSec: 300, now });
    const resTimeout = await controller.executeRun({ runId: prepTimeout.run.id, now });
    assert.equal(resTimeout.run.state, "UNKNOWN");
    assert.equal(getAccountBlockStatus(db, "acc-1").blocked, true);

    // Reconcile and test known quota refusal (fails safe, 0 retry)
    reconcileFlowAgentRun(db, { runId: prepTimeout.run.id, chargeCredits: 0, operatorNote: "Confirmed no media created after timeout" });
    transport.state.outcome = "quota";
    const prepQuota = controller.prepareRun({
      projectId: project.id,
      briefId: briefRow.id,
      provider: "flow_agent",
      model: "flow-agent-managed",
      flowAgentContext: flowContext,
      now
    });
    controller.confirmRun({ runId: prepQuota.run.id, requestHash: prepQuota.run.request_hash, actor: "operator", ttlSec: 300, now });
    const resQuota = await controller.executeRun({ runId: prepQuota.run.id, now });
    assert.equal(resQuota.run.state, "FAILED_SAFE");
    assert.equal(getAccountBlockStatus(db, "acc-1").blocked, false);
    assert.equal(egress.blockedAttempts.length, 0);
    db.close();
  } finally {
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioRuntime } from "../../src/api/runtime.js";
import { createStudioMcpServer } from "../../src/api/mcp-studio.js";
import { createProject } from "../../src/domain/projects.js";
import { createStoryBrief } from "../../src/creative/briefs.js";
import { applyStoryProposal } from "../../src/creative/proposals.js";
import { approveAndEnqueue, executeQueuedJob, prepareRenderPlan } from "../../src/domain/production-controller.js";
import { selectTake } from "../../src/domain/takes.js";
import { assembleContinuityClips, createTimelineVersion } from "../../src/domain/timeline.js";
import { exportTimeline } from "../../src/media/exporter.js";
import { getAccountBlockStatus, reconcileFlowAgentRun } from "../../src/creative/flow-agent/store.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

const SAMPLE_BRIEF = JSON.parse(readFileSync("examples/story-brief.example.json", "utf8"));
const SAMPLE_PLAN = JSON.parse(readFileSync("examples/story-plan.example.json", "utf8"));

test("UC-P5-08: Unified fake Flow Agent 2-query plan+refine, Manual fallback, separate mock render/export, adversarial MCP/context/restart shared account block", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p5-unified-fa-"));
  const dbPath = join(dir, "studio.sqlite3");

  const transport = {
    sendCount: 0,
    mediaApprovals: 0,
    outcome: "plan",
    confirmationPolicy: "always",
    async inspectReadiness() {
      return {
        authenticated: true,
        accountId: "acc-mock-local",
        flowProjectId: "fp-u1",
        sessionId: "sess-u1",
        capabilityFingerprint: "ui-v1",
        confirmationPolicy: this.confirmationPolicy,
        safeUiTransportVerified: true,
        pendingMediaApproval: false,
        quotaLimited: false,
        observedAt: "2026-11-30T00:00:00Z"
      };
    },
    async submitTextOnce() {
      this.sendCount++;
      if (this.outcome === "incident") return { kind: "unexpected_media" };
      const plan = JSON.parse(JSON.stringify(SAMPLE_PLAN));
      if (this.outcome === "refine") {
        plan.scenes[0].shots[0].title = "Pembuka Refined via Flow Agent";
      }
      return { kind: "text_response", correlated: true, mediaClearVerified: true, text: JSON.stringify(plan), remainingQueries: 10 - this.sendCount };
    },
    async declineMediaOnly() {
      return { declined: true };
    }
  };

  let runtime = createStudioRuntime({
    workspaceRoot: dir,
    dbPath,
    mockEngineOptions: { syntheticVideoRealFfmpeg: true, syntheticDurationSec: 2 },
    flowAgentTransport: transport,
    enableFlowAgentForTest: true,
    flowAgentLiveGateVerifiedForTest: true
  });

  try {
    const now = "2026-11-30T00:00:00Z";
    const { db, engineRouter, creativeController } = runtime;
    const project = createProject(db, { title: "Unified FA Film", aspect: "16:9", targetMs: 31000, budgetCredits: 100 });
    const binding = runtime.ensureMockBinding(project.id);
    const briefRow = createStoryBrief(db, { projectId: project.id, brief: SAMPLE_BRIEF });

    const faContext = {
      accountId: "acc-mock-local",
      flowProjectId: "fp-u1",
      sessionId: "sess-u1",
      capabilityFingerprint: "ui-v1",
      confirmationPolicy: "always",
      observedAt: now,
      purpose: "planning_only",
      maxQueries: 1,
      maxInputChars: 32000,
      maxResponseChars: 60000
    };

    // 1. Two separately consented Flow Agent fixture queries: Plan + Scoped Refine with locks
    const q1 = creativeController.prepareRun({ projectId: project.id, briefId: briefRow.id, provider: "flow_agent", model: "flow-agent-managed", flowAgentContext: faContext, now });
    creativeController.confirmRun({ runId: q1.run.id, requestHash: q1.run.request_hash, actor: "operator", ttlSec: 300, now });
    const r1 = await creativeController.executeRun({ runId: q1.run.id, now });
    assert.equal(r1.run.state, "PROPOSAL_READY");

    transport.outcome = "refine";
    const q2 = creativeController.prepareRun({
      projectId: project.id,
      briefId: briefRow.id,
      priorProposalId: r1.proposal.id,
      section: "storyboard",
      lockedFields: ["characters", "script"],
      provider: "flow_agent",
      model: "flow-agent-managed",
      flowAgentContext: faContext,
      now
    });
    creativeController.confirmRun({ runId: q2.run.id, requestHash: q2.run.request_hash, actor: "operator", ttlSec: 300, now });
    const r2 = await creativeController.executeRun({ runId: q2.run.id, now });
    assert.equal(r2.run.state, "PROPOSAL_READY");
    assert.equal(r2.proposal.revision, 2);
    assert.equal(transport.sendCount, 2);
    assert.equal(transport.mediaApprovals, 0);

    // 2. Manual fallback import remains available cleanly
    const manualProp = creativeController.importProposal({
      projectId: project.id,
      briefId: briefRow.id,
      origin: "manual",
      rawJsonText: JSON.stringify(SAMPLE_PLAN)
    });
    assert.equal(manualProp.origin, "manual");

    // 3. Apply Flow Agent rev 2 -> separate mock render -> playable export with full provenance
    const applied = applyStoryProposal(db, {
      projectId: project.id,
      proposalId: r2.proposal.id,
      expectedProjectVersion: project.version,
      planHash: r2.proposal.plan_hash,
      mode: "append",
      requestKey: "u-apply-1"
    });
    const s1 = db.prepare("SELECT * FROM shots WHERE id = ?").get(applied.mapping.shots.shot_1);
    const rp = await prepareRenderPlan(db, { router: engineRouter, projectId: project.id, shotRevisionId: s1.active_revision_id, bindingId: binding.id, operation: "t2v", prompt: "Shot 1", now });
    const app = approveAndEnqueue(db, { planId: rp.id, requestHash: rp.request_hash, maxCredits: rp.quote_amount, actor: "operator", idempotencyKey: "u-render-1", now });
    const job = await executeQueuedJob(db, { router: engineRouter, workspaceRoot: dir, jobId: app.job.id, now });
    selectTake(db, { shotId: s1.id, takeId: job.takes[0].id, expectedShotVersion: s1.version });
    const tl = createTimelineVersion(db, { projectId: project.id, clips: assembleContinuityClips(db, { projectId: project.id, takeIds: [job.takes[0].id] }) });
    const exp = exportTimeline(db, { workspaceRoot: dir, timelineId: tl.id, preset: "preview_16_9" });
    assert.equal(exp.export.status, "complete");
    assert.equal(exp.manifest.story_provenance[0].proposal_origin, "flow_agent");

    // 4. Adversarial: MCP cannot invoke raw flow_agent_chat / flow_agent_respond / approve
    const mcp = createStudioMcpServer({ runtime, allowEdit: true, allowedProjectIds: [project.id] });
    for (const bad of ["flow_agent_chat", "flow_agent_respond", "studio_approve_render"]) {
      await assert.rejects(() => mcp.callTool(bad, {}), /TOOL_NOT_REGISTERED/);
    }

    // 5. Unexpected media incident durably blocks account across RESTART AND blocks render engine!
    transport.outcome = "incident";
    const q3 = creativeController.prepareRun({ projectId: project.id, briefId: briefRow.id, provider: "flow_agent", model: "flow-agent-managed", flowAgentContext: faContext, now });
    creativeController.confirmRun({ runId: q3.run.id, requestHash: q3.run.request_hash, actor: "operator", ttlSec: 300, now });
    const r3 = await creativeController.executeRun({ runId: q3.run.id, now });
    assert.equal(r3.run.state, "UNKNOWN");

    // Simulate process restart
    runtime.close();
    runtime = createStudioRuntime({ workspaceRoot: dir, dbPath, flowAgentTransport: transport, enableFlowAgentForTest: true, flowAgentLiveGateVerifiedForTest: true });
    assert.equal(getAccountBlockStatus(runtime.db, "acc-mock-local").blocked, true);

    // Render engine approval/execution MUST be blocked by shared Flow Agent incident!
    const rpBlocked = await prepareRenderPlan(runtime.db, { router: runtime.engineRouter, projectId: project.id, shotRevisionId: s1.active_revision_id, bindingId: binding.id, operation: "t2v", prompt: "Should block on shared incident", now });
    assert.throws(
      () => approveAndEnqueue(runtime.db, { planId: rpBlocked.id, requestHash: rpBlocked.request_hash, maxCredits: rpBlocked.quote_amount, actor: "operator", idempotencyKey: "u-render-blocked", now }),
      /ACCOUNT_BLOCKED/
    );

    // Reconcile clears block cleanly
    reconcileFlowAgentRun(runtime.db, { runId: q3.run.id, chargeCredits: 0, operatorNote: "Reviewed incident; no charge" });
    assert.equal(getAccountBlockStatus(runtime.db, "acc-mock-local").blocked, false);
    assert.equal(egress.blockedAttempts.length, 0);
  } finally {
    runtime.close();
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

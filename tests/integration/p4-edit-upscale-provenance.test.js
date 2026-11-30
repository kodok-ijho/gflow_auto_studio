import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioRuntime } from "../../src/api/runtime.js";
import { createProject } from "../../src/domain/projects.js";
import { createStoryBrief } from "../../src/creative/briefs.js";
import { applyStoryProposal } from "../../src/creative/proposals.js";
import { approveAndEnqueue, executeQueuedJob, prepareRenderPlan } from "../../src/domain/production-controller.js";
import { selectTake } from "../../src/domain/takes.js";
import { assembleContinuityClips, createTimelineVersion } from "../../src/domain/timeline.js";
import { exportTimeline } from "../../src/media/exporter.js";
import { createMockEngineAdapter } from "../../src/engines/mock.js";
import { createEngineRouter } from "../../src/engines/router.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

const SAMPLE_BRIEF = JSON.parse(readFileSync("examples/story-brief.example.json", "utf8"));
const SAMPLE_PLAN = JSON.parse(readFileSync("examples/story-plan.example.json", "utf8"));

test("UC-P4-05, UC-P4-06, UC-P4-07: Guarded edit/upscale, AI proposal-to-export provenance, and fake Flow Agent provenance through playable MP4 export", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p4-provenance-"));

  const faTransport = {
    sendCount: 0,
    async inspectReadiness() {
      return {
        authenticated: true,
        accountId: "acc-mock-local",
        flowProjectId: "fp-p4",
        sessionId: "sess-p4",
        capabilityFingerprint: "ui-v1",
        confirmationPolicy: "always",
        safeUiTransportVerified: true,
        pendingMediaApproval: false,
        quotaLimited: false,
        observedAt: "2026-11-30T00:00:00Z"
      };
    },
    async submitTextOnce() {
      this.sendCount++;
      return { kind: "text_response", correlated: true, mediaClearVerified: true, text: JSON.stringify(SAMPLE_PLAN), remainingQueries: 8 };
    }
  };

  const runtime = createStudioRuntime({
    workspaceRoot: dir,
    mockEngineOptions: { syntheticVideoRealFfmpeg: true, syntheticDurationSec: 2 },
    flowAgentTransport: faTransport,
    enableFlowAgentForTest: true,
    flowAgentLiveGateVerifiedForTest: true
  });

  try {
    const { db, engineRouter, creativeController } = runtime;
    const now = "2026-11-30T00:00:00Z";
    const project = createProject(db, { title: "P4 Provenance Film", aspect: "16:9", targetMs: 31000, budgetCredits: 100 });
    const binding = runtime.ensureMockBinding(project.id);
    const briefRow = createStoryBrief(db, { projectId: project.id, brief: SAMPLE_BRIEF });

    // 1. UC-P4-07: Fake Flow Agent text-only plan -> consent -> validate -> apply (0 render jobs!)
    const faPrep = creativeController.prepareRun({
      projectId: project.id,
      briefId: briefRow.id,
      provider: "flow_agent",
      model: "flow-agent-managed",
      flowAgentContext: {
        accountId: "acc-mock-local",
        flowProjectId: "fp-p4",
        sessionId: "sess-p4",
        capabilityFingerprint: "ui-v1",
        confirmationPolicy: "always",
        observedAt: now,
        purpose: "planning_only",
        maxQueries: 1,
        maxInputChars: 32000,
        maxResponseChars: 60000
      },
      now
    });
    creativeController.confirmRun({ runId: faPrep.run.id, requestHash: faPrep.run.request_hash, actor: "operator", ttlSec: 300, now });
    const faDone = await creativeController.executeRun({ runId: faPrep.run.id, now });
    assert.equal(faDone.proposal.origin, "flow_agent");
    assert.equal(faTransport.sendCount, 1);
    assert.equal(db.prepare("SELECT count(*) AS c FROM jobs").get().c, 0);

    const applied = applyStoryProposal(db, {
      projectId: project.id,
      proposalId: faDone.proposal.id,
      expectedProjectVersion: project.version,
      planHash: faDone.proposal.plan_hash,
      mode: "append",
      requestKey: "apply-p4-fa"
    });
    assert.equal(db.prepare("SELECT count(*) AS c FROM jobs").get().c, 0); // Apply never auto-renders!

    // 2. UC-P4-06: Separately prepare + operator-approve character asset (T2I) and 2 video shots (T2V)
    const shot1Id = applied.mapping.shots.shot_1;
    const shot2Id = applied.mapping.shots.shot_2;
    const shot1 = db.prepare("SELECT * FROM shots WHERE id = ?").get(shot1Id);
    const shot2 = db.prepare("SELECT * FROM shots WHERE id = ?").get(shot2Id);

    const t2iPlan = await prepareRenderPlan(db, {
      router: engineRouter,
      projectId: project.id,
      shotRevisionId: shot1.active_revision_id,
      bindingId: binding.id,
      operation: "t2i",
      prompt: "Character sheet placeholder resolved",
      now
    });
    const t2iApp = approveAndEnqueue(db, {
      planId: t2iPlan.id,
      requestHash: t2iPlan.request_hash,
      maxCredits: t2iPlan.quote_amount,
      actor: "operator",
      idempotencyKey: "p4-t2i-1",
      now
    });
    const t2iDone = await executeQueuedJob(db, { router: engineRouter, workspaceRoot: dir, jobId: t2iApp.job.id, now });
    assert.equal(t2iDone.job.state, "COMPLETE");

    const takeIds = [];
    for (const [idx, shot] of [shot1, shot2].entries()) {
      const vPlan = await prepareRenderPlan(db, {
        router: engineRouter,
        projectId: project.id,
        shotRevisionId: shot.active_revision_id,
        bindingId: binding.id,
        operation: "t2v",
        prompt: `Mock clip ${idx + 1}`,
        now
      });
      const vApp = approveAndEnqueue(db, {
        planId: vPlan.id,
        requestHash: vPlan.request_hash,
        maxCredits: vPlan.quote_amount,
        actor: "operator",
        idempotencyKey: `p4-t2v-${idx}`,
        now
      });
      const vDone = await executeQueuedJob(db, { router: engineRouter, workspaceRoot: dir, jobId: vApp.job.id, now });
      assert.equal(vDone.job.state, "COMPLETE");
      selectTake(db, { shotId: shot.id, takeId: vDone.takes[0].id, expectedShotVersion: shot.version });
      takeIds.push(vDone.takes[0].id);
    }

    // 3. UC-P4-05: Guarded V2V edit / upscale: supported creates linked variant; unsupported cap blocked!
    const srcTakeRow = db.prepare("SELECT * FROM takes WHERE id = ?").get(takeIds[0]);
    const editPlan = await prepareRenderPlan(db, {
      router: engineRouter,
      projectId: project.id,
      shotRevisionId: shot1.active_revision_id,
      bindingId: binding.id,
      operation: "v2v_edit",
      prompt: "Warm golden hour grade",
      source: { assetId: srcTakeRow.asset_id, bindingId: binding.id },
      now
    });
    const editApp = approveAndEnqueue(db, {
      planId: editPlan.id,
      requestHash: editPlan.request_hash,
      maxCredits: editPlan.quote_amount,
      actor: "operator",
      idempotencyKey: "p4-edit-1",
      now
    });
    const editDone = await executeQueuedJob(db, { router: engineRouter, workspaceRoot: dir, jobId: editApp.job.id, now });
    assert.equal(editDone.job.state, "COMPLETE");
    assert.notEqual(editDone.assets[0].id, srcTakeRow.asset_id); // Original preserved!

    // Unsupported upscale mode blocked fail-closed!
    const noUpscaleRouter = createEngineRouter({
      adapters: [createMockEngineAdapter({ workspaceRoot: dir, unsupportedModes: ["upscale"] })]
    });
    await assert.rejects(
      () =>
        prepareRenderPlan(db, {
          router: noUpscaleRouter,
          projectId: project.id,
          shotRevisionId: shot1.active_revision_id,
          bindingId: binding.id,
          operation: "upscale",
          prompt: "4K upscale",
          source: { assetId: srcTakeRow.asset_id, bindingId: binding.id },
          now
        }),
      /CAPABILITY_UNKNOWN/
    );

    // 4. Assemble timeline & export playable MP4 with local_resize label & full Flow Agent + Story provenance
    const clips = assembleContinuityClips(db, { projectId: project.id, takeIds });
    const timeline = createTimelineVersion(db, { projectId: project.id, clips });
    const exported = exportTimeline(db, {
      workspaceRoot: dir,
      timelineId: timeline.id,
      preset: "preview_16_9",
      resizeMode: "local_resize"
    });
    assert.equal(exported.export.status, "complete");
    assert.equal(exported.manifest.output.resize_mode, "local_resize");
    assert.equal(exported.manifest.story_provenance.length, 1);
    assert.equal(exported.manifest.story_provenance[0].proposal_origin, "flow_agent");
    assert.equal(exported.manifest.story_provenance[0].proposal_id, faDone.proposal.id);
    assert.equal(exported.manifest.clips[0].story_provenance.origin, "flow_agent");
    assert.equal(exported.manifest.clips[0].story_provenance.proposalId, faDone.proposal.id);

    // Verify Flow Agent query record is distinct from render ledger charges
    const faRunRow = db.prepare("SELECT * FROM flow_agent_runs WHERE run_id = ?").get(faPrep.run.id);
    assert.equal(faRunRow.side_effect_state, "clear");
    assert.equal(db.prepare("SELECT count(*) AS c FROM ledger_events WHERE event_type = 'charge'").get().c, 4);
    assert.equal(egress.blockedAttempts.length, 0);
  } finally {
    runtime.close();
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

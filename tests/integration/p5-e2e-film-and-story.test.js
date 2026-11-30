import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioRuntime } from "../../src/api/runtime.js";
import { createStudioMcpServer } from "../../src/api/mcp-studio.js";
import { createProject } from "../../src/domain/projects.js";
import { createStoryBrief } from "../../src/creative/briefs.js";
import { applyStoryProposal } from "../../src/creative/proposals.js";
import { approveAndEnqueue, executeQueuedJob, prepareRenderPlan } from "../../src/domain/production-controller.js";
import { selectTake } from "../../src/domain/takes.js";
import { prepareFrameChainDraft } from "../../src/domain/continuity.js";
import { assembleContinuityClips, createTimelineVersion } from "../../src/domain/timeline.js";
import { exportTimeline } from "../../src/media/exporter.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

const SAMPLE_BRIEF = JSON.parse(readFileSync("examples/story-brief.example.json", "utf8"));
const SAMPLE_PLAN = JSON.parse(readFileSync("examples/story-plan.example.json", "utf8"));

test("UC-P5-02 & UC-P5-07: Full fresh-workspace mock brief-to-film E2E (Story Studio -> refine -> apply -> render/extend/chain -> timeline -> playable MP4 -> restart persistence)", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p5-e2e-film-"));
  const dbPath = join(dir, "studio.sqlite3");

  let runtime = createStudioRuntime({
    workspaceRoot: dir,
    dbPath,
    mockEngineOptions: { syntheticVideoRealFfmpeg: true, syntheticDurationSec: 2 }
  });

  try {
    const now = "2026-11-30T00:00:00Z";
    const { db, engineRouter, creativeController } = runtime;

    // 1. Fresh project + brief -> mock Story Studio plan -> scoped refine -> apply
    const project = createProject(db, { title: "E2E Film Lingkungan", aspect: "16:9", targetMs: 31000, budgetCredits: 100 });
    const binding = runtime.ensureMockBinding(project.id);
    const briefRow = createStoryBrief(db, { projectId: project.id, brief: SAMPLE_BRIEF });

    const prep1 = creativeController.prepareRun({ projectId: project.id, briefId: briefRow.id, provider: "mock", model: "mock-story-v1", now });
    const run1 = await creativeController.executeRun({ runId: prep1.run.id, now });
    assert.equal(run1.proposal.status, "valid");

    const prepRefine = creativeController.prepareRun({
      projectId: project.id,
      briefId: briefRow.id,
      priorProposalId: run1.proposal.id,
      section: "storyboard",
      lockedFields: ["characters", "script"],
      instructions: "perkuat shot pembuka",
      provider: "mock",
      model: "mock-story-v1",
      now
    });
    const run2 = await creativeController.executeRun({ runId: prepRefine.run.id, now });
    assert.equal(run2.proposal.revision, 2);

    // MCP handoff imports validated draft but cannot auto-apply or approve spend
    const mcp = createStudioMcpServer({ runtime, allowEdit: true, allowedProjectIds: [project.id] });
    const mcpDraft = await mcp.callTool("studio_submit_story_proposal", {
      project_id: project.id,
      brief_id: briefRow.id,
      plan: SAMPLE_PLAN
    });
    assert.equal(mcpDraft.applied_to_board, false);

    // Operator applies refined proposal revision 2 (0 render jobs created!)
    const applied = applyStoryProposal(db, {
      projectId: project.id,
      proposalId: run2.proposal.id,
      expectedProjectVersion: project.version,
      planHash: run2.proposal.plan_hash,
      mode: "append",
      requestKey: "e2e-apply-1"
    });
    assert.equal(db.prepare("SELECT count(*) AS c FROM jobs").get().c, 0);

    // 2. Separately prepare + operator-approve Shot 1 (T2V), Shot 2 (Native Extend 1-hop), and Shot 3 (Frame Chain -> I2V)
    const s1 = db.prepare("SELECT * FROM shots WHERE id = ?").get(applied.mapping.shots.shot_1);
    const s2 = db.prepare("SELECT * FROM shots WHERE id = ?").get(applied.mapping.shots.shot_2);
    const s3 = db.prepare("SELECT * FROM shots WHERE id = ?").get(applied.mapping.shots.shot_3);

    // Shot 1: T2V
    const p1 = await prepareRenderPlan(db, { router: engineRouter, projectId: project.id, shotRevisionId: s1.active_revision_id, bindingId: binding.id, operation: "t2v", prompt: "Wide porch opening", now });
    const a1 = approveAndEnqueue(db, { planId: p1.id, requestHash: p1.request_hash, maxCredits: p1.quote_amount, actor: "operator", idempotencyKey: "e2e-s1", now });
    const j1 = await executeQueuedJob(db, { router: engineRouter, workspaceRoot: dir, jobId: a1.job.id, now });
    selectTake(db, { shotId: s1.id, takeId: j1.takes[0].id, expectedShotVersion: s1.version });

    // Shot 2: Native Extend 1-hop from Shot 1 selected take
    const p2 = await prepareRenderPlan(db, {
      router: engineRouter,
      projectId: project.id,
      shotRevisionId: s2.active_revision_id,
      bindingId: binding.id,
      operation: "native_extend",
      prompt: "Continue bending to pick up litter",
      source: { assetId: j1.assets[0].id, bindingId: binding.id, providerMediaId: "mock-media-1" },
      now
    });
    const a2 = approveAndEnqueue(db, { planId: p2.id, requestHash: p2.request_hash, maxCredits: p2.quote_amount, actor: "operator", idempotencyKey: "e2e-s2", now });
    const j2 = await executeQueuedJob(db, { router: engineRouter, workspaceRoot: dir, jobId: a2.job.id, now });
    selectTake(db, { shotId: s2.id, takeId: j2.takes[0].id, expectedShotVersion: s2.version });

    // Shot 3: Explicit Frame Chaining (extract real last frame PNG -> separate approved I2V)
    const chain = prepareFrameChainDraft(db, { projectId: project.id, sourceTakeId: j2.takes[0].id, workspaceRoot: dir });
    const p3 = await prepareRenderPlan(db, {
      router: engineRouter,
      projectId: project.id,
      shotRevisionId: s3.active_revision_id,
      bindingId: binding.id,
      operation: "i2v",
      prompt: "Walk to green bin",
      inputs: [{ role: "first_frame", assetId: chain.derivedAsset.id }],
      now
    });
    const a3 = approveAndEnqueue(db, { planId: p3.id, requestHash: p3.request_hash, maxCredits: p3.quote_amount, actor: "operator", idempotencyKey: "e2e-s3", now });
    const j3 = await executeQueuedJob(db, { router: engineRouter, workspaceRoot: dir, jobId: a3.job.id, now });
    selectTake(db, { shotId: s3.id, takeId: j3.takes[0].id, expectedShotVersion: s3.version });

    // 3. Assemble timeline & export playable MP4 + captions + full manifest
    const clips = assembleContinuityClips(db, { projectId: project.id, takeIds: [j1.takes[0].id, j2.takes[0].id, j3.takes[0].id] });
    const timeline = createTimelineVersion(db, { projectId: project.id, clips });
    const exported = exportTimeline(db, {
      workspaceRoot: dir,
      timelineId: timeline.id,
      preset: "preview_16_9",
      captions: [{ startMs: 0, endMs: 4000, text: "Mari buang sampah pada tempatnya." }]
    });
    assert.equal(exported.export.status, "complete");
    assert.equal(existsSync(join(dir, exported.asset.relative_path)), true);
    assert.equal(exported.probe.codec, "h264");
    assert.equal(exported.probe.hasAudio, true);
    assert.equal(exported.manifest.story_provenance[0].proposal_id, run2.proposal.id);

    // 4. Close & reopen runtime (full restart persistence check!)
    runtime.close();
    runtime = createStudioRuntime({ workspaceRoot: dir, dbPath });
    assert.equal(runtime.db.prepare("SELECT count(*) AS c FROM projects WHERE id = ?").get(project.id).c, 1);
    assert.equal(runtime.db.prepare("SELECT status FROM exports WHERE id = ?").get(exported.export.id).status, "complete");
    assert.equal(runtime.db.prepare("SELECT count(*) AS c FROM ledger_events WHERE event_type = 'charge'").get().c, 3);
    assert.equal(egress.blockedAttempts.length, 0);
  } finally {
    runtime.close();
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

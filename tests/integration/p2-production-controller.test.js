import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../../src/infrastructure/db.js";
import { createProject } from "../../src/domain/projects.js";
import { createScene, createShot } from "../../src/domain/boards.js";
import { createEngineRouter } from "../../src/engines/router.js";
import { createMockEngineAdapter } from "../../src/engines/mock.js";
import {
  approveAndEnqueue,
  cancelJob,
  executeQueuedJob,
  getAccountBudgetProjection,
  prepareRenderPlan,
  reconcileJob,
  recoverAfterRestart,
  recoverDownload
} from "../../src/domain/production-controller.js";
import { acquireAccountLease, releaseAccountLease } from "../../src/infrastructure/lease.js";

function setupP2Fixture(wsRoot, { budgetCredits = 20, balanceCredits = 100, mockOptions = {} } = {}) {
  const dbPath = join(wsRoot, "studio.sqlite3");
  runMigrations(dbPath, { targetVersion: 3 });
  const db = openStudioDb(dbPath);
  const now = "2026-11-30T00:00:00Z";
  const project = createProject(db, { title: "P2 Film", aspect: "16:9", targetMs: 31000, budgetCredits });
  const scene = createScene(db, { projectId: project.id, title: "Scene 1" });
  const shot = createShot(db, { projectId: project.id, sceneId: scene.id, title: "Shot 1", operation: "t2v", prompt: "Boy on porch" });
  db.prepare("INSERT INTO accounts(id,alias,state,balance_credits,created_at) VALUES('acc-1','Demo','mock',?,?)").run(balanceCredits, now);
  db.prepare("INSERT INTO provider_projects(id,project_id,account_id,engine,profile_key,external_project_id,verified_at) VALUES('bind-1',?,'acc-1','mock','mock-prof','ext-proj-1',?)").run(project.id, now);
  const mock = createMockEngineAdapter(mockOptions);
  const router = createEngineRouter({ adapters: [mock] });
  return { db, dbPath, project, scene, shot, mock, router, now };
}

test("UC-P2-02 & UC-P2-08: valid prepare -> operator approve -> idempotent replay -> single execution -> residual credit release & budget cap", async () => {
  const ws = mkdtempSync(join(tmpdir(), "p2-ctrl-ok-"));
  try {
    const { db, project, shot, mock, router, now } = setupP2Fixture(ws, {
      budgetCredits: 10,
      mockOptions: { quoteAmount: 5, actualCharge: 3 }
    });

    const plan = await prepareRenderPlan(db, {
      router,
      projectId: project.id,
      shotRevisionId: shot.active_revision_id,
      bindingId: "bind-1",
      operation: "t2v",
      prompt: "Boy on porch",
      model: "mock-veo",
      aspect: "16:9",
      count: 1,
      now
    });
    assert.equal(plan.quote_amount, 5);

    const enq1 = approveAndEnqueue(db, {
      planId: plan.id,
      requestHash: plan.request_hash,
      maxCredits: 5,
      actor: "operator",
      idempotencyKey: "idem-job-1",
      now
    });
    // Repeat HTTP request with same idempotency key returns same job without duplicate reserve
    const enq2 = approveAndEnqueue(db, {
      planId: plan.id,
      requestHash: plan.request_hash,
      maxCredits: 5,
      actor: "operator",
      idempotencyKey: "idem-job-1",
      now
    });
    assert.equal(enq2.replayed, true);
    assert.equal(enq2.job.id, enq1.job.id);

    const res = await executeQueuedJob(db, { router, workspaceRoot: ws, jobId: enq1.job.id, ownerId: "worker-1", now });
    assert.equal(res.job.state, "COMPLETE");
    assert.equal(mock.invocationCount, 1);

    // Selected take MUST remain unchanged until operator explicitly selects
    const shotRow = db.prepare("SELECT selected_take_id FROM shots WHERE id = ?").get(shot.id);
    assert.equal(shotRow.selected_take_id, null);

    // Budget projection: reserved 5 -> charged 3 -> released 2 -> remaining project budget = 10 - 3 = 7
    const projBudget = getAccountBudgetProjection(db, { projectId: project.id, accountId: "acc-1" });
    assert.equal(projBudget.confirmedCharges, 3);
    assert.equal(projBudget.activeReserves, 0);
    assert.equal(projBudget.unknownHolds, 0);
    assert.equal(projBudget.remainingProjectBudget, 7);

    // Exceeding project budget cap (requesting 8 > remaining 7) MUST be rejected pre-send
    mock.quoteAmount = 8;
    const planOver = await prepareRenderPlan(db, {
      router,
      projectId: project.id,
      shotRevisionId: shot.active_revision_id,
      bindingId: "bind-1",
      operation: "t2v",
      prompt: "Over budget",
      model: "mock-veo",
      aspect: "16:9",
      count: 1,
      now
    });
    assert.throws(
      () => approveAndEnqueue(db, { planId: planOver.id, requestHash: planOver.request_hash, maxCredits: 8, actor: "operator", idempotencyKey: "idem-over", now }),
      /CREDIT_LIMIT|budget/i
    );
    assert.equal(mock.invocationCount, 1);
    db.close();
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("UC-P2-03: blocks wrong actor (agent), expired quote, hash mismatch, unknown quote, and changed quote with 0 sends", async () => {
  const ws = mkdtempSync(join(tmpdir(), "p2-ctrl-neg-"));
  try {
    const { db, project, shot, mock, router, now } = setupP2Fixture(ws, { mockOptions: { quoteAmount: 5 } });

    const plan = await prepareRenderPlan(db, {
      router,
      projectId: project.id,
      shotRevisionId: shot.active_revision_id,
      bindingId: "bind-1",
      operation: "t2v",
      prompt: "Shot test",
      model: "mock-veo",
      aspect: "16:9",
      count: 1,
      now
    });

    // Wrong actor ('agent') rejected
    assert.throws(
      () => approveAndEnqueue(db, { planId: plan.id, requestHash: plan.request_hash, maxCredits: 5, actor: "agent", idempotencyKey: "k1", now }),
      /FORBIDDEN|operator/i
    );
    // Mismatched hash rejected
    assert.throws(
      () => approveAndEnqueue(db, { planId: plan.id, requestHash: "wrong-hash", maxCredits: 5, actor: "operator", idempotencyKey: "k2", now }),
      /hash/i
    );
    // Expired plan rejected
    assert.throws(
      () => approveAndEnqueue(db, { planId: plan.id, requestHash: plan.request_hash, maxCredits: 5, actor: "operator", idempotencyKey: "k3", now: "2026-11-30T01:00:00Z" }),
      /expired/i
    );

    // Unknown quote cannot be approved
    mock.quoteStatus = "unknown";
    const unknownPlan = await prepareRenderPlan(db, {
      router,
      projectId: project.id,
      shotRevisionId: shot.active_revision_id,
      bindingId: "bind-1",
      operation: "t2v",
      prompt: "Unknown price",
      model: "mock-veo",
      aspect: "16:9",
      count: 1,
      now
    });
    assert.throws(
      () => approveAndEnqueue(db, { planId: unknownPlan.id, requestHash: unknownPlan.request_hash, maxCredits: 5, actor: "operator", idempotencyKey: "k4", now }),
      /QUOTE_UNKNOWN/i
    );

    // Quote changes between approve and send -> blocked pre-send with 0 invocations
    mock.quoteStatus = "verified";
    mock.quoteAmount = 5;
    const enq = approveAndEnqueue(db, { planId: plan.id, requestHash: plan.request_hash, maxCredits: 5, actor: "operator", idempotencyKey: "k5", now });
    mock.quoteAmount = 4; // even lower triggers reprepare for clarity
    const runRes = await executeQueuedJob(db, { router, workspaceRoot: ws, jobId: enq.job.id, ownerId: "w1", now });
    assert.equal(runRes.job.state, "FAILED_SAFE");
    assert.equal(runRes.job.reason_code, "QUOTE_CHANGED");
    assert.equal(mock.invocationCount, 0);
    db.close();
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("UC-P2-04 & UC-P2-05 & UC-P2-06: shared account lease contention, crash during SUBMITTING -> UNKNOWN hold, cancel vs abandon, download recovery", async () => {
  const ws = mkdtempSync(join(tmpdir(), "p2-ctrl-resil-"));
  try {
    const { db, project, shot, mock, router, now } = setupP2Fixture(ws, { mockOptions: { quoteAmount: 5 } });

    // 1. Lease contention: while worker-A holds lease, worker-B is blocked
    const leaseA = acquireAccountLease(db, { accountId: "acc-1", ownerId: "worker-A", now });
    assert.throws(
      () => acquireAccountLease(db, { accountId: "acc-1", ownerId: "worker-B", now }),
      /LEASE_BUSY/i
    );
    assert.throws(
      () => acquireAccountLease(db, { accountId: "acc-1", ownerId: "worker-A", now }),
      /LEASE_BUSY/i
    );
    releaseAccountLease(db, { accountId: "acc-1", ownerId: "worker-A", epoch: leaseA.epoch });

    // 2. Cancel QUEUED -> CANCELED_SAFE & releases reserve
    const pCancel = await prepareRenderPlan(db, { router, projectId: project.id, shotRevisionId: shot.active_revision_id, bindingId: "bind-1", operation: "t2v", prompt: "Cancel me", model: "mock-veo", aspect: "16:9", count: 1, now });
    const qCancel = approveAndEnqueue(db, { planId: pCancel.id, requestHash: pCancel.request_hash, maxCredits: 5, actor: "operator", idempotencyKey: "c1", now });
    const canceled = cancelJob(db, { jobId: qCancel.job.id });
    assert.equal(canceled.state, "CANCELED_SAFE");
    assert.equal(getAccountBudgetProjection(db, { projectId: project.id, accountId: "acc-1" }).activeReserves, 0);

    // 3. Download failed -> read-only recoverDownload succeeds with ZERO new render invocation
    mock.outcome = "download_failed";
    const pDl = await prepareRenderPlan(db, { router, projectId: project.id, shotRevisionId: shot.active_revision_id, bindingId: "bind-1", operation: "t2v", prompt: "DL recover", model: "mock-veo", aspect: "16:9", count: 1, now });
    const qDl = approveAndEnqueue(db, { planId: pDl.id, requestHash: pDl.request_hash, maxCredits: 5, actor: "operator", idempotencyKey: "d1", now });
    const dlFail = await executeQueuedJob(db, { router, workspaceRoot: ws, jobId: qDl.job.id, ownerId: "w1", now });
    assert.equal(dlFail.job.state, "DOWNLOAD_FAILED");
    assert.equal(mock.invocationCount, 1);

    const recovered = await recoverDownload(db, { router, workspaceRoot: ws, jobId: qDl.job.id });
    assert.equal(recovered.job.state, "COMPLETE");
    assert.equal(mock.invocationCount, 1, "Download recovery must NEVER invoke render again");

    // 4. Crash after SUBMITTING marker -> recoverAfterRestart marks UNKNOWN, holds cap, blocks new sends until reconciled
    mock.outcome = "complete";
    const pCrash = await prepareRenderPlan(db, { router, projectId: project.id, shotRevisionId: shot.active_revision_id, bindingId: "bind-1", operation: "t2v", prompt: "Crash test", model: "mock-veo", aspect: "16:9", count: 1, now });
    const qCrash = approveAndEnqueue(db, { planId: pCrash.id, requestHash: pCrash.request_hash, maxCredits: 5, actor: "operator", idempotencyKey: "cr1", now });
    await assert.rejects(
      () => executeQueuedJob(db, { router, workspaceRoot: ws, jobId: qCrash.job.id, ownerId: "w-crash", now, simulateCrashAfterMarker: true }),
      /SIMULATED_CRASH/
    );

    const rec = recoverAfterRestart(db, { now });
    assert.equal(rec.unknownJobs.includes(qCrash.job.id), true);
    assert.equal(db.prepare("SELECT state FROM jobs WHERE id = ?").get(qCrash.job.id).state, "UNKNOWN");

    // New lease on acc-1 MUST be blocked while UNKNOWN job exists
    assert.throws(
      () => acquireAccountLease(db, { accountId: "acc-1", ownerId: "w-new", now: "2026-11-30T02:00:00Z" }),
      /ACCOUNT_BLOCKED/i
    );

    // Reconcile UNKNOWN with operator evidence -> resolves to FAILED_FINAL & releases account block
    const reconciled = await reconcileJob(db, {
      router,
      jobId: qCrash.job.id,
      resolution: "failed_final",
      chargeAmount: 5,
      operatorNote: "Verified provider billed failed run"
    });
    assert.equal(reconciled.state, "FAILED_FINAL");
    assert.doesNotThrow(() => {
      const l = acquireAccountLease(db, { accountId: "acc-1", ownerId: "w-after", now: "2026-11-30T02:00:00Z" });
      releaseAccountLease(db, { accountId: "acc-1", ownerId: "w-after", epoch: l.epoch });
    });

    db.close();
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

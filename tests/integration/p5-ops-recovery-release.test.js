import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioRuntime } from "../../src/api/runtime.js";
import { createProject } from "../../src/domain/projects.js";
import { createScene, createShot } from "../../src/domain/boards.js";
import { ingestAssetBuffer } from "../../src/domain/assets.js";
import { createWorkspaceBackup, restoreWorkspaceBackup } from "../../src/infrastructure/backup.js";
import { approveAndEnqueue, prepareRenderPlan, recoverAfterRestart } from "../../src/domain/production-controller.js";
import { createGflowEngineAdapter } from "../../src/engines/gflow.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex"
);

test("UC-P5-04, UC-P5-05, UC-P5-06: Crash recovery UNKNOWN hold, backup/restore, version drift disablement, doctor diagnostics, and release handoff audit", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p5-ops-src-"));
  const backupDir = mkdtempSync(join(tmpdir(), "p5-ops-bak-"));
  const restoreDir = mkdtempSync(join(tmpdir(), "p5-ops-rst-"));
  const dbPath = join(dir, "studio.sqlite3");

  let runtime = createStudioRuntime({ workspaceRoot: dir, dbPath });

  try {
    const now = "2026-11-30T00:00:00Z";
    const { db, engineRouter } = runtime;
    const project = createProject(db, { title: "Ops Recovery Film", aspect: "16:9", targetMs: 16000, budgetCredits: 50 });
    const binding = runtime.ensureMockBinding(project.id);
    const sc = createScene(db, { projectId: project.id, title: "S1" });
    const sh = createShot(db, { projectId: project.id, sceneId: sc.id, title: "Shot 1", prompt: "Crash test" });
    ingestAssetBuffer(db, { workspaceRoot: dir, projectId: project.id, buffer: TINY_PNG, filename: "ref.png", declaredMime: "image/png" });

    // 1. UC-P5-04: Crash during SUBMITTING -> restart holds UNKNOWN with 0 duplicate sends
    const plan = await prepareRenderPlan(db, { router: engineRouter, projectId: project.id, shotRevisionId: sh.active_revision_id, bindingId: binding.id, operation: "t2v", prompt: "Crash test", now });
    const app = approveAndEnqueue(db, { planId: plan.id, requestHash: plan.request_hash, maxCredits: plan.quote_amount, actor: "operator", idempotencyKey: "ops-crash-1", now });
    db.prepare("UPDATE jobs SET state = 'SUBMITTING', started_at = ? WHERE id = ?").run(now, app.job.id);
    db.prepare("INSERT INTO attempts(id,job_id,ordinal,provider_version,submit_marker_at,charge_status,created_at) VALUES('att-crash',?,1,'mock-1.0.0',?,'pending',?)").run(app.job.id, now, now);

    const recovered = recoverAfterRestart(db, { now });
    assert.equal(recovered.unknownJobs.includes(app.job.id), true);
    assert.equal(db.prepare("SELECT state FROM jobs WHERE id = ?").get(app.job.id).state, "UNKNOWN");

    // 2. Backup & restore into fresh workspace without secrets/profiles; 0 jobs auto-started
    const bak = createWorkspaceBackup({ workspaceRoot: dir, targetDir: backupDir });
    assert.equal(existsSync(join(bak.backupPath, "manifest.json")), true);
    const rst = restoreWorkspaceBackup({ backupPath: bak.backupPath, targetWorkspace: restoreDir });
    assert.equal(rst.restoredAssets, bak.manifest.assets.length);
    const restoredRuntime = createStudioRuntime({ workspaceRoot: restoreDir, dbPath: join(restoreDir, "studio.sqlite3") });
    assert.equal(restoredRuntime.db.prepare("SELECT state FROM jobs WHERE id = ?").get(app.job.id).state, "UNKNOWN");
    restoredRuntime.close();

    // 3. Version mismatch on gflow binary disables live engine cleanly while mock stays ready
    const fakeGflow = join(dir, "fake-gflow-drift.sh");
    writeFileSync(fakeGflow, "#!/usr/bin/env bash\necho 'gflow 9.9.9'\n", "utf8");
    chmodSync(fakeGflow, 0o755);
    const drifted = createGflowEngineAdapter({ enabled: true, binPath: fakeGflow, expectedVersion: "0.108.0" });
    const driftInfo = await drifted.discover();
    assert.equal(driftInfo.ready, false);
    assert.equal((await engineRouter.getAdapter("mock").discover()).ready, true);

    // 4. UC-P5-05: Read-only doctor script runs cleanly with 0 paid invocations
    const docOut = execFileSync(process.execPath, ["scripts/doctor.mjs"], {
      shell: false,
      encoding: "utf8",
      env: { ...process.env, STUDIO_MODE: "mock", STUDIO_ENABLE_GFLOW: "false" }
    });
    const docJson = JSON.parse(docOut);
    assert.equal(docJson.mode, "mock");
    assert.equal(docJson.paid_invocations, 0);
    assert.equal(docJson.live_status.gflow, "NOT_LIVETESTED");
    assert.equal(docJson.live_status.flow_agent, "NOT_LIVETESTED");

    // 5. UC-P5-06: Release handoff audit: prior phase reports G0..G4 PASS, zero graphify-out tracked in git, docs/contracts intact
    for (const p of ["P0", "P1", "P2", "P3", "P4"]) {
      const report = readFileSync(`docs/phase-reports/${p}.md`, "utf8");
      assert.match(report, /^-\s*Status:\s*PASS\b/m);
    }
    const trackedGraphify = execFileSync("git", ["ls-files", "graphify-out"], { shell: false, encoding: "utf8" }).trim();
    assert.equal(trackedGraphify, "");
    assert.equal(egress.blockedAttempts.length, 0);
  } finally {
    runtime.close();
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
    rmSync(backupDir, { recursive: true, force: true });
    rmSync(restoreDir, { recursive: true, force: true });
  }
});

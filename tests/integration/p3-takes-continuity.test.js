import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../../src/infrastructure/db.js";
import { createProject } from "../../src/domain/projects.js";
import { createScene, createShot, patchShot } from "../../src/domain/boards.js";
import { ingestAssetBuffer } from "../../src/domain/assets.js";
import { listTakesForShot, reviewTake, selectTake } from "../../src/domain/takes.js";
import { extractLastFrame, prepareFrameChainDraft, validateNativeExtendSource } from "../../src/domain/continuity.js";
import { createMockEngineAdapter } from "../../src/engines/mock.js";
import { createEngineRouter } from "../../src/engines/router.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

function makeSyntheticVideo(outPath, durationSec = 2) {
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f", "lavfi",
      "-i", `testsrc=duration=${durationSec}:size=320x180:rate=24`,
      "-f", "lavfi",
      "-i", `sine=frequency=440:duration=${durationSec}`,
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      "-shortest",
      outPath
    ],
    { shell: false, stdio: "ignore" }
  );
}

test("UC-P3-04 & UC-P3-05 & UC-P3-06: Take selection/stale indicator, Native Extend 1-hop binding guard, and real FFmpeg Frame Chaining", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p3-takes-cont-"));
  const dbPath = join(dir, "studio.sqlite3");

  try {
    runMigrations(dbPath, { targetVersion: 3 });
    const db = openStudioDb(dbPath);
    const now = "2026-11-30T00:00:00Z";
    const p1 = createProject(db, { title: "Film A", aspect: "16:9", targetMs: 31000 });
    const p2 = createProject(db, { title: "Film B", aspect: "16:9", targetMs: 16000 });
    const sc1 = createScene(db, { projectId: p1.id, title: "Teras" });
    const shot1 = createShot(db, { projectId: p1.id, sceneId: sc1.id, title: "Shot 1", operation: "t2v", prompt: "Opening shot" });

    db.prepare("INSERT INTO accounts(id,alias,state,balance_credits,created_at) VALUES('acc-1','Mock Demo','mock',100,?)").run(now);
    db.prepare(
      "INSERT INTO provider_projects(id,project_id,account_id,engine,profile_key,external_project_id,verified_at) VALUES('bind-1',?,'acc-1','mock','mock-p1','mock-fp-1',?)"
    ).run(p1.id, now);
    db.prepare(
      "INSERT INTO provider_projects(id,project_id,account_id,engine,profile_key,external_project_id,verified_at) VALUES('bind-2',?,'acc-1','mock','mock-p2','mock-fp-2',?)"
    ).run(p2.id, now);

    // Create a real synthetic MP4 asset
    const rawMp4 = join(dir, "clip1.mp4");
    makeSyntheticVideo(rawMp4, 2);
    const asset1 = ingestAssetBuffer(db, {
      workspaceRoot: dir,
      projectId: p1.id,
      buffer: readFileSync(rawMp4),
      filename: "clip1.mp4",
      declaredMime: "video/mp4",
      origin: "mock",
      metadata: { bindingId: "bind-1", providerMediaId: "mock-media-1" }
    });
    assert.equal(asset1.asset.kind, "video");
    assert.ok(asset1.asset.duration_ms >= 1500);

    // Insert 2 takes for shot1
    db.prepare(
      "INSERT INTO takes(id,shot_id,shot_revision_id,asset_id,job_id,take_no,output_kind,review_state,note,created_at) VALUES('take-1',?,?,?,NULL,1,'standalone','unreviewed','',?)"
    ).run(shot1.id, shot1.active_revision_id, asset1.asset.id, now);
    db.prepare(
      "INSERT INTO takes(id,shot_id,shot_revision_id,asset_id,job_id,take_no,output_kind,review_state,note,created_at) VALUES('take-2',?,?,?,NULL,2,'continuation_only','unreviewed','',?)"
    ).run(shot1.id, shot1.active_revision_id, asset1.asset.id, now);

    // Select take-1 non-destructively (take-2 stays intact), review take-2 as rejected
    const sel = selectTake(db, { shotId: shot1.id, takeId: "take-1", expectedShotVersion: shot1.version });
    assert.equal(sel.selected_take_id, "take-1");
    const rev2 = reviewTake(db, { takeId: "take-2", reviewState: "rejected", note: "Camera drift" });
    assert.equal(rev2.review_state, "rejected");

    // Edit shot prompt -> new revision -> old takes show is_stale_revision = true, but take-1 remains preserved!
    patchShot(db, { projectId: p1.id, shotId: shot1.id, expectedVersion: sel.version, prompt: "Updated prompt v2" });
    const takesAfterEdit = listTakesForShot(db, shot1.id);
    assert.equal(takesAfterEdit.length, 2);
    assert.equal(takesAfterEdit.every((t) => t.is_stale_revision === true), true);

    // Native Extend compatibility validation
    const router = createEngineRouter({ adapters: [createMockEngineAdapter({ workspaceRoot: dir })] });
    const okExtend = await validateNativeExtendSource(db, {
      projectId: p1.id,
      sourceTakeId: "take-1",
      bindingId: "bind-1",
      engineRouter: router
    });
    assert.equal(okExtend.compatible, true);
    assert.equal(okExtend.providerMediaId, "mock-media-1");

    // Wrong project/binding rejected fail-closed!
    const badExtend = await validateNativeExtendSource(db, {
      projectId: p1.id,
      sourceTakeId: "take-1",
      bindingId: "bind-2",
      engineRouter: router
    });
    assert.equal(badExtend.compatible, false);
    assert.match(badExtend.reasonCode, /BINDING_MISMATCH|PROJECT_MISMATCH/);

    // Real FFmpeg last-frame extraction & Frame Chaining draft
    const extracted = extractLastFrame({
      videoPath: asset1.asset.relative_path,
      outputPngPath: "extracted-last.png",
      workspaceRoot: dir
    });
    assert.equal(existsSync(extracted.path), true);
    assert.equal(extracted.width, 320);
    assert.equal(extracted.height, 180);

    const chain = prepareFrameChainDraft(db, {
      projectId: p1.id,
      sourceTakeId: "take-1",
      workspaceRoot: dir
    });
    assert.equal(chain.mode, "frame_chain");
    assert.equal(chain.nextOperation, "i2v");
    assert.equal(chain.derivedAsset.kind, "image");
    assert.equal(chain.derivedAsset.origin, "derived");
    assert.equal(chain.derivedAsset.source_asset_id, asset1.asset.id);
    assert.match(chain.audioCaveat, /Audio/i);
    assert.equal(egress.blockedAttempts.length, 0);
    db.close();
  } finally {
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

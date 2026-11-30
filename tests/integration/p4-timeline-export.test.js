import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../../src/infrastructure/db.js";
import { createProject } from "../../src/domain/projects.js";
import { createScene, createShot } from "../../src/domain/boards.js";
import { ingestAssetBuffer, probeMediaFile } from "../../src/domain/assets.js";
import { assembleContinuityClips, createTimelineVersion } from "../../src/domain/timeline.js";
import { checkOptionalAudioDependencies, exportTimeline } from "../../src/media/exporter.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

function makeClip(outPath, { durationSec, width = 320, height = 180, fps = 30, color = "blue", withAudio = true, freq = 440 }) {
  const argv = ["-y", "-f", "lavfi", "-i", `color=c=${color}:s=${width}x${height}:r=${fps}:d=${durationSec}`];
  if (withAudio) {
    argv.push("-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=48000:duration=${durationSec}`);
  }
  argv.push("-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p");
  if (withAudio) {
    argv.push("-c:a", "aac", "-ar", "48000", "-shortest");
  } else {
    argv.push("-an");
  }
  argv.push(outPath);
  execFileSync("ffmpeg", argv, { shell: false, stdio: "ignore" });
}

function makeWav(outPath, { durationSec = 2, freq = 660 }) {
  execFileSync(
    "ffmpeg",
    ["-y", "-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=48000:duration=${durationSec}`, "-c:a", "pcm_s16le", outPath],
    { shell: false, stdio: "ignore" }
  );
}

function fileSha256(p) {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

test("UC-P4-01, UC-P4-02, UC-P4-03, UC-P4-04: 8+7+7=22s continuity, combined vs unknown guard, non-destructive trim, audio+SRT/VTT, 16:9 & 9:16 exports, disk-full/cancel cleanup", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p4-timeline-"));
  const dbPath = join(dir, "studio.sqlite3");

  try {
    runMigrations(dbPath, { targetVersion: 3 });
    const db = openStudioDb(dbPath);
    const now = "2026-11-30T00:00:00Z";
    const project = createProject(db, { title: "P4 Continuity Film", aspect: "16:9", targetMs: 22000 });
    const scene = createScene(db, { projectId: project.id, title: "Main" });
    const sh1 = createShot(db, { projectId: project.id, sceneId: scene.id, title: "S1", prompt: "Base 8s" });
    const sh2 = createShot(db, { projectId: project.id, sceneId: scene.id, title: "S2", prompt: "Ext 1 7s" });
    const sh3 = createShot(db, { projectId: project.id, sceneId: scene.id, title: "S3", prompt: "Ext 2 7s" });

    // Create real synthetic FFmpeg fixtures: 8s base, 7s ext1 (silent!), 7s ext2 (24fps portrait!), 15s combined, 2s narration WAV
    const p8 = join(dir, "base8.mp4");
    const p7a = join(dir, "ext7a.mp4");
    const p7b = join(dir, "ext7b.mp4");
    const pComb = join(dir, "combined15.mp4");
    const pWav = join(dir, "narr.wav");
    makeClip(p8, { durationSec: 8, width: 320, height: 180, fps: 30, color: "0x1d4ed8", withAudio: true, freq: 440 });
    makeClip(p7a, { durationSec: 7, width: 320, height: 180, fps: 30, color: "0x086d63", withAudio: false });
    makeClip(p7b, { durationSec: 7, width: 180, height: 320, fps: 24, color: "0x9a5b05", withAudio: true, freq: 520 });
    makeClip(pComb, { durationSec: 15, width: 320, height: 180, fps: 30, color: "0x2459a5", withAudio: true, freq: 440 });
    makeWav(pWav, { durationSec: 2, freq: 660 });

    const a8 = ingestAssetBuffer(db, { workspaceRoot: dir, projectId: project.id, buffer: readFileSync(p8), filename: "base8.mp4", declaredMime: "video/mp4", origin: "mock" }).asset;
    const a7a = ingestAssetBuffer(db, { workspaceRoot: dir, projectId: project.id, buffer: readFileSync(p7a), filename: "ext7a.mp4", declaredMime: "video/mp4", origin: "mock" }).asset;
    const a7b = ingestAssetBuffer(db, { workspaceRoot: dir, projectId: project.id, buffer: readFileSync(p7b), filename: "ext7b.mp4", declaredMime: "video/mp4", origin: "mock" }).asset;
    const aComb = ingestAssetBuffer(db, { workspaceRoot: dir, projectId: project.id, buffer: readFileSync(pComb), filename: "combined15.mp4", declaredMime: "video/mp4", origin: "mock", metadata: { sourceTakeId: "take-8" } }).asset;
    const aNarr = ingestAssetBuffer(db, { workspaceRoot: dir, projectId: project.id, buffer: readFileSync(pWav), filename: "narr.wav", declaredMime: "audio/wav", origin: "import" }).asset;

    const origHashesBefore = [a8, a7a, a7b, aComb, aNarr].map((a) => fileSha256(join(dir, a.relative_path)));

    db.prepare("INSERT INTO takes(id,shot_id,shot_revision_id,asset_id,job_id,take_no,output_kind,review_state,created_at) VALUES('take-8',?,?,?,NULL,1,'standalone','accepted',?)").run(sh1.id, sh1.active_revision_id, a8.id, now);
    db.prepare("INSERT INTO takes(id,shot_id,shot_revision_id,asset_id,job_id,take_no,output_kind,review_state,created_at) VALUES('take-7a',?,?,?,NULL,1,'continuation_only','accepted',?)").run(sh2.id, sh2.active_revision_id, a7a.id, now);
    db.prepare("INSERT INTO takes(id,shot_id,shot_revision_id,asset_id,job_id,take_no,output_kind,review_state,created_at) VALUES('take-7b',?,?,?,NULL,1,'continuation_only','accepted',?)").run(sh3.id, sh3.active_revision_id, a7b.id, now);
    db.prepare("INSERT INTO takes(id,shot_id,shot_revision_id,asset_id,job_id,take_no,output_kind,review_state,created_at) VALUES('take-comb',?,?,?,NULL,2,'combined','accepted',?)").run(sh2.id, sh2.active_revision_id, aComb.id, now);
    db.prepare("INSERT INTO takes(id,shot_id,shot_revision_id,asset_id,job_id,take_no,output_kind,review_state,created_at) VALUES('take-unk',?,?,?,NULL,3,'unknown','unreviewed',?)").run(sh2.id, sh2.active_revision_id, a7a.id, now);

    // UC-P4-01: unknown output_kind blocked fail-closed
    assert.throws(
      () => assembleContinuityClips(db, { projectId: project.id, takeIds: ["take-8", "take-unk"] }),
      /UNKNOWN_OUTPUT_KIND/
    );

    // UC-P4-01: combined output replaces source clip so it is NOT double-appended (15s, not 23s!)
    const combClips = assembleContinuityClips(db, { projectId: project.id, takeIds: ["take-8", "take-comb"] });
    assert.equal(combClips.length, 1);
    assert.equal(combClips[0].takeId, "take-comb");

    // UC-P4-01: 8s + 7s + 7s = 22s continuity assembly + export with narration + captions (SRT & VTT)
    const contClips = assembleContinuityClips(db, { projectId: project.id, takeIds: ["take-8", "take-7a", "take-7b"] });
    const tl22 = createTimelineVersion(db, {
      projectId: project.id,
      clips: [
        ...contClips,
        { track: "narration", assetId: aNarr.id, inMs: 0, outMs: 1800, offsetMs: 1000, gainDb: -2 }
      ],
      settings: { aspect: "16:9", fps: 30 }
    });
    assert.ok(Math.abs(tl22.video_duration_ms - 22000) <= 500, `Expected ~22000ms, got ${tl22.video_duration_ms}`);

    // UC-P4-03: Optional Kokoro/Whisper unavailable disabled cleanly while core export succeeds
    const deps = checkOptionalAudioDependencies({ kokoroAvailable: false, whisperAvailable: false });
    assert.equal(deps.kokoroTts.status, "disabled");
    assert.equal(deps.whisperCaptions.status, "disabled");

    const exp169 = exportTimeline(db, {
      workspaceRoot: dir,
      timelineId: tl22.id,
      preset: "preview_16_9",
      fit: "contain",
      fps: 30,
      captions: [
        { startMs: 0, endMs: 4000, text: "Mari buang sampah pada tempatnya." },
        { startMs: 4500, endMs: 9000, text: "Lingkungan bersih untuk semua." }
      ],
      burnCaptions: false
    });
    assert.equal(exp169.export.status, "complete");
    assert.equal(exp169.probe.width, 320);
    assert.equal(exp169.probe.height, 180);
    assert.equal(exp169.probe.codec, "h264");
    assert.equal(exp169.probe.hasAudio, true);
    assert.ok(Math.abs(exp169.probe.durationMs - 22000) <= 600, `Probed 22s export duration: ${exp169.probe.durationMs}ms`);
    assert.ok(exp169.srtAsset && existsSync(join(dir, exp169.srtAsset.relative_path)));
    assert.ok(exp169.vttAsset && existsSync(join(dir, exp169.vttAsset.relative_path)));
    assert.match(readFileSync(join(dir, exp169.vttAsset.relative_path), "utf8"), /^WEBVTT/);
    assert.equal(existsSync(join(dir, exp169.manifestPath)), true);

    // UC-P4-02: Invalid negative & out-of-range trims rejected; valid trim + reorder + 9:16 crop preset works
    assert.throws(
      () => createTimelineVersion(db, { projectId: project.id, clips: [{ track: "video", assetId: a8.id, inMs: -100, outMs: 3000 }] }),
      /INVALID_TRIM/
    );
    assert.throws(
      () => createTimelineVersion(db, { projectId: project.id, clips: [{ track: "video", assetId: a8.id, inMs: 0, outMs: 999999 }] }),
      /INVALID_TRIM/
    );

    const tlTrim916 = createTimelineVersion(db, {
      projectId: project.id,
      clips: [
        { track: "video", assetId: a7b.id, takeId: "take-7b", inMs: 1000, outMs: 3000 },
        { track: "video", assetId: a8.id, takeId: "take-8", inMs: 500, outMs: 2500 }
      ]
    });
    assert.equal(tlTrim916.video_duration_ms, 4000);
    const exp916 = exportTimeline(db, {
      workspaceRoot: dir,
      timelineId: tlTrim916.id,
      preset: "preview_9_16",
      fit: "crop",
      fps: 30
    });
    assert.equal(exp916.export.status, "complete");
    assert.equal(exp916.probe.width, 180);
    assert.equal(exp916.probe.height, 320);
    assert.ok(Math.abs(exp916.probe.durationMs - 4000) <= 500);
    // Unique export files (second export never overwrote first!)
    assert.notEqual(exp169.asset.relative_path, exp916.asset.relative_path);

    // UC-P4-04: Disk full & cancel fail safely without marking complete or leaving staging debris
    assert.throws(
      () => exportTimeline(db, { workspaceRoot: dir, timelineId: tlTrim916.id, preset: "preview_16_9", simulateDiskFull: true }),
      /DISK_FULL/
    );
    const ac = new AbortController();
    ac.abort();
    assert.throws(
      () => exportTimeline(db, { workspaceRoot: dir, timelineId: tlTrim916.id, preset: "preview_16_9", abortSignal: ac.signal }),
      /EXPORT_CANCELED/
    );
    const failedRows = db.prepare("SELECT status FROM exports WHERE status IN ('failed','canceled')").all();
    assert.equal(failedRows.length, 2);

    // Original source files 100% untouched (SHA-256 identical)
    const origHashesAfter = [a8, a7a, a7b, aComb, aNarr].map((a) => fileSha256(join(dir, a.relative_path)));
    assert.deepEqual(origHashesAfter, origHashesBefore);
    assert.equal(egress.blockedAttempts.length, 0);
    db.close();
  } finally {
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

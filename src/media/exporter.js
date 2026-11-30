import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DomainError, nowIso, withTransaction } from "../domain/errors.js";
import { ingestAssetBuffer, probeMediaFile, resolveWorkspacePath } from "../domain/assets.js";
import { getTimeline } from "../domain/timeline.js";

export const EXPORT_PRESETS = Object.freeze({
  "1080p_16_9": { width: 1920, height: 1080, aspect: "16:9", label: "1080p Landscape" },
  "1080p_9_16": { width: 1080, height: 1920, aspect: "9:16", label: "1080p Portrait" },
  "720p_16_9": { width: 1280, height: 720, aspect: "16:9", label: "720p Landscape" },
  "720p_9_16": { width: 720, height: 1280, aspect: "9:16", label: "720p Portrait" },
  "preview_16_9": { width: 320, height: 180, aspect: "16:9", label: "Preview 16:9" },
  "preview_9_16": { width: 180, height: 320, aspect: "9:16", label: "Preview 9:16" }
});

function formatSrtTime(ms) {
  const total = Math.max(0, Math.round(ms));
  const h = Math.floor(total / 3600000);
  const m = Math.floor((total % 3600000) / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const rem = total % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(rem).padStart(3, "0")}`;
}

function formatVttTime(ms) {
  return formatSrtTime(ms).replace(",", ".");
}

export function generateSrt(captions = [], maxDurationMs = Infinity) {
  const lines = [];
  captions.forEach((cap, idx) => {
    const startMs = Math.max(0, Number(cap.startMs ?? cap.start_ms ?? 0));
    const endMs = Math.min(maxDurationMs, Number(cap.endMs ?? cap.end_ms ?? startMs + 1000));
    if (endMs <= startMs) {
      throw new DomainError("INVALID_CAPTION", `Caption #${idx + 1} has invalid timing (${startMs}..${endMs}).`, 400);
    }
    const text = String(cap.text || "").trim();
    lines.push(`${idx + 1}\n${formatSrtTime(startMs)} --> ${formatSrtTime(endMs)}\n${text}\n`);
  });
  return lines.join("\n");
}

export function generateVtt(captions = [], maxDurationMs = Infinity) {
  const blocks = ["WEBVTT\n"];
  captions.forEach((cap, idx) => {
    const startMs = Math.max(0, Number(cap.startMs ?? cap.start_ms ?? 0));
    const endMs = Math.min(maxDurationMs, Number(cap.endMs ?? cap.end_ms ?? startMs + 1000));
    if (endMs <= startMs) {
      throw new DomainError("INVALID_CAPTION", `Caption #${idx + 1} has invalid timing (${startMs}..${endMs}).`, 400);
    }
    const text = String(cap.text || "").trim();
    blocks.push(`${formatVttTime(startMs)} --> ${formatVttTime(endMs)}\n${text}\n`);
  });
  return blocks.join("\n");
}

export function checkOptionalAudioDependencies({ kokoroAvailable = false, whisperAvailable = false } = {}) {
  return {
    kokoroTts: {
      available: Boolean(kokoroAvailable),
      status: kokoroAvailable ? "available" : "disabled",
      reason: kokoroAvailable ? "Local Kokoro model ready" : "Optional local Kokoro TTS model not installed; core export works without it."
    },
    whisperCaptions: {
      available: Boolean(whisperAvailable),
      status: whisperAvailable ? "available" : "disabled",
      reason: whisperAvailable ? "Local Whisper model ready" : "Optional local Whisper model not installed; manual SRT/VTT captions remain supported."
    }
  };
}

function buildScaleFilter(width, height, fit) {
  if (fit === "crop") {
    return `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1`;
  }
  return `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
}

export function exportTimeline(
  db,
  {
    workspaceRoot,
    timelineId,
    preset = "preview_16_9",
    fit = "contain",
    fps = 30,
    captions = [],
    burnCaptions = false,
    resizeMode = null,
    optionalDeps = {},
    simulateDiskFull = false,
    abortSignal = null,
    ffmpegBin = "ffmpeg",
    ffprobeBin = "ffprobe"
  }
) {
  const presetSpec = EXPORT_PRESETS[preset];
  if (!presetSpec) {
    throw new DomainError("INVALID_INPUT", `Unknown export preset '${preset}'.`, 400);
  }
  if (fit !== "contain" && fit !== "crop") {
    throw new DomainError("INVALID_INPUT", `Invalid fit mode '${fit}'; expected 'contain' or 'crop'.`, 400);
  }

  const timeline = getTimeline(db, timelineId);
  const videoClips = timeline.clips.filter((c) => c.track === "video");
  if (videoClips.length === 0) {
    throw new DomainError("INVALID_INPUT", "Timeline has no video clips to export.", 400);
  }
  const audioClips = timeline.clips.filter((c) => c.track === "narration" || c.track === "music");
  const depStatus = checkOptionalAudioDependencies(optionalDeps);

  const exportId = randomUUID();
  const jobId = randomUUID();
  const ts = nowIso();
  const options = {
    preset,
    width: presetSpec.width,
    height: presetSpec.height,
    aspect: presetSpec.aspect,
    fit,
    fps,
    burnCaptions: Boolean(burnCaptions),
    resizeMode: resizeMode || "local_resize",
    optionalDeps: depStatus
  };

  // Create local_export job (ZERO paid account/approval binding) + running export row
  withTransaction(db, () => {
    db.prepare(
      "INSERT INTO jobs(id, project_id, account_id, approval_id, shot_revision_id, kind, state, version, params_json, stage, queued_at, started_at) VALUES(?, ?, NULL, NULL, NULL, 'local_export', 'RUNNING', 1, ?, 'exporting', ?, ?)"
    ).run(jobId, timeline.project_id, JSON.stringify({ timelineId, ...options }), ts, ts);

    db.prepare(
      "INSERT INTO exports(id, timeline_id, job_id, asset_id, status, options_json, manifest_json, created_at) VALUES(?, ?, ?, NULL, 'running', ?, '{}', ?)"
    ).run(exportId, timelineId, jobId, JSON.stringify(options), ts);
  });

  const stagingRel = join("projects", timeline.project_id, "exports", `.staging-${exportId}`);
  const stagingAbs = resolveWorkspacePath(workspaceRoot, stagingRel);
  mkdirSync(stagingAbs, { recursive: true });

  try {
    if (abortSignal?.aborted) {
      throw new DomainError("EXPORT_CANCELED", "Local export canceled before encoding.", 499);
    }
    if (simulateDiskFull) {
      throw new DomainError("DISK_FULL", "Simulated ENOSPC: insufficient free disk space for export staging.", 507);
    }

    const scaleFilter = buildScaleFilter(presetSpec.width, presetSpec.height, fit);
    const normalizedPaths = [];

    for (let i = 0; i < videoClips.length; i++) {
      if (abortSignal?.aborted) {
        throw new DomainError("EXPORT_CANCELED", "Local export canceled during clip normalization.", 499);
      }
      const clip = videoClips[i];
      const srcAbs = resolveWorkspacePath(workspaceRoot, clip.relative_path);
      if (!existsSync(srcAbs)) {
        throw new DomainError("MISSING_ASSET", `Clip asset missing on disk: ${clip.relative_path}`, 404);
      }
      const srcMeta = JSON.parse(clip.asset_metadata_json || "{}");
      const hasAudio = Boolean(srcMeta.hasAudio) || probeMediaFile(srcAbs, ffprobeBin).hasAudio;
      const startSec = (clip.in_ms / 1000).toFixed(3);
      const durSec = ((clip.out_ms - clip.in_ms) / 1000).toFixed(3);
      const normOut = join(stagingAbs, `clip-${String(i).padStart(3, "0")}.mp4`);

      const argv = ["-y", "-ss", startSec, "-t", durSec, "-i", srcAbs];
      if (!hasAudio) {
        argv.push("-f", "lavfi", "-t", durSec, "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
      }
      argv.push(
        "-vf", `${scaleFilter},fps=${fps},format=yuv420p`,
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-ar", "48000", "-ac", "2",
        "-map", "0:v:0",
        "-map", hasAudio ? "0:a:0" : "1:a:0",
        "-shortest",
        normOut
      );

      execFileSync(ffmpegBin, argv, { shell: false, timeout: 60000, stdio: ["ignore", "pipe", "pipe"] });
      normalizedPaths.push(normOut);
    }

    // Concat normalized clips cleanly via concat demuxer
    const concatListPath = join(stagingAbs, "concat.txt");
    writeFileSync(
      concatListPath,
      normalizedPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n") + "\n",
      "utf8"
    );
    const joinedPath = join(stagingAbs, "joined.mp4");
    execFileSync(
      ffmpegBin,
      [
        "-y",
        "-f", "concat", "-safe", "0", "-i", concatListPath,
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-ar", "48000", "-ac", "2",
        joinedPath
      ],
      { shell: false, timeout: 60000, stdio: ["ignore", "pipe", "pipe"] }
    );

    let currentVideoPath = joinedPath;

    // Audio mixing (narration / music tracks with numeric gain_db + amix)
    if (audioClips.length > 0) {
      const mixedPath = join(stagingAbs, "mixed.mp4");
      const argv = ["-y", "-i", currentVideoPath];
      const filterParts = ["[0:a]volume=1.0[a0]"];
      const mixLabels = ["[a0]"];

      for (let i = 0; i < audioClips.length; i++) {
        const ac = audioClips[i];
        const aAbs = resolveWorkspacePath(workspaceRoot, ac.relative_path);
        const startSec = (ac.in_ms / 1000).toFixed(3);
        const durSec = ((ac.out_ms - ac.in_ms) / 1000).toFixed(3);
        argv.push("-ss", startSec, "-t", durSec, "-i", aAbs);
        const gainDb = Number.isFinite(ac.gain_db) ? ac.gain_db : 0;
        const delayMs = Math.max(0, ac.offset_ms || 0);
        const inIdx = i + 1;
        filterParts.push(`[${inIdx}:a]aresample=48000,volume=${gainDb}dB,adelay=${delayMs}|${delayMs}[a${inIdx}]`);
        mixLabels.push(`[a${inIdx}]`);
      }

      filterParts.push(`${mixLabels.join("")}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0[aout]`);
      argv.push(
        "-filter_complex", filterParts.join(";"),
        "-map", "0:v:0", "-map", "[aout]",
        "-c:v", "copy",
        "-c:a", "aac", "-ar", "48000", "-ac", "2",
        "-shortest",
        mixedPath
      );
      execFileSync(ffmpegBin, argv, { shell: false, timeout: 60000, stdio: ["ignore", "pipe", "pipe"] });
      currentVideoPath = mixedPath;
    }

    // Generate SRT / VTT subtitle files & optional burn-in
    let srtAsset = null;
    let vttAsset = null;
    let burnInApplied = false;
    let burnInNote = null;

    if (captions.length > 0) {
      const maxDur = timeline.video_duration_ms + 500;
      const srtText = generateSrt(captions, maxDur);
      const vttText = generateVtt(captions, maxDur);
      const srtStaging = join(stagingAbs, "captions.srt");
      writeFileSync(srtStaging, srtText, "utf8");

      srtAsset = ingestAssetBuffer(db, {
        workspaceRoot,
        projectId: timeline.project_id,
        buffer: Buffer.from(srtText, "utf8"),
        filename: `export-${exportId}.srt`,
        declaredMime: "application/x-subrip",
        origin: "export",
        metadata: { exportId, format: "srt" },
        ffprobeBin
      }).asset;

      vttAsset = ingestAssetBuffer(db, {
        workspaceRoot,
        projectId: timeline.project_id,
        buffer: Buffer.from(vttText, "utf8"),
        filename: `export-${exportId}.vtt`,
        declaredMime: "text/vtt",
        origin: "export",
        metadata: { exportId, format: "vtt" },
        ffprobeBin
      }).asset;

      if (burnCaptions) {
        try {
          const burnedPath = join(stagingAbs, "burned.mp4");
          const escapedSrt = srtStaging.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
          execFileSync(
            ffmpegBin,
            [
              "-y", "-i", currentVideoPath,
              "-vf", `subtitles='${escapedSrt}'`,
              "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
              "-c:a", "copy",
              burnedPath
            ],
            { shell: false, timeout: 60000, stdio: ["ignore", "pipe", "pipe"] }
          );
          currentVideoPath = burnedPath;
          burnInApplied = true;
        } catch (burnErr) {
          burnInNote = `Subtitle burn-in unavailable in local FFmpeg build (${burnErr.message.slice(0, 120)}); external SRT/VTT exported.`;
        }
      }
    }

    // QA probe staged output before finalizing
    if (!existsSync(currentVideoPath) || statSync(currentVideoPath).size === 0) {
      throw new DomainError("EXPORT_FAILED", "FFmpeg produced empty export file.", 500);
    }
    const finalProbe = probeMediaFile(currentVideoPath, ffprobeBin);
    if (!finalProbe.width || !finalProbe.height || !finalProbe.durationMs) {
      throw new DomainError("EXPORT_QA_FAILED", "Exported MP4 failed ffprobe validation.", 500);
    }

    // Ingest final MP4 as unique export asset (never overwrites sources or prior exports!)
    const finalBuf = readFileSync(currentVideoPath);
    const ingested = ingestAssetBuffer(db, {
      workspaceRoot,
      projectId: timeline.project_id,
      buffer: finalBuf,
      filename: `export-${exportId}.mp4`,
      declaredMime: "video/mp4",
      origin: "export",
      metadata: {
        exportId,
        timelineId,
        preset,
        fit,
        fps,
        resizeMode: options.resizeMode
      },
      ffprobeBin
    });

    // Build complete provenance manifest linking story_proposals -> shots -> takes -> assets
    const clipProvenance = timeline.clips.map((c) => {
      const shotParams = c.shot_params_json ? JSON.parse(c.shot_params_json) : null;
      return {
        track: c.track,
        ordinal: c.ordinal,
        asset_id: c.asset_id,
        asset_sha256: c.sha256,
        take_id: c.take_id,
        shot_id: c.shot_id ?? null,
        shot_revision_id: c.shot_revision_id ?? null,
        output_kind: c.output_kind ?? null,
        in_ms: c.in_ms,
        out_ms: c.out_ms,
        story_provenance: shotParams?.provenance ?? null
      };
    });

    const storyApplications = db
      .prepare(
        `SELECT sa.id AS application_id, sa.proposal_id, sp.revision AS proposal_revision, sp.origin AS proposal_origin, sp.plan_hash
         FROM story_applications sa
         JOIN story_proposals sp ON sp.id = sa.proposal_id
         WHERE sa.project_id = ?
         ORDER BY sa.applied_at ASC`
      )
      .all(timeline.project_id);

    const manifest = {
      schema_version: 1,
      export_id: exportId,
      project_id: timeline.project_id,
      timeline_id: timelineId,
      timeline_revision: timeline.revision,
      created_at: nowIso(),
      options,
      output: {
        asset_id: ingested.asset.id,
        relative_path: ingested.asset.relative_path,
        sha256: ingested.asset.sha256,
        bytes: ingested.asset.bytes,
        width: finalProbe.width,
        height: finalProbe.height,
        duration_ms: finalProbe.durationMs,
        codec: finalProbe.codec,
        has_audio: finalProbe.hasAudio,
        resize_mode: options.resizeMode
      },
      subtitles: {
        srt_asset_id: srtAsset?.id ?? null,
        vtt_asset_id: vttAsset?.id ?? null,
        burn_in_requested: Boolean(burnCaptions),
        burn_in_applied: burnInApplied,
        burn_in_note: burnInNote
      },
      story_provenance: storyApplications,
      clips: clipProvenance
    };

    const manifestRel = join("projects", timeline.project_id, "exports", `manifest-${exportId}.json`);
    const manifestAbs = resolveWorkspacePath(workspaceRoot, manifestRel);
    writeFileSync(manifestAbs, JSON.stringify(manifest, null, 2), "utf8");

    const doneAt = nowIso();
    withTransaction(db, () => {
      db.prepare(
        "UPDATE exports SET asset_id = ?, status = 'complete', manifest_json = ? WHERE id = ?"
      ).run(ingested.asset.id, JSON.stringify(manifest), exportId);

      db.prepare(
        "UPDATE jobs SET state = 'COMPLETE', stage = 'complete', result_json = ?, finished_at = ?, version = version + 1 WHERE id = ?"
      ).run(JSON.stringify({ exportId, assetId: ingested.asset.id, manifestPath: manifestRel }), doneAt, jobId);
    });

    return {
      export: db.prepare("SELECT * FROM exports WHERE id = ?").get(exportId),
      asset: ingested.asset,
      srtAsset,
      vttAsset,
      probe: finalProbe,
      manifest,
      manifestPath: manifestRel
    };
  } catch (err) {
    const isCanceled = err?.code === "EXPORT_CANCELED";
    const doneAt = nowIso();
    withTransaction(db, () => {
      db.prepare("UPDATE exports SET status = ? WHERE id = ?").run(isCanceled ? "canceled" : "failed", exportId);
      db.prepare(
        "UPDATE jobs SET state = ?, stage = ?, reason_code = ?, finished_at = ?, version = version + 1 WHERE id = ?"
      ).run(isCanceled ? "CANCELED_SAFE" : "FAILED_SAFE", isCanceled ? "canceled" : "failed", err?.code || "EXPORT_FAILED", doneAt, jobId);
    });
    throw err;
  } finally {
    // Clean up ONLY temporary staging directory; NEVER delete originals or completed exports
    rmSync(stagingAbs, { recursive: true, force: true });
  }
}

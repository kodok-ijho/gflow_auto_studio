import { randomUUID } from "node:crypto";
import { DomainError, nowIso, withTransaction } from "./errors.js";
import { getProject } from "./projects.js";

const VALID_TRACKS = new Set(["video", "narration", "music", "caption"]);

export function assembleContinuityClips(db, { projectId, takeIds = [], selectedOnly = false }) {
  getProject(db, projectId);
  if (!Array.isArray(takeIds) || takeIds.length === 0) {
    throw new DomainError("INVALID_INPUT", "takeIds must be a non-empty array.", 400);
  }

  const resolved = [];
  for (const takeId of takeIds) {
    const row = db
      .prepare(
        `SELECT t.*, s.selected_take_id, sc.project_id, a.id AS asset_id, a.duration_ms, a.sha256, a.relative_path, a.metadata_json
         FROM takes t
         JOIN shots s ON s.id = t.shot_id
         JOIN scenes sc ON sc.id = s.scene_id
         JOIN assets a ON a.id = t.asset_id
         WHERE t.id = ?`
      )
      .get(takeId);
    if (!row || row.project_id !== projectId) {
      throw new DomainError("NOT_FOUND", `Take '${takeId}' not found in project '${projectId}'.`, 404);
    }
    if (selectedOnly && (row.selected_take_id !== row.id || row.review_state === "rejected")) {
      throw new DomainError("CONFLICT", "A take selection changed. Reload the storyboard before export.", 409);
    }
    if (row.output_kind === "unknown") {
      throw new DomainError(
        "UNKNOWN_OUTPUT_KIND",
        `Take '${takeId}' has output_kind='unknown'; clarify continuation_only vs combined before timeline assembly.`,
        422
      );
    }
    if (!Number.isInteger(row.duration_ms) || row.duration_ms <= 0) {
      throw new DomainError(
        "INVALID_MEDIA_DURATION",
        `Take '${takeId}' asset lacks a valid probed duration_ms.`,
        422
      );
    }

    const meta = JSON.parse(row.metadata_json || "{}");

    // If a combined extend output includes the immediately preceding source clip, replace the source clip instead of double-appending it
    if (row.output_kind === "combined") {
      const sourceIndex = resolved.findIndex((clip) => clip.takeId === meta.sourceTakeId || clip.assetId === meta.sourceAssetId);
      if (sourceIndex >= 0) resolved.splice(sourceIndex, 1);
      if (!meta.sourceTakeId && !meta.sourceAssetId && resolved.length > 0) {
        throw new DomainError("UNKNOWN_OUTPUT_KIND", "Combined take is missing source provenance.", 422);
      }
    }

    resolved.push({
      track: "video",
      assetId: row.asset_id,
      takeId: row.id,
      outputKind: row.output_kind,
      inMs: 0,
      outMs: row.duration_ms,
      actualDurationMs: row.duration_ms
    });
  }

  return resolved;
}

export function createTimelineVersion(db, { projectId, clips = [], settings = {} }) {
  if (!Array.isArray(clips) || clips.length === 0) {
    throw new DomainError("INVALID_INPUT", "Timeline requires at least one clip.", 400);
  }

  return withTransaction(db, () => {
    getProject(db, projectId);
    const nextRev = Number(
      db.prepare("SELECT COALESCE(MAX(revision), 0) + 1 AS n FROM timelines WHERE project_id = ?").get(projectId).n
    );
    const timelineId = randomUUID();
    const ts = nowIso();

    db.prepare(
      "INSERT INTO timelines(id, project_id, revision, settings_json, created_at) VALUES(?, ?, ?, ?, ?)"
    ).run(timelineId, projectId, nextRev, JSON.stringify(settings), ts);

    const trackOrdinals = { video: 0, narration: 0, music: 0, caption: 0 };
    let videoOffsetMs = 0;

    for (const clip of clips) {
      const track = clip.track || "video";
      if (!VALID_TRACKS.has(track)) {
        throw new DomainError("INVALID_INPUT", `Invalid timeline track '${track}'.`, 400);
      }

      const asset = db.prepare("SELECT * FROM assets WHERE id = ?").get(clip.assetId ?? clip.asset_id);
      if (!asset || asset.project_id !== projectId) {
        throw new DomainError("FORBIDDEN", `Asset '${clip.assetId ?? clip.asset_id}' does not belong to project '${projectId}'.`, 403);
      }

      if (asset.archived_at || (track === "video" && asset.kind !== "video") ||
          (["music", "narration"].includes(track) && asset.kind !== "audio")) {
        throw new DomainError("INVALID_INPUT", "Timeline asset is archived or incompatible with its track.", 422);
      }
      const takeId = clip.takeId ?? clip.take_id ?? null;
      if (takeId) {
        const take = db.prepare("SELECT * FROM takes WHERE id = ?").get(takeId);
        if (!take) throw new DomainError("NOT_FOUND", `Take '${takeId}' not found.`, 404);
        if (take.asset_id !== asset.id) {
          throw new DomainError("INVALID_INPUT", "Timeline take and asset point to different media.", 422);
        }
        if (take.output_kind === "unknown") {
          throw new DomainError("UNKNOWN_OUTPUT_KIND", `Take '${takeId}' has unknown output_kind and cannot be assembled.`, 422);
        }
      }

      const actualDurationMs = asset.duration_ms;
      const inMs = clip.inMs ?? clip.in_ms ?? 0;
      const outMs = clip.outMs ?? clip.out_ms ?? actualDurationMs;

      if (!Number.isInteger(inMs) || !Number.isInteger(outMs)) {
        throw new DomainError("INVALID_TRIM", "Clip in_ms and out_ms must be integers.", 400);
      }
      if (inMs < 0 || outMs <= inMs) {
        throw new DomainError("INVALID_TRIM", `Invalid clip trim bounds: in_ms=${inMs}, out_ms=${outMs}.`, 400);
      }
      if (Number.isInteger(actualDurationMs) && outMs > actualDurationMs) {
        throw new DomainError(
          "INVALID_TRIM",
          `Clip out_ms (${outMs}) exceeds actual probed media duration (${actualDurationMs}ms).`,
          400
        );
      }

      const ordinal = trackOrdinals[track]++;
      const offsetMs = track === "video" ? videoOffsetMs : (clip.offsetMs ?? clip.offset_ms ?? 0);
      if (!Number.isInteger(offsetMs) || offsetMs < 0) {
        throw new DomainError("INVALID_INPUT", `Clip offset_ms must be >= 0.`, 400);
      }
      if (track === "video") {
        videoOffsetMs += outMs - inMs;
      }

      const gainDb = clip.gainDb ?? clip.gain_db ?? null;
      db.prepare(
        "INSERT INTO timeline_clips(id, timeline_id, asset_id, take_id, track, ordinal, in_ms, out_ms, offset_ms, gain_db) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).run(randomUUID(), timelineId, asset.id, takeId, track, ordinal, inMs, outMs, offsetMs, gainDb);
    }

    return getTimeline(db, timelineId);
  });
}

export function getTimeline(db, timelineId) {
  const timeline = db.prepare("SELECT * FROM timelines WHERE id = ?").get(timelineId);
  if (!timeline) throw new DomainError("NOT_FOUND", `Timeline '${timelineId}' not found.`, 404);
  const clips = db
    .prepare(
      `SELECT tc.*, a.relative_path, a.sha256, a.mime, a.duration_ms AS asset_duration_ms, a.width, a.height, a.metadata_json AS asset_metadata_json,
              t.shot_id, t.shot_revision_id, t.output_kind, sr.params_json AS shot_params_json
       FROM timeline_clips tc
       JOIN assets a ON a.id = tc.asset_id
       LEFT JOIN takes t ON t.id = tc.take_id
       LEFT JOIN shot_revisions sr ON sr.id = t.shot_revision_id
       WHERE tc.timeline_id = ?
       ORDER BY tc.track ASC, tc.ordinal ASC`
    )
    .all(timelineId);

  const videoDurationMs = clips
    .filter((c) => c.track === "video")
    .reduce((sum, c) => sum + (c.out_ms - c.in_ms), 0);

  return {
    ...timeline,
    settings: JSON.parse(timeline.settings_json || "{}"),
    clips,
    video_duration_ms: videoDurationMs
  };
}

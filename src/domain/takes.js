import { randomUUID } from "node:crypto";
import { DomainError, nowIso, withTransaction } from "./errors.js";

const VALID_REVIEW_STATES = new Set(["unreviewed", "accepted", "rejected"]);

export function listTakesForShot(db, shotId) {
  const shot = db.prepare("SELECT * FROM shots WHERE id = ?").get(shotId);
  if (!shot) throw new DomainError("NOT_FOUND", `Shot '${shotId}' not found.`, 404);

  const rows = db
    .prepare(
      `SELECT t.*, a.relative_path, a.mime, a.duration_ms, a.width, a.height, a.sha256, a.metadata_json AS asset_metadata_json
       FROM takes t
       JOIN assets a ON a.id = t.asset_id
       WHERE t.shot_id = ?
       ORDER BY t.take_no ASC`
    )
    .all(shotId);

  return rows.map((row) => ({
    ...row,
    is_selected: shot.selected_take_id === row.id,
    is_stale_revision: Boolean(shot.active_revision_id && row.shot_revision_id !== shot.active_revision_id)
  }));
}

export function importTake(db, { shotId, assetId, expectedShotVersion }) {
  return withTransaction(db, () => {
    const shot = db.prepare("SELECT s.*, sc.project_id FROM shots s JOIN scenes sc ON sc.id = s.scene_id WHERE s.id = ?").get(shotId);
    if (!shot || shot.archived_at) throw new DomainError("NOT_FOUND", "Active shot not found.", 404);
    if (expectedShotVersion !== shot.version) throw new DomainError("CONFLICT", "Reload the shot before adding a take.", 409);
    const asset = db.prepare("SELECT * FROM assets WHERE id = ? AND project_id = ? AND archived_at IS NULL").get(assetId, shot.project_id);
    if (!asset || asset.kind !== "video" || !asset.duration_ms) {
      throw new DomainError("INVALID_INPUT", "Choose a playable video already imported into this project.", 422);
    }
    const existing = db.prepare("SELECT * FROM takes WHERE shot_revision_id = ? AND asset_id = ?").get(shot.active_revision_id, assetId);
    if (existing) return existing;

    const id = randomUUID();
    const { next } = db.prepare("SELECT COALESCE(MAX(take_no), 0) + 1 AS next FROM takes WHERE shot_id = ?").get(shotId);
    const now = nowIso();
    db.prepare("INSERT INTO takes(id, shot_id, shot_revision_id, asset_id, take_no, output_kind, review_state, created_at) VALUES(?, ?, ?, ?, ?, 'standalone', 'unreviewed', ?)")
      .run(id, shotId, shot.active_revision_id, assetId, next, now);
    db.prepare("INSERT INTO audit_events(id, actor, event_type, entity_id, summary_json, created_at) VALUES(?, 'operator', 'take.imported', ?, ?, ?)")
      .run(randomUUID(), id, JSON.stringify({ shotId, assetId, source: "local_import" }), now);
    return db.prepare("SELECT * FROM takes WHERE id = ?").get(id);
  });
}

export function selectTake(db, { shotId, takeId, expectedShotVersion, unselect = false }) {
  return withTransaction(db, () => {
    const shot = db.prepare("SELECT * FROM shots WHERE id = ?").get(shotId);
    if (!shot) throw new DomainError("NOT_FOUND", `Shot '${shotId}' not found.`, 404);
    if (expectedShotVersion !== undefined && shot.version !== expectedShotVersion) {
      throw new DomainError(
        "CONFLICT",
        `Stale shot version: expected ${expectedShotVersion}, actual ${shot.version}.`,
        409
      );
    }

    const take = db.prepare("SELECT * FROM takes WHERE id = ?").get(takeId);
    if (!take || take.shot_id !== shotId) {
      throw new DomainError("NOT_FOUND", `Take '${takeId}' does not belong to shot '${shotId}'.`, 404);
    }

    if (unselect && shot.selected_take_id !== takeId) {
      throw new DomainError("CONFLICT", "The take is no longer selected.", 409);
    }
    if (!unselect && take.review_state === "rejected") {
      throw new DomainError("CONFLICT", "Review the rejected take before selecting it.", 409);
    }
    const nextVersion = shot.version + 1;
    const upd = db
      .prepare("UPDATE shots SET selected_take_id = ?, version = ? WHERE id = ? AND version = ?")
      .run(unselect ? null : takeId, nextVersion, shotId, shot.version);
    if (upd.changes !== 1) {
      throw new DomainError("CONFLICT", "Shot was modified concurrently while selecting take.", 409);
    }

    // Mark take accepted non-destructively without deleting or mutating sibling takes
    if (!unselect && take.review_state === "unreviewed") {
      db.prepare("UPDATE takes SET review_state = 'accepted' WHERE id = ?").run(takeId);
    }

    db.prepare(
      "INSERT INTO audit_events(id, actor, event_type, entity_id, summary_json, created_at) VALUES(?, 'operator', ?, ?, ?, ?)"
    ).run(randomUUID(), unselect ? "take.unselected" : "take.selected", shotId, JSON.stringify({ takeId, shotRevisionId: take.shot_revision_id }), nowIso());

    return db.prepare("SELECT * FROM shots WHERE id = ?").get(shotId);
  });
}

export function reviewTake(db, { takeId, reviewState, note = undefined }) {
  if (!VALID_REVIEW_STATES.has(reviewState)) {
    throw new DomainError(
      "INVALID_INPUT",
      `reviewState must be one of unreviewed|accepted|rejected, got '${reviewState}'.`,
      400
    );
  }
  return withTransaction(db, () => {
    const take = db.prepare("SELECT * FROM takes WHERE id = ?").get(takeId);
    if (!take) throw new DomainError("NOT_FOUND", `Take '${takeId}' not found.`, 404);

    db.prepare("UPDATE takes SET review_state = ?, note = COALESCE(?, note) WHERE id = ?").run(
      reviewState,
      note === undefined ? null : String(note),
      takeId
    );

    db.prepare(
      "INSERT INTO audit_events(id, actor, event_type, entity_id, summary_json, created_at) VALUES(?, 'operator', 'take.reviewed', ?, ?, ?)"
    ).run(randomUUID(), takeId, JSON.stringify({ reviewState }), nowIso());

    if (reviewState === "rejected") {
      db.prepare("UPDATE shots SET selected_take_id = NULL, version = version + 1 WHERE id = ? AND selected_take_id = ?").run(take.shot_id, takeId);
    }
    return db.prepare("SELECT * FROM takes WHERE id = ?").get(takeId);
  });
}

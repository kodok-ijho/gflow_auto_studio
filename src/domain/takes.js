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

export function selectTake(db, { shotId, takeId, expectedShotVersion }) {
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

    const nextVersion = shot.version + 1;
    const upd = db
      .prepare("UPDATE shots SET selected_take_id = ?, version = ? WHERE id = ? AND version = ?")
      .run(takeId, nextVersion, shotId, shot.version);
    if (upd.changes !== 1) {
      throw new DomainError("CONFLICT", "Shot was modified concurrently while selecting take.", 409);
    }

    // Mark take accepted non-destructively without deleting or mutating sibling takes
    if (take.review_state === "unreviewed") {
      db.prepare("UPDATE takes SET review_state = 'accepted' WHERE id = ?").run(takeId);
    }

    db.prepare(
      "INSERT INTO audit_events(id, actor, event_type, entity_id, summary_json, created_at) VALUES(?, 'operator', 'take.selected', ?, ?, ?)"
    ).run(randomUUID(), shotId, JSON.stringify({ takeId, shotRevisionId: take.shot_revision_id }), nowIso());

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

    return db.prepare("SELECT * FROM takes WHERE id = ?").get(takeId);
  });
}

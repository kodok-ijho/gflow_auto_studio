import { randomUUID } from "node:crypto";
import { DomainError, nowIso, withTransaction } from "./errors.js";

export function createProject(db, { title, aspect = "16:9", targetMs = null, budgetCredits = null, script = "" }) {
  if (typeof title !== "string" || title.trim().length === 0) {
    throw new DomainError("INVALID_INPUT", "Project title is required.", 400);
  }
  if (aspect !== "16:9" && aspect !== "9:16") {
    throw new DomainError("INVALID_INPUT", "Project aspect must be '16:9' or '9:16'.", 400);
  }
  const id = randomUUID();
  const ts = nowIso();
  withTransaction(db, () => {
    db.prepare(
      "INSERT INTO projects(id, title, aspect, target_ms, budget_credits, script, version, archived_at, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)"
    ).run(id, title.trim(), aspect, targetMs, budgetCredits, script, ts, ts);
    db.prepare(
      "INSERT INTO audit_events(id, actor, event_type, entity_id, summary_json, created_at) VALUES(?, 'operator', 'project.created', ?, ?, ?)"
    ).run(randomUUID(), id, JSON.stringify({ aspect }), ts);
  });
  return getProject(db, id);
}

export function getProject(db, projectId) {
  const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId);
  if (!row) throw new DomainError("NOT_FOUND", `Project '${projectId}' not found.`, 404);
  return row;
}

export function listProjects(db, { includeArchived = false, limit = 50, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(1, Number(limit) || 50), 200);
  const safeOffset = Math.max(0, Number(offset) || 0);
  if (includeArchived) {
    return db
      .prepare("SELECT * FROM projects ORDER BY updated_at DESC LIMIT ? OFFSET ?")
      .all(safeLimit, safeOffset);
  }
  return db
    .prepare("SELECT * FROM projects WHERE archived_at IS NULL ORDER BY updated_at DESC LIMIT ? OFFSET ?")
    .all(safeLimit, safeOffset);
}

export function updateProject(db, projectId, { title, aspect, targetMs, budgetCredits, script, expectedVersion }) {
  return withTransaction(db, () => {
    const existing = getProject(db, projectId);
    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      throw new DomainError("CONFLICT", `Stale project version: expected ${expectedVersion}, actual ${existing.version}.`, 409);
    }
    const nextTitle = title !== undefined && typeof title !== "string" ? "" : title?.trim() ?? existing.title;
    if (!nextTitle) throw new DomainError("INVALID_INPUT", "Project title cannot be empty.", 400);
    const nextAspect = aspect ?? existing.aspect;
    const nextTarget = targetMs !== undefined ? targetMs : existing.target_ms;
    const nextBudget = budgetCredits !== undefined ? budgetCredits : existing.budget_credits;
    const nextScript = script !== undefined ? script : existing.script;
    if (nextBudget !== null && (!Number.isSafeInteger(nextBudget) || nextBudget < 0)) {
      throw new DomainError("INVALID_INPUT", "Project budget must be a non-negative integer or null.", 400);
    }
    const ts = nowIso();

    const info = db
      .prepare(
        "UPDATE projects SET title = ?, aspect = ?, target_ms = ?, budget_credits = ?, script = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?"
      )
      .run(nextTitle, nextAspect, nextTarget, nextBudget, nextScript, ts, projectId, existing.version);
    if (info.changes !== 1) {
      throw new DomainError("CONFLICT", "Project modified concurrently.", 409);
    }
    return getProject(db, projectId);
  });
}

export function archiveProject(db, projectId) {
  return withTransaction(db, () => {
    getProject(db, projectId);
    const activeJob = db
      .prepare("SELECT id FROM jobs WHERE project_id = ? AND state IN ('QUEUED','RUNNING','SUBMITTING','SUBMITTED','DOWNLOADING') LIMIT 1")
      .get(projectId);
    if (activeJob) {
      throw new DomainError("CONFLICT", "Cannot archive project with active jobs.", 409);
    }
    const ts = nowIso();
    db.prepare("UPDATE projects SET archived_at = ?, version = version + 1, updated_at = ? WHERE id = ?").run(ts, ts, projectId);
    return getProject(db, projectId);
  });
}

export function restoreProject(db, projectId) {
  return withTransaction(db, () => {
    getProject(db, projectId);
    const ts = nowIso();
    db.prepare("UPDATE projects SET archived_at = NULL, version = version + 1, updated_at = ? WHERE id = ?").run(ts, projectId);
    return getProject(db, projectId);
  });
}

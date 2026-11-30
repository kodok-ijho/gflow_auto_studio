import { randomUUID } from "node:crypto";
import { DomainError, nowIso, withTransaction } from "../domain/errors.js";
import { getProject } from "../domain/projects.js";
import { canonicalizeJson, sha256Canonical } from "./canonical-json.js";
import { validateCreativeBrief } from "./validator.js";

export function createStoryBrief(db, { projectId, brief }) {
  const check = validateCreativeBrief(brief);
  if (!check.valid) {
    throw new DomainError("INVALID_BRIEF", `Invalid creative brief: ${check.errors.map((e) => e.message).join("; ")}`, 400, check.errors);
  }
  return withTransaction(db, () => {
    getProject(db, projectId);
    const nextRev = Number(db.prepare("SELECT COALESCE(MAX(revision), 0) + 1 AS n FROM story_briefs WHERE project_id = ?").get(projectId).n);
    const id = randomUUID();
    const ts = nowIso();
    const briefJson = canonicalizeJson(brief);
    const briefHash = sha256Canonical(brief);

    db.prepare(
      "INSERT INTO story_briefs(id, project_id, revision, brief_json, brief_hash, created_at) VALUES(?, ?, ?, ?, ?, ?)"
    ).run(id, projectId, nextRev, briefJson, briefHash, ts);

    return db.prepare("SELECT * FROM story_briefs WHERE id = ?").get(id);
  });
}

export function listStoryBriefs(db, projectId) {
  getProject(db, projectId);
  return db.prepare("SELECT * FROM story_briefs WHERE project_id = ? ORDER BY revision DESC").all(projectId);
}

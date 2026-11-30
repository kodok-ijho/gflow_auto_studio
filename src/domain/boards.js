import { randomUUID } from "node:crypto";
import { DomainError, nowIso, withTransaction } from "./errors.js";
import { getProject } from "./projects.js";

function assertSceneInProject(db, projectId, sceneId) {
  const scene = db.prepare("SELECT * FROM scenes WHERE id = ?").get(sceneId);
  if (!scene || scene.project_id !== projectId) {
    throw new DomainError("NOT_FOUND", `Scene '${sceneId}' not found in project '${projectId}'.`, 404);
  }
  return scene;
}

function assertShotInProject(db, projectId, shotId) {
  const shot = db
    .prepare("SELECT sh.*, sc.project_id FROM shots sh JOIN scenes sc ON sc.id = sh.scene_id WHERE sh.id = ?")
    .get(shotId);
  if (!shot || shot.project_id !== projectId) {
    throw new DomainError("NOT_FOUND", `Shot '${shotId}' not found in project '${projectId}'.`, 404);
  }
  return shot;
}

export function createScene(db, { projectId, title, script = "", ordinal = undefined }) {
  return withTransaction(db, () => {
    getProject(db, projectId);
    const nextOrd =
      ordinal !== undefined
        ? ordinal
        : Number(db.prepare("SELECT COALESCE(MAX(ordinal), -1) + 1 AS n FROM scenes WHERE project_id = ?").get(projectId).n);
    const id = randomUUID();
    db.prepare("INSERT INTO scenes(id, project_id, ordinal, title, script, version) VALUES(?, ?, ?, ?, ?, 1)").run(
      id,
      projectId,
      nextOrd,
      title,
      script
    );
    return db.prepare("SELECT * FROM scenes WHERE id = ?").get(id);
  });
}

export function createShot(db, { projectId, sceneId, title, operation = "t2v", prompt = "", params = {}, ordinal = undefined, refs = [] }) {
  return withTransaction(db, () => {
    assertSceneInProject(db, projectId, sceneId);
    const nextOrd =
      ordinal !== undefined
        ? ordinal
        : Number(db.prepare("SELECT COALESCE(MAX(ordinal), -1) + 1 AS n FROM shots WHERE scene_id = ?").get(sceneId).n);
    const shotId = randomUUID();
    const revId = randomUUID();
    const ts = nowIso();

    db.prepare(
      "INSERT INTO shots(id, scene_id, ordinal, title, active_revision_id, selected_take_id, version, archived_at) VALUES(?, ?, ?, ?, NULL, NULL, 1, NULL)"
    ).run(shotId, sceneId, nextOrd, title);

    db.prepare(
      "INSERT INTO shot_revisions(id, shot_id, revision, operation, prompt, params_json, created_at) VALUES(?, ?, 1, ?, ?, ?, ?)"
    ).run(revId, shotId, operation, prompt, JSON.stringify(params), ts);

    db.prepare("UPDATE shots SET active_revision_id = ? WHERE id = ?").run(revId, shotId);

    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      if (ref.assetId) {
        const asset = db.prepare("SELECT project_id FROM assets WHERE id = ?").get(ref.assetId);
        if (!asset || asset.project_id !== projectId) {
          throw new DomainError("FORBIDDEN", "Cannot attach asset from another project.", 403);
        }
      }
      if (ref.characterId) {
        const char = db.prepare("SELECT project_id, version FROM characters WHERE id = ?").get(ref.characterId);
        if (!char || char.project_id !== projectId) {
          throw new DomainError("FORBIDDEN", "Cannot attach character from another project.", 403);
        }
        ref.characterVersion = ref.characterVersion ?? char.version;
      }
      db.prepare(
        "INSERT INTO shot_refs(revision_id, ordinal, asset_id, character_id, character_version, role) VALUES(?, ?, ?, ?, ?, ?)"
      ).run(revId, i, ref.assetId ?? null, ref.characterId ?? null, ref.characterVersion ?? null, ref.role);
    }

    return db.prepare("SELECT * FROM shots WHERE id = ?").get(shotId);
  });
}

export function duplicateShot(db, { projectId, shotId }) {
  return withTransaction(db, () => {
    const shot = assertShotInProject(db, projectId, shotId);
    const rev = db.prepare("SELECT * FROM shot_revisions WHERE id = ?").get(shot.active_revision_id);
    const refs = db
      .prepare("SELECT * FROM shot_refs WHERE revision_id = ? ORDER BY ordinal")
      .all(rev.id)
      .map((r) => ({
        assetId: r.asset_id,
        characterId: r.character_id,
        characterVersion: r.character_version,
        role: r.role
      }));
    return createShot(db, {
      projectId,
      sceneId: shot.scene_id,
      title: `${shot.title} (Copy)`,
      operation: rev.operation,
      prompt: rev.prompt,
      params: JSON.parse(rev.params_json),
      refs
    });
  });
}

export function reorderShots(db, { projectId, sceneId, shotIds }) {
  return withTransaction(db, () => {
    assertSceneInProject(db, projectId, sceneId);
    const existing = db.prepare("SELECT id FROM shots WHERE scene_id = ? AND archived_at IS NULL ORDER BY ordinal").all(sceneId);
    const existingIds = existing.map((r) => r.id);
    if (existingIds.length !== shotIds.length || new Set(shotIds).size !== existingIds.length) {
      throw new DomainError("INVALID_INPUT", "shotIds must contain the exact set of active shots in scene.", 400);
    }
    const existingSet = new Set(existingIds);
    for (const sid of shotIds) {
      if (!existingSet.has(sid)) {
        throw new DomainError("INVALID_INPUT", `Shot '${sid}' does not belong to scene '${sceneId}'.`, 400);
      }
    }

    // Two-phase positive offset avoids UNIQUE(scene_id, ordinal) & CHECK(ordinal >= 0) collision
    const offset = existingIds.length + 10000;
    const tempStmt = db.prepare("UPDATE shots SET ordinal = ? WHERE id = ?");
    const finalStmt = db.prepare("UPDATE shots SET ordinal = ?, version = version + 1 WHERE id = ?");
    for (let i = 0; i < shotIds.length; i++) {
      tempStmt.run(offset + i, shotIds[i]);
    }
    for (let i = 0; i < shotIds.length; i++) {
      finalStmt.run(i, shotIds[i]);
    }

    return db.prepare("SELECT * FROM shots WHERE scene_id = ? AND archived_at IS NULL ORDER BY ordinal").all(sceneId);
  });
}

export function patchShot(db, { projectId, shotId, expectedVersion, title, operation, prompt, params, refs }) {
  return withTransaction(db, () => {
    const shot = assertShotInProject(db, projectId, shotId);
    if (expectedVersion !== undefined && shot.version !== expectedVersion) {
      throw new DomainError("CONFLICT", `Stale shot version: expected ${expectedVersion}, actual ${shot.version}.`, 409);
    }
    const currentRev = db.prepare("SELECT * FROM shot_revisions WHERE id = ?").get(shot.active_revision_id);
    const needsNewRev = prompt !== undefined || operation !== undefined || params !== undefined || refs !== undefined;

    let nextRevId = shot.active_revision_id;
    if (needsNewRev) {
      const nextRevNo = Number(db.prepare("SELECT COALESCE(MAX(revision), 0) + 1 AS n FROM shot_revisions WHERE shot_id = ?").get(shotId).n);
      nextRevId = randomUUID();
      const ts = nowIso();
      db.prepare(
        "INSERT INTO shot_revisions(id, shot_id, revision, operation, prompt, params_json, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)"
      ).run(
        nextRevId,
        shotId,
        nextRevNo,
        operation ?? currentRev.operation,
        prompt ?? currentRev.prompt,
        JSON.stringify(params ?? JSON.parse(currentRev.params_json)),
        ts
      );

      const refsToCopy =
        refs ??
        db
          .prepare("SELECT * FROM shot_refs WHERE revision_id = ? ORDER BY ordinal")
          .all(currentRev.id)
          .map((r) => ({
            assetId: r.asset_id,
            characterId: r.character_id,
            characterVersion: r.character_version,
            role: r.role
          }));

      for (let i = 0; i < refsToCopy.length; i++) {
        const ref = refsToCopy[i];
        if (ref.assetId) {
          const asset = db.prepare("SELECT project_id FROM assets WHERE id = ?").get(ref.assetId);
          if (!asset || asset.project_id !== projectId) {
            throw new DomainError("FORBIDDEN", "Cannot attach asset from another project.", 403);
          }
        }
        if (ref.characterId) {
          const char = db.prepare("SELECT project_id, version FROM characters WHERE id = ?").get(ref.characterId);
          if (!char || char.project_id !== projectId) {
            throw new DomainError("FORBIDDEN", "Cannot attach character from another project.", 403);
          }
          ref.characterVersion = ref.characterVersion ?? char.version;
        }
        db.prepare(
          "INSERT INTO shot_refs(revision_id, ordinal, asset_id, character_id, character_version, role) VALUES(?, ?, ?, ?, ?, ?)"
        ).run(nextRevId, i, ref.assetId ?? null, ref.characterId ?? null, ref.characterVersion ?? null, ref.role);
      }

      // Invalidate stale prepared render plans tied to old revision
      db.prepare("UPDATE render_plans SET state = 'invalidated' WHERE shot_revision_id = ? AND state = 'prepared'").run(
        shot.active_revision_id
      );
    }

    const info = db
      .prepare("UPDATE shots SET title = ?, active_revision_id = ?, version = version + 1 WHERE id = ? AND version = ?")
      .run(title ?? shot.title, nextRevId, shotId, shot.version);
    if (info.changes !== 1) {
      throw new DomainError("CONFLICT", "Shot modified concurrently.", 409);
    }

    return db.prepare("SELECT * FROM shots WHERE id = ?").get(shotId);
  });
}

export function getBoard(db, projectId) {
  const project = getProject(db, projectId);
  const scenes = db.prepare("SELECT * FROM scenes WHERE project_id = ? ORDER BY ordinal").all(projectId);
  const characters = db.prepare("SELECT * FROM characters WHERE project_id = ? AND archived_at IS NULL ORDER BY name").all(projectId);

  const enrichedScenes = scenes.map((scene) => {
    const shots = db
      .prepare("SELECT * FROM shots WHERE scene_id = ? AND archived_at IS NULL ORDER BY ordinal")
      .all(scene.id)
      .map((shot) => {
        const activeRevision = shot.active_revision_id
          ? db.prepare("SELECT * FROM shot_revisions WHERE id = ?").get(shot.active_revision_id)
          : null;
        const refs = activeRevision
          ? db.prepare("SELECT * FROM shot_refs WHERE revision_id = ? ORDER BY ordinal").all(activeRevision.id)
          : [];
        const takes = db.prepare("SELECT * FROM takes WHERE shot_id = ? ORDER BY take_no").all(shot.id);
        const enrichedRev = activeRevision ? { ...activeRevision, params: JSON.parse(activeRevision.params_json), refs } : null;
        return {
          ...shot,
          activeRevision: enrichedRev,
          active_revision: enrichedRev,
          takes
        };
      });
    return { ...scene, shots };
  });

  return { project, characters, scenes: enrichedScenes };
}

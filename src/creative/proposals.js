import { randomUUID } from "node:crypto";
import { DomainError, nowIso, withTransaction } from "../domain/errors.js";
import { getProject } from "../domain/projects.js";
import { canonicalizeJson, sha256Canonical } from "./canonical-json.js";
import { validateStoryPlan } from "./validator.js";

export function createStoryProposal(
  db,
  { projectId, briefId, runId = null, parentId = null, origin = "manual", plan, brief, priorPlan = null, lockedFields = [], allowedScope = null, targetShotId = null }
) {
  const validation = validateStoryPlan(plan, { brief, priorPlan, lockedFields, allowedScope, targetShotId });
  return withTransaction(db, () => {
    getProject(db, projectId);
    const briefRow = db.prepare("SELECT * FROM story_briefs WHERE id = ?").get(briefId);
    if (!briefRow || briefRow.project_id !== projectId) {
      throw new DomainError("NOT_FOUND", `Brief '${briefId}' not found in project '${projectId}'.`, 404);
    }
    if (parentId) {
      const parent = db.prepare("SELECT project_id FROM story_proposals WHERE id = ?").get(parentId);
      if (!parent || parent.project_id !== projectId) {
        throw new DomainError("FORBIDDEN", "Parent proposal must belong to the same project.", 403);
      }
    }
    const nextRev = Number(
      db.prepare("SELECT COALESCE(MAX(revision), 0) + 1 AS n FROM story_proposals WHERE project_id = ?").get(projectId).n
    );
    const id = randomUUID();
    const ts = nowIso();
    const planJson = canonicalizeJson(plan);
    const planHash = sha256Canonical(plan);
    const status = validation.valid ? "valid" : "invalid";

    db.prepare(
      "INSERT INTO story_proposals(id, project_id, brief_id, run_id, parent_id, revision, origin, plan_json, plan_hash, validation_json, status, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(id, projectId, briefId, runId, parentId, nextRev, origin, planJson, planHash, JSON.stringify(validation), status, ts);

    return db.prepare("SELECT * FROM story_proposals WHERE id = ?").get(id);
  });
}

export function listStoryProposals(db, projectId) {
  getProject(db, projectId);
  return db.prepare("SELECT * FROM story_proposals WHERE project_id = ? ORDER BY revision DESC").all(projectId);
}

export function applyStoryProposal(
  db,
  { projectId, proposalId, expectedProjectVersion, planHash, mode = "append", requestKey }
) {
  if (mode !== "append") {
    throw new DomainError("INVALID_INPUT", `Unsupported apply mode '${mode}'.`, 400);
  }
  if (!requestKey || typeof requestKey !== "string") {
    throw new DomainError("INVALID_INPUT", "requestKey is required for idempotent proposal apply.", 400);
  }

  return withTransaction(db, () => {
    const project = getProject(db, projectId);
    const proposal = db.prepare("SELECT * FROM story_proposals WHERE id = ?").get(proposalId);
    if (!proposal || proposal.project_id !== projectId) {
      throw new DomainError("NOT_FOUND", `Proposal '${proposalId}' not found in project '${projectId}'.`, 404);
    }

    const requestHash = sha256Canonical({ projectId, proposalId, planHash, mode });

    // Idempotent replay check
    const existingApp = db
      .prepare("SELECT * FROM story_applications WHERE project_id = ? AND request_key = ?")
      .get(projectId, requestKey);
    if (existingApp) {
      if (existingApp.request_hash !== requestHash) {
        throw new DomainError("CONFLICT", "Idempotency key reused with different apply payload.", 409);
      }
      return {
        replayed: true,
        applicationId: existingApp.id,
        previousProjectVersion: existingApp.previous_project_version,
        resultingProjectVersion: existingApp.resulting_project_version,
        mapping: JSON.parse(existingApp.mapping_json)
      };
    }

    if (proposal.status !== "valid" && proposal.status !== "applied") {
      throw new DomainError("INVALID_PROPOSAL", "Only validated proposals can be applied to the storyboard.", 422);
    }
    if (planHash && proposal.plan_hash !== planHash) {
      throw new DomainError("CONFLICT", "Proposal plan_hash mismatch.", 409);
    }
    if (expectedProjectVersion !== undefined && project.version !== expectedProjectVersion) {
      throw new DomainError(
        "CONFLICT",
        `Stale project version: expected ${expectedProjectVersion}, actual ${project.version}.`,
        409
      );
    }

    if (proposal.status === "applied") {
      throw new DomainError("CONFLICT", "This revision was already applied. Create a new revision to append again.", 409);
    }
    if (project.archived_at) throw new DomainError("CONFLICT", "Restore this project before applying a proposal.", 409);
    const plan = JSON.parse(proposal.plan_json);
    const ts = nowIso();
    const mapping = {
      proposalId: proposal.id,
      proposalRevision: proposal.revision,
      origin: proposal.origin,
      characters: {},
      environments: {},
      scenes: {},
      shots: {}
    };

    // Map characters (upsert-safe by name or append with provenance placeholder metadata; NEVER creates fake assets)
    for (const ch of plan.characters ?? []) {
      const existingChar = db
        .prepare("SELECT * FROM characters WHERE project_id = ? AND name = ?")
        .get(projectId, ch.name);
      if (existingChar) {
        mapping.characters[ch.id] = existingChar.id;
      } else {
        const charId = randomUUID();
        const desc = `${ch.appearance}; Wardrobe: ${ch.wardrobe}; Personality: ${ch.personality}`;
        db.prepare(
          "INSERT INTO characters(id, project_id, name, description, voice_preference, version, archived_at, created_at) VALUES(?, ?, ?, ?, ?, 1, NULL, ?)"
        ).run(charId, projectId, ch.name, desc, ch.voice, ts);
        mapping.characters[ch.id] = charId;
      }
    }

    for (const env of plan.environments ?? []) {
      mapping.environments[env.id] = {
        placeholder: true,
        name: env.name,
        description: env.description,
        lighting: env.lighting,
        props: env.props,
        image_prompt: env.image_prompt
      };
    }

    // Append scenes after existing scenes to preserve prior scenes & selected takes
    const startSceneOrd = Number(
      db.prepare("SELECT COALESCE(MAX(ordinal), -1) + 1 AS n FROM scenes WHERE project_id = ?").get(projectId).n
    );

    for (let sIdx = 0; sIdx < (plan.scenes ?? []).length; sIdx++) {
      const sc = plan.scenes[sIdx];
      const sceneId = randomUUID();
      db.prepare(
        "INSERT INTO scenes(id, project_id, ordinal, title, script, version) VALUES(?, ?, ?, ?, ?, 1)"
      ).run(sceneId, projectId, startSceneOrd + sIdx, sc.title, sc.summary || "", );
      mapping.scenes[sc.id] = sceneId;

      for (let shIdx = 0; shIdx < (sc.shots ?? []).length; shIdx++) {
        const sh = sc.shots[shIdx];
        const shotId = randomUUID();
        const revId = randomUUID();

        db.prepare(
          "INSERT INTO shots(id, scene_id, ordinal, title, active_revision_id, selected_take_id, version, archived_at) VALUES(?, ?, ?, ?, NULL, NULL, 1, NULL)"
        ).run(shotId, sceneId, shIdx, sh.title);

        const params = {
          duration_ms: sh.duration_ms,
          framing: sh.framing,
          camera: sh.camera,
          action: sh.action,
          visuals: sh.visuals,
          audio: sh.audio,
          storyboard_image_prompt: sh.storyboard_image_prompt,
          mode_suggestion: sh.mode_suggestion,
          model_suggestion: sh.model_suggestion ?? null,
          source_shot_draft_id: sh.source_shot_id ?? null,
          source_shot_id: sh.source_shot_id ? (mapping.shots[sh.source_shot_id] ?? null) : null,
          reference_requirements: sh.reference_requirements,
          placeholder_assets: {
            storyboard_still_generated: false,
            character_prompts: (sh.character_ids ?? []).map((cid) => {
              const c = (plan.characters ?? []).find((x) => x.id === cid);
              return c ? { draftId: cid, characterId: mapping.characters[cid], prompt: c.character_sheet_prompt } : null;
            }).filter(Boolean),
            environment_prompts: (sh.environment_ids ?? []).map((eid) => {
              const e = (plan.environments ?? []).find((x) => x.id === eid);
              return e ? { draftId: eid, name: e.name, prompt: e.image_prompt } : null;
            }).filter(Boolean)
          },
          provenance: {
            proposalId: proposal.id,
            proposalRevision: proposal.revision,
            origin: proposal.origin,
            draftShotId: sh.id
          }
        };

        db.prepare(
          "INSERT INTO shot_revisions(id, shot_id, revision, operation, prompt, params_json, created_at) VALUES(?, ?, 1, ?, ?, ?, ?)"
        ).run(revId, shotId, sh.mode_suggestion, sh.prompt, JSON.stringify(params), ts);

        db.prepare("UPDATE shots SET active_revision_id = ? WHERE id = ?").run(revId, shotId);

        // Attach character refs via internal UUIDs (no nonexistent asset rows)
        let refOrd = 0;
        for (const cid of sh.character_ids ?? []) {
          const internalCharId = mapping.characters[cid];
          if (internalCharId) {
            const cRow = db.prepare("SELECT version FROM characters WHERE id = ?").get(internalCharId);
            db.prepare(
              "INSERT INTO shot_refs(revision_id, ordinal, asset_id, character_id, character_version, role) VALUES(?, ?, NULL, ?, ?, 'character')"
            ).run(revId, refOrd++, internalCharId, cRow.version);
          }
        }

        mapping.shots[sh.id] = shotId;
      }
    }

    const resultingVersion = project.version + 1;
    const upd = db
      .prepare("UPDATE projects SET script = CASE WHEN length(trim(script))=0 THEN ? ELSE script END, version = ?, updated_at = ? WHERE id = ? AND version = ?")
      .run(plan.script || "", resultingVersion, ts, projectId, project.version);
    if (upd.changes !== 1) {
      throw new DomainError("CONFLICT", "Project modified concurrently during proposal apply.", 409);
    }

    db.prepare("UPDATE story_proposals SET status = 'applied' WHERE id = ?").run(proposal.id);

    const appId = randomUUID();
    db.prepare(
      "INSERT INTO story_applications(id, project_id, proposal_id, request_key, request_hash, mode, previous_project_version, resulting_project_version, mapping_json, applied_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(appId, projectId, proposal.id, requestKey, requestHash, mode, project.version, resultingVersion, JSON.stringify(mapping), ts);

    db.prepare(
      "INSERT INTO audit_events(id, actor, event_type, entity_id, summary_json, created_at) VALUES(?, 'operator', 'story_proposal.applied', ?, ?, ?)"
    ).run(randomUUID(), proposal.id, JSON.stringify({ projectId, mode, resultingVersion }), ts);

    return {
      replayed: false,
      applicationId: appId,
      previousProjectVersion: project.version,
      resultingProjectVersion: resultingVersion,
      mapping
    };
  });
}

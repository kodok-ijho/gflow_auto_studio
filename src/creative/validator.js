import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { canonicalizeJson, sha256Canonical } from "./canonical-json.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const STORY_PLAN_SCHEMA = JSON.parse(
  readFileSync(resolve(REPO_ROOT, "contracts/story-plan.schema.json"), "utf8")
);

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateSchemaFn = ajv.compile(STORY_PLAN_SCHEMA);

const SECTION_TO_KEYS = {
  story: ["title", "synopsis", "story_beats", "script"],
  characters: ["characters"],
  environments: ["environments"],
  storyboard: ["scenes"],
  production: ["scenes", "assumptions", "warnings"]
};

const FORBIDDEN_INJECTION_RE = /<script\b|javascript:|file:\/\/\/|\b(?:flow_agent_respond|flow_generate)\b/i;

export function validateCreativeBrief(brief) {
  const errors = [];
  if (!brief || typeof brief !== "object" || Array.isArray(brief)) {
    return { valid: false, errors: [{ code: "invalid_brief", message: "Brief must be a JSON object." }] };
  }
  if (brief.schema_version !== 1) {
    errors.push({ code: "schema_version", message: "brief.schema_version must equal 1." });
  }
  if (typeof brief.prompt !== "string" || brief.prompt.trim().length === 0 || brief.prompt.length > 16000) {
    errors.push({ code: "prompt", message: "brief.prompt must be 1..16000 non-empty characters." });
  }
  if (brief.aspect !== "16:9" && brief.aspect !== "9:16") {
    errors.push({ code: "aspect", message: "brief.aspect must be '16:9' or '9:16'." });
  }
  if (!Number.isInteger(brief.target_duration_ms) || brief.target_duration_ms < 1000 || brief.target_duration_ms > 1800000) {
    errors.push({ code: "target_duration_ms", message: "brief.target_duration_ms must be integer 1000..1800000." });
  }
  if (typeof brief.language !== "string" || brief.language.trim().length < 2 || brief.language.length > 40) {
    errors.push({ code: "language", message: "brief.language must be 2..40 characters." });
  }
  if (brief.constraints !== undefined) {
    if (!Array.isArray(brief.constraints) || brief.constraints.some((c) => typeof c !== "string" || c.length > 500)) {
      errors.push({ code: "constraints", message: "brief.constraints must be an array of strings <= 500 chars." });
    }
  }
  return { valid: errors.length === 0, errors };
}

function expandAllowedKeys(allowedScope) {
  const allowed = new Set();
  for (const item of allowedScope) {
    if (SECTION_TO_KEYS[item]) {
      for (const k of SECTION_TO_KEYS[item]) allowed.add(k);
    } else {
      allowed.add(item);
    }
  }
  return allowed;
}

function checkStringsSafe(value, path, errors) {
  if (typeof value === "string") {
    if (FORBIDDEN_INJECTION_RE.test(value)) {
      errors.push({ code: "unsafe_content", path, message: `Forbidden script/tool directive in ${path}.` });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => checkStringsSafe(item, `${path}[${idx}]`, errors));
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      checkStringsSafe(v, path ? `${path}.${k}` : k, errors);
    }
  }
}

export function validateStoryPlan(plan, { brief, priorPlan = null, lockedFields = [], allowedScope = null, targetShotId = null } = {}) {
  const errors = [];

  if (!validateSchemaFn(plan)) {
    for (const err of validateSchemaFn.errors ?? []) {
      errors.push({
        code: "schema_validation",
        path: err.instancePath || "/",
        message: `${err.keyword}: ${err.message}`
      });
    }
    return { valid: false, errors };
  }

  checkStringsSafe(plan, "", errors);

  if (brief) {
    if (plan.aspect !== brief.aspect) {
      errors.push({ code: "aspect", path: "/aspect", message: `Plan aspect '${plan.aspect}' does not match brief '${brief.aspect}'.` });
    }
    if (plan.language !== brief.language) {
      errors.push({ code: "language", path: "/language", message: `Plan language '${plan.language}' does not match brief '${brief.language}'.` });
    }
    if (plan.target_duration_ms !== brief.target_duration_ms) {
      errors.push({ code: "target", path: "/target_duration_ms", message: "Plan target_duration_ms does not match brief." });
    }
  }

  const characterIds = new Set(plan.characters.map((c) => c.id));
  const environmentIds = new Set(plan.environments.map((e) => e.id));
  const allIds = [
    ...plan.characters.map((c) => c.id),
    ...plan.environments.map((e) => e.id),
    ...plan.scenes.map((s) => s.id)
  ];

  const seenShots = new Set();
  let totalDurationMs = 0;

  for (let sIdx = 0; sIdx < plan.scenes.length; sIdx++) {
    const scene = plan.scenes[sIdx];
    if (scene.ordinal !== sIdx) {
      errors.push({ code: "scene_order", path: `/scenes/${sIdx}/ordinal`, message: `Expected scene ordinal ${sIdx}, got ${scene.ordinal}.` });
    }

    for (let shIdx = 0; shIdx < scene.shots.length; shIdx++) {
      const shot = scene.shots[shIdx];
      const basePath = `/scenes/${sIdx}/shots/${shIdx}`;
      if (shot.ordinal !== shIdx) {
        errors.push({ code: "shot_order", path: `${basePath}/ordinal`, message: `Expected shot ordinal ${shIdx}, got ${shot.ordinal}.` });
      }
      for (const cid of shot.character_ids) {
        if (!characterIds.has(cid)) {
          errors.push({ code: "character_ref", path: `${basePath}/character_ids`, message: `Unknown character id '${cid}'.` });
        }
      }
      for (const eid of shot.environment_ids) {
        if (!environmentIds.has(eid)) {
          errors.push({ code: "environment_ref", path: `${basePath}/environment_ids`, message: `Unknown environment id '${eid}'.` });
        }
      }

      if (shot.source_shot_id !== undefined) {
        if (!seenShots.has(shot.source_shot_id)) {
          errors.push({
            code: "nonprior_source",
            path: `${basePath}/source_shot_id`,
            message: `source_shot_id '${shot.source_shot_id}' must reference an earlier shot.`
          });
        }
      }

      if (shot.mode_suggestion === "native_extend" || shot.mode_suggestion === "frame_chain") {
        if (!shot.source_shot_id) {
          errors.push({
            code: "missing_source",
            path: `${basePath}/source_shot_id`,
            message: `mode_suggestion '${shot.mode_suggestion}' requires source_shot_id.`
          });
        }
        const requiredRole = shot.mode_suggestion === "native_extend" ? "source_video" : "first_frame";
        const hasRole = shot.reference_requirements.some((r) => r.role === requiredRole);
        if (!hasRole) {
          errors.push({
            code: "source_role",
            path: `${basePath}/reference_requirements`,
            message: `mode_suggestion '${shot.mode_suggestion}' requires reference_requirements role '${requiredRole}'.`
          });
        }
      }

      for (let rIdx = 0; rIdx < shot.reference_requirements.length; rIdx++) {
        const ref = shot.reference_requirements[rIdx];
        if (ref.draft_entity_id) {
          const inChars = characterIds.has(ref.draft_entity_id);
          const inEnvs = environmentIds.has(ref.draft_entity_id);
          if (!inChars && !inEnvs) {
            errors.push({
              code: "reference_entity",
              path: `${basePath}/reference_requirements/${rIdx}`,
              message: `draft_entity_id '${ref.draft_entity_id}' does not exist in characters or environments.`
            });
          } else if (ref.role === "character" && !inChars) {
            errors.push({
              code: "reference_type",
              path: `${basePath}/reference_requirements/${rIdx}`,
              message: `Role 'character' must reference a character draft ID, got '${ref.draft_entity_id}'.`
            });
          } else if (ref.role === "background" && !inEnvs) {
            errors.push({
              code: "reference_type",
              path: `${basePath}/reference_requirements/${rIdx}`,
              message: `Role 'background' must reference an environment draft ID, got '${ref.draft_entity_id}'.`
            });
          }
        }
      }

      seenShots.add(shot.id);
      allIds.push(shot.id);
      totalDurationMs += shot.duration_ms;
    }
  }

  if (seenShots.size > 40) {
    errors.push({ code: "shot_cap", message: `Total shots (${seenShots.size}) exceeds maximum 40.` });
  }
  if (allIds.length !== new Set(allIds).size) {
    errors.push({ code: "duplicate_id", message: "Draft IDs must be globally unique across characters, environments, scenes, and shots." });
  }

  const targetMs = brief ? brief.target_duration_ms : plan.target_duration_ms;
  const tolerance = Math.max(2000, targetMs * 0.1);
  if (Math.abs(totalDurationMs - targetMs) > tolerance) {
    errors.push({
      code: "duration",
      message: `Total shot duration (${totalDurationMs}ms) exceeds tolerance (±${tolerance}ms) of target (${targetMs}ms).`
    });
  }

  if (priorPlan) {
    for (const lockedKey of lockedFields) {
      if (canonicalizeJson(plan[lockedKey]) !== canonicalizeJson(priorPlan[lockedKey])) {
        errors.push({
          code: "locked_field",
          path: `/${lockedKey}`,
          message: `Locked field '${lockedKey}' was modified during refinement.`
        });
      }
    }
    if (targetShotId) {
      const mask = (value) => value.scenes.map((scene) => ({
        ...scene,
        shots: scene.shots.map((shot) => shot.id === targetShotId ? { id: targetShotId } : shot)
      }));
      if (canonicalizeJson(mask(plan)) !== canonicalizeJson(mask(priorPlan))) {
        errors.push({ code: "outside_scope", path: "/scenes", message: "Only the selected shot can change." });
      }
    }
    if (allowedScope && allowedScope.length > 0) {
      const allowedKeys = expandAllowedKeys(allowedScope);
      const allKeys = new Set([...Object.keys(plan), ...Object.keys(priorPlan)]);
      for (const key of allKeys) {
        if (!allowedKeys.has(key) && canonicalizeJson(plan[key]) !== canonicalizeJson(priorPlan[key])) {
          errors.push({
            code: "outside_scope",
            path: `/${key}`,
            message: `Field '${key}' changed outside allowed refinement scope.`
          });
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    totalDurationMs,
    shotCount: seenShots.size,
    planHash: sha256Canonical(plan)
  };
}

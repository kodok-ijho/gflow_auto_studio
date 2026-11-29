import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  canonicalizeJson,
  sha256Canonical,
  strictParseJsonObject
} from "../../src/creative/canonical-json.js";
import {
  validateCreativeBrief,
  validateStoryPlan
} from "../../src/creative/validator.js";

const SAMPLE_BRIEF = JSON.parse(readFileSync("examples/story-brief.example.json", "utf8"));
const SAMPLE_PLAN = JSON.parse(readFileSync("examples/story-plan.example.json", "utf8"));

const clone = (v) => JSON.parse(JSON.stringify(v));

test("UC-P0-06: validates example brief and StoryPlan fixtures canonically", () => {
  const briefRes = validateCreativeBrief(SAMPLE_BRIEF);
  assert.equal(briefRes.valid, true, JSON.stringify(briefRes.errors));

  const planRes = validateStoryPlan(SAMPLE_PLAN, { brief: SAMPLE_BRIEF });
  assert.equal(planRes.valid, true, JSON.stringify(planRes.errors));
  assert.equal(planRes.totalDurationMs, 31000);
  assert.equal(planRes.shotCount, 4);
  assert.equal(planRes.planHash, sha256Canonical(SAMPLE_PLAN));
  assert.equal(canonicalizeJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test("UC-P0-06: strictParseJsonObject accepts single fenced block and rejects duplicate keys, multi-fence, oversize, and non-objects", () => {
  const bare = strictParseJsonObject(JSON.stringify(SAMPLE_PLAN));
  assert.equal(bare.title, SAMPLE_PLAN.title);

  const fenced = strictParseJsonObject(`\`\`\`json\n${JSON.stringify(SAMPLE_PLAN)}\n\`\`\``);
  assert.equal(fenced.title, SAMPLE_PLAN.title);

  // Duplicate key at root
  assert.throws(() => strictParseJsonObject('{"schema_version":1,"schema_version":1}'), /duplicate_key/);
  // Duplicate key nested inside object
  assert.throws(() => strictParseJsonObject('{"a":{"x":1,"x":2}}'), /duplicate_key/);
  // Duplicate key inside array element object
  assert.throws(() => strictParseJsonObject('{"items":[{"id":"a","id":"b"}]}'), /duplicate_key/);
  // Multiple fenced JSON blocks
  assert.throws(() => strictParseJsonObject("```json\n{\"a\":1}\n```\n```json\n{\"b\":2}\n```"));
  // Extra prose around fence
  assert.throws(() => strictParseJsonObject("Here is your plan:\n```json\n{\"a\":1}\n```"));
  // Oversize payload (>60,000 chars)
  assert.throws(() => strictParseJsonObject(`{"pad":"${"x".repeat(60001)}"}`), /response_size/);
  // Non-object top-level JSON
  assert.throws(() => strictParseJsonObject("[1,2,3]"), /not_object/);
  // Non-JSON numbers
  assert.throws(() => strictParseJsonObject('{"n":NaN}'));
});

test("UC-P0-06: validateStoryPlan rejects schema violations, cross-category duplicate IDs, non-prior source, wrong roles, and duration mismatch", () => {
  // 1. Unknown extra property (schema additionalProperties: false)
  const extraProp = clone(SAMPLE_PLAN);
  extraProp.tool_call = "generate_video";
  assert.equal(validateStoryPlan(extraProp, { brief: SAMPLE_BRIEF }).valid, false);

  // 2. Cross-category duplicate draft ID
  const dupId = clone(SAMPLE_PLAN);
  dupId.environments[0].id = dupId.characters[0].id;
  const dupRes = validateStoryPlan(dupId, { brief: SAMPLE_BRIEF });
  assert.equal(dupRes.valid, false);
  assert.ok(dupRes.errors.some((e) => e.code === "duplicate_id"));

  // 3. Forward / self source_shot_id reference (cycle/non-prior)
  const forwardSource = clone(SAMPLE_PLAN);
  forwardSource.scenes[0].shots[0].source_shot_id = "shot_2";
  const fwdRes = validateStoryPlan(forwardSource, { brief: SAMPLE_BRIEF });
  assert.equal(fwdRes.valid, false);
  assert.ok(fwdRes.errors.some((e) => e.code === "nonprior_source"));

  // 4. native_extend missing source_video role
  const badExtend = clone(SAMPLE_PLAN);
  badExtend.scenes[0].shots[1].reference_requirements = [];
  const extRes = validateStoryPlan(badExtend, { brief: SAMPLE_BRIEF });
  assert.equal(extRes.valid, false);
  assert.ok(extRes.errors.some((e) => e.code === "source_role"));

  // 5. Wrong draft_entity_id role type (background pointing to character)
  const badRole = clone(SAMPLE_PLAN);
  badRole.scenes[0].shots[0].reference_requirements[1].draft_entity_id = "char_student";
  const roleRes = validateStoryPlan(badRole, { brief: SAMPLE_BRIEF });
  assert.equal(roleRes.valid, false);
  assert.ok(roleRes.errors.some((e) => e.code === "reference_type"));

  // 6. Duration outside max(2000, 10%) tolerance
  const badDuration = clone(SAMPLE_PLAN);
  badDuration.scenes[0].shots[0].duration_ms = 20000;
  const durRes = validateStoryPlan(badDuration, { brief: SAMPLE_BRIEF });
  assert.equal(durRes.valid, false);
  assert.ok(durRes.errors.some((e) => e.code === "duration"));

  // 7. Aspect mismatch against brief
  const badAspect = clone(SAMPLE_PLAN);
  badAspect.aspect = "9:16";
  const aspRes = validateStoryPlan(badAspect, { brief: SAMPLE_BRIEF });
  assert.equal(aspRes.valid, false);
  assert.ok(aspRes.errors.some((e) => e.code === "aspect"));
});

test("UC-P0-06: validateStoryPlan enforces lockedFields and allowedScope during scoped refinement", () => {
  const refined = clone(SAMPLE_PLAN);
  refined.scenes[0].shots[0].title = "Pembuka Revisi";

  const ok = validateStoryPlan(refined, {
    brief: SAMPLE_BRIEF,
    priorPlan: SAMPLE_PLAN,
    lockedFields: ["characters", "script"],
    allowedScope: ["storyboard"]
  });
  assert.equal(ok.valid, true, JSON.stringify(ok.errors));

  // Mutating a locked field fails
  const badLock = clone(refined);
  badLock.characters[0].wardrobe = "Jaket merah";
  const lockRes = validateStoryPlan(badLock, {
    brief: SAMPLE_BRIEF,
    priorPlan: SAMPLE_PLAN,
    lockedFields: ["characters"],
    allowedScope: ["storyboard", "characters"]
  });
  assert.equal(lockRes.valid, false);
  assert.ok(lockRes.errors.some((e) => e.code === "locked_field"));

  // Mutating outside allowedScope fails
  const badScope = clone(refined);
  badScope.synopsis = "Sinopsis diubah di luar scope";
  const scopeRes = validateStoryPlan(badScope, {
    brief: SAMPLE_BRIEF,
    priorPlan: SAMPLE_PLAN,
    allowedScope: ["storyboard"]
  });
  assert.equal(scopeRes.valid, false);
  assert.ok(scopeRes.errors.some((e) => e.code === "outside_scope"));
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../../src/infrastructure/db.js";
import { createProject } from "../../src/domain/projects.js";
import { createScene, createShot, getBoard } from "../../src/domain/boards.js";
import { createStoryBrief } from "../../src/creative/briefs.js";
import { applyStoryProposal, createStoryProposal, listStoryProposals } from "../../src/creative/proposals.js";

const SAMPLE_BRIEF = JSON.parse(readFileSync("examples/story-brief.example.json", "utf8"));
const SAMPLE_PLAN = JSON.parse(readFileSync("examples/story-plan.example.json", "utf8"));

test("UC-P1-06: migrate v1->v2->v3 preserving existing board/takes, persist immutable brief/proposals, atomic idempotent apply", () => {
  const dir = mkdtempSync(join(tmpdir(), "p1-creative-"));
  const dbPath = join(dir, "studio.sqlite3");
  try {
    // Start from v1 DB with existing scene/shot/take
    runMigrations(dbPath, { targetVersion: 1 });
    let db = openStudioDb(dbPath);
    const proj = createProject(db, { title: "Existing Film", aspect: "16:9", targetMs: 31000 });
    const oldScene = createScene(db, { projectId: proj.id, title: "Existing Scene" });
    const oldShot = createShot(db, { projectId: proj.id, sceneId: oldScene.id, title: "Old Shot", operation: "t2v", prompt: "Keep me" });
    db.close();

    // Migrate v1 -> v2 -> v3 additively
    assert.equal(runMigrations(dbPath, { targetVersion: 2 }).version, 2);
    assert.equal(runMigrations(dbPath, { targetVersion: 3 }).version, 3);

    db = openStudioDb(dbPath);
    // Create brief + proposal v1 & v2
    const brief = createStoryBrief(db, { projectId: proj.id, brief: SAMPLE_BRIEF });
    const prop1 = createStoryProposal(db, { projectId: proj.id, briefId: brief.id, origin: "mock", plan: SAMPLE_PLAN, brief: SAMPLE_BRIEF });
    const planV2 = JSON.parse(JSON.stringify(SAMPLE_PLAN));
    planV2.title = "Lingkungan Bersih v2";
    const prop2 = createStoryProposal(db, { projectId: proj.id, briefId: brief.id, parentId: prop1.id, origin: "manual", plan: planV2, brief: SAMPLE_BRIEF });

    assert.equal(prop1.revision, 1);
    assert.equal(prop2.revision, 2);
    assert.equal(prop2.parent_id, prop1.id);
    // Board NOT mutated before explicit Apply
    assert.equal(getBoard(db, proj.id).scenes.length, 1);

    // Apply v2 atomically (default append preserves old scene & shot)
    const applied1 = applyStoryProposal(db, {
      projectId: proj.id,
      proposalId: prop2.id,
      expectedProjectVersion: proj.version,
      planHash: prop2.plan_hash,
      requestKey: "apply-req-1"
    });
    assert.equal(applied1.replayed, false);
    assert.equal(applied1.resultingProjectVersion, proj.version + 1);

    // Replay with same requestKey returns exact mapping without duplicating scenes
    const applied2 = applyStoryProposal(db, {
      projectId: proj.id,
      proposalId: prop2.id,
      expectedProjectVersion: proj.version,
      planHash: prop2.plan_hash,
      requestKey: "apply-req-1"
    });
    assert.equal(applied2.replayed, true);
    assert.deepEqual(applied2.mapping, applied1.mapping);

    // No nonexistent assets or render jobs created during Apply
    assert.equal(db.prepare("SELECT count(*) AS c FROM assets").get().c, 0);
    assert.equal(db.prepare("SELECT count(*) AS c FROM jobs").get().c, 0);

    db.close();

    // Restart: reopen DB and verify existing scene + applied scenes & revisions survived
    db = openStudioDb(dbPath);
    const board = getBoard(db, proj.id);
    assert.equal(board.scenes.length, 2);
    assert.equal(board.scenes[0].shots[0].id, oldShot.id);
    assert.equal(board.scenes[1].shots.length, 4);
    assert.equal(listStoryProposals(db, proj.id).length, 2);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../../src/infrastructure/db.js";
import {
  archiveProject,
  createProject,
  getProject,
  listProjects,
  restoreProject,
  updateProject
} from "../../src/domain/projects.js";
import {
  createScene,
  createShot,
  duplicateShot,
  getBoard,
  patchShot,
  reorderShots
} from "../../src/domain/boards.js";

test("UC-P1-01: project lifecycle create, rename, archive/restore, isolation, restart & idempotent migration", () => {
  const dir = mkdtempSync(join(tmpdir(), "p1-proj-"));
  const dbPath = join(dir, "studio.sqlite3");
  try {
    runMigrations(dbPath, { targetVersion: 3 });
    // Migrations must be idempotent when re-run
    assert.equal(runMigrations(dbPath, { targetVersion: 3 }).version, 3);

    let db = openStudioDb(dbPath);
    const p1 = createProject(db, { title: "Film A", aspect: "16:9", targetMs: 31000, budgetCredits: 50 });
    const p2 = createProject(db, { title: "Film B", aspect: "9:16", targetMs: 15000 });
    assert.notEqual(p1.id, p2.id);
    assert.equal(p1.version, 1);

    const renamed = updateProject(db, p1.id, { title: "Film A Revised", expectedVersion: 1 });
    assert.equal(renamed.title, "Film A Revised");
    assert.equal(renamed.version, 2);

    // Stale version rejected with 409 CONFLICT
    assert.throws(
      () => updateProject(db, p1.id, { title: "Stale", expectedVersion: 1 }),
      (err) => err.status === 409 && err.code === "CONFLICT"
    );

    // Archive is non-destructive and reversible
    const archived = archiveProject(db, p1.id);
    assert.ok(archived.archived_at);
    assert.equal(listProjects(db).length, 1);
    assert.equal(listProjects(db, { includeArchived: true }).length, 2);

    const restored = restoreProject(db, p1.id);
    assert.equal(restored.archived_at, null);
    db.close();

    // Restart: reopen DB and confirm stable IDs & data separation
    db = openStudioDb(dbPath);
    const loaded1 = getProject(db, p1.id);
    const loaded2 = getProject(db, p2.id);
    assert.equal(loaded1.title, "Film A Revised");
    assert.equal(loaded2.title, "Film B");
    assert.equal(loaded1.aspect, "16:9");
    assert.equal(loaded2.aspect, "9:16");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UC-P1-02: board scenes/shots reorder, duplicate, immutable revisions, stale version 409, and project isolation", () => {
  const dir = mkdtempSync(join(tmpdir(), "p1-board-"));
  const dbPath = join(dir, "studio.sqlite3");
  try {
    runMigrations(dbPath, { targetVersion: 3 });
    const db = openStudioDb(dbPath);

    const p1 = createProject(db, { title: "Board Project", aspect: "16:9" });
    const p2 = createProject(db, { title: "Other Project", aspect: "16:9" });
    const s1 = createScene(db, { projectId: p1.id, title: "Scene 1" });

    const sh1 = createShot(db, { projectId: p1.id, sceneId: s1.id, title: "Shot 1", operation: "t2v", prompt: "Prompt v1" });
    const sh2 = createShot(db, { projectId: p1.id, sceneId: s1.id, title: "Shot 2", operation: "i2v", prompt: "Prompt 2" });
    const sh3 = duplicateShot(db, { projectId: p1.id, shotId: sh1.id });

    assert.equal(sh1.ordinal, 0);
    assert.equal(sh2.ordinal, 1);
    assert.equal(sh3.ordinal, 2);

    // Reorder atomically
    const reordered = reorderShots(db, { projectId: p1.id, sceneId: s1.id, shotIds: [sh3.id, sh1.id, sh2.id] });
    assert.deepEqual(reordered.map((s) => s.id), [sh3.id, sh1.id, sh2.id]);
    assert.deepEqual(reordered.map((s) => s.ordinal), [0, 1, 2]);

    // Edit prompt creates new immutable revision; old revision untouched
    const sh1AfterReorder = reordered.find((s) => s.id === sh1.id);
    const origRevId = sh1AfterReorder.active_revision_id;
    const updated = patchShot(db, {
      projectId: p1.id,
      shotId: sh1.id,
      expectedVersion: sh1AfterReorder.version,
      prompt: "Prompt v2 edited"
    });
    assert.equal(updated.version, sh1AfterReorder.version + 1);
    assert.notEqual(updated.active_revision_id, origRevId);

    const oldRev = db.prepare("SELECT * FROM shot_revisions WHERE id = ?").get(origRevId);
    const newRev = db.prepare("SELECT * FROM shot_revisions WHERE id = ?").get(updated.active_revision_id);
    assert.equal(oldRev.prompt, "Prompt v1");
    assert.equal(oldRev.revision, 1);
    assert.equal(newRev.prompt, "Prompt v2 edited");
    assert.equal(newRev.revision, 2);

    // Stale version patch rejected with 409
    assert.throws(
      () => patchShot(db, { projectId: p1.id, shotId: sh1.id, expectedVersion: sh1.version, prompt: "Stale edit" }),
      (err) => err.status === 409 && err.code === "CONFLICT"
    );

    // Cross-project isolation
    assert.throws(
      () => patchShot(db, { projectId: p2.id, shotId: sh1.id, expectedVersion: updated.version, prompt: "Cross project" }),
      (err) => err.status === 403 || err.status === 404
    );

    const board = getBoard(db, p1.id);
    assert.equal(board.scenes.length, 1);
    assert.equal(board.scenes[0].shots.length, 3);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

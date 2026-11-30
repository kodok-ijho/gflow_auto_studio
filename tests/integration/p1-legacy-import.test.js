import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../../src/infrastructure/db.js";
import { importLegacyStoryboard } from "../../src/domain/legacy-import.js";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex"
);

test("UC-P1-04: legacy storyboard dry-run writes nothing, valid import is idempotent, source untouched, invalid refs blocked", () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "p1-import-ws-"));
  const legacyDir = mkdtempSync(join(tmpdir(), "p1-import-src-"));
  const dbPath = join(workspaceRoot, "studio.sqlite3");

  try {
    runMigrations(dbPath, { targetVersion: 3 });
    const db = openStudioDb(dbPath);

    mkdirSync(join(legacyDir, "cast"), { recursive: true });
    writeFileSync(join(legacyDir, "cast/hero.png"), TINY_PNG);
    const validBoard = {
      title: "Legacy Film",
      aspect_ratio: "16:9",
      style: "Warm morning",
      unknown_custom_tag: "keep-in-report",
      cast: [{ name: "Hero", image: "cast/hero.png", physical: "young", clothing: "blue" }],
      scenes: [
        { number: 1, prompt: "Hero waves on porch", references: ["Hero"] },
        { number: 2, prompt: "Hero walks to garden", references: ["Hero"] }
      ]
    };
    const boardPath = join(legacyDir, "storyboard.json");
    writeFileSync(boardPath, JSON.stringify(validBoard, null, 2));
    const origBoardHash = createHash("sha256").update(readFileSync(boardPath)).digest("hex");

    // 1. Dry-run makes zero DB writes
    const dry = importLegacyStoryboard(db, { workspaceRoot, boardPath, dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.valid, true);
    assert.equal(db.prepare("SELECT count(*) AS c FROM projects").get().c, 0);

    // 2. Real import succeeds once, preserves source, records journal
    const first = importLegacyStoryboard(db, { workspaceRoot, boardPath, dryRun: false });
    assert.equal(first.replayed, false);
    assert.ok(first.projectId);
    assert.equal(first.importedShots, 2);
    assert.equal(first.importedAssets, 1);
    assert.ok(first.skippedFields.includes("unknown_custom_tag"));
    assert.equal(createHash("sha256").update(readFileSync(boardPath)).digest("hex"), origBoardHash);

    // 3. Repeat import does not duplicate project or shots
    const second = importLegacyStoryboard(db, { workspaceRoot, boardPath, dryRun: false });
    assert.equal(second.replayed, true);
    assert.equal(second.projectId, first.projectId);
    assert.equal(db.prepare("SELECT count(*) AS c FROM projects").get().c, 1);

    // 4. Invalid/escaping reference blocked in dry-run and real import
    const badBoardPath = join(legacyDir, "bad-storyboard.json");
    writeFileSync(badBoardPath, JSON.stringify({
      title: "Bad Legacy",
      aspect_ratio: "16:9",
      cast: [{ name: "Evil", image: "../../../etc/passwd" }],
      scenes: [{ number: 1, prompt: "Bad ref" }]
    }));
    const badDry = importLegacyStoryboard(db, { workspaceRoot, boardPath: badBoardPath, dryRun: true });
    assert.equal(badDry.valid, false);
    assert.throws(() => importLegacyStoryboard(db, { workspaceRoot, boardPath: badBoardPath, dryRun: false }), /invalid|traversal|missing/i);

    db.close();
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
    rmSync(legacyDir, { recursive: true, force: true });
  }
});

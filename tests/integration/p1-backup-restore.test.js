import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../../src/infrastructure/db.js";
import { createProject } from "../../src/domain/projects.js";
import { ingestAssetBuffer } from "../../src/domain/assets.js";
import { createWorkspaceBackup, restoreWorkspaceBackup } from "../../src/infrastructure/backup.js";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex"
);

test("UC-P1-05: backup excludes profiles/secrets, verifies hashes on restore, rejects corruption, and starts zero jobs", () => {
  const srcWs = mkdtempSync(join(tmpdir(), "p1-bkp-src-"));
  const bkpDir = mkdtempSync(join(tmpdir(), "p1-bkp-out-"));
  const dstWs = mkdtempSync(join(tmpdir(), "p1-bkp-dst-"));
  const corruptDstWs = mkdtempSync(join(tmpdir(), "p1-bkp-corrupt-"));

  try {
    const dbPath = join(srcWs, "studio.sqlite3");
    runMigrations(dbPath, { targetVersion: 3 });
    const db = openStudioDb(dbPath);
    const proj = createProject(db, { title: "Backup Project", aspect: "16:9" });
    const ingested = ingestAssetBuffer(db, {
      workspaceRoot: srcWs,
      projectId: proj.id,
      buffer: TINY_PNG,
      filename: "frame.png",
      declaredMime: "image/png"
    });
    db.close();

    // Place fake profile cookie & secret outside backup scope to prove exclusion
    mkdirSync(join(srcWs, "profiles/chrome-a"), { recursive: true });
    writeFileSync(join(srcWs, "profiles/chrome-a/Cookies"), "SECRET_COOKIE_DO_NOT_BACKUP");
    writeFileSync(join(srcWs, ".env"), "OPENAI_API_KEY=sk-secret-do-not-backup");

    const backup = createWorkspaceBackup({ workspaceRoot: srcWs, targetDir: bkpDir });
    assert.equal(existsSync(join(backup.backupPath, "manifest.json")), true);
    assert.equal(existsSync(join(backup.backupPath, "studio.sqlite3")), true);
    assert.equal(existsSync(join(backup.backupPath, "profiles")), false, "Browser profiles MUST be excluded from backups");
    assert.equal(existsSync(join(backup.backupPath, ".env")), false, "Secrets MUST be excluded from backups");

    // Clean restore into new workspace succeeds
    const restored = restoreWorkspaceBackup({ backupPath: backup.backupPath, targetWorkspace: dstWs });
    assert.equal(restored.restoredAssets, 1);
    assert.equal(restored.jobsStarted, 0);

    const restoredDb = openStudioDb(join(dstWs, "studio.sqlite3"));
    assert.equal(restoredDb.prepare("SELECT title FROM projects WHERE id = ?").get(proj.id).title, "Backup Project");
    assert.deepEqual(restoredDb.prepare("PRAGMA foreign_key_check").all(), []);
    restoredDb.close();

    // Corrupt an asset in backup -> restore MUST fail closed
    const assetInBackup = join(backup.backupPath, "assets", ingested.asset.relative_path);
    const origBytes = readFileSync(assetInBackup);
    writeFileSync(assetInBackup, Buffer.from("CORRUPTED_BYTES"));
    assert.throws(
      () => restoreWorkspaceBackup({ backupPath: backup.backupPath, targetWorkspace: corruptDstWs }),
      /hash mismatch|corrupt/i
    );
    // Original source workspace remains completely untouched
    assert.deepEqual(readFileSync(join(srcWs, ingested.asset.relative_path)), origBytes);
  } finally {
    rmSync(srcWs, { recursive: true, force: true });
    rmSync(bkpDir, { recursive: true, force: true });
    rmSync(dstWs, { recursive: true, force: true });
    rmSync(corruptDstWs, { recursive: true, force: true });
  }
});

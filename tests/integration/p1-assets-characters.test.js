import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../../src/infrastructure/db.js";
import { createProject } from "../../src/domain/projects.js";
import { createCharacter, attachCharacterRef, ingestAssetBuffer, resolveWorkspacePath } from "../../src/domain/assets.js";

// Valid minimal 1x1 PNG bytes
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex"
);

test("UC-P1-03: atomic asset ingest dedupes per project, attaches character refs, rejects bad MIME/oversize/symlink/traversal & cross-project links", () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "p1-assets-ws-"));
  const outsideDir = mkdtempSync(join(tmpdir(), "p1-assets-out-"));
  const dbPath = join(workspaceRoot, "studio.sqlite3");

  try {
    runMigrations(dbPath, { targetVersion: 3 });
    const db = openStudioDb(dbPath);

    const p1 = createProject(db, { title: "Asset P1", aspect: "16:9" });
    const p2 = createProject(db, { title: "Asset P2", aspect: "16:9" });

    // Ingest synthetic PNG twice in same project -> deduped to same asset ID & SHA-256
    const a1 = ingestAssetBuffer(db, {
      workspaceRoot,
      projectId: p1.id,
      buffer: TINY_PNG,
      filename: "hero.png",
      declaredMime: "image/png",
      origin: "import"
    });
    const a1Dup = ingestAssetBuffer(db, {
      workspaceRoot,
      projectId: p1.id,
      buffer: TINY_PNG,
      filename: "hero-copy.png",
      declaredMime: "image/png",
      origin: "import"
    });
    assert.equal(a1.deduplicated, false);
    assert.equal(a1Dup.deduplicated, true);
    assert.equal(a1.asset.id, a1Dup.asset.id);
    assert.equal(a1.asset.sha256.length, 64);

    // Character creation & same-project ref attach
    const char1 = createCharacter(db, { projectId: p1.id, name: "Siswa Demo", description: "Seragam biru" });
    attachCharacterRef(db, { projectId: p1.id, characterId: char1.id, assetId: a1.asset.id, role: "character", ordinal: 0 });

    // Cross-project asset attachment MUST be rejected
    const char2 = createCharacter(db, { projectId: p2.id, name: "Other Char", description: "Lain" });
    assert.throws(
      () => attachCharacterRef(db, { projectId: p2.id, characterId: char2.id, assetId: a1.asset.id, role: "character", ordinal: 0 }),
      /cross-project|same project|not found/i
    );

    // Invalid MIME / spoofed executable bytes rejected
    assert.throws(
      () => ingestAssetBuffer(db, {
        workspaceRoot,
        projectId: p1.id,
        buffer: Buffer.from("#!/bin/sh\nrm -rf /\n"),
        filename: "evil.png",
        declaredMime: "image/png",
        origin: "import"
      }),
      /MIME|signature|unsupported/i
    );

    // Oversized file rejected
    assert.throws(
      () => ingestAssetBuffer(db, {
        workspaceRoot,
        projectId: p1.id,
        buffer: TINY_PNG,
        filename: "too-big.png",
        declaredMime: "image/png",
        maxBytes: 10
      }),
      /oversize|exceeds/i
    );

    // Path traversal & symlink escape rejected
    assert.throws(() => resolveWorkspacePath(workspaceRoot, "../../etc/passwd"), /traversal|outside workspace/i);
    const secretOutside = join(outsideDir, "secret.txt");
    writeFileSync(secretOutside, "secret");
    const symPath = join(workspaceRoot, "escape-link.png");
    symlinkSync(secretOutside, symPath);
    assert.throws(() => resolveWorkspacePath(workspaceRoot, "escape-link.png"), /symlink|outside workspace/i);

    db.close();
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { openStudioDb } from "./db.js";
import { DomainError, nowIso } from "../domain/errors.js";
import { resolveWorkspacePath } from "../domain/assets.js";

const SUPPORTED_MAX_SCHEMA_VERSION = 3;

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function createWorkspaceBackup({ workspaceRoot, targetDir }) {
  const srcDbPath = join(workspaceRoot, "studio.sqlite3");
  if (!existsSync(srcDbPath)) {
    throw new DomainError("NOT_FOUND", `Workspace database not found at '${srcDbPath}'.`, 404);
  }

  const backupId = `backup-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const backupPath = resolve(targetDir, backupId);
  mkdirSync(join(backupPath, "assets"), { recursive: true });

  const snapshotDbPath = join(backupPath, "studio.sqlite3");
  const db = openStudioDb(srcDbPath);
  let schemaVersion = 0;
  let assetRows = [];
  try {
    schemaVersion = Number(db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations").get().v);
    assetRows = db.prepare("SELECT id, project_id, relative_path, sha256, bytes FROM assets").all();
    // Consistent online SQLite snapshot via VACUUM INTO (never raw WAL file copy)
    const escapedPath = snapshotDbPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escapedPath}';`);
  } finally {
    db.close();
  }

  const assetEntries = [];
  for (const row of assetRows) {
    const absSrc = resolveWorkspacePath(workspaceRoot, row.relative_path);
    const actualHash = sha256File(absSrc);
    if (actualHash !== row.sha256) {
      throw new DomainError("CORRUPT_ASSET", `Source asset hash mismatch for '${row.relative_path}'.`, 500);
    }
    const dstAsset = join(backupPath, "assets", row.relative_path);
    mkdirSync(dirname(dstAsset), { recursive: true });
    copyFileSync(absSrc, dstAsset);
    assetEntries.push({
      id: row.id,
      project_id: row.project_id,
      relative_path: row.relative_path,
      sha256: actualHash,
      bytes: row.bytes
    });
  }

  const manifest = {
    schema: 1,
    backupId,
    createdAt: nowIso(),
    dbSchemaVersion: schemaVersion,
    dbSha256: sha256File(snapshotDbPath),
    excluded: ["profiles/", ".env", "logs/", "staging/", "temp/"],
    assets: assetEntries
  };

  writeFileSync(join(backupPath, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { backupId, backupPath, manifest };
}

export function restoreWorkspaceBackup({ backupPath, targetWorkspace }) {
  const manifestPath = join(backupPath, "manifest.json");
  const bkpDbPath = join(backupPath, "studio.sqlite3");
  if (!existsSync(manifestPath) || !existsSync(bkpDbPath)) {
    throw new DomainError("INVALID_BACKUP", "Backup manifest or studio.sqlite3 missing.", 400);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.dbSchemaVersion > SUPPORTED_MAX_SCHEMA_VERSION) {
    throw new DomainError(
      "UNSUPPORTED_SCHEMA",
      `Backup schema version (${manifest.dbSchemaVersion}) is newer than supported (${SUPPORTED_MAX_SCHEMA_VERSION}).`,
      422
    );
  }

  if (sha256File(bkpDbPath) !== manifest.dbSha256) {
    throw new DomainError("CORRUPT_BACKUP", "Backup SQLite snapshot hash mismatch.", 422);
  }

  // Validate all backed-up assets BEFORE touching target workspace
  for (const entry of manifest.assets ?? []) {
    const srcAsset = join(backupPath, "assets", entry.relative_path);
    if (!existsSync(srcAsset)) {
      throw new DomainError("CORRUPT_BACKUP", `Missing asset in backup: '${entry.relative_path}'.`, 422);
    }
    if (sha256File(srcAsset) !== entry.sha256) {
      throw new DomainError("CORRUPT_BACKUP", `Corrupt asset hash mismatch for '${entry.relative_path}'.`, 422);
    }
  }

  mkdirSync(targetWorkspace, { recursive: true });
  const dstDbPath = join(targetWorkspace, "studio.sqlite3");
  copyFileSync(bkpDbPath, dstDbPath);

  let restoredAssets = 0;
  for (const entry of manifest.assets ?? []) {
    const dstAsset = resolveWorkspacePath(targetWorkspace, entry.relative_path);
    mkdirSync(dirname(dstAsset), { recursive: true });
    copyFileSync(join(backupPath, "assets", entry.relative_path), dstAsset);
    restoredAssets++;
  }

  // Validate restored DB integrity; never auto-start jobs
  const db = openStudioDb(dstDbPath);
  try {
    const fkErrors = db.prepare("PRAGMA foreign_key_check").all();
    if (fkErrors.length > 0) {
      throw new DomainError("CORRUPT_BACKUP", "Restored DB failed foreign_key_check.", 422);
    }
  } finally {
    db.close();
  }

  return {
    restored: true,
    targetWorkspace,
    restoredAssets,
    jobsStarted: 0
  };
}

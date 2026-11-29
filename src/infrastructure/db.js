import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));

const MIGRATION_FILES = {
  1: resolve(REPO_ROOT, "contracts/migrations/001-core.sql"),
  2: resolve(REPO_ROOT, "contracts/migrations/002-creative.sql"),
  3: resolve(REPO_ROOT, "contracts/migrations/003-flow-agent.sql")
};

export function openStudioDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  return db;
}

function getCurrentSchemaVersion(db) {
  const tbl = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (!tbl) return 0;
  const row = db.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get();
  return Number(row?.version ?? 0);
}

export function runMigrations(dbPath, options = {}) {
  const targetVersion = options.targetVersion ?? 3;
  if (![1, 2, 3].includes(targetVersion)) {
    throw new Error(`Unsupported target schema version: ${targetVersion}`);
  }

  const owned = !options.db;
  const db = options.db ?? openStudioDb(dbPath);

  try {
    let current = getCurrentSchemaVersion(db);
    if (current > targetVersion) {
      throw new Error(`Database schema version (${current}) is newer than supported target (${targetVersion}).`);
    }

    for (let next = current + 1; next <= targetVersion; next++) {
      const sql = readFileSync(MIGRATION_FILES[next], "utf8");
      if (next === 3) {
        // v2 -> v3 toggles PRAGMA foreign_keys = OFF outside transaction; MUST restore ON in finally.
        try {
          db.exec(sql);
        } catch (err) {
          try {
            db.exec("ROLLBACK;");
          } catch {
            // Transaction may already have been aborted/rolled back by SQLite
          }
          throw err;
        } finally {
          db.exec("PRAGMA foreign_keys = ON;");
        }
      } else {
        try {
          db.exec(sql);
        } catch (err) {
          try {
            db.exec("ROLLBACK;");
          } catch {
            // ignore
          }
          throw err;
        }
      }
      current = next;
    }

    const fkViolations = db.prepare("PRAGMA foreign_key_check").all();
    if (fkViolations.length > 0) {
      throw new Error(`SQLite foreign_key_check failed after migration: ${JSON.stringify(fkViolations)}`);
    }

    return { version: current };
  } finally {
    if (owned) db.close();
  }
}

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../../src/infrastructure/db.js";

function schemaSnapshot(db) {
  const objects = db
    .prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all();
  const tables = objects.filter((o) => o.type === "table").map((o) => o.name);
  const indexes = objects.filter((o) => o.type === "index").map((o) => o.name);
  const columns = {};
  const foreignKeys = {};
  for (const t of tables) {
    columns[t] = db.prepare(`PRAGMA table_info(${t})`).all().map((r) => `${r.name}:${r.type}:${r.notnull}`);
    foreignKeys[t] = db.prepare(`PRAGMA foreign_key_list(${t})`).all().map((r) => `${r.from}->${r.table}.${r.to}`).sort();
  }
  return { tables, indexes, columns, foreignKeys };
}

test("UC-P0-05: fresh schema.sql v3 matches sequential 001->002->003 migration with populated v2 data preserved", () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-schema-freeze-"));
  try {
    const freshPath = join(dir, "fresh.sqlite3");
    const freshDb = openStudioDb(freshPath);
    freshDb.exec(readFileSync("contracts/schema.sql", "utf8"));
    const freshSnap = schemaSnapshot(freshDb);
    const freshVersions = freshDb.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map((r) => r.version);
    assert.deepEqual(freshVersions, [1, 2, 3]);
    assert.deepEqual(freshDb.prepare("PRAGMA foreign_key_check").all(), []);
    freshDb.close();

    const migPath = join(dir, "migrated.sqlite3");
    runMigrations(migPath, { targetVersion: 2 });

    const db = openStudioDb(migPath);
    const now = "2026-11-29T00:00:00Z";
    db.prepare("INSERT INTO projects(id,title,aspect,target_ms,budget_credits,created_at,updated_at) VALUES('p1','Demo','16:9',31000,20,?,?)").run(now, now);
    db.prepare("INSERT INTO accounts(id,alias,state,balance_credits,created_at) VALUES('acc1','Mock','mock',100,?)").run(now);
    db.prepare("INSERT INTO story_briefs VALUES('b1','p1',1,'{}','hash1',?)").run(now);
    db.prepare("INSERT INTO creative_runs(id,project_id,brief_id,provider,model,request_hash,request_json,max_input_tokens,max_output_tokens,state,created_at) VALUES('r1','p1','b1','mock','mock-v1','rh1','{}',1000,1000,'PROPOSAL_READY',?)").run(now);
    db.prepare("INSERT INTO story_proposals VALUES('sp1','p1','b1','r1',NULL,1,'mock','{}','ph1','{}','valid',?)").run(now);
    db.close();

    const res = runMigrations(migPath, { targetVersion: 3 });
    assert.equal(res.version, 3);

    const afterDb = openStudioDb(migPath);
    const migSnap = schemaSnapshot(afterDb);
    assert.deepEqual(migSnap, freshSnap);
    assert.deepEqual(afterDb.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(afterDb.prepare("SELECT id FROM story_proposals WHERE id='sp1'").get().id, "sp1");
    assert.equal(afterDb.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);

    // Verify flow_agent provider + flow_agent_runs constraint checks work in v3
    afterDb.prepare("INSERT INTO creative_runs(id,project_id,brief_id,provider,model,request_hash,request_json,max_input_tokens,max_output_tokens,state,created_at) VALUES('r2','p1','b1','flow_agent','flow-agent-managed','rh2','{}',1000,1000,'PREPARED',?)").run(now);
    assert.throws(() => {
      afterDb.prepare("INSERT INTO flow_agent_runs(run_id,account_id,flow_project_id,session_id,confirmation_policy,policy_observed_at) VALUES('r2','acc1','fp1','s1','never',?)").run(now);
    });
    afterDb.prepare("INSERT INTO flow_agent_runs(run_id,account_id,flow_project_id,session_id,confirmation_policy,policy_observed_at) VALUES('r2','acc1','fp1','s1','always',?)").run(now);
    afterDb.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UC-P0-05: failed v2->v3 migration rolls back and restores PRAGMA foreign_keys=ON in finally", () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-schema-rollback-"));
  try {
    const dbPath = join(dir, "corrupt-v2.sqlite3");
    runMigrations(dbPath, { targetVersion: 2 });

    // Inject an orphan FK row while foreign_keys is OFF so 003-flow-agent.sql's pragma_foreign_key_check guard triggers rollback
    const db = openStudioDb(dbPath);
    db.exec("PRAGMA foreign_keys = OFF;");
    db.prepare("INSERT INTO story_briefs VALUES('orphan-b','missing-project',1,'{}','h','2026-11-29T00:00:00Z')").run();
    db.exec("PRAGMA foreign_keys = ON;");

    assert.throws(() => runMigrations(dbPath, { targetVersion: 3, db }));
    assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1, "PRAGMA foreign_keys must be restored ON after failed migration");
    const maxVer = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get().v;
    assert.equal(maxVer, 2, "Failed migration must roll back to version 2");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UC-P0-05: TypeScript contract definitions compile cleanly with tsc --noEmit", () => {
  execFileSync("node", ["node_modules/typescript/bin/tsc", "-p", "tsconfig.contracts.json", "--noEmit"], {
    stdio: "pipe",
    timeout: 30000
  });
});

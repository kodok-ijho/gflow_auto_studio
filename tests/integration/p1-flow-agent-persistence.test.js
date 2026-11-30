import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../../src/infrastructure/db.js";
import { createProject } from "../../src/domain/projects.js";
import { createStoryBrief } from "../../src/creative/briefs.js";
import {
  createFlowAgentRunRecord,
  getAccountBlockStatus,
  reconcileFlowAgentRun,
  transitionFlowAgentSideEffect
} from "../../src/creative/flow-agent/store.js";

const SAMPLE_BRIEF = JSON.parse(readFileSync("examples/story-brief.example.json", "utf8"));

test("UC-P1-07: v2->v3 migration preserves data, persists flow_agent_runs & durable account block across restart, rejects invalid states/FKs", () => {
  const dir = mkdtempSync(join(tmpdir(), "p1-fa-store-"));
  const dbPath = join(dir, "studio.sqlite3");
  try {
    runMigrations(dbPath, { targetVersion: 2 });
    let db = openStudioDb(dbPath);
    const now = "2026-11-30T00:00:00Z";
    const proj = createProject(db, { title: "FA Project", aspect: "16:9", targetMs: 31000 });
    db.prepare("INSERT INTO accounts(id,alias,state,balance_credits,created_at) VALUES('acc-fa','Demo Account','mock',100,?)").run(now);
    const brief = createStoryBrief(db, { projectId: proj.id, brief: SAMPLE_BRIEF });
    // Existing v2 creative run
    db.prepare(
      "INSERT INTO creative_runs(id,project_id,brief_id,provider,model,request_hash,request_json,max_input_tokens,max_output_tokens,state,created_at) VALUES('v2-run',?,?,'mock','mock-v1','h-v2','{}',1000,1000,'PROPOSAL_READY',?)"
    ).run(proj.id, brief.id, now);
    db.close();

    // Migrate v2 -> v3
    assert.equal(runMigrations(dbPath, { targetVersion: 3 }).version, 3);

    db = openStudioDb(dbPath);
    assert.equal(db.prepare("SELECT id FROM creative_runs WHERE id='v2-run'").get().id, "v2-run");

    // Invalid policy ('never') or unknown account rejected
    assert.throws(() =>
      createFlowAgentRunRecord(db, {
        projectId: proj.id,
        briefId: brief.id,
        accountId: "acc-fa",
        flowProjectId: "fp-1",
        sessionId: "sess-1",
        confirmationPolicy: "never",
        requestHash: "rh-bad",
        requestJson: "{}",
        maxInputTokens: 4000,
        maxOutputTokens: 4000
      })
    );
    assert.throws(() =>
      createFlowAgentRunRecord(db, {
        projectId: proj.id,
        briefId: brief.id,
        accountId: "missing-account",
        flowProjectId: "fp-1",
        sessionId: "sess-1",
        confirmationPolicy: "always",
        requestHash: "rh-bad-acc",
        requestJson: "{}",
        maxInputTokens: 4000,
        maxOutputTokens: 4000
      })
    );

    // Valid Flow Agent run persisted with pending side-effect -> durably blocks account
    const run = createFlowAgentRunRecord(db, {
      projectId: proj.id,
      briefId: brief.id,
      accountId: "acc-fa",
      flowProjectId: "fp-1",
      sessionId: "sess-1",
      confirmationPolicy: "always",
      requestHash: "rh-good-1",
      requestJson: "{}",
      maxInputTokens: 4000,
      maxOutputTokens: 4000
    });
    assert.equal(getAccountBlockStatus(db, "acc-fa").blocked, false);

    transitionFlowAgentSideEffect(db, {
      runId: run.runId,
      sideEffectState: "pending",
      creativeState: "RUNNING",
      submitMarkerAt: now,
      evidence: { note: "text query submitted" }
    });
    assert.equal(getAccountBlockStatus(db, "acc-fa").blocked, true);

    // Simulate crash/restart: close & reopen DB -> durable block MUST survive!
    db.close();
    db = openStudioDb(dbPath);
    const afterRestart = getAccountBlockStatus(db, "acc-fa");
    assert.equal(afterRestart.blocked, true);
    assert.equal(afterRestart.blockingRunIds.includes(run.runId), true);

    // Incident + confirmed charge reconciliation releases block and records charge once
    transitionFlowAgentSideEffect(db, {
      runId: run.runId,
      sideEffectState: "incident",
      creativeState: "UNKNOWN",
      evidence: { note: "unexpected media observed" }
    });
    assert.equal(getAccountBlockStatus(db, "acc-fa").blocked, true);

    reconcileFlowAgentRun(db, {
      runId: run.runId,
      chargeCredits: 4,
      operatorNote: "Verified unexpected media charge in Flow catalog",
      evidence: { catalogId: "ext-media-1" }
    });
    assert.equal(getAccountBlockStatus(db, "acc-fa").blocked, false);
    const finalRow = db.prepare("SELECT side_effect_state, charge_credits, reconciled_at FROM flow_agent_runs WHERE run_id = ?").get(run.runId);
    assert.equal(finalRow.side_effect_state, "reconciled");
    assert.equal(finalRow.charge_credits, 4);
    assert.ok(finalRow.reconciled_at);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

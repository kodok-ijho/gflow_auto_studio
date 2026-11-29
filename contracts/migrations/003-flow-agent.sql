-- v2 -> v3. Backup; stop app; use dedicated migration connection.
-- Run only if current schema migration version is 2. Preserve all v2 data.
-- Runner MUST restore foreign_keys=ON in finally (even if rollback/error).
PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;
CREATE TABLE creative_runs_v3 (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  brief_id TEXT NOT NULL REFERENCES story_briefs(id),
  prior_proposal_id TEXT REFERENCES story_proposals(id),
  provider TEXT NOT NULL CHECK(provider IN ('mock','flow_agent','openai','gemini','local','mcp_handoff')),
  model TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  request_json TEXT NOT NULL,
  max_input_tokens INTEGER NOT NULL CHECK(max_input_tokens>0),
  max_output_tokens INTEGER NOT NULL CHECK(max_output_tokens>0),
  state TEXT NOT NULL CHECK(state IN ('PREPARED','CONSENTED','RUNNING','VALIDATING','PROPOSAL_READY','INVALID','FAILED_SAFE','FAILED_FINAL','UNKNOWN','ABANDONED')),
  submit_marker_at TEXT,
  usage_json TEXT NOT NULL DEFAULT '{}',
  evidence_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE story_proposals_v3 (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  brief_id TEXT NOT NULL REFERENCES story_briefs(id),
  run_id TEXT UNIQUE REFERENCES creative_runs(id),
  parent_id TEXT REFERENCES story_proposals(id),
  revision INTEGER NOT NULL CHECK(revision>0),
  origin TEXT NOT NULL CHECK(origin IN ('mock','flow_agent','openai','gemini','local','mcp_handoff','manual')),
  plan_json TEXT NOT NULL,
  plan_hash TEXT NOT NULL,
  validation_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('draft','valid','invalid','applied','archived')),
  created_at TEXT NOT NULL,
  UNIQUE(project_id,revision)
);
INSERT INTO creative_runs_v3 SELECT * FROM creative_runs;
INSERT INTO story_proposals_v3 SELECT * FROM story_proposals;
DROP TABLE story_proposals;
DROP TABLE creative_runs;
ALTER TABLE creative_runs_v3 RENAME TO creative_runs;
ALTER TABLE story_proposals_v3 RENAME TO story_proposals;
CREATE INDEX creative_runs_project_state ON creative_runs(project_id,state,created_at);
CREATE INDEX story_proposals_project_revision ON story_proposals(project_id,revision);
CREATE TABLE flow_agent_runs (
  run_id TEXT PRIMARY KEY REFERENCES creative_runs(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  flow_project_id TEXT NOT NULL CHECK(length(trim(flow_project_id))>0),
  session_id TEXT NOT NULL CHECK(length(trim(session_id))>0),
  confirmation_policy TEXT NOT NULL CHECK(confirmation_policy='always'),
  policy_observed_at TEXT NOT NULL,
  query_status TEXT NOT NULL DEFAULT 'not_sent' CHECK(query_status IN ('not_sent','observed','unknown','limit_reached')),
  remaining_queries INTEGER CHECK(remaining_queries>=0),
  side_effect_state TEXT NOT NULL DEFAULT 'not_sent' CHECK(side_effect_state IN ('not_sent','pending','clear','unknown','incident','reconciled')),
  charge_credits INTEGER CHECK(charge_credits>=0),
  evidence_json TEXT NOT NULL DEFAULT '{}',
  reconciled_at TEXT,
  CHECK(side_effect_state<>'reconciled' OR (reconciled_at IS NOT NULL AND charge_credits IS NOT NULL)),
  CHECK(side_effect_state<>'clear' OR charge_credits IS NULL OR charge_credits=0)
);
CREATE INDEX flow_agent_account_block ON flow_agent_runs(account_id,side_effect_state);
-- Enforce FK integrity even while connection uses foreign_keys OFF.
CREATE TEMP TABLE migration_003_fk_guard (violations INTEGER NOT NULL CHECK(violations=0));
INSERT INTO migration_003_fk_guard SELECT count(*) FROM pragma_foreign_key_check;
DROP TABLE migration_003_fk_guard;
INSERT INTO schema_migrations(version,applied_at) VALUES(3,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
PRAGMA foreign_keys = ON;
-- App transaction enforces provider=flow_agent, same-project/account binding,
-- immutable consent/context, no media approvals, shared lease & account block.

-- Additive v1 -> v2 migration; run once via migration runner after v1.
PRAGMA foreign_keys = ON;
BEGIN;
CREATE TABLE story_briefs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  revision INTEGER NOT NULL CHECK(revision>0),
  brief_json TEXT NOT NULL,
  brief_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(project_id,revision)
);
CREATE TABLE creative_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  brief_id TEXT NOT NULL REFERENCES story_briefs(id),
  prior_proposal_id TEXT REFERENCES story_proposals(id),
  provider TEXT NOT NULL CHECK(provider IN ('mock','openai','gemini','local','mcp_handoff')),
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
CREATE TABLE creative_consents (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE REFERENCES creative_runs(id),
  actor TEXT NOT NULL CHECK(actor='operator'),
  request_hash TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  max_input_tokens INTEGER NOT NULL CHECK(max_input_tokens>0),
  max_output_tokens INTEGER NOT NULL CHECK(max_output_tokens>0),
  consent_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE story_proposals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  brief_id TEXT NOT NULL REFERENCES story_briefs(id),
  run_id TEXT UNIQUE REFERENCES creative_runs(id),
  parent_id TEXT REFERENCES story_proposals(id),
  revision INTEGER NOT NULL CHECK(revision>0),
  origin TEXT NOT NULL CHECK(origin IN ('mock','openai','gemini','local','mcp_handoff','manual')),
  plan_json TEXT NOT NULL,
  plan_hash TEXT NOT NULL,
  validation_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('draft','valid','invalid','applied','archived')),
  created_at TEXT NOT NULL,
  UNIQUE(project_id,revision)
);
CREATE TABLE story_applications (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  proposal_id TEXT NOT NULL UNIQUE REFERENCES story_proposals(id),
  request_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('append','revise_selected')),
  previous_project_version INTEGER NOT NULL,
  resulting_project_version INTEGER NOT NULL CHECK(resulting_project_version>previous_project_version),
  mapping_json TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  UNIQUE(project_id,request_key)
);
CREATE INDEX creative_runs_project_state ON creative_runs(project_id,state,created_at);
CREATE INDEX story_proposals_project_revision ON story_proposals(project_id,revision);
INSERT INTO schema_migrations(version,applied_at) VALUES(2,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
-- Domain layer checks same-project refs, valid schema/semantics, one spend per run,
-- consent/request hash, frozen revisions, optimistic apply version and no Flow side effects.

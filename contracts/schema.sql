-- SQLite schema v3 draft. Application layer must enforce cross-project invariants
-- and state transitions in transactions. Not a production migration runner.
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

BEGIN;
CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK(length(trim(title)) > 0),
  aspect TEXT NOT NULL CHECK(aspect IN ('16:9','9:16')),
  target_ms INTEGER CHECK(target_ms > 0),
  budget_credits INTEGER CHECK(budget_credits >= 0),
  script TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE scenes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  title TEXT NOT NULL,
  script TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE(project_id, ordinal)
);
CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL CHECK(kind IN ('image','video','audio','caption','other')),
  origin TEXT NOT NULL CHECK(origin IN ('import','generate','derived','export','mock')),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  relative_path TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes>0),
  duration_ms INTEGER CHECK(duration_ms>0),
  width INTEGER CHECK(width>0),
  height INTEGER CHECK(height>0),
  source_asset_id TEXT REFERENCES assets(id),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  archived_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, sha256)
);
CREATE TABLE characters (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  voice_preference TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(project_id,name)
);
CREATE TABLE character_refs (
  character_id TEXT NOT NULL REFERENCES characters(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  role TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  PRIMARY KEY(character_id, asset_id, role)
);
CREATE TABLE shots (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(id),
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  title TEXT NOT NULL,
  active_revision_id TEXT REFERENCES shot_revisions(id),
  selected_take_id TEXT REFERENCES takes(id),
  version INTEGER NOT NULL DEFAULT 1,
  archived_at TEXT,
  UNIQUE(scene_id,ordinal)
);
CREATE TABLE shot_revisions (
  id TEXT PRIMARY KEY,
  shot_id TEXT NOT NULL REFERENCES shots(id),
  revision INTEGER NOT NULL CHECK(revision>0),
  operation TEXT NOT NULL CHECK(operation IN ('t2i','i2i','t2v','i2v','r2v','native_extend','frame_chain','v2v_edit','upscale')),
  prompt TEXT NOT NULL,
  params_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(shot_id,revision)
);
CREATE TABLE shot_refs (
  revision_id TEXT NOT NULL REFERENCES shot_revisions(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  asset_id TEXT REFERENCES assets(id),
  character_id TEXT REFERENCES characters(id),
  character_version INTEGER,
  role TEXT NOT NULL CHECK(role IN ('character','background','prop','style','first_frame','last_frame','source_video','audio')),
  PRIMARY KEY(revision_id,ordinal),
  CHECK(asset_id IS NOT NULL OR character_id IS NOT NULL),
  CHECK(character_id IS NULL OR character_version IS NOT NULL)
);
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  alias TEXT NOT NULL,
  identity_fingerprint TEXT UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('unverified','ready','locked','mock')),
  balance_credits INTEGER CHECK(balance_credits>=0),
  balance_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE provider_projects (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  engine TEXT NOT NULL CHECK(engine IN ('mock','gflow','legacy')),
  profile_key TEXT NOT NULL,
  external_project_id TEXT NOT NULL,
  verified_at TEXT,
  UNIQUE(engine,profile_key,external_project_id)
);
CREATE TABLE provider_assets (
  provider_project_id TEXT NOT NULL REFERENCES provider_projects(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  external_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY(provider_project_id,external_id)
);
CREATE TABLE render_plans (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  shot_revision_id TEXT REFERENCES shot_revisions(id),
  binding_id TEXT NOT NULL REFERENCES provider_projects(id),
  request_hash TEXT NOT NULL,
  capability_hash TEXT NOT NULL,
  request_json TEXT NOT NULL,
  quote_json TEXT NOT NULL,
  quote_amount INTEGER CHECK(quote_amount>=0),
  quote_unit TEXT NOT NULL CHECK(quote_unit IN ('credit','quota','unknown')),
  quote_status TEXT NOT NULL CHECK(quote_status IN ('verified','estimate','unknown','expired')),
  expires_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('prepared','invalidated','expired','approved')),
  created_at TEXT NOT NULL
);
CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL UNIQUE REFERENCES render_plans(id),
  request_hash TEXT NOT NULL,
  capability_hash TEXT NOT NULL,
  amount_cap INTEGER NOT NULL CHECK(amount_cap>=0),
  approved_by TEXT NOT NULL CHECK(approved_by='operator'),
  approved_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  account_id TEXT REFERENCES accounts(id),
  approval_id TEXT UNIQUE REFERENCES approvals(id),
  shot_revision_id TEXT REFERENCES shot_revisions(id),
  kind TEXT NOT NULL CHECK(kind IN ('render','local_export','local_media','local_audio','local_captions')),
  state TEXT NOT NULL CHECK(state IN ('QUEUED','RUNNING','SUBMITTING','SUBMITTED','DOWNLOADING','COMPLETE','CANCELED_SAFE','FAILED_SAFE','FAILED_FINAL','DOWNLOAD_FAILED','UNKNOWN','ABANDONED')),
  version INTEGER NOT NULL DEFAULT 1,
  dependency_id TEXT REFERENCES jobs(id),
  priority INTEGER NOT NULL DEFAULT 0,
  params_json TEXT NOT NULL DEFAULT '{}',
  stage TEXT,
  reason_code TEXT,
  result_json TEXT,
  queued_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  CHECK(kind<>'render' OR (approval_id IS NOT NULL AND account_id IS NOT NULL)),
  CHECK(kind='render' OR (account_id IS NULL AND approval_id IS NULL))
);
CREATE INDEX jobs_state_queue ON jobs(state,priority,queued_at);
CREATE TABLE attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>0),
  provider_version TEXT NOT NULL,
  submit_marker_at TEXT,
  accepted_at TEXT,
  external_handle TEXT,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  charge_status TEXT NOT NULL CHECK(charge_status IN ('none_proven','pending','confirmed','unknown')),
  charge_amount INTEGER CHECK(charge_amount>=0),
  created_at TEXT NOT NULL,
  UNIQUE(job_id,ordinal)
);
CREATE TABLE ledger_events (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  event_type TEXT NOT NULL CHECK(event_type IN ('reserve','release','hold','charge','adjust')),
  amount INTEGER NOT NULL CHECK(amount>=0),
  certainty TEXT NOT NULL CHECK(certainty IN ('reserved','confirmed','unknown')),
  evidence_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX ledger_job ON ledger_events(job_id,created_at);
CREATE TABLE account_leases (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id),
  owner_id TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK(epoch>0),
  expires_at TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL
);
CREATE TABLE takes (
  id TEXT PRIMARY KEY,
  shot_id TEXT NOT NULL REFERENCES shots(id),
  shot_revision_id TEXT NOT NULL REFERENCES shot_revisions(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  job_id TEXT REFERENCES jobs(id),
  take_no INTEGER NOT NULL CHECK(take_no>0),
  output_kind TEXT NOT NULL CHECK(output_kind IN ('standalone','continuation_only','combined','unknown')),
  review_state TEXT NOT NULL CHECK(review_state IN ('unreviewed','accepted','rejected')),
  note TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(shot_id,take_no)
);
CREATE TABLE timelines (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  revision INTEGER NOT NULL CHECK(revision>0),
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE(project_id,revision)
);
CREATE TABLE timeline_clips (
  id TEXT PRIMARY KEY,
  timeline_id TEXT NOT NULL REFERENCES timelines(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  take_id TEXT REFERENCES takes(id),
  track TEXT NOT NULL CHECK(track IN ('video','narration','music','caption')),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  in_ms INTEGER NOT NULL CHECK(in_ms>=0),
  out_ms INTEGER NOT NULL CHECK(out_ms>in_ms),
  offset_ms INTEGER NOT NULL CHECK(offset_ms>=0),
  gain_db REAL,
  UNIQUE(timeline_id,track,ordinal)
);
CREATE TABLE exports (
  id TEXT PRIMARY KEY,
  timeline_id TEXT NOT NULL REFERENCES timelines(id),
  job_id TEXT UNIQUE REFERENCES jobs(id),
  asset_id TEXT REFERENCES assets(id),
  status TEXT NOT NULL CHECK(status IN ('queued','running','complete','failed','canceled')),
  options_json TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL CHECK(actor IN ('operator','agent','system')),
  event_type TEXT NOT NULL,
  entity_id TEXT,
  request_id TEXT,
  summary_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE TABLE idempotency_keys (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY(scope,key)
);
CREATE TABLE import_journal (
  source_hash TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  created_at TEXT NOT NULL
);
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
  origin TEXT NOT NULL CHECK(origin IN ('mock','flow_agent','openai','gemini','local','mcp_handoff','manual')),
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
CREATE INDEX creative_runs_project_state ON creative_runs(project_id,state,created_at);
CREATE INDEX story_proposals_project_revision ON story_proposals(project_id,revision);
INSERT INTO schema_migrations(version,applied_at) VALUES(1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT INTO schema_migrations(version,applied_at) VALUES(2,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT INTO schema_migrations(version,applied_at) VALUES(3,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
-- SQL constraints supplement domain checks: approval hash/expiry/cap, cross-project asset links,
-- lease fencing, append-only ledger/audit, dependency cycles, quote certainty, current balance,
-- shot selection/revision belongs to shot, timeline actual duration. Enforce all in domain TX.

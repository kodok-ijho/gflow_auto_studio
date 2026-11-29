# Data Model

SQLite local canonical metadata and ledger; filesystem immutable media bytes. Fresh schema v3 draft in contracts/schema.sql; migration 002-creative.sql for v1→v2, 003-flow-agent.sql for v2→v3. Run ordered migrations only on applicable versions. Use migrations with schema_version, foreign_keys ON, WAL, UTC ISO timestamps, UUID v4 IDs. Integer credits, millisecond timings; validate with Zod and SQL checks. Currency USD/IDR not inferred. All project access scoped by project_id. Local DB and assets never in git.

## 1. Entity relationships

```mermaid
erDiagram
  PROJECT ||--o{ SCENE : contains
  PROJECT ||--o{ ASSET : owns
  PROJECT ||--o{ CHARACTER : owns
  SCENE ||--o{ SHOT : contains
  SHOT ||--o{ SHOT_REVISION : snapshots
  SHOT ||--o{ TAKE : produces
  SHOT_REVISION ||--o{ RENDER_PLAN : prepares
  RENDER_PLAN ||--o| APPROVAL : approves
  APPROVAL ||--o| JOB : enqueues
  JOB ||--o{ ATTEMPT : records
  JOB ||--o{ TAKE : results
  JOB ||--o{ LEDGER_EVENT : accounts
  ASSET ||--o{ TAKE : file
  PROJECT ||--o{ PROVIDER_PROJECT : maps
  ACCOUNT ||--o{ PROVIDER_PROJECT : links
  PROVIDER_PROJECT ||--o{ PROVIDER_ASSET : maps
  ASSET ||--o{ PROVIDER_ASSET : external
  PROJECT ||--o{ TIMELINE : version
  TIMELINE ||--o{ TIMELINE_CLIP : orders
  ASSET ||--o{ TIMELINE_CLIP : referenced
  PROJECT ||--o{ EXPORT : outputs
```

## 2. Entities and invariants
| Entity | Key attributes | Rule |
|---|---|---|
| projects | id,title,aspect,target_ms,budget_credits,archived_at | budget null unlimited only within explicit cap each job |
| scenes | project_id,ordinal,title,script | unique ordinal (reorder in TX with temporary offset) |
| shots | scene_id,ordinal,title,active_revision,selected_take_id | selection belongs same shot; delete archive |
| shot_revisions | shot_id,revision,prompt,mode,params_json,created_at | immutable; input asset references frozen |
| assets | project_id,kind,sha256,relative_path,mime,bytes,duration_ms,width,height,metadata | original/derived; no absolute external path; dedup per project |
| characters | project, name, description, reference_asset_ids, version | refs existing, revision saved in job snapshot |
| accounts | stable alias, identity fingerprint, state | alias not credential, fingerprint from verified identity; one Google identity only once |
| provider_projects | account_id,engine,profile_key,external_project_id,project_id | binding immutable after job references; same asset in separate provider namespaces |
| provider_assets | provider_project_id,asset_id,external_id | cross account/project never reused |
| render_plans | shot revision,binding,request_json,request_hash,cap_hash,quote_json,expires_at | validated immutable request; quote expires |
| approvals | plan_id,approved_by,amount_cap,approved_at,expiry | one approval consumed by one job; new spend new approval |
| jobs | status,attempt,dependency,job version,own account,local staging path | transition CAS; one job per approval; idempotency scoped endpoint |
| attempts | ordinal,submit marker,accepted_at,external handle,charge status | every invocation recorded; no automatic retry after uncertain |
| ledger_events | job_id,event_type,amount,certainty,created_at | append-only reserve/release/charge/hold/adjust; external actual not fabricated |
| account_leases | account_id,owner_id,epoch,expires,heartbeat | single writer, fencing prevents stale resume |
| takes | shot_id,asset_id,job_id,take_no,review_state | selected set by operator only; asset same project |
| timelines/clips | timeline revision, ordinal, track, source trim/offset | store integer time; selected take frozen, no source overwrite |
| exports | timeline,parameters,asset,manifest,status | staged and validated; versioned |
| audit_events | actor,resource,id,event,json,created_at | redacted, append-only |
| idempotency_keys | scope,key,payload_hash,response_json,expires | replay exact same request; different body 409 |

## 3. State / accounting
Approval belongs to one immutable plan; bulk planning creates one plan per item (group approval UI can approve all item hashes and total cap atomically, each child has own cap). For dependent native extend where handle not known until prior generation completes, plan cannot preapprove unknown source; queue draft intention only and request approval after materialization. This prevents an old snapshot applying to wrong take. Revision and take choices are immutable at enqueue. When job accepted, record actual quote/confirmed charge if available; unknown charge is liability, not zero. Remaining cap = project cap − confirmed charges − active reservations/unknown holds; do not double count reserve converted to actual. Use append-only events plus derived projection computed in transaction; confirmed increase beyond cap (provider discrepancy) marks alert/blocks. Read provider balance independently, timestamped; subtract only outstanding reservations/holds not already reflected in the provider balance, conservatively block on ambiguity. Adjustment events require explicit credit/debit direction and evidence in metadata; never edit old events.

## 4. Storage layout
```text
workspace/
  studio.sqlite3 (WAL sidecars at runtime)
  projects/<project_uuid>/
    originals/<sha256>.<ext>
    derived/<asset_uuid>.<ext>
    staging/<job_uuid>/
    exports/<export_uuid>.mp4
    manifests/<export_uuid>.json
    storyboard.json (exported projection)
  logs/
  backups/
  profiles/ (separate provider-managed path, never backed up with project)
```
Ingest: limit size, check magic bytes/MIME, hash stream, canonical filename, ffprobe read, fsync and atomic rename; in DB TX link asset and metadata. If DB fails after rename, orphan recovery quarantines. Relative path resolve under workspace realpath; deny traversal and symlink escape; no raw user file path or filename as storage key. DB constraints alone do not enforce all same-project relationships: domain transaction validates them. Asset references use ID or hash in snapshot; don't expose private physical path to UI. Local export path chosen by operator only.

## 5. Migration from upstream
- Read existing storyboard.json in read-only import mode. Validate with existing schema then translate to internal new IDs. Preserve unknown fields in legacy metadata; report skipped/invalid fields, do not destroy original files.
- Stage copy/hash source assets inside new project; deduplicate; map scene/shot order and selected media where known. External IDs only when binding verified.
- Use migration journal/source fingerprints for repeatable import; dry-run report; commit project transaction; rollback metadata on error. Avoid changing original upstream user directory. Export JSON compatibility projection from DB on request; v1 internal revisions/takes/ledger excluded from legacy projection but present in full backup.
- Backup before migration; restore validated SQLite consistent snapshot (SQLite backup API, not raw WAL copy) plus assets and manifest with hashes. Never restore profile authentication data. Fail gracefully for newer schema versions.

## 6. Creative planning entities (schema v3)
| Entity | Attributes | Invariant |
|---|---|---|
| story_briefs | project_id, revision, brief_json, sha256 | immutable version per project |
| creative_runs | brief_id, prior_proposal_id, provider/model, request hash, token/local bounds, status, evidence/usage JSON | no routine Flow job/ledger mutation; one attempt per authorized request; persist submit marker; no auto retry; flow_agent additionally requires flow_agent_runs record |
| creative_consents | run_id, request_hash, provider/model, token/local bounds, accepted/expiry, actor | one remote run only, human consent, no secrets |
| story_proposals | project_id, brief_id, run_id(nullable manual/MCP), revision, parent_id, plan_json, plan_hash, validation_json, status | validated structured plan; edits create revision; invalid provider output not applicable |
| story_applications | proposal_id, resulting project version, mapping_json, request key | idempotent per proposal + intent, transaction; reference mapping/draft provenance |
Store story plan JSON canonically in immutable proposals (not second authority for active board), schema + semantic validation. Apply maps characters/environment and shot references to placeholders (no assets rows for nonexistent files), store requirements in shot revision params/character metadata via domain projection. Source revision link through mapping_json. New creative proposal never modifies project before Apply; apply must preserve existing media/takes, default append. Manual/MCP proposal can have null run_id. Remote cost/usage independent of Google credit ledger; log redacted evidence and mark UNKNOWN if ambiguity. Secret API keys never in SQLite or backups. Migration 002 additive; on existing v1 run once by migration runner, preserve existing board/job/ledger; fresh schema includes versions 1–3.

## 7. Flow Agent schema v3
Creative provider and proposal origin enums add flow_agent. Existing columns and revisions stay intact. New flow_agent_runs row (one per flow_agent creative_runs.id) binds mapped internal account_id, external flow_project_id/session_id (non-secret opaque IDs), observed Always policy/time and query allowance evidence, local bounds in frozen request_json, and durable side_effect_state: not_sent, pending, clear, unknown, incident, reconciled. One-query consent hash includes context, binding, local limits and policy. The model column stores flow-agent-managed (provider-managed unknown model), not a claimed Gemini model. max_input_tokens and max_output_tokens are local estimate/parser limits for this provider; not provider token enforcement. Usage JSON captures observed quota separately (no fabricated token count/money cost).
Domain transaction: bind same verified account and project as approved context; application must not rely on provider session IDs as identity; acquire shared account_leases. Set pending with submit marker before send. All Flow submissions check pending/unknown/incident rows for account under lease; any unresolved row blocks even if lease expires. Redacted evidence and charge_credits nullable (unknown is NULL, never default zero); if confirmed unexpected charge, include amount once in account/project credit budget projections alongside existing render ledger, attributed to creative run/project, never fabricate jobs/ledger entries with missing job_id. Record reconciliation evidence/actor/time, state reconciled only after verified actual/no-side-effects and operator decision; no arbitrary zeroing. Clear means proven normal no-media completion; neither validity of StoryPlan nor timeout releases block. Audit append event on each transition.
Migration 003 rebuilds the two CHECK-constrained tables with same column order and foreign keys, preserves data, creates new table/index and verifies foreign_key_check in transaction. Dedicated migration connection with FK enforcement temporarily off before BEGIN; application stopped, backup required; on any failure rollback, restore foreign_keys ON in finally and verify integrity. Existing v1 sequentially runs 002 then 003; fresh schema v3 directly. StoryPlan schema stays v1; provenance provider belongs to revision metadata not generated JSON.

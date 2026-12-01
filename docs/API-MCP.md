# API & MCP contract — v1 target

All routes loopback only and authenticated. Same Controller for web and MCP, no raw provider commands. JSON snake_case; schema validate (Zod), UTF-8. UTC ISO-8601. IDs UUID. HTTP route names are proposed; implement exactly or version documented changes. Existing local server route compatibility may use shim that calls new methods only. GET no paid side effects. No credential exchange via API.

## 1. REST endpoints
| Method path (/api/v1 prefix) | Request / response | Requirements |
|---|---|---|
| GET /health | readiness, version, mode, queue, no secrets | no credit |
| GET /providers | adapter metadata and status | diagnostic |
| GET /providers/{id}/capabilities?binding_id= | capability snapshot | no spend |
| GET /accounts | safe aliased account & balance timestamp | no identity secret |
| POST /accounts/{id}/check | read-only, user manual login guidance | no spend |
| GET/POST /projects | list/create | idempotency on create |
| GET/PATCH /projects/{id} | detail, editable metadata, version | If-Match |
| POST /projects/{id}/archive | soft archive | no active jobs |
| GET/POST /projects/{id}/scenes | list/create | scoped |
| POST /scenes/{id}/shots | title, ordinal, initial revision | scoped |
| PATCH /shots/{id} | new revision or metadata; If-Match | invalidate prepared draft |
| POST /scenes/{id}/reorder | ordered complete shot IDs + revision | atomic |
| GET/POST /projects/{id}/assets | multipart import; list or asset ID | streaming limit |
| GET /assets/{id}/content | local scoped stream; Range support | no path injection |
| GET/POST /projects/{id}/characters | list/create | refs by internal ID |
| PATCH /characters/{id} | update with If-Match; increment version | scoped, old snapshot retained |
| POST /projects/{id}/bindings | account/profile/project binding verified | no secret |
| POST /render-plans | snapshot by shot_revision, binding, mode | prepare only; response quote/caps/hash |
| GET /render-plans/{id} | exact snapshot and quote for the operator review link | no spend |
| POST /render-plans/{id}/approve | hash, cap, expiry and explicit confirmation | UI user only; consumes and enqueues atomically |
| POST /render-plans/batch-approve | exact plan IDs/hashes + child caps + total cap | only fully prepared; UI only |
| GET /jobs?project_id=&status= | list paginated | project scoped |
| GET /jobs/{id} | state, attempts, result, ledger | no secrets |
| POST /jobs/{id}/cancel | local safe cancel or abandon | no server cancel guarantee |
| POST /jobs/{id}/reconcile | read-only evidence query, no generation | unresolved stays UNKNOWN |
| POST /jobs/{id}/recover-download | if confirmed output exists | no paid generation |
| POST /shots/{id}/import-take | associate existing project MP4 with current shot revision | local only, same-project validated, still requires take selection |
| POST /takes/{id}/select or /takes/{id}/unselect | shot version, explicit selection | no spend |
| PATCH /takes/{id}/review | state and note | non-destructive |
| GET/POST /projects/{id}/timelines | create version from take IDs, optional trims and audio clips | UI passes `selected_only: true` to verify active selection |
| POST /timelines/{id}/export | preset/source manifest | local job |
| GET /exports/{id} | status/asset/download | local |
| GET /projects/{id}/ledger | reserved, charged, unknown, event list | audit |
| GET /events | SSE (job/project events, cursor) | reconnection fetch full state |

Pagination cursor (opaque + limit default 50 max 200). Mutations use `Idempotency-Key` except explicit versioned PATCH; scope actor+route; same body replay response, mismatch 409. UI generates unique key per explicit action; transport retry same key permitted; provider submit never retried automatically. Approval endpoint requires local interactive session + one-time challenge bound to plan/quote; agent cannot generate it. CSRF/Host/Origin checks, no CORS wildcard. Request IDs in headers/error. 202 for enqueued, 201 create, 200 replay/read, 400 invalid, 401/403 auth/approval, 409 conflict, 422 capability/constraint, 429 local queue rate, 503 engine unavailable. Model constraints returned in details, not raw provider text.

## 2. Examples
Prepare request:
```json
{"project_id":"project-uuid","shot_revision_id":"revision-uuid","binding_id":"binding-uuid","operation":"native_extend","source_asset_id":"asset-uuid","prompt":"He continues walking.","count":1}
```
Example response (illustrative MOCK only, not actual tariffs):
```json
{"plan_id":"plan-uuid","request_hash":"sha256:example","capability_hash":"sha256:examplecaps","state":"prepared","provider":"mock","account_alias":"Demo","quote":{"status":"verified","unit":"credit","amount":5,"expires_at":"2026-11-28T10:05:00Z"},"max_credits":5,"warnings":[]}
```
Approval (UI-only local session):
```json
{"request_hash":"sha256:example","max_credits":5,"approval_nonce":"local-one-time-value","confirm":true}
```
Job response: `id, project_id, shot_revision_id, state, version, provider, operation, stage, queued_at, started_at, accepted_at?, result_assets[], quote, charge:{status,amount?}, reason_code?, next_action?`. Poll GET or SSE; never map local timeout to canceled remotely. Error shape:
```json
{"error":{"code":"CAPABILITY_UNKNOWN","message":"Native Extend belum terverifikasi untuk akun ini.","request_id":"uuid","details":{"operation":"native_extend"},"retryable":false}}
```
SSE event: `id, type, entity_id, entity_version, timestamp, summary`; include sequence/cursor; ignore stale version, refetch after disconnect. Never stream auth token, raw prompts, or shell output.

## 3. MCP server (local stdio)
Prefix `studio_`, schemas strict, no arbitrary file paths. Agent can list projects, list capabilities and credit snapshot, create project, propose/edit draft boards, manage references by existing asset ID, prepare render plans, inspect jobs, select take with operator authority if explicitly requested, reconcile read-only, create local exports. 
| Tool | Input | Output |
|---|---|---|
| studio_status | {} | mock/live readiness, queue |
| studio_list_projects | cursor | projects |
| studio_get_board | project_id | ordered board/revisions |
| studio_save_draft | project_id, expected_version, board patch | draft revision |
| studio_capabilities | binding_id | mode flags and reasons |
| studio_prepare_render | same as REST plan | plan id + UI review link |
| studio_get_job | job_id | state & next action |
| studio_reconcile_job | job_id | evidence or unknown |
| studio_list_assets | project_id, kind | scoped assets |
| studio_select_take | shot_id, take_id, expected_version | selection (authorized edit) |
| studio_export | timeline_id, preset | local job |
The `npm start` stdio entry point uses the same runtime as the local panel. The operator enables scoped edits using `STUDIO_MCP_EDIT_PROJECTS` on the server. Agents can prepare review links in default mode. No MCP tool named approve/spend; a human reviews local UI and enqueues. No registration of raw extended gflow paid MCP endpoints. Resources: studio://project/{id}/board and studio://capabilities (safe metadata). Agents receive clear blocked reason/approval needed; cannot invoke private browser routes. MCP request processing shares queue and same auth context, no new browser or direct exec generic tool.

## 4. API contract tests
Validate malformed payload, oversized upload, project cross-link, idempotency replay, conflict, unknown capability, expired quote, unauthorized approval, engine mismatch, event order, closed socket restart, multipart path traversal, Range restrictions. REST and MCP parity tests call same controller mocks.

## 5. Creative REST/MCP (mandatory, /api/v1)
| Method/path | Request / action | Guard / output |
|---|---|---|
| GET /creative/providers | configured providers/models/status, flow_agent binding/readiness and observed query allowance | read-only, no secret/no query or paid call |
| GET/POST /projects/{id}/story-briefs | list/create immutable brief revisions | If-Match on project, strict brief schema |
| POST /projects/{id}/creative-runs/prepare | brief ID, provider/model, token/local bounds, optional prior proposal + scope/locked fields; for flow_agent chosen context/binding | immutable request hash, remote consent preview, no call |
| POST /creative-runs/{id}/confirm | request hash, one-time UI nonce, explicit consent, bounds | UI local operator only; enqueue one creative request, API cost or Agent query quota separate |
| GET /creative-runs/{id} | stage, usage/evidence, proposal ID | no raw credential/prompt log |
| POST /creative-runs/{id}/stop | stop local wait | remote cost/query may still accrue; no automatic retry; ambiguous Agent side effect blocks account |
| GET /projects/{id}/story-proposals | list revisions/diffs | scoped |
| POST /projects/{id}/story-proposals | validated manual/MCP draft import, expected version, provenance | no external call, no board mutation |
| POST /story-proposals/{id}/revisions | edited plan or patch scope | new immutable revision, schema+semantic validation |
| POST /story-proposals/{id}/apply | expected_project_version, plan_hash, mode=append by default, idempotency key | interactive operator review; atomic mapping; no render |
All creative endpoints obey same local auth/CSRF/scope/idempotency. Creative request state separate from render job; response `run_id,status,provider,model,usage:{status,input_tokens?,output_tokens?,currency?,cost?},proposal_id?,reason_code?`. Invalid plan returns validation details and keeps prior draft. MCP tools `studio_get_story_brief`, `studio_get_story_plan_schema`, `studio_submit_story_proposal`, `studio_list_story_proposals`, `studio_prepare_creative_run` (returns UI consent link, no spend). MCP handoff can import schema-valid plan on explicitly enabled scoped edit permissions. No remote execution/confirm/apply via agent default; operator applies. Do not register direct provider SDK tools. See [AI-STORY-STUDIO.md](AI-STORY-STUDIO.md).

## 6. Flow Agent REST/MCP specialization
Same endpoints, no raw Flow Agent endpoint. For provider=flow_agent: Prepare returns locally calculated input/output bounds, one-query count, exact text preview, account alias, opaque mapped project/conversation context, policy/time=Always, capability fingerprint and quota/credit observations (nullable). Validate chosen binding server-side, freeze into request hash; never accept credential, tool name, approve flag, max_credits, arbitrary browser commands or external URL. Model is flow-agent-managed. Confirm requires distinct UI nonce + one-query consent + expected immutable hash; no media approval and no credentials. At send acquire shared account lease and recheck policy/context/blocks. Response usage extends with flowAgent:{queryStatus,remainingQueries?,mediaCreditObservation,observedAt}; token usage optional, not fabricated. Status reason codes from FLOW-AGENT-INTEGRATION; expose incident state and read-only recovery status without sensitive raw data. Reconciliation is operator-reviewed and shares account block logic with generation. No creative apply auto-send. 
MCP can prepare intent and retrieve proposal/binding-safe status only; direct Flow Agent chat/respond tool or automatic approval forbidden. Manual Copy Prompt is a local action; import validated pasted JSON via story-proposals with origin manual and optional user-declared source note. No external action from import. Test REST/MCP auth, wrong account/session/hash, unsafe setting, zero-credit pending media, quota, restart and account block. See [FLOW-AGENT-INTEGRATION.md](FLOW-AGENT-INTEGRATION.md).

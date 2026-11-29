# System Design — Local-first hybrid generation

## 1. Context and constraints
Single operator, one host, loopback panel. Browser uses dedicated signed-in Google profiles; operator authenticates manually. Both providers are independent local processes/profiles, not shared auth. Every paid path must go through one controller. A user can use one provider only; the second is optional. Engine choice can be explicit or automatically proposed *before* approval; no reroute after an attempt.

```mermaid
flowchart TB
  U[Operator browser localhost] --> H[Local HTTP server]
  A[Agent MCP client] --> G[MCP guard]
  H --> C[Production Controller]
  G --> C
  C --> CR[Creative controller and validator]
  CR --> CP[Mock / OpenAI / Gemini / local / MCP handoff]
  CR --> FA[Flow Agent text-only guard]
  FA --> L[Global account lease and planner incident block]
  Q --> L
  FA --> B3[Verified dedicated Chrome session]
  B3 --> GF
  CR --> DB[(SQLite metadata and ledger)]
  C --> DB
  C --> F[Asset store]
  C --> Q[Durable job queue and account lease]
  Q --> R[Engine router]
  R --> M[Mock adapter]
  R --> X[gflow-cli subprocess adapter]
  R --> S[Flow Studio browser adapter]
  X --> B1[Dedicated Chrome profile A]
  S --> B2[Dedicated Chrome profile B]
  B1 --> GF[Google Flow]
  B2 --> GF
  Q --> P[Local media worker]
  P --> F
  P --> AV[FFmpeg ffprobe Kokoro Whisper]
  F --> H
```

## 2. Component responsibilities
| Component | Responsibility | Forbidden |
|---|---|---|
| UI | state, review, edit plan, approval ceremony, progress | directly accessing provider or manipulating DB |
| HTTP/MCP | validate, local auth, request IDs, version, invoke service | alternative unguarded generation routes |
| Creative controller | brief revisions, consent, structured planning, refine, validate, apply transaction | direct render or Flow credit mutation |
| Creative adapters | bounded text-only completion, usage/evidence; Flow Agent requires verified browser binding and guard | raw tools, credential handling, media approvals, arbitrary side effects, paid retry |
| Flow Agent guard | exact consent, normal UI text submit, shared lease, policy recheck, safe decline, response correlation and account incident holds | media generation/approval (even zero credits), arbitrary MCP/browser commands, automatic fallback |
| Project/Board service | revision lock, export/import, bindings and asset roles | provider IDs as internal primary keys |
| Controller | plan, validate, snapshot, quote, approve, queue, reconcile | executing raw UI commands |
| EngineRouter | capability snapshot and adapter selection | silent downgrade, cross-account fallback |
| Engine adapters | normalized command mapping, errors and evidence | deciding business approvals, writing ledger |
| Queue | durable jobs, leases, state/attempt tracking, scheduling | retry ambiguous submissions |
| SQLite | canonical metadata, job state, approvals, ledger, audit | auth credentials, raw provider cookies |
| Media store/worker | stage, hash, ffprobe, preview, composition, variants | modifying originals, sharing outside authorization |
| Diagnostic service | versions, disk, health, login status, feature matrix | triggering paid actions |
| Local audit | redacted event summaries tied to IDs | prompt contents, headers, cookies |

## 3. Upstream mapping and proposed target
Retain root project and npm lock where feasible:
```text
src/
  core.js                    # adapt Studio interface to controller
  server.js                  # single owner, local REST v1
  studio.js / mcp.js         # entrypoints, same controller
  flow.js / browser.js       # original engine, encapsulated adapter
  storyboard.js              # projection/import/export
  domain/{projects,boards,assets,approvals,jobs,ledger,timeline}.js
  creative/{controller,briefs,proposals,validator,apply,consent}.js
  creative/providers/{mock,flow-agent,openai,gemini,local,mcp-handoff}.js
  creative/flow-agent/{bridge,preflight,policy,correlate,reconcile}.js
  engines/{router,base,mock,gflow,legacy-flow}.js
  infrastructure/{db,migrations,lease,process,redact,config}.js
  media.js / assemble.js / captions.js / narrate.js
  api/{rest,mcp,schemas}.js
studio/index.html            # existing view; incremental shared CSS/JS
tests/{unit,contract,integration,e2e,fixtures}/
docs/ contracts/ examples/
```
Do not rename/rewrite all upstream modules at once. Wrap existing entrypoint and queue before introducing replacement. Maintain existing read-only routes or provide version migration. Disable duplicate paid routes after bridge adoption. SQLite driver: prefer stable tested Node-compatible library; P0 selects and locks driver, WAL + foreign_keys ON + busy_timeout. Node >=22; Python >=3.11; choose supported pinned OS/runtime versions in install docs. Pure JS runtime fine with TypeScript boundary definitions and JSDoc/validation.

## 4. State machine
```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> PREPARED: validate and quote
  PREPARED --> APPROVED: human approves snapshot
  APPROVED --> QUEUED: atomic reserve and enqueue
  QUEUED --> RUNNING: dependency resolved and lease acquired
  QUEUED --> CANCELED_SAFE: cancel before attempt
  RUNNING --> SUBMITTING: persist intent before provider
  RUNNING --> FAILED_SAFE: verified no send
  RUNNING --> CANCELED_SAFE: verified no send
  SUBMITTING --> SUBMITTED: accepted evidence
  SUBMITTING --> UNKNOWN: lost or ambiguous response
  SUBMITTING --> FAILED_SAFE: proven provider refused preaccept
  SUBMITTED --> DOWNLOADING: generated
  SUBMITTED --> ABANDONED: local stop
  SUBMITTED --> FAILED_FINAL: confirmed provider failure
  SUBMITTED --> UNKNOWN: lost tracking
  DOWNLOADING --> COMPLETE: validated files and atomic commit
  DOWNLOADING --> DOWNLOAD_FAILED: render exists, import missing
  DOWNLOAD_FAILED --> DOWNLOADING: read-only recover
  UNKNOWN --> DOWNLOADING: found accepted result
  UNKNOWN --> FAILED_SAFE: verified no charge and no submit
  UNKNOWN --> FAILED_FINAL: confirmed final failure/charge
  ABANDONED --> UNKNOWN: reconcile
  ABANDONED --> DOWNLOADING: found result
```
DRAFT/PREPARED/APPROVED are plan/approval conceptual stages; persisted job starts QUEUED. Local jobs do not cross SUBMITTING; RUNNING may transition to COMPLETE, FAILED_SAFE or CANCELED_SAFE after local task validation. All transitions CAS (state+version). After SUBMITTING, assume possibly charged until strong evidence. Local canceled != remote canceled. FAILED_FINAL may have consumed credits. UNKNOWN and ABANDONED hold reservation and account gate until reconciled. Never re-create a job for unknown automatically. Uncertain outcome visible on dashboard.

## 5. Sequence (approval to render)
```mermaid
sequenceDiagram
  actor O as Operator
  participant C as Controller
  participant D as DB
  participant Q as Worker
  participant E as Engine
  O->>C: Prepare immutable shot snapshot
  C->>E: Preflight and read-only quote (or unknown)
  C->>D: Save plan hash, quote, expiry
  C-->>O: Exact inputs, provider/account, cap, limits
  O->>C: Approve and enqueue
  C->>D: TX approval consume + reserve + job
  Q->>D: Acquire account lease, CAS RUNNING
  Q->>E: Recheck session, capability, price
  Q->>D: TX SUBMITTING + attempt + event
  Q->>E: Execute one approved paid op
  alt accepted and file confirmed
    E-->>Q: evidence plus result
    Q->>D: Persist accepted handle, validate media, commit asset + ledger
  else ambiguous response
    Q->>D: UNKNOWN, hold credit, block further sends
    C-->>O: Reconcile required
  end
```
Some CLI commands block and only expose JSON after render. If no intermediate accepted evidence, local state remains SUBMITTING until final result. Do not fabricate RUNNING percentages or statuses. Require real provider quote guard before paid submission; if no trustworthy quote/max-credits capability, disable live action. User may use original provider UI separately, but do not try to compensate for external spend beyond recheck and warning.

## 6. Routing and scheduler
- Priority FIFO by project/job created time; user can reprioritize queued jobs only with audit. Dependency job needs COMPLETE and selected source asset frozen; failure marks dependent BLOCKED conceptually (queued+dependency failure code, user resolves).
- Global account lease per stable internal account key matching potentially multiple provider profiles for same signed-in Google identity. Unknown mapping blocks paid send. Local tasks unbilled CPU queue with concurrency e.g. 2, FFmpeg heavy tasks cap 1, set config.
- Only one server process owns SQLite worker; use DB lease (owner_id, fencing epoch, heartbeat), not just in-memory mutex. New process must not resend a stale lease SUBMITTING job. Recovery validates PID/session and marks ambiguities.
- Snapshot captures mode, engine, account, project binding, shot revision, input hashes, prompt bytes hash, duration/aspect/quality/count, model, continuity, capability hash, quote reference/cap. Editing shot creates new revision and invalidates stale prepared plan; running job retains old inputs.
- Use per-job dedicated staging directory, output file named controlled counter/UUID. Media integrity check plus DB TX commit. Orphan staged assets quarantined on startup, not automatically billed/re-generated.
- Results can include multiple variants; each variant becomes take if linked to shot; selected take not changed silently. Export reruns never call provider unless user explicitly requests separate generation.
- Upstream independent catalog not truth for Studio, used as evidence during reconciliation; map external handle+profile/project, not global UUID alone.

## 7. Failure/observability
Health map: DB read/write, FFmpeg, Python, gflow version, browser availability, provider auth, caps, disk, queue/unknown holds. Metrics local: queue depth, run duration, stage, counts, quote/actual/unknown, errors by category. Append audit events with actor (operator/agent/system), request/job IDs, old/new state, timestamp and redacted summary. Keep rotating logs (default 7 days or 50 MB configurable). Approval UI must not rely on log output; DB ledger authoritative.

## 8. Creative state and boundary
Separate controller for planning but common project store and auth. Creative run state: PREPARED → CONSENTED (remote only) → RUNNING (persist marker before call) → VALIDATING → PROPOSAL_READY or INVALID/FAILED_SAFE/FAILED_FINAL/UNKNOWN/ABANDONED. For local/mock and import, no external consent required. UNKNOWN is not retried automatically; creative requests have independent usage metadata. Flow Agent uses shared global account lease with generation, separate Agent query quota, and persistent media-side-effect block; cloud API cost is not Flow credit. Invalid proposal never writes storyboard. A proposal revision is immutable; edits create next revision. Apply an accepted revision with expected project version and idempotency key in a transaction; preserve prior scenes/takes and mapping. Source for planner is text brief plus explicit existing summary/locks; media bytes are not sent to creative provider. Provider endpoint/model selected by user and config, no raw tools. Actual image/video prompts go only through render controller after apply and separate approval. See [AI-STORY-STUDIO.md](AI-STORY-STUDIO.md).

## 9. Flow Agent planning sequence
```mermaid
sequenceDiagram
  participant U as Operator
  participant C as Creative controller
  participant D as SQLite and account gate
  participant B as Narrow Flow Agent bridge
  U->>C: Prepare (provider, context, local bounds)
  C->>B: Read-only readiness, Always confirmation, no pending action
  C-->>U: Exact text request and quota consent
  U->>C: Confirm one text query
  C->>D: Acquire global account lease, verify no unresolved blocks
  C->>B: Recheck binding and policy
  C->>D: Persist RUNNING marker and pending side-effect state
  C->>B: Submit text once (no media action)
  alt Completed response, positively verified no media side effects
    B-->>C: Correlated text and evidence
    C->>D: Persist clear state, validate JSON and proposal
    C-->>U: Review or validation error
  else Pending media approval, unexpected media or ambiguous send
    B-->>C: Decline-only if safe, no approval
    C->>D: Persist block and evidence, reconcile read-only
    C-->>U: Blocked/unknown; no auto retry
  end
```
Binding and one-query consent are part of immutable request hash; Flow Agent does not claim SDK token enforcement. Pending/unknown/incident rows block the account after restart and lease expiry, even if ordinary job ledger has no render job. Other providers continue only if independently safe. See [FLOW-AGENT-INTEGRATION.md](FLOW-AGENT-INTEGRATION.md) and [DATA-MODEL.md](DATA-MODEL.md).

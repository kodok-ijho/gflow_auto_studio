# Testing & QA

## 0. Mandatory phase exit
Jalankan skenario acceptance end-to-end per phase di [PHASE-EXIT-TESTS.md](PHASE-EXIT-TESTS.md), bukan hanya unit/QA granular. Setiap gate membutuhkan record PASS dan evidence. User tidak perlu menyetujui paid test untuk P0–P5.

## 1. Strategy
Unit (schema, state, math, mapping), integration (SQLite, media, queue, REST/MCP), contract (fake gflow process stdout/exit/status), E2E (local panel with mock provider), regression existing upstream. CI offline generation; network prohibited in mock (dependency install separate). Real media test fixtures: synthetic color bars, test tones and generated PNG, no user PII. FFmpeg/ffprobe run on synthetic inputs. Freeze clock/IDs for deterministic tests. No paid live test until exact operator approval.

## 2. Mock provider fixtures
Provide complete result, accepted then delayed output, unsupported caps, exact quote & changed quote, balance unavailable, auth required, no-submit validation, accepted-but-response-lost, provider denial, unknown charge, disk full/download failure, malformed JSON, version mismatch, combined vs continuation-only extend and multiple variants. Fake executable asserts argv (paths with spaces/Unicode/metacharacters), emits expected newline/JSON, never reaches network. Fixtures include actual 8s + 7s MP4 (small resolution, tone/silence) and known source metadata; measured with ffprobe. Mock cap e.g. 5 credits illustrative not Google pricing.

## 3. Test matrix
| ID | Scenario | Expected |
|---|---|---|
| QA-01 | Blank project CRUD/archive/import legacy; schema migration twice | stable IDs, atomic, reversible archive, no duplicate import |
| QA-02 | Reorder shot, edit revision mid-render | stable order; old job result uses approved revision |
| QA-03 | Upload duplicate bytes, bad MIME, traversal, symlink escape | dedupe, invalid denied; no path leak |
| QA-04 | Read-only discover, mock/offline/auth required, unsupported mode | feature reasons; no generation |
| QA-05 | T2I/I2I fixture | take/asset captured correctly; no pricing invention |
| QA-06 | T2V, I2V, start+end, R2V; invalid frame+refs | valid maps exactly; invalid rejected before submit |
| QA-07 | Native Extend source binding, one hop 7s result, combined output, unavailable follow-up | correct length/provenance; no duplicate append; no silent chain |
| QA-08 | Frame chaining uses true last frame | derived asset, explicit I2V quote; source unchanged |
| QA-09 | Edit/upscale supported/unsupported | new variant; cap guard; source preserved |
| QA-10 | Concurrent same account from two engines and duplicate HTTP request | one lease, one job, single invocation |
| QA-11 | Missing/expired/changed quote, cap, balance, account mismatch | block before send, no provider invocation |
| QA-12 | Crash before SUBMITTING vs after marker/accept/poll | safe reset only proven no-send; UNKNOWN hold otherwise |
| QA-13 | Cancel queued vs stop accepted | canceled_safe vs ABANDONED; no refund claim |
| QA-14 | Download failed then recover | no paid resend, asset links once |
| QA-15 | Reconcile unknown with evidence/no evidence | hold persists until confirmed; audit |
| QA-16 | Reserve→charge with leftover, failed accept, aggregate budget | no double-count; liability held, correct project/account cap |
| QA-17 | Select/reject take, stale revision, export manifest | history retained; selection explicit |
| QA-18 | Timeline mixed fps/aspect/no audio, 8+7+7 fixture, trim boundaries | actual durations, no unintended freeze, codec and dimensions valid |
| QA-19 | TTS/captions optional missing dependency, subtitle timing/audio levels | disable gracefully; valid exports when present |
| QA-20 | Export unique path, disk full, local cancel | no overwrite, no incomplete success, source preserved |
| QA-21 | REST schema, Idempotency-Key/body mismatch, CAS, SSE reconnect | correct status, stale event ignored, no secrets |
| QA-22 | MCP direct approval attempt and legacy bypass route | denied; same guard as UI |
| QA-23 | Backup/restore, corrupt/missing asset, new schema | consistent manifest, fail safe, no credentials |
| QA-24 | Host/Origin/CSRF, path traversal, XSS, command injection, logs | reject/escape/redact; loopback only |
| QA-25 | UI 360/768/1024/1440, keyboard modal/reorder, reduced motion, dark | accessible, no clipped approval, explicit state |
| QA-26 | 100-shot mock board render timing, local queue load | capture machine specs, thresholds NFR-03; no provider SLA |
| QA-27 | Contract version drift, corrupted stdout, missing tool | disable capability; no retry or false success |
| QA-28 | Live read-only preflight/manual paid smoke | verified separately by model/account/mode; no live claim from fixtures |
| QA-29 | Baseline upstream features regression | retained or feature flagged with documented migration |
| QA-30 | Prompt injection in metadata/agent input, arbitrary shell flags | treated as data; no command injection/approval bypass |
| QA-31 | StoryPlan schema and semantic validator; malformed JSON, unknown fields, broken refs/cycles, duration mismatch | invalid blocked, no board mutation, explicit validation reasons |
| QA-32 | Creative providers mock, Flow Agent fake bridge, OpenAI/Gemini/local stub, MCP handoff; missing config and no Google login | adapter parity, explicit mock/live, no unapproved remote call, no provider fallback; no real Flow invocation |
| QA-33 | Cloud consent, stale hash, token limits, timeout and usage unknown; secrets/host checks | block invalid/expired requests, one send, unknown cost not zero, no automatic retry or key leakage; separate ledger |
| QA-34 | Brief, section refine, manual edit, locks/diff, revision persistence | preserve outside-scope and old revisions; invalid proposal can't apply |
| QA-35 | Apply proposal with duplicate key, stale project, existing takes and unresolved media refs | exactly once, stable map/provenance, placeholders, no auto spend, no overwrite |
| QA-36 | Entire brief-to-film mock journey + creative live preflight/manual per-provider | valid structured plan and explicit review/apply, playable mock export, no real Flow calls during mock creative stage; live features separately verified |
| QA-37 | Flow Agent source/license audit, read-only readiness and wrong/unsafe context/confirmation policy | no paid/query call preflight, disabled unless exact verified account/project/session, Always, no-media guard and G6 verified |
| QA-38 | v2→v3 DB migration and Flow Agent run origin, same-project/account context and incident persistence | preserves prior rows, validates FK/integrity, invalid state/constraints reject, durable block across restart |
| QA-39 | Flow Agent text-only request, one-query consent, malformed/stale/oversized response, quota/auth/challenge, unknown model/usage | no extra sends, no local mutation before apply, no fake tokens/cost; safe disable and explicit fallback |
| QA-40 | Agent prompts for media approval even zero-credit, unsafe policy shift, unexpected media, crash and shared lease with render | zero approvals/media calls, stop/decline-only if safe, persistent block/reconcile; no rerender or silent charge |
| QA-41 | Manual/import/Hybrid locks, scope/diff, Flow Agent UI and manual copy/JSON import | no login for manual, user data preserved, rejected invalid output, clear distinction text vs visual asset, no auto network |
| QA-42 | End-to-end Flow Agent fake bridge → proposal → explicit apply → separately approved mock assets/video → export, REST/MCP adversarial | verified provenance and no bypass, one query per consent, zero real calls, distinct quota and media ledger |
| QA-43 | Live Flow Agent short plan and subsequent scoped refine, separately authorized, verified policy/account/project/session | schema and lock validation, real text only, positive no media/charge evidence, recorded query allowance if known; otherwise disabled |

## 4. Manual QA (no paid unless explicitly approved)
1. Start in mock; new project, enter story brief, generate and refine example structured proposal, validate and apply, add synthetic refs, plan T2V/R2V/I2V/native extend, select mock output, chain 1, trim, export. Verify file in player. 
2. Stop server during mock SUBMITTING, restart, confirm UNKNOWN and no duplicate invocation. Reconcile fixture and recheck ledger.
3. Run read-only diagnostics on installed engine; user signs in using browser. Verify actual version, active account alias/binding, host, supported models, capabilities, balance, quotes and cap. If warning/denial stop; don't change safety settings or bypass. 
4. If operator separately approves, one minimal live operation with exact prompt/assets/cap and then review result; record actual time, file probe, provider output kind, charge evidence, status. Native Extend requires existing selected source and separate approved hop; don't loop extend without new explicit approvals and validated handles. Test model availability and no-spend integration first.
5. Record matrix OS/browser/version/account plan alias, feature status pass/fail/not-tested and reason. No raw tokens or identifiable reference media in test report. 
6. Release gate by feature: working mock, verified live or disabled. Failing live must not block local planning/export.

## 5. Test commands (target)
Keep npm check/upstream tests. Add `npm run lint`, `npm test`, `npm run test:contract`, `npm run test:integration`, `npm run test:e2e:mock`, `npm run test:security`, `npm run test:media`. These are proposed scripts to implement in package.json; do not assume currently present. Tests default mock; live checklist separate manually initiated. Capture output and versions in docs/TEST-REPORT.md.

## 6. Creative fixture matrix
Stub provider SDKs for cloud/local, deterministic mock and MCP import. Test generated JSON conforms to schema, duration tolerance, stable IDs, role/dependency semantics, request capping and consent; malicious output extra fields/tool instructions rejected; edits outside refine scope rejected. Test no actual Flow calls in mock and zero render calls while any creative run/apply. A configured live creative provider is tested only with explicit remote consent and API token bounds or the Flow Agent-specific local bounds/one-query guard; record model and usage, no paid tests in CI. Local provider readiness may be checked without Google login.

## 7. Flow Agent fixture matrix
Fake only, no live dependency: ready text response including valid JSON; unsafe Always state unknown/changed; not signed in, wrong account/project/session; pending paid or zero-credit approval, verified/failed decline; stale or partial message; invalid JSON/schema, oversized text, injection; quota limit, auth expiry, challenge; crash before send/after marker, unknown side effect or unexpected asset, concurrent render attempt, incident evidence and explicit reconciliation. For actual live test QA-43, two separate authorized text queries, never automated by CI. Record no media changes using correlated catalog/history/approval evidence; if insufficient do not mark PASS.

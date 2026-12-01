# Requirements traceability

Traceability links PRD to ROADMAP task and TESTING-QA acceptance. IDs stable; extend rather than renumber. Status below is SPECIFIED (not implemented).

| Req | Main design | Task | Test |
|---|---|---|---|
| FR-01 | DATA-MODEL; UI-UX | T03/T04/T09 | QA-01 |
| FR-02 | DATA-MODEL; PRODUCTION-WORKFLOW | T04/T09 | QA-02 |
| FR-03 | DATA-MODEL; UI-UX | T03/T04/T09 | QA-03 |
| FR-04 | ENGINE-INTEGRATION; SECURITY-CREDITS | T05/T07 | QA-04/QA-27 |
| FR-05 | ENGINE-INTEGRATION | T05/T07/T10 | QA-05 |
| FR-06 | ENGINE-INTEGRATION | T05/T07/T10 | QA-06 |
| FR-07 | ENGINE-INTEGRATION; PRODUCTION-WORKFLOW | T11 | QA-07/QA-08 |
| FR-08 | ENGINE-INTEGRATION; PRODUCTION-WORKFLOW | T13 | QA-09 |
| FR-09 | SYSTEM-DESIGN | T06/T10 | QA-10/QA-12–QA-15 |
| FR-10 | SECURITY-CREDITS | T06/T10 | QA-11/QA-16 |
| FR-11 | UI-UX; DATA-MODEL | T10 | QA-17 |
| FR-12 | PRODUCTION-WORKFLOW | T12 | QA-18 |
| FR-13 | PRODUCTION-WORKFLOW | T13 | QA-19 |
| FR-14 | PRODUCTION-WORKFLOW | T12/T13 | QA-20 |
| FR-15 | API-MCP; SECURITY-CREDITS | T14 | QA-21/QA-22 |
| FR-16 | DATA-MODEL; SYSTEM-DESIGN | T03/T06/T15 | QA-01/QA-12/QA-23 |
| FR-17 | DEPLOYMENT-OPERATIONS | T01/T05/T15/T16 | QA-04/QA-27/QA-28 |
| FR-18 | UI-UX; DESIGN-SYSTEM | T09/T10/T15 | QA-25 |
| FR-19 | AI-STORY-STUDIO; UI-UX | T18/T20/T21/T23 | QA-31/QA-32/QA-36 |
| FR-20 | AI-STORY-STUDIO; SECURITY-CREDITS | T18/T20/T24 | QA-32/QA-33 |
| FR-21 | AI-STORY-STUDIO; DATA-MODEL | T19/T20/T21 | QA-31/QA-34 |
| FR-22 | AI-STORY-STUDIO; PRODUCTION-WORKFLOW; API-MCP | T19/T21/T22/T23 | QA-35/QA-36 |
| FR-23 | FLOW-AGENT-INTEGRATION; AI-STORY-STUDIO; SYSTEM-DESIGN; API-MCP | T25/T26/T27/T28/T30/T31 | QA-37/38/39/42/43 |
| FR-24 | AI-STORY-STUDIO; UI-UX; FLOW-AGENT-INTEGRATION | T28/T29/T30 | QA-34/35/41/42 |
| FR-25 | FLOW-AGENT-INTEGRATION; SECURITY-CREDITS; DATA-MODEL; API-MCP | T25/T26/T27/T30/T31 | QA-37/38/39/40/42/43 |
| NFR-01 | SYSTEM-DESIGN | T03/T06 | QA-12/QA-23 |
| NFR-02 | SYSTEM-DESIGN; SECURITY-CREDITS | T06/T08/T27 | QA-10/QA-40 |
| NFR-03 | UI-UX | T09/T15 | QA-26 |
| NFR-04 | SECURITY-CREDITS | T02/T14/T15 | QA-24/QA-30 |
| NFR-05 | SECURITY-CREDITS | T05/T06/T07/T27 | QA-04/QA-11/QA-27/QA-40 |
| NFR-06 | DEPLOYMENT-OPERATIONS | T01/T15/T16 | QA-28/QA-29 |
| NFR-07 | DESIGN-SYSTEM; UI-UX | T09/T15 | QA-25 |
| NFR-08 | DATA-MODEL; PRODUCTION-WORKFLOW | T03/T12 | QA-03/QA-20/QA-23 |
| NFR-09 | SECURITY-CREDITS | T02/T06/T15 | QA-16/QA-24 |
| NFR-10 | ENGINE-INTEGRATION | T07/T08/T17/T31 | QA-27/QA-37/43 |
| NFR-11 | AGENTS; TESTING-QA | T01/T02/T15 | QA-29 |

## Phase validation
Use case per phase menghubungkan QA IDs dengan phase gate; lihat [PHASE-EXIT-TESTS.md](PHASE-EXIT-TESTS.md) dan ../contracts/phase-gates.json. Seluruh Phase **P0–P5 (`G0`–`G5`: 53/53 mock UCs)** telah diimplementasikan dan lulus pada mode mock/offline (`docs/phase-reports/P0.md` s.d. `P5.md`, `docs/TEST-REPORT.md`); Phase **P6** mencatat `G6A BLOCKED` dan `G6B NOT_RUN` dan seluruh kapabilitas live provider tetap `NOT_LIVETESTED`.

## Phase P0 Implementation & Evidence Records

```text
Task: T01 (FR-17, NFR-06, NFR-11 | QA-04, QA-27, QA-29 | UC-P0-01, UC-P0-03)
Spec status: SPECIFIED
Implementation status: IMPLEMENTED
Mock evidence: npm run check; node --test tests/storyboard-merge.test.js tests/contract/bootstrap-attribution.test.js tests/contract/gflow-discovery.test.js (PASS; gflow-cli 0.108.0 wheel SHA-256 verified, 15 read-only fixtures captured, 0 paid invocations)
Live evidence: NOT_LIVETESTED (no Google login; offline_discovery only)
Known limitations: Linux aarch64 primary verified; Windows/macOS smoke not run; gflow image t2i & video upscale lack --max-credits cap guard.

Task: T02 (NFR-04, NFR-09, NFR-11 | QA-04, QA-24, QA-29 | UC-P0-02, UC-P0-04, UC-P0-05)
Spec status: SPECIFIED
Implementation status: IMPLEMENTED
Mock evidence: npm run typecheck:contracts; npm run test:unit; npm run test:security; npm run test:integration; tests/contract/schema-migrations-freeze.test.js; tests/security/mcp-tool-guard.test.js (PASS; 38/38 upstream HTTP ops & 31/31 MCP tools inventoried, all paid/mutation routes 403 fail-closed in mock, 16 direct-spend/remote MCP tools unregistered, SQLite v1->v2->v3 parity & FK rollback verified via node:sqlite, 0 outbound egress); optional probe simulations/contract_simulation.py 33/33 OK (SIM_CONTRACT only)
Live evidence: NOT_LIVETESTED

Task: T18 (FR-19, FR-20 | QA-31, QA-32, QA-33 | UC-P0-06)
Spec status: SPECIFIED
Implementation status: IMPLEMENTED
Mock evidence: tests/unit/story-plan-validator.test.js; tests/contract/creative-discovery.test.js (PASS; Draft 2020-12 + semantic + duplicate-key/single-fence checks; 6 creative providers offline discovery; openai@7.65.0 & @google/genai@3.6.1 pinned; 0 secret leaks, 0 network calls)
Live evidence: NOT_LIVETESTED (no cloud API keys or live model calls)

Task: T25 (FR-23, FR-25 | QA-37 | UC-P0-07)
Spec status: SPECIFIED
Implementation status: IMPLEMENTED
Mock evidence: tests/contract/flow-agent-guard-contract.test.js; tests/fixtures/flow-agent/{manifest,scenarios}.json (PASS; RohaanA/google-flow-mcp@a357dc36 audited MIT reference-only, 0 packages/tools installed/registered, zero-credit cost===0 media approval unconditionally rejected, manual copy/import fallback retained)
Live evidence: NOT_LIVETESTED (STUDIO_ENABLE_FLOW_AGENT=false until G6A + G6B)

Task: T03/T04 (FR-01, FR-02, FR-03, FR-16, NFR-01, NFR-08 | QA-01, QA-02, QA-03, QA-23 | UC-P1-01..UC-P1-05)
Spec status: SPECIFIED
Implementation status: IMPLEMENTED
Mock evidence: npm run gate:p1 (PASS; projects/boards CAS, atomic asset ingest & SHA-256 dedup, legacy import journal, VACUUM INTO backup/restore excluding profiles/secrets)
Live evidence: NOT_LIVETESTED

Task: T19/T26 (FR-21, FR-22, FR-23, FR-25 | QA-34, QA-35, QA-38 | UC-P1-06, UC-P1-07)
Spec status: SPECIFIED
Implementation status: IMPLEMENTED
Mock evidence: npm run gate:p1 (PASS; v1->v2->v3 additive persistence, immutable briefs/proposals, atomic idempotent apply, flow_agent_runs durable block across restart)
Live evidence: NOT_LIVETESTED

Task: T05/T07/T08 (FR-04, FR-05, FR-06, FR-17, NFR-02, NFR-05, NFR-10 | QA-04, QA-05, QA-06, QA-27, QA-30 | UC-P2-01, UC-P2-07)
Spec status: SPECIFIED
Implementation status: IMPLEMENTED
Mock evidence: npm run gate:p2 (PASS; EngineRouter, MockEngineAdapter, GflowEngineAdapter shell:false argv safety & version/JSON drift rejection, LegacyFlowAdapter disabled by default)
Live evidence: NOT_LIVETESTED

Task: T06 (FR-09, FR-10, FR-16, NFR-01, NFR-02, NFR-05, NFR-09 | QA-10..QA-16, QA-22 | UC-P2-02..UC-P2-06, UC-P2-08)
Spec status: SPECIFIED
Implementation status: IMPLEMENTED
Mock evidence: npm run gate:p2 (PASS; global account_leases, ProductionController single-submit/approval/idempotency/integer ledger, crash->UNKNOWN hold, cancel vs abandon, download recovery)
Live evidence: NOT_LIVETESTED

Task: T20/T27 (FR-19, FR-20, FR-21, FR-23, FR-25, NFR-02, NFR-05 | QA-31..QA-34, QA-37..QA-41 | UC-P2-09..UC-P2-13)
Spec status: SPECIFIED
Implementation status: IMPLEMENTED
Mock evidence: npm run gate:p2 (PASS; CreativeController, mock/cloud-stub/mcp-handoff adapters, Flow Agent fail-closed bridge refusing zero-credit & paid media approvals, shared lease & durable account block)
Live evidence: NOT_LIVETESTED (STUDIO_ENABLE_FLOW_AGENT=false until G6A + G6B)

Task: T09/T10/T11/T21/T28 (FR-01..FR-03, FR-05..FR-07, FR-09..FR-11, FR-18, FR-19, FR-21..FR-24, NFR-03, NFR-07 | QA-01..QA-03, QA-05..QA-08, QA-11, QA-12, QA-15, QA-17, QA-22, QA-25, QA-26, QA-31, QA-32, QA-34, QA-35, QA-37, QA-39..QA-41 | UC-P3-01..UC-P3-11)
Spec status: SPECIFIED
Implementation status: IMPLEMENTED
Mock evidence: npm run gate:p3 (PASS; StudioRuntime + guarded /api/v1 REST endpoints + UI one-time approval/consent nonces + take review/stale indicator + Native Extend binding guard + FFmpeg Frame Chaining + responsive/a11y XSS-safe Studio UI + 5-tab AI Story Studio + Flow Agent safe UI & Manual/Hybrid JSON fallback; 100-shot board <2s)
Live evidence: NOT_LIVETESTED

Task: T12/T13/T22/T29 (FR-08, FR-12, FR-13, FR-14, FR-22, FR-24, NFR-08 | QA-09, QA-18, QA-19, QA-20, QA-35, QA-36, QA-42 | UC-P4-01..UC-P4-07)
Spec status: SPECIFIED
Implementation status: IMPLEMENTED
Mock evidence: npm run gate:p4 (PASS; non-destructive timeline continuity 8+7+7=22s & combined dedup, trim validation, local FFmpeg H.264/AAC 16:9 & 9:16 exporter, audio mix + SRT/VTT + graceful optional Kokoro/Whisper disable, disk-full/cancel staging cleanup, guarded V2V edit/upscale, full Story Studio & Flow Agent export manifest provenance)
Live evidence: NOT_LIVETESTED

Task: T14/T15/T23/T30 (FR-15, FR-16, FR-17, FR-18, FR-19, FR-22, FR-23, FR-24, FR-25, NFR-03, NFR-04, NFR-06, NFR-07, NFR-09, NFR-11 | QA-21..QA-24, QA-27, QA-29..QA-42 | UC-P5-01..UC-P5-08)
Spec status: SPECIFIED
Implementation status: IMPLEMENTED
Mock evidence: npm run gate:p5 (PASS; 53/53 mock UCs across G0-G5; guarded studio_* MCP server with 16 tools + 2 resources & zero approve/spend/raw Flow Agent tools, REST/MCP parity + SSE reconnect + Idempotency-Key, full mock brief-to-MP4 E2E + unified Flow Agent offline & adversarial suite, security adversarial suite, crash/backup/drift recovery, npm run doctor, docs/TEST-REPORT.md)
Live evidence: NOT_LIVETESTED (G6A BLOCKED and G6B NOT_RUN, awaiting verified binding, quote, safeguards and consent)
```

## Status/evidence template for implementers
```text
Requirement: FR-07
Task: T11
Tests: QA-07, QA-08
Spec status: SPECIFIED
Implementation status: NOT_STARTED | IN_PROGRESS | IMPLEMENTED | BLOCKED
Mock evidence: test path, command, output summary or NOT_RUN
Live evidence: NOT_LIVETESTED | VERIFIED | UNAVAILABLE (provider/host/model/version, date)
Known limitations:
Commit/PR:
```

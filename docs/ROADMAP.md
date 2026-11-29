# Implementation roadmap

Phases are ordered dependency gates, not calendar promises. Work in small commits; each phase can run with mock provider. Tasks grouped by domain owners in AGENTS.md. Never require user credential to finish P0–P5. P6 read-only and operator-authorized live test separately.

| Phase / Task | Work | Dependency / outcome |
|---|---|---|
| P0 / T01 | Import baseline review (pertahankan docs target), preserve licenses, run upstream tests, inventory routes, lock Node/Python/gflow/FFmpeg, record exact help & capabilities/test fixtures | no spend; discovery report, runtime pinned |
| P0 / T02 | Threat model, config/env, mock/live flags, baseline CI offline, contract freeze | T01; non-network mock demo |
| P0 / T18 | Creative contract freeze: StoryPlan schema/brief/SDK provider discovery, no-secret config, creative-vs-render guard | T01/T02; static schema and fixture tests |
| P1 / T03 | SQLite schema/migrations, workspace paths, atomic asset ingest, backup/export/import legacy board | T02; migrations & integrity |
| P1 / T04 | Domain projects/scenes/shots/revisions/characters/board; local media API | T03; CRUD tests |
| P1 / T19 | Additive creative schema v2 migration; briefs/runs/consents/proposal revisions/apply map | T03/T04/T18; validation/persistence |
| P2 / T05 | Adapter registry, fake provider, capability/quote validation, provider binding & diagnostics | T02/T03; interface parity |
| P2 / T06 | Controller + approvals/ledger/idempotency/lease + durable queue state machine, reconcile and recovery | T04/T05; crash & concurrent test |
| P2 / T07 | gflow subprocess wrapper (pinned command templates, result parsing, error mapping, quote guard); read-only tests and mocked stdout fixture | T05/T06; no live required |
| P2 / T08 | Existing Flow Studio provider adapter and refactor core.js route parity; disable raw paid routes; provider selection & account mapping | T06; safe legacy fallback preapproval only |
| P2 / T20 | Creative adapter registry (mock, OpenAI, Gemini, local, MCP handoff); consent/token/usage boundaries, structured schema & semantic validation, no-spend tests | T18/T19/T05/T06; mock provider fixtures, pinned SDK contracts |
| P3 / T09 | Studio UI shell, project, script/board/shot editor, character & asset library; responsive + a11y | T04/T05, mocked API contract |
| P3 / T10 | Prepare/approval UI, queue/history, review/take selection, credits, provider status + error states | T06/T09 |
| P3 / T11 | Native Extend single hop; result kind & actual duration; frame chaining extraction; validate deps | T07/T08/T10 |
| P3 / T21 | AI Story Studio UI and workflow: brief, generate/refine, tabs, edit/diff, apply/placeholder and production handoff | T19/T20/T09/T10; prompt-to-board mock |
| P4 / T12 | Timeline trim/order, media normalization, FFmpeg preview/export + manifest + QA | T04/T11 |
| P4 / T13 | Optional existing Kokoro/Whisper/audio mix/captions/editor features; V2V/upscale flags if cap guard available | T12; disabled if dependency unavailable |
| P4 / T22 | Proposal-derived reference/shot provenance and local composition/export | T12/T21; no auto render |
| P5 / T14 | REST and guarded MCP, no-spend default, local auth & protection, events/recovery; final integration | T06/T10/T12 |
| P5 / T15 | QA suite, docs/deployment/backup, mock end-to-end demo, OS smoke; baseline regression and security review | all P0–P5 tasks |
| P5 / T23 | Creative REST/MCP parity, full brief-to-film mock, provider guard and security regressions | T20/T21/T22/T14; mandatory end-to-end |
| P6 / T16 | Read-only setup/diagnostics, verify live account/host/model/quote capability, report matrix; optional individual operator-approved small live tests | operator consent needed to spend |
| P6 / T24 | Separate creative provider configuration/read-only readiness check and consented live planner verification per configured provider; record matrix | T16/T23; no Google login required for planning, no automated paid tests |
| P6 / T17 | Live compat bugfix, gate release mode per scenario; publish internal release notes only (no external deploy) | T16 results, no speculative claims |

## Gates
**Semua use case di [PHASE-EXIT-TESTS.md](PHASE-EXIT-TESTS.md) merupakan mandatory exit criteria.** Manifest kontrak di ../contracts/phase-gates.json; laporan per phase menggunakan template ../examples/phase-exit-report.example.md. Gate FAIL/BLOCKED/NOT_RUN menghentikan perpindahan phase. G6A/G6B berlaku terpisah; tanpa live approval, G5 mock release boleh, live feature belum lulus.

- G0: pinned upstream, licenses, mock run, no secrets; docs/IMPLEMENTATION-NOTES.md tracks verified flags and version output fixtures.
- G1: creative proposal persistence and additive schema v2; DB migrations from blank+legacy fixtures, all same-project validations, asset hash/path security, backup restore.
- G2: creative provider contract and schema/consent guard; contract fake provider; every spend path guarded; same job cannot submit twice; restart during SUBMITTING => UNKNOWN; guard across providers; provider denied stops.
- G3: one brief → generated/refined/applied creative proposal → mock four-shot board from example (fixtures generated locally), no login; each mode clearly labeled; capability-disabled path visible; UI keyboard and responsive.
- G4: real playable synthetic output MP4, actual durations, no double appending extend; manifest review and no overwrite; captions optional graceful degradation.
- G5: brief-to-final playable mock film + automated suite offline pass, review REST/MCP permission, documentation + migration + operational runbook, test results in TEST-REPORT.md.
- G6: read-only setup checks passed; each authorised live operation verified or marked unavailable/NOT LIVETESTED. Manual exact cap/approval; no testing charges blindly. If live tests not authorized, mock release valid, live remains disabled/not validated.

## MVP release notes checklist
What works vs conditional vs not tested, setup steps by OS, limitations per host/account, upstream versions/commit IDs, data handling/backup, troubleshooting, open bugs, release manifest. No "production-ready" claim before G6 evidence. UI screen shots/mock video may accompany QA but do not expose real account/media.

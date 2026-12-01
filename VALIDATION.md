# Documentation validation — v1.3 baseline

This historical report covers the 29 November 2026 documentation baseline. Current application evidence is recorded in [TEST-REPORT.md](docs/TEST-REPORT.md) and the [phase reports](docs/phase-reports/).

## Static checks
- 36 PRD requirements, 31 roadmap task IDs, 43 QA IDs and 63 unique phase-exit use-case IDs aligned with traceability and manifest; local Markdown links checked.
- SQLite full schema v3, v1→v2→v3 sequence and migration of populated v2 fixture tested in memory. Existing project, account, brief, creative run, consent, proposal/application and prior-proposal reference rows preserved. Foreign keys/integrity, versions, table/column/index/FK parity and new flow_agent provider/origin checked. Simulated pending-block projection, invalid policy/account/unchecked reconciliation rejected by SQL constraints; confirmed reconciliation accepted. Actual domain transactions, lease and guard implementation deferred to phases.
- StoryPlan example validated against unchanged JSON Schema v1 (existing fixture); provider provenance stored outside plan. Contract TypeScript shapes updated; compiler and runtime implementation deferred to P0.
- All mandatory UCs remain NOT_RUN. Static checks are not phase-gate or live provider execution.

## Not validated
- No upstream app source import, installed engine/SDK/Flow Agent bridge, actual Google or creative-provider login, text query, API charge, render, platform smoke, or deployment.
- Google Flow Agent documentation and third-party README inspected; safe no-media transport (including free media), version/selector/confirmation behavior, response correlation, JSON output, applicable quota and actual cost remain unverified. P0 source/license review and P6 live evidence are required. Flow Agent is preferred only after G6A/G6B PASS; automated path remains disabled if unsafe; manual copy/import fallback.
- No promise of multi-segment native Extend across accounts; unsupported modes disabled.
- v1.3 user-approved feature: Flow Agent preferred live, mock remains default; FR-23–25, ADR-15, manual/hybrid and hard separation of one-query consent from image/video approval.

## Executable contract simulation (29 November 2026)
33/33 independent reference simulation test methods PASS (0 fail/skip), in Python against actual v1.3 contracts, local SQLite, fake Flow Agent/render, and real FFmpeg synthetic output (31.021 s, decoded, source hashes preserved). [Report](docs/SIMULATION-REPORT.md), [reproduction](simulations/README.md), and [test log](docs/evidence/contract-simulation-v1.3.txt). This is **SIM_CONTRACT PASS only**; all 63 formal phase UCs remain NOT_RUN, and actual app/Google account verification remains unperformed. No live provider call, credential or credit.

# Document package validation

Date: 28 November 2026. Documentation and reference contracts only; no application code or live integration delivered.

## Checks
- Markdown inventory and all relative links: checked.
- PRD requirements, roadmap tasks, QA IDs and phase-exit manifest IDs: checked against document tables.
- Phase gate rules are specifications; no actual phase passed yet.
- SQLite draft schema: executed in a clean in-memory SQLite database; integrity and foreign-key checks; representative records and duplicate-approval constraint.
- Storyboard example: parsed JSON; references resolved; shot dependency order and planned duration sum checked.
- Archive: ZIP integrity and expected files checked.

## Not validated
- TypeScript declaration is a target interface; implementation/compiler validation is deferred to P0.
- No application source import, package install, real browser session, Google account login, video/image render, credit deduction, platform smoke test, or deployed web UI.
- Engine provider capabilities, prices and command flags are account/version-specific. Upstream snapshots in DECISIONS-SOURCES; P0/P6 verify exact runtime.
- No promise that all operations work on every account or that multi-segment native Extend is supported. Unsupported/unknown modes must fail closed; mock release remains usable.
- Requirements and API/schema may evolve in implementation via ADR and migration; user has not approved additional scope or live credit usage.

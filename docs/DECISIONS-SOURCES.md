# Decisions, upstream evidence, assumptions and risks

Baseline inspected 28 November 2026. Project target repository: https://github.com/kodok-ijho/gflow_auto_studio (documents-first; import upstream in P0). Decisions below are proposed defaults accepted for this documentation package; can be revised in ADR after user review.

## ADR
| ID | Decision | Why / alternative | Consequence |
|---|---|---|---|
| ADR-01 | Fork Flow Studio as base | Reuse existing panel, storyboard, audio/caption, Node flow controller; avoid rewrite | Preserve MIT notices, carry patch; compare upstream periodically |
| ADR-02 | gflow-cli sidecar subprocess as primary provider | Separate Python runtime; CLI easier to version/fake/test than importing internal Python or layering two MCP servers | CLI blocks while generating; parse real documented output; no fabricated job polling |
| ADR-03 | Flow Studio as explicit fallback only | Existing functionality useful when gflow lacks mode; no automatic spend reroute | Local provider registry, separate browser sessions, one lease/account, explicit confirmation |
| ADR-04 | One local canonical database + asset store | Upstream JSON files useful for portability but not sufficient atomic ledger | Import/export projections; adapter for existing storyboard; no dual authority |
| ADR-05 | Single operator loopback app | Session-based browser auth unsuitable for cloud multi-tenant; minimal exposure | No SaaS, LAN, public deployment v1 |
| ADR-06 | Runtime capabilities override feature wishlist | Flow changes models, host and limits | UI disabled/unknown per operation, recorded probe; upgrade gate |
| ADR-07 | Human approval + fail-closed | Provider does not guarantee idempotent paid requests or cancellation after accept | Durable submit marker, uncertain ledger hold, reconcile; no auto-retry |
| ADR-08 | Native extend distinct from extracted-frame chaining | Continuity, cost, audio and model restrictions differ | Explicit two modes; no silent downgrade |
| ADR-09 | Preserve media originals; proxy previews local | Reliable editing and rewind | Asset hash, FFmpeg derivative, manifest, nondestructive trim |
| ADR-10 | Mock first; no automatic live paid tests | Reproducible and safe | Real readiness documented separately |
| ADR-11 | Keep UI existing structure first, CSS tokens and responsive layouts | Minimize fork maintenance | Modernize incrementally; no UI clone of proprietary Flow |
| ADR-12 | Multi-extend not promised | Current gflow migration limitations | Sequential 1-hop orchestration only if validated, else native extend blocked or explicitly chain |
| ADR-13 | Additional providers later by same contract | ParkSangGwon native Scene Builder useful reference | No new provider integration in core v1 unless prioritized; don't fuse browser profiles |
| ADR-14 | AI Story Studio mandatory v1 (user approved) | Ide ke production plan penuh; separate Creative Engine from render | Structured proposal, review/revision/apply; no auto render, consent and usage separate; extended by ADR-15 |
| ADR-15 | Flow Agent preferred verified live planner (v1.3, user approved) | leverage existing Google account and conversational planning; keep mock default and API/local/MCP alternatives | safe normal UI bridge, one text-query consent, Always media-confirm, no auto approve, shared lease and durable account block; conditional live gate, Manual/Hybrid/import |

## Source snapshots
- Flow Studio: https://github.com/bakhtiarrifai/flow-studio ; inspected default main commit `ed709b08f9506757f95c5dbcb69bf6215149cf0d` (23 Nov 2026). Package declares Node >=22, Playwright Core, MCP SDK, Zod; panel is studio/index.html; src/core.js owns jobs; src/server.js shares a local controller across processes; src/flow.js manages browser operations; src/storyboard.js handles board JSON; assemble/captions/narrate/media modules. README documents continuation via last-frame extraction (not native extend), local panel and audio/captions. Linux tested by upstream, Windows/macOS not fully validated upstream. See https://github.com/bakhtiarrifai/flow-studio/blob/main/README.md and files under same repository.
- gflow-cli: https://github.com/ffroliva/gflow-cli ; develop snapshot `cdb439c25fcef941ba7afaea207c792eafe33e51` (28 Nov 2026 back-merge 0.108.0). Release metadata: https://pypi.org/project/gflow-cli/0.108.0/ . Inspect actual package and lock checks. CLI, MCP, Python, Playwright, local catalog. MIT.
- Capabilities: https://github.com/ffroliva/gflow-cli/blob/develop/docs/CAPABILITIES.md — capability command is offline, coarse not account probe. Provider no idempotent submit, no server cancel; CLI blocking; download recovery partial, MCP status/wait require task-aware client. Account host migration partial; one extend segment available on migrated host. Exact docs may lag new source; tests and live preflight must reconcile.
- Known issues: https://github.com/ffroliva/gflow-cli/blob/develop/KNOWN_ISSUES.md — multi-segment native extend/scene paths limited on migrated host, previous 7s actual vs 8s metadata causes freeze/silence if blindly concatenated. Use ffprobe & local trim; don't assume duration. Source `src/gflow_cli/cli_video_extend.py` indicates single-hop local-video variants and references in some paths; v1 only require proven account/project source media handle.
- Optional reference: https://github.com/ParkSangGwon/google-flow-mcp — native Scene Builder repeated extensions from last clip, some downloads require local concat. No implementation promised for v1.
- Earlier comparison only: https://github.com/LingJingAI-Labs/opencli-plugin-flow — Omni generation, ref video edit, no native extend. Do not add as required dependency.
- Google Flow Agent official help: https://support.google.com/flow/answer/17093911?hl=id (checked 29 Nov 2026). Built-in conversational planning/storyboard and prompt support; text queries currently have daily allowance by plan rather than Flow credits; generated media uses credits, in selected project; Always vs Never confirmation setting. Actual guard, UI and availability require validation.
- RohaanA/google-flow-mcp: https://github.com/RohaanA/google-flow-mcp (README inspected 29 Nov 2026). Documents chat, response/credit approval and session list tools through browser UI; Agent chat less-tested, no Extend. Reference only: P0 inspect actual commit, license, normal UI-only narrowed bridge, safe reject and no-auto-media guarantee; do not install or register arbitrary raw MCP tools. Not a verified live integration.
Licenses: retain copyright notices + MIT text from both repos; third-party FFmpeg/media/model licenses separately verify distribution. Do not imply official Google endorsement. All URLs and commits are traceable; no code run/live login performed to create this spec.

## Risk register
| Risk | Impact | Mitigation / gate |
|---|---|---|
| UI/endpoint changes | generation unavailable | preflight, mock, feature flags, version pin, read-only probe; no security bypass |
| Provider bills on accept, response lost | duplicate charges | durable intent, hold unknown, manual reconciliation, no automatic retry |
| Account mismatch | wrong charge/data | map account alias/profile/project; verify before approval/send |
| Multi-extend incompatible | continuity stops | validate per hop, not multi flag; explicit chain or disable |
| Character identity/style drift | inconsistent shot | reference/character sheet, take review, revision, provenance; no guarantee |
| Unsupported Google automation | account restrictions | user reviews terms; stop on warning/denial; no circumventing; use official alternatives when necessary |
| Engine output parse changes | import wrong asset/job | versioned contract and fixtures, validate shape, no success by exit code alone |
| Profile/credential leakage | account compromise | dedicated local profiles, restrictive permissions, no logs/backups/cookie export |
| Upstream change or incompatible license | maintenance | pin, verify license, dependency SBOM, automated compatibility test |
| Disk/FFmpeg issue | corrupt export | free-space check, staged files, ffprobe QA, no overwrite |
| Agent unsolicited media, unknown query side effect or unsafe UI | accidental credit/use or project mutation | require verified confirmation and no-media path, one-query consent and shared persistent block; if unsafe manual-only fallback |
| Agent quota/JSON limitations | unavailable or invalid proposal | local size limits, strict validator, no automatic follow-up or fallback; manual paste/import and alternate providers |
| Source media consent/copyright | privacy/legal | operator verifies usage/consent; avoid sharing; no rights bypass |

## Open validation, not blockers for implementation
Live Google account availability, capability per host/model, real costs, availability of characters/upscale/edit, repeated extend source handles, exact provider result schema/command flags, Windows/macOS path/FFmpeg compatibility. Mock fallback tests first; no guesses used to spend.

## v1.2 decision notes (29 November 2026)
AI Story Studio is promoted from backlog FR-19 to Must by operator approval. ADR-14 preserves existing render workflow. Provider adapter shapes and actual SDK APIs are implementation target, not verified upstream service claims; pin SDK/model capabilities in P0. Credential and live charge permission remain separately required. No source code implemented in this documentation change.

## v1.3 decision notes (29 November 2026)
Operator approves Flow Agent as preferred live creative planner, while preserving mock as development/default and existing separate generation architecture. FR-23–25 and ADR-15 add Full AI/Manual/Hybrid modes, safe text-only Flow Agent integration and quota/incident guard. Model selection/token enforcement may not be exposed by browser chat; do not equate it to Gemini API. Structured JSON and absence of side effects remain open validation. Source evidence is capability documentation only, not live test, financial commitment or permission to spend.

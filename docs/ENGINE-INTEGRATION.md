# Engine Integration — capability-driven adapter

## 1. Provider strategy
Provider MOCK always available; no network, synthetic assets. GFLOW (gflow-cli >= pinned release 0.108.0 at P0) main. LEGACY (Flow Studio's original browser automation) optional explicit alternate with same guard. Both MIT codebases; Google session and terms remain separate concern.

Keep gflow-cli as external process in dedicated Python environment. Invoke official installed CLI interface; no direct custom private API/token extraction. Read installed `gflow --version`, help/JSON command schema, `gflow capabilities --json`, `gflow doctor`, auth status as verified in P0; observe profile/host-specific limits separately. Upstream capabilities JSON is coarse and NOT live account probe; `yes/partial/unknown/no` normalized to per-mode available/unavailable/conditional/unknown plus reason, timestamp, version, account alias, host. Live render unavailable until mode verified or explicitly conditionally supported with trustworthy price guard.

## 2. Capability design (not universal promises)
| Mode | Mock | GFLOW baseline | LEGACY upstream | Routing v1 |
|---|---|---|---|---|
| T2I / I2I | yes | documented; host-dependent | documented | primary if available |
| T2V | yes | documented Veo/Omni | documented | primary |
| I2V first/last (local files) | yes | documented; mode dependent | documented | primary if validated |
| R2V multiple refs | yes | documented; limits dynamic | documented | primary |
| V2V edit | yes | documented (current); limits | documented | explicit |
| Native extend single hop | yes | partial; supported migrated path; actual duration measure | not documented | primary only |
| Native extend multi hop | fixture | command chain limited on migrated host | no | orchestrate sequential 1-hop only after validation, do not use segments>N unsupported |
| Last-frame chain | yes | I2V underlying; verify | documented | explicit separate operation |
| Characters/reuse | yes | partial by host/name/path; not all IDs | documented | explicit per mode |
| Upscale | fixture | documented tier dependent | validate | P1 |
| Scene create/assembly | local | partial by host | local FFmpeg | prefer local |
| Provider status/wait | fixture | CLI blocks; MCP tasks partial | existing browser worker | do not invent status |
| Server cancel | none | no | unverified | local stop only |
| Native idempotency | mock only | no | unverified | never assume |
| Quote + cap | fake | max-credits documented (video; verify each command) | inspect existing quotes | if missing, live blocked |

Source references: DECISIONS-SOURCES. UI show per-account mode matrix. Feature flags: mock=true, gflow.enabled=false until setup, legacy.enabled=false, extend.native=false until account/adapter verification; provider-upgrade requires new compatibility fixture. Use actual model names, supported aspect/resolution/duration and quota; no hard-coded model price. No use of undocumented provider feature just because UI shows it.

## 3. Normalized contract
See contracts/engine-contract.d.ts. Required:
- discover(): runtime versions, offline caps and toolchain
- sessionStatus(binding): alias and readiness; no secrets
- capabilities(binding): per operation + constraints/provenance; offline classification distinct from account validation
- quote(snapshot): read-only provider quote (amount/currency unit CREDIT or quota only for no-credit action, observed time, exact snapshot); estimate alone cannot authorize
- execute(snapshot, approval, events): one operation, events SUBMIT_ACCEPTED only if evidence, RESULT with files/IDs/raw codes redacted; no implicit retry
- reconcile(ref): read-only attempt to find existing output/charge; partial, return unknown if not provable
- recoverDownload(ref): non-generation recovery if documented; no spending; verify content
- stopLocal(handle): queued or local process only; accepted provider run may continue
Use `profileKey + providerProjectId + mediaHandle` mapping plus internal asset ID. Safe process spawn: executable allowlist/config path validated; subprocess argv array and sanitized env; no shell injection, no arbitrary paths. UTF-8 stream JSON or machine readable output discovered per pinned version; log stderr bounded, sanitize tokens/URLs and never display raw provider stdout to UI. Accept success only with validated result and file(s). Some commands write JSON envelope after completion, so keep SUBMITTING until evidence. A timeout/parse failure before submit evidence does NOT prove no submission.

## 4. CLI mapping for P0 verification
These are documented command families, not exact universal flags. During discovery save version-specific help fixtures and use only actual names/parameters. Never invoke a paid command merely to discover help; use --help.
| Operation | Family / examples |
|---|---|
| discovery | gflow --version; gflow capabilities --json; gflow doctor; gflow auth status |
| image | gflow image t2i; gflow image i2i |
| video | gflow video t2v; gflow video i2v; gflow video r2v; gflow video generate |
| extend | gflow video extend SOURCE PROMPT --project PROJECT_ID (one hop); verify output flag/credit cap in version help |
| edit | gflow video edit (verify availability/flags before enabling) |
| credit read | gflow credits user |
| catalog/read | gflow data list videos/projects; data sync (read-only mapping); verify supported recovery command |
| upscale | gflow video upscale / gflow image upscale |
| agent connect | gflow mcp run --no-spend for approved read-only access only (avoid duplicate paid tool path) |
Use the documented credit cap parameter for a specific operation only if supported and confirmed; route all paid calls through it or equivalently enforced legacy quote+click gate. For gflow video max-credits documented; do not use a guessed cap on edit/extend/upscale. Verify cap affected fields / actual price before send, quote mismatch invalidates snapshot. If cannot prove cap, disable that paid operation. Prevent provider tool/agent autonomous spend. Keep telemetry/update behavior opt-in when configurable; disable automatic checks in production and mock.

## 5. Native extend vs chaining
Native extend inputs: source external handle in same account/profile/project binding; prompt for what happens next; model and aspect validated against source; no automatic change to another mode. Quote per hop. Result may be extension-only or combined depending transport: detect output kind by provider contract and ffprobe; record actual duration and source provenance. Avoid appending a combined file twice. On migrated host no guaranteed multi-segment chain flags; one step per approval by default. If output source handle extendable, user can prepare next hop. If not, show blocked. For seamless scene local assembly compare actual boundary/duration/audio. Do not assume 8s; Known Issues 7s real clips and 8s metadata can create freeze/silence.

Frame chaining: extract decoded last frame with FFmpeg from selected local prior take; create derived image asset; submit I2V first-frame with explicit new prompt; user sees different operation/quote. Source audio continuation not guaranteed. If native extend unavailable, propose chaining without automatically switching or spending. End-frame and ingredient/reference modes may be mutually exclusive per live capability; reject or propose alternatives before approval. Cross-provider migration imports actual asset file within explicit account binding; never reuse foreign mediaId.

## 6. Error normalization and recovery
| Code | Meaning | Paid? / action |
|---|---|---|
| INVALID_INPUT | validation/unsupported spec | no; fix |
| AUTH_REQUIRED | user login needed before send | no if verified; manual login |
| CAPABILITY_UNKNOWN / UNSUPPORTED | no proven operation | no if preflight; disable |
| QUOTE_UNKNOWN / QUOTE_CHANGED / CREDIT_LIMIT | no exact cap or insufficient | stop before send; reprepare |
| PROVIDER_DENIED | restriction, policy, throttle | stop; do not bypass; charge status unknown unless confirmed |
| NETWORK_PRE_SUBMIT | verified not attempted | safe new intent only after approval policy |
| SUBMIT_UNKNOWN | uncertain accept after invocation | hold/resolution; no retry |
| PROVIDER_FAILED | provable final failure | may charged; reconcile |
| DOWNLOAD_FAILED | output accepted, file missing/invalid | read-only redownload only |
| VERSION_MISMATCH | contract/help changed | disable until validated |
| LOCAL_RESOURCE | disk/time/codec | local cleanup/retry unbilled only |
| LOCAL_ABORT | wait stopped | accepted may continue; reconcile |

Never infer "no charge" from nonzero exit code alone. Map exact upstream error semantics in tested adapter (e.g. host migration or cap refusal only safe if documented and matched preaccept); log raw code redacted. Preserve output references. Use separate attempt IDs; no reset of old attempt.

## 7. Separate creative engine
This document is for Google Flow render engine only. AI Story Studio uses the separate mandatory Creative Adapter specified in [AI-STORY-STUDIO.md](AI-STORY-STUDIO.md) and ../contracts/creative-engine-contract.d.ts. Creative proposals suggest render mode/model and asset prompt; neither mode nor price is authoritative until render preflight. Never invoke gflow/legacy render calls during brief-to-plan. The separate flow_agent creative adapter optionally uses verified normal Flow UI and mapped session, not upstream Agent batch media. It shares the account lease and durable incident block with render; other creative providers do not require Flow login. See [FLOW-AGENT-INTEGRATION.md](FLOW-AGENT-INTEGRATION.md). Any later character sheet/still or video generation follows this document's same approval guard.

### Live storyboard acceptance: character continuity (not yet verified)

The pinned CLI contract maps R2V ingredients to repeatable `--ref` arguments in storyboard order, and I2V keyframes to `--initial-frame` / `--end-frame`. The controller pins the approved image bytes and rejects a missing or changed image before submission. This contract is tested offline; it does not verify the signed-in account, the price quote, uploaded media behavior, or the returned result envelope. Do not enable the live gate on this basis.

For the first signed-in acceptance run, use a dedicated Flow project and a synthetic adult character reference. Verify the account, project, supported model/aspect, and exact shot quote first. Start with a separately approved references-to-video shot, choose its take, then test an approved image-to-video continuation seeded by an extracted **image** from that take (not by a video clip). Use Native Extend only if independently verified and approved. A third shot with a hard cut can reuse the original reference. Start with one take per shot; do not retry uncertain charges.

A pass requires all ordered storyboard beats in the final export, visible review of identity/outfit/props across shots, no gaps or duplicated continuity segments, and a playback review of narration, music and captions when present. For a vertical pilot, check the final 1080 × 1920 MP4 on mobile. A successful local export or manually imported Flow clip is not evidence of automated live rendering; record which path was used. Never auto-post the file.

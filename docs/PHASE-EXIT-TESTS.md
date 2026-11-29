# Phase Exit — Mandatory Use-case Acceptance Tests

**Normatif.** Semua use case wajib pada phase terkait harus PASS sebelum phase berikutnya dimulai. Dokumen ini melengkapi ROADMAP dan TESTING-QA: QA-xx merupakan test granular; UC-Px-xx merupakan acceptance skenario end-to-end atau integration yang menentukan kelulusan phase. Tidak ada phase dianggap selesai hanya karena coding selesai.

## 0. Gate protocol (wajib bagi manusia dan agent)
1. Sebelum mengerjakan phase Pn, verifikasi gate Gn-1 telah PASS dengan evidence dan commit exact; P0 tidak memiliki predecessor.
2. Jalankan semua test di tabel phase dalam workspace bersih/mode mock dan jalankan regresi semua gate sebelumnya. Unit coverage per modul kritis bukan pengganti use case. Gunakan synthetic fixtures; matikan egress untuk test mock. Semua test memakai data dummy, bukan akun/media asli.
3. Simpan hasil aktual di `docs/phase-reports/Pn.md` (format contoh di examples/phase-exit-report.example.md) beserta commit SHA, OS/runtime/provider version, command, hasil tiap UC/QA, lokasi log/screenshot/manifest redacted, waktu, expected vs actual.
4. Mandatory UC lulus jika seluruh Then/assertion terpenuhi dan evidence ada. Status PASS, FAIL, BLOCKED, NOT_RUN. SKIP bukan PASS. Gagal/blocked/not run → gate BLOCKED, perbaiki dalam phase yang sama, ulangi skenario dan regression; jangan pindah phase. N/A hanya untuk subvarian opsional yang benar-benar tidak termasuk scope, dengan alasan dan verifikasi bahwa fitur disabled; tidak boleh mengecualikan mandatory UC.
5. Gate reviewer memeriksa evidence, data integrity, security/cost, regresi, dan dokumentasi. Gate harus PASS untuk membuka phase berikutnya. Mock-only P0–P5 boleh diluluskan tanpa akun Google. P6 memiliki G6A read-only (mandatory live-release), G6B per-feature paid/local live test (conditional, operator approval). Creative provider setup dan consent terpisah dari akun Google Flow. Jika user tidak mengizinkan live, gate G6B tidak PASS; release mock boleh, fitur live terkait tetap disabled/not verified. Jangan skip atau menagih untuk memperoleh PASS.
6. Coding agent wajib melaporkan blocker nyata (mis. toolchain belum tersedia) dan menyelesaikan pekerjaan non-paid yang masih dalam phase; tidak boleh membuat hasil tes/evidence palsu, menurunkan acceptance tanpa ADR/user scope approval, atau melanjutkan phase walau gate gagal.
7. `contracts/phase-gates.json` adalah manifest IDs dan prerequisites untuk runner/CI. Implementer menambahkan `npm run gate:p0` ... `gate:p5` yang menjalankan mapped tests, default mock; `gate:p6:readonly` dan checklist manual per-feature tidak memicu generation. Semua script masih target, belum tersedia saat dokumentasi disusun.

## P0 — Foundation & discovery (G0)
Preconditions: repo target, baseline upstream yang diinspeksi; fresh development machine/CI; tidak login Google.

| Use case | Given / When | Then (wajib) | Evidence / QA |
|---|---|---|---|
| UC-P0-01 Reproducible bootstrap | Repo docs telah ada; integrator import basis upstream dengan atribusi; install locked dependencies, jalankan baseline | docs/AGENTS existing tidak hilang; upstream notices dipertahankan; build/check baseline lulus atau incompatibility diperbaiki; runtime versions tercatat; clean clone hanya perlu documented setup | build log, versions, diff & LICENSE; QA-29 |
| UC-P0-02 Mock first-run | Tidak ada Google login, gflow tidak dipasang; start app | panel/health mock dapat dibuka di localhost; provider offline tidak mencegah editing; 0 outbound provider call, no paid path | health JSON, screenshot, network spy; QA-04 |
| UC-P0-03 Discover CLI contract | Pinned gflow-cli package tersedia (atau verified captured fixture dari release); query --version/help/capabilities without paid generation | command/version/flags/capability output fixture terekam dan valid; unknown features tidak di-enable; catat antara offline vs account probe. Jika actual executable belum tersedia, fixture boleh untuk coding tetapi G0 preflight versi aktual harus tuntas sebelum live | fixture + version matrix, no-spend logs; QA-27 |
| UC-P0-04 Security defaults | Clean configuration; request dari non-loopback origin; search repository/config for credentials | server bind loopback; mock flag default; no secrets committed; user tidak diminta password/OTP; routes paid inventory lengkap dan plan guard | config dump redacted, route inventory, rejection; QA-24 |
| UC-P0-05 Architecture freeze | Review PRD, ADR, contracts dan roadmap | all 33 req traceable; adapter boundaries dan migration plan freeze; baseline discrepancies recorded, unresolved blocking requirements fixed | signed-off phase report, traceability; QA-29 |
| UC-P0-06 Creative contract discovery | No Google login or planner API key; inspect provider adapter/runtime docs and validate example brief/plan | structured schema and contract version freeze, mock fixture valid, OpenAI/Gemini/local/MCP config paths defined; no network generation, unknown model/cost not claimed | schema validator/contract tests; QA-31/32/33 |

**G0:** seluruh 6 UC PASS, no unreviewed paid path or incompatible baseline; documented pinned runtime/contract. G0 tidak memerlukan real Google session.

## P1 — Persistence & project management (G1)
Preconditions: G0 PASS; blank DB + legacy storyboard fixture + small image/video fixtures.

| Use case | Given / When | Then | Evidence / QA |
|---|---|---|---|
| UC-P1-01 Project lifecycle | Empty DB; create 2 projects, rename, archive/restore, restart | IDs stable; separation data; archive non-destructive; info restored; migrations idempotent | DB assertions, API log; QA-01 |
| UC-P1-02 Board revisions | Add scenes/shots, reorder, duplicate, edit prompt, attempt stale version | correct unique ordinal; old revision immutable; stale patch 409; project isolation and persistent selected refs | DB snapshots, test trace; QA-02 |
| UC-P1-03 Asset + character ingest | Upload duplicate synthetic image, attach to character, attempt invalid MIME, oversized file, symlink/traversal | same project bytes dedup; metadata/hash valid; invalid rejected; cannot attach other project's asset; no data loss | hashes, storage listing, error assertions; QA-03 |
| UC-P1-04 Legacy migration | Legacy JSON/asset project imported twice, invalid refs in dry run | dry run no write; valid import once, source preserved, report skipped; invalid refs blocked; repeat not duplicate | migration journal + hashes; QA-01 |
| UC-P1-05 Backup + restore | Populate DB/assets, backup, simulate missing/corrupted asset, restore to new workspace | consistent DB and hashes; corrupt restore rejected; no auth profile/secret; originals unmodified; restore doesn't start jobs | manifest, restore log, integrity checks; QA-23 |
| UC-P1-06 Creative persistence | Migrate v1 project with existing takes; create brief, proposal v1/v2, apply map fixture; restart | migration additive, old board/media/ledger preserved; immutable revisions and same-project links; no raw API key or board update before apply | SQL migration assertions and data diff; QA-34/35 |

**G1:** 6 UC PASS, SQL foreign-key/integrity checks PASS, G0 regression PASS. No canonical metadata split across two sources.

## P2 — Engine, approvals, queue, reconciliation (G2)
Preconditions: G1 PASS; MOCK adapter, fake gflow process and legacy fake browser, one synthetic account bound to both engines, fixtures of quotes and failures. Stub instrumentation counts paid invocations (still no real spend).

| Use case | Given / When | Then | Evidence / QA |
|---|---|---|---|
| UC-P2-01 Provider capabilities | One mode present, others conditional/unknown; inspect both adapters and mock | provider/version/host reason shown; unsupported operations not submitted; status read-only | capability JSON + invocation count 0; QA-04/27 |
| UC-P2-02 Generate valid job | Create snapshot, quote 5 mock credits; local operator approve; same API request repeated | one job/approval/attempt; reserve 5; one provider call; output validated; selected take unchanged until user selects; charge derived only from evidence | request/ledger/asset assertions; QA-05/06/10/16 |
| UC-P2-03 No consent / mismatch | Wrong actor, expired nonce/quote, changed prompt/price/cap/account, unknown budget; attempt enqueue or send | every case blocked before call; stale snapshot invalid; quote unknown/changed shown; 0 sends | negative test table and counters; QA-11/22 |
| UC-P2-04 Cross-engine contention | Two jobs for same account using two profiles; concurrent worker/repeated HTTP requests | lease enforces one active send; second waits; duplicate idempotent request same job; never switch provider after attempt | concurrency trace + ledger; QA-10 |
| UC-P2-05 Failed/ambiguous submit | Kill process before SUBMITTING, after marker, after accepted but before output; restart | proven no-send handled safely; attempted ambiguous UNKNOWN and hold; no invocation replay; new sends blocked on account | restart evidence, state events, counts; QA-12/15 |
| UC-P2-06 Cancel/download recovery | Cancel queued; stop local wait after accept; simulate download failure; recover existing media | CANCELED_SAFE vs ABANDONED distinct; unknown liability; recovery never invokes render; one asset link | ledger state and counts; QA-13/14 |
| UC-P2-07 Adapter robustness | Fake process malformed JSON/nonzero/unknown code/version/denial with file names including shell metacharacters | no false success, no command injection, no automatic retries, no provider bypass; verified no-send vs unknown differentiated | argv/output fixture, event logs; QA-27/30 |
| UC-P2-08 Account budget | Enqueue multiple approved jobs within/above project budget, actual less than reserve, provider failure unknown charge | reject over cap; release residual only with evidence; no double count; hold unknown; reconcile read-only | ledger projection tests; QA-16 |
| UC-P2-09 Creative adapter contract | Use mock, OpenAI/Gemini/local SDK stubs and MCP proposal handoff; malformed output/unknown fields/reference cycles/invalid duration | normalize usage/state, schema+semantic validation; bad plan blocked with reason; no Google session or render call; offline fallback is explicit | provider spy, JSON fixtures; QA-31/32 |
| UC-P2-10 Creative consent and refine | Remote request prepared; expired/mismatched consent, token cap, unknown submit response; refine a selected section with locked fields | pre-send reject invalid/expired, at most one authorized request, unknown charge not zero, no silent retry/fallback; preserve outside-scope fields and prior revision; no API key in logs/DB | request counter, usage ledger, revision diff; QA-33/34 |

**G2:** 10 UC PASS; strict invariant one approval → one attempt; total duplicate paid sends = 0; all existing paid routes wrapped/disabled; previous G0–G1 regression PASS. Do not start UI phase with unsafe direct-spend path.

## P3 — Operational UI, generation & continuation (G3)
Preconditions: G2 PASS; synthetic references, fixture source clip+extension-only and combined variants.

| Use case | Given / When | Then | Evidence / QA |
|---|---|---|---|
| UC-P3-01 Complete first-run journey | New user mock app (no CLI, no login); create project, board, character/reference, four shot plan | accessible ≤3 entry actions to demo; project persists; mode forms/invalid refs clear; user can prepare shot without spend | screenshot/video or E2E trace; QA-01/03/25 |
| UC-P3-02 Quote and approve | User selects two valid shots and one unresolved native extend; prepare review | exact per-item cap and aggregate; unresolved excluded with reason; human approval required; expiry blocks; no hidden action | UI trace + network/ledger; QA-11/22 |
| UC-P3-03 Generate modes | Mock T2I, T2V, R2V, first-frame, start+end with validated inputs; incompatible frame+refs | valid result media and metadata; invalid fields rejected; take status and preview correct; no fake progress | E2E paths, artifact hashes; QA-05/06 |
| UC-P3-04 Native Extend | Selected compatible source take; prepare one hop; test source wrong project and unsupported account | valid extend adds provider-linked continuation only/combined recorded correctly, actual 7s fixture; incompatible/unknown blocked. New hop needs validated new source and approval | metadata + durations, zero invocation on rejected paths; QA-07 |
| UC-P3-05 Frame chaining | Native unavailable; operator chooses draft chaining, extract actual last frame, approve I2V | distinct visible mode; extracted frame verified; no silent fallback or unapproved spend; audio caveat | derived PNG/hash, invocation assertions; QA-08 |
| UC-P3-06 Queue/review and recovery UI | Running, unknown, failed, downloading, 2 takes, edited old revision | stage labels accurate; user selects/rejects, stale take marked; unknown warns charge and offers reconcile; old take retained | screenshots, audit; QA-12/15/17 |
| UC-P3-07 Responsive and a11y | 360/768/1024/1440 view, keyboard-only, 200% zoom, reduced motion/dark | no clipped primary control/quote, focus visible, reorder alternative, non-color labels; 100-shot board timing recorded | responsive snapshots, a11y and timing logs; QA-25/26 |
| UC-P3-08 Brief-to-story review | Fresh mock app, type brief/style/aspect/duration/language; generate plan; review story, characters, environments, shots and prompts | full structured draft, editable five tabs, character sheet/still placeholders (not generated), model/mode/duration warnings; no Google login/Flow call | E2E trace, schema-valid plan; QA-31/32/34 |
| UC-P3-09 Refine and apply | Edit character and refine one shot, lock untouched sections, review/apply valid proposal; replay apply and stale version; existing board has takes | new revisions/diff/revert; one atomic mapping; default append, duplicate replay, stale rejected; all existing takes kept and missing refs blocked; no auto render | mapping, DB snapshots, spy counts; QA-34/35 |

**G3:** 9 UC PASS; all mode labeling and safety UI verified; full four-shot mock plan with playable variants. Prior gates regression PASS.

## P4 — Timeline, editing & final media (G4)
Preconditions: G3 PASS; synthetic 8s source+7s extension media, mixed aspect/FPS, silent clip, captions, optional local TTS fixture.

| Use case | Given / When | Then | Evidence / QA |
|---|---|---|---|
| UC-P4-01 Assemble continuity | Selected source 8s and native continuation-only 7s twice; also combined result fixture | output computed 22s subject to probe tolerance; no duplicate append/freeze padding; combined kind handled; unknown output kind blocked | ffprobe JSON, timeline manifest, playback; QA-18 |
| UC-P4-02 Non-destructive edit/trim | Reorder clips, trim bounds, change aspect/FPS; try invalid negative/out-of-range trim | exact actual duration, rejected invalid trim; originals hash unchanged; crop/contain respects settings | before/after hashes; QA-18 |
| UC-P4-03 Audio/subtitles | Import narration/music/caption, mix, export; optional TTS/Whisper missing | levels/timing within output; valid SRT/VTT and burn-in when enabled; missing optional component disabled with explanation, core export works; no external call | ffprobe, subtitle checks, audio fixture; QA-19 |
| UC-P4-04 Export validation | 16:9 and 9:16 presets; disk-full simulation, repeat export/cancel | actual playable MP4, resolution/codec/duration correct, unique output and manifest; failed/partial not marked complete; no source overwrite | media probes, manifest, error path; QA-20 |
| UC-P4-05 Edit/upscale guarded | Supported mock edit/upscale, unsupported mode or unknown cap | variant linked to original; all paid paths gated; unsupported disabled, local resize labeled correctly | asset/ledger assertions; QA-09 |
| UC-P4-06 Plan-to-asset/export provenance | Applied AI proposal has character sheet/environment/shot still prompts and unresolved references; explicitly prepare/approve synthetic assets and clips then export | placeholders resolved only after selected valid assets; no auto-charges on apply; shot generation guard remains; playable output manifest records proposal/revision/selected takes | local probes, job/asset map and manifest; QA-35/36 |

**G4:** 6 UC PASS; playable export and manifest from real local FFmpeg synthetic media mandatory. P1 optional provider/audio feature may be disabled only if missing dependency path is tested and clearly labeled; no false support claim. Prior regression PASS.

## P5 — Integrated release candidate (G5)
Preconditions: G4 PASS; fresh install mock mode, browser UI + local MCP client, full fixture suite.

| Use case | Given / When | Then | Evidence / QA |
|---|---|---|---|
| UC-P5-01 API parity and MCP | Create project/board and prepare render via REST and MCP; direct MCP approval/spend attempt; SSE reconnect | same controller; agent gets review link not spend; unauthorized approval denied; duplicate requests and stale version handled | contract snapshots, tool registry, zero unapproved sends; QA-21/22 |
| UC-P5-02 End-to-end film | New workspace, import sample board, synthetic refs, mock generate/review/select, timeline mix/export | from draft to playable final MP4; credits/history/manifest coherent; no network; full project survives restart | E2E log, media manifest/probe; QA-01/05/06/07/08/17/18/20 |
| UC-P5-03 Security adversarial | Origin/Host/CSRF, path traversal, command injection, prompt/HTML injection, unauthorized asset | deny/escape, no token/PII logs, no shell, no unapproved spend or external upload; loopback only | test suite report, redaction assertions; QA-24/30 |
| UC-P5-04 Operational recovery | Process crash unknown job, restore backup, reopen queue, update dependency mismatch | unknown held, no duplicate sends; verified migration/backup; unsupported version disabled; mock remains available | runbook evidence, state/ledger; QA-12/23/27 |
| UC-P5-05 Release install and regressions | Clean installation per documented primary OS; repeat full offline test suite; additional OS smoke as available | reproducible start, all prior required gates PASS, successful local export. Unverified secondary OS explicitly NOT TESTED, not advertised as supported | install logs, version/OS matrix; QA-29/25 |
| UC-P5-06 Release handoff | Review README, docs, contract files, gate reports and known limitations | no unresolved critical/blocking issue, all required req mapped evidence, no credential in git, clear mock/live status; operator can run without CLI knowledge | release notes, phase report, audit |
| UC-P5-07 End-to-end AI Story Studio | Fresh mock, one brief → validated plan → section refine → apply → generate/select asset and video takes → timeline/export; agent handoff and unauthorized remote confirm | playable brief-to-film output, traceable revision+ledger; MCP imports only authorized draft; cannot bypass creative or render approvals, network provider calls zero | E2E screenshots/probe, provider and REST/MCP tests; QA-31–36 |

**G5:** 7 UC PASS + all required G0–G4 regression; release candidate mock may ship locally. Live not enabled automatically. No credential needed.

## P6 — Real-account verification (G6A read-only, G6B per feature)
Preconditions: G5 PASS; operator intends live mode and manually signs into specified Flow account/profile only for generation verification. Creative adapter readiness is separate and does not require Google Flow login. No automatic paid test.

### G6A — mandatory before any live spending
| Use case | Given / When | Then | Evidence / QA |
|---|---|---|---|
| UC-P6-01 Live identity/diagnostics | Operator signs in manually; run version, doctor, session/host checks | engine runtime matches pin; correct account alias and project binding; manual login only; no password/cookie/token persisted; no paid invoke | redacted doctor/status log, QA-28 |
| UC-P6-02 Live capability and quote | Query read-only model/capability and available balance; prepare representative modes | per-account mode flags with source/time; verified cap guard or disabled; no paid generation; unknown quote/host restriction fail closed | observed capability matrix, QA-28 |
| UC-P6-03 Safety/no-spend readiness | User tries disabled feature or outdated quote; cancel pre-send | no submit, no billing; denial/challenge halts provider, mock unaffected; stop and report if unavailable | ledger and invocation trace, QA-28 |
| UC-P6-07 Creative provider readiness | Configure selected creative adapter/model via secure operator config, with Google Flow disconnected; inspect readiness without completion | missing key/model disabled, correct provider/model/token parameter support verified, no external paid call, no secret exposure; local/MCP readiness independent | redacted provider config and readiness matrix; QA-32/33/36 |

### G6B — explicit operator-authorized live tests only, separate approvals
| Use case | Given / When | Then | Evidence / QA |
|---|---|---|---|
| UC-P6-04 Live generation per mode | Operator authorizes exact minimal image/video T2I/I2I/T2V/I2V/R2V/edit/upscale operation one at a time | validated artifact and model/length, charge evidence or unknown hold, actual cap guard; each tested mode independent | operator approval ID, redacted result, ffprobe, charge status; QA-28 |
| UC-P6-05 Live native extend | User selects verified compatible live take; authorizes one extend hop | native mode confirmed (not I2V chaining), actual duration and output kind measured, media handle mapped, billing checked. Repeat only with new approval and validated source. If provider unavailable, mark feature disabled; no fallback charge | stage/job/media IDs, duration, charge evidence; QA-07/28 |
| UC-P6-06 Live end-to-end & release matrix | Only already authorized/tested live artifacts; assemble locally; compare capabilities tested/not tested | validated playable export, no auto-spend; each live feature toggled ON only after its own verified test; untested/blocked stays OFF; platform-specific limits documented | export report + matrix, QA-28 |
| UC-P6-08 Live creative planning per selected provider | Operator explicitly authorizes text-only bounded request (remote separately with possible API cost); use short brief, validate/review output | real non-mock proposal matches schema/semantic checks, output and token usage/evidence tracked, no Google login/Flow jobs or credit consumed by creative stage; unconfigured/untested mode disabled | selected provider/model, consent, redacted usage and validated draft; QA-31/32/33/36 |

**G6A:** 4 UC PASS for full product live readiness; creative-only readiness (UC-P6-07) does not depend on Flow account tests, and render readiness (UC-P6-01–03) does not share creative credentials. Permit live approval only for the independently verified provider/mode. **G6B:** feature-specific validation PASS and audited; failure blocks that feature, not mock-only distribution. If operator unavailable or consent denied, G6B=BLOCKED (not PASS); no paid action, no claims of live readiness. Do not use Google restrictions or change account to force a pass.

## Gate evidence status
At documentation baseline all implementation UCs = NOT_RUN. The static schema/document validation in VALIDATION.md is not a gate execution. Only actual implementation evidence changes the state.

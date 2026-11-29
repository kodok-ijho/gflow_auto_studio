# Product Requirements Document — AI Video Studio

Versi 1.3 | Status: target baseline, belum implementasi.

## 1. Masalah dan tujuan
Pembuatan film lewat Google Flow saat ini memerlukan prompt per shot, unggah referensi, cek kredit, tunggu hasil, unduh, serta edit terpisah. Shot bersambung mudah tidak konsisten dan job gagal bisa memboroskan kredit. AI Video Studio menggabungkan planning, generation, continuity dan postproduction tanpa mengganti Google sebagai renderer.

Outcome v1: dari satu ide/prompt pengguna dapat menghasilkan production plan AI terstruktur (cerita, karakter, environment, storyboard, shot prompts) (Flow Agent preferred live dengan login Google; mock/manual/local dan provider API alternatif tidak perlu login Flow), mereview/revisi dan apply, kemudian merencanakan film, mengelola karakter, menghasilkan serta mereview tiap shot, melanjutkan klip jika didukung, dan mengekspor MP4 tanpa menyalin manual setiap hasil. Agent dapat mengelola planning dan proses yang sama melalui MCP, tetapi user tetap mengotorisasi kredit.

## 2. Persona
| Persona | Kebutuhan | Kendala |
|---|---|---|
| Creator/operator | Produksi film, social video, tugas/edukasi/iklan | waktu, kredit, konsistensi karakter |
| Editor | Review take, audio, subtitle, montage | durasi/aspect/quality |
| AI agent (delegated) | Rencanakan dan operasikan workflow melalui MCP | tidak mempunyai otorisasi biaya sendiri |
Dalam v1 semua manusia adalah operator workspace lokal yang sama; bukan RBAC multi-user. Agent = client terbatas, tidak memiliki sesi Google sendiri.

## 3. Scope dan prioritas
P0/Must: bootstrap/mock, project, AI Story Studio (brief-to-plan, Flow Agent sebagai preferred live planner setelah gate, creative provider adapters, Full AI/Manual/Hybrid, refine/manual edit, validate & apply, generation-ready asset prompts), storyboard, character & references, engine adapters, capabilities, T2V/I2V/R2V, image, native extend bila tersedia, manual-specified chaining, queue, preview & review, local timeline merge, credits/approval, resilience, export MP4, basic CLI/MCP, login via dedicated browser. 
P1/Should (ditargetkan v1 setelah P0): V2V edit, reusable character/voice, upscale provider, local narration/captions (Kokoro/Whisper), compose music/voice, export template, responsive mobile review. 
P2/Later: batch project manifests, motion transfer (Kling), avatar presenter, custom styles, advanced timeline/keyframes, LAN access, collaboration, SaaS/cloud, public publishing, payment system. Existing upstream fitur P2 tidak perlu dihapus, tetapi default disabled sampai diaudit dan scope jelas. Bukan tujuan: model AI baru, editing NLE kompleks, menerobos pembatasan Google, klaim unlimited/free generation, bypass watermark/rights protection, menghilangkan safety filters, sharing akun.

## 4. Journey
1. Install local app, mock default → pilih workspace → status toolchain → login manual dalam profil provider untuk live.
2. Buat project (nama, format, target panjang, batas kredit opsional). Di AI Story Studio, masukkan brief, style, aspect, durasi dan bahasa; pilih Full AI, Manual atau Hybrid; Flow Agent diprioritaskan untuk live setelah terverifikasi dan login; generate proposal teks dengan persetujuan query, review/edit/refine, lalu apply revision ke board. Manual script/board dan import StoryPlan tetap tersedia tanpa login.
3. Import reference/character sheet; tentukan shot mode, model, durasi, aspect, prompt, continuity link, reference roles.
4. Validasi shot dan kemampuan engine. Tampilkan preview biaya, readiness dan batas mode.
5. Approve sekali untuk snapshot shot atau manifest dengan cap dan masa berlaku. Schedule → run → review output, pilih take. Rerender adalah paid request baru.
6. Jika native extend unavailable, operator memilih last-frame chaining (bukan silently). True extend menggunakan video sumber/media handle dalam binding project yang sama.
7. Susun timeline, trim nondestructive, normalize FPS/aspect, narasi, captions, sound mix. Preview dan export. Backup project dan manifest.
8. Recovery setelah interruption: periksa job/ledger; reconcile bila ambigu. Jangan generate ulang otomatis.

## 5. Functional requirements
Semua acceptance conditional pada capability provider, yang tidak diverifikasi harus ditandai. MUST default untuk P0 kecuali disebut.
| ID | Requirement | Acceptance |
|---|---|---|
| FR-01 | Workspace/project CRUD | create/open/rename/archive; ID stabil; archive non-destructive; restore; list metadata |
| FR-02 | Script/scene/shot planner | create/duplicate/split/reorder; sequence deterministik; revision immutable saat job approve; duration total |
| FR-03 | Asset & character library | drag/drop atau picker image/audio/video; validate signature,size,hash; roles; character revision, consent context; no duplicate bytes |
| FR-04 | Capability + session preflight | per-engine status, host, account alias, allowed model/mode, limits, stale/unknown; mock mode clear; logout/manual login |
| FR-05 | Generate image | text/image references when supported; capture prompt/model, output file, upstream ID if available; user review; quota label |
| FR-06 | Generate video | T2V, local first-frame I2V, optional end-frame, R2V; reject incompatible frame/reference combo; aspect/duration/model/count validation |
| FR-07 | Native Extend & chaining | source take in same account/project for native; one-hop by default; actual clip duration measured; sequential dependent hops explicit; chaining separate mode with frame extraction |
| FR-08 | Edit/upscale (P1) | source asset linked, no overwrite; capability + quote guard; variant output; original retained |
| FR-09 | Queue & history | durable ordered jobs; per account exclusive; dependency tracking; cancel before submit safe; reconcile after attempted submit; status and reason codes |
| FR-10 | Credit & quota control | show quoted vs estimate vs actual; cap per job/run/project; explicit approve exact snapshot; no double submit/fallback; verify account mapping; stale quote blocks |
| FR-11 | Review & versions | take history, preview video, select/unselect, notes, rejected takes retained; compare metadata; chosen take locked by revision |
| FR-12 | Timeline & montage | ordered clips trim in/out, gap-free cut default, actual media durations; audio/video normalize; preview, output validation; source untouched |
| FR-13 | Audio + captions (P1) | local TTS/import, voice/music track, adjustable levels, SRT/VTT editable, burn-in option; warn availability/licensing |
| FR-14 | Export | MP4 preset, source manifest, resolution/aspect, ffprobe QA, save as unique name; no overwrite by default |
| FR-15 | REST/MCP | same controller, no parallel route around guard; read-only default MCP; create intent without spend; approval via local user UI |
| FR-16 | Persistence/recovery | SQLite transaction/control lease, boot recovery; safe import/export storyboard; backup/restore; audit |
| FR-17 | Diagnostics/settings | checks toolchain, versions, capabilities, auth; provider enable/disable, log redaction, profile path separated |
| FR-18 | Responsive accessible UI | desktop editing, mobile view/review, keyboard operation, ARIA/live regions, responsive controls |
| FR-19 | AI Story Studio (MUST) | dari satu brief hasilkan proposal lengkap: title/synopsis, beats, script, dialog/narasi, characters, environment, scene/shot storyboard, image/character-sheet prompts, shot prompts dan suggested production mode; demo mock tanpa Google login |
| FR-20 | Creative Engine adapters (MUST) | configurable mock, flow_agent, OpenAI, Gemini, local/Ollama, MCP handoff; secure config, model/status, bounded request, explicit consent remote, API token/cost vs Agent query quota vs render credits; no fallback otomatis |
| FR-21 | Review & refine (MUST) | editable tabs, whole/section refine, pinned fields, validated structured JSON, revision/history/diff/revert, invalid refs/duration/mode warning; no automatic board mutation |
| FR-22 | Apply production plan (MUST) | user-confirmed transactional/idempotent apply; stable draft-to-internal IDs/provenance, append default, no overwrite takes; asset placeholders + prompts, separate prepare/approve for images/video; no automatic rendering |
| FR-23 | Flow Agent live planner (MUST; conditional enablement) | planning via normal signed-in Flow UI in mapped project/session; no separate Gemini/OpenAI API key; return structured StoryPlan text, validate, explicitly refine; account/session/availability confirmed before use; no media generation or automatic approval; disabled until G6A/G6B |
| FR-24 | Planning modes & manual fallback (MUST) | Full AI/Manual/Hybrid; operator can paste story/character/storyboard or import valid StoryPlan JSON, lock supplied fields, choose refinement scope; no remote send in manual; unavailable Agent offers manual copy/import or explicit alternative without automatic retry |
| FR-25 | Flow Agent guard & quota (MUST) | verify confirmation Always and text-only behavior, bind exact account/project/session/request, one query per consent, track quota separately and actual evidence; reject media approval including zero-credit; if unexpected media or side effect unknown block account sends and reconcile; don't invent token/model/price |

## 6. Non-functional (testable)
- NFR-01: no lost approved intent/selected take on restart; all metadata mutation atomic. Jobs crossing submit boundary not duplicated.
- NFR-02: max one active Flow submission per Google account globally, across engines, planner and projects (shared lease; unresolved planner side effect also blocks render). Local tasks independent within bounded worker pool. No parallel rendering by default.
- NFR-03: on 100-shot mock board, dashboard initial render <2s on reference development machine (record specs), reorder feedback <200ms; don't promise provider render SLA. Video progress stage-based when unavailable.
- NFR-04: application bound loopback only, local random secret, origin/host checks, scoped file access, redact sensitive values; no cloud uploads of user files except explicitly requested provider generation; remote creative prompt requires request-specific consent, text only by default.
- NFR-05: generation fails closed on unknown capability, unsupported inputs, unknown quote or unapproved spend. Creative cloud API calls independently require approved request/model/token limits; Flow Agent requires verified text-only confirmation gate, exact one-query consent and local bounds; provider token caps may be unavailable, disclosed. Query quota, API money cost and Flow media credits remain distinct. No network in mock tests.
- NFR-06: Linux primary; Windows/macOS supported target after smoke, no unsupported platform claims. Node/Python/npm/FFmpeg versions locked/recorded. 
- NFR-07: WCAG 2.2 AA target; keyboard, reduced motion, label/form errors, no color-only status.
- NFR-08: preserve original media losslessly on ingest; actual output probed; disk-full safe errors; backups without secrets.
- NFR-09: all writes associated project/asset/job IDs; structured audit events, not raw prompts/auth headers. Telemetry disabled where supported by upstream; document any residual.
- NFR-10: graceful provider UI change → feature unavailable message, mock remains usable; operator can update provider after tested migration.
- NFR-11: repeatable local build, lockfiles, automated tests independent of provider availability.

## 7. Definition of product success
Demo mock: from a single story brief, generate and refine a validated proposal, apply without any Flow spend, then 4 shots, at least one character, one native extend fixture and one I2V chain fixture, 2 takes, approval audit, map actual timelines and export a real playable mock MP4. Recovery from killed process cannot resubmit ambiguous job. User can edit, review and export with no Google login in mock. Live readiness: independently verify configured Creative provider and generation provider, manual read-only preflight first; operator approves separate small test for each mode, including Flow Agent text-only and scoped refine; reports observed capabilities, charges, durations and result, without hardcoding pricing or assuming all modes. If provider fails, record limitation and disable affected live actions rather than blocking core mock workflow.

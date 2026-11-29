# AGENTS.md — AI Video Studio

## 1. Mandat
Implementasikan AI Video Studio termasuk AI Story Studio sebagai mandatory v1 berdasarkan dokumentasi ini, dengan Flow Studio sebagai fondasi workspace dan gflow-cli sebagai adapter utama. Utamakan perubahan minimal dan dapat diuji terhadap upstream. Scope v1 = lokal, single operator/single workspace, mock-first. Jangan membangun SaaS, mempublikasikan layanan, membeli subscription, atau mengirim data eksternal selain yang diminta dan diotorisasi. Jangan klaim fitur live lulus apabila hanya mock.

## 2. Sumber kebenaran dan urutan
1. PRD.md (scope/requirement), AI-STORY-STUDIO.md (mandatory brief-to-production), FLOW-AGENT-INTEGRATION.md (normative planner live), DECISIONS-SOURCES.md (ADR, baseline dan constraints).
2. SYSTEM-DESIGN, DATA-MODEL, schema.sql (domain, boundary, invariants).
3. ENGINE-INTEGRATION, engine-contract.d.ts, API-MCP, SECURITY-CREDITS (contract dan pengeluaran).
4. UI-UX, DESIGN-SYSTEM, PRODUCTION-WORKFLOW.
5. ROADMAP, TESTING-QA, PHASE-EXIT-TESTS, contracts/phase-gates.json, TRACEABILITY, DEPLOYMENT-OPERATIONS.
Jika konflik, dahulukan safety/credit constraints, lalu PRD dan ADR. Jangan ubah keputusan tanpa memperbarui dokumen dan traceability. Contract SQL/TS adalah draft implementable; perubahan schema/API wajib migrasi dan kompatibilitas. Catat assumption dan discrepancy upstream di docs/IMPLEMENTATION-NOTES.md.

## 3. Execution rules
- P0: gunakan repo target kodok-ijho/gflow_auto_studio; import basis upstream dari commit yang ditetapkan tanpa reset/menghapus docs. Simpan atribusi & LICENSE upstream. Review upstream src/core.js, src/flow.js, src/server.js, src/browser.js, src/storyboard.js, studio/index.html, tests, package lock. Rekam baseline runner dan hasil; jangan hapus perubahan user.
- Install dependency yang terpin serta hash/lockfile; tidak download executable yang tidak diverifikasi. gflow-cli di environment Python terisolasi (atau binary yang disediakan administrator). Jangan gunakan branch develop sebagai runtime release. Tidak autoupdate saat produksi.
- Creative engine target mock (default)/flow_agent (preferred verified live)/OpenAI/Gemini/local/MCP handoff; strict JSON Schema plus semantic validation. Cloud API calls require exact request/model/token caps/consent; Flow Agent via authenticated normal UI only, separate one-query consent, verified Always-confirm setting, local input/output bounds (not provider token guarantee), no media action or approval even at zero credits. Audit reference RohaanA/google-flow-mcp in P0; no blanket upstream tool registration. Never send raw provider commands from model text. No API key in repo/DB/log; mock phases need no credentials, MCP handoff import only. Apply validated revision atomically; never silently overwrite board/selected takes.
- Audit original routes/MCP tools: semua aksi yang mungkin menghabiskan kredit wajib melewati controller tunggal dan approval guard, termasuk engine existing dan Flow Agent. Tool eksternal direct-spend tidak didaftarkan ke agent tanpa guard. Read-only tools no-spend boleh dibuka.
- Isolasi profil browser, jangan menyalin cookie/token antarengine. Jangan mengakses endpoint privat sendiri, mengubah mekanisme keamanan, memalsukan token atau menghindari throttle/CAPTCHA. Jika challenge muncul, stop dan minta user login manual; jangan mencoba bypass.
- Subprocess dari Node menggunakan argv array (shell:false), bukan concatenation string. Path dibatasi workspace; tidak menerima shell/URL arbitrer. Redact log, gunakan timeout, drain output, validate JSON berdasarkan versi. Jangan jalankan flag tak dikenal dalam live.
- Satu lease akun global untuk semua provider termasuk Flow Agent planner, dengan durable account block jika side effect media tidak dapat dipastikan; satu controller authoritative. Lease bukan jaminan idempotensi provider. Persist intent sebelum send; jika submit ambigu, UNKNOWN, reconcile; dilarang auto retry paid request. Jangan silent fallback setelah submit.
- Tidak memanggil paid generate, edit, extend, upscale, atau agent yang dapat memicu generate tanpa approval item/manifest spesifik (budget dan expiry), sekalipun dipanggil melalui MCP. Mock default. Jangan mengetes akun sungguhan tanpa izin.
- Jangan menghapus media source, riwayat atau DB dalam operasi biasa. Soft-delete/trash; backup migrasi. Jangan mengubah dokumen atau repo yang tidak relevan.
- Gunakan UTC pada storage, tz lokal tampilan, UUID internal untuk IDs; jangan gunakan ID Flow sebagai PK internal. File path relatif; timestamps ISO 8601.
- Dilarang menyimpan OAuth token/password/cookie di DB, repo, log, backup project atau UI. Login lewat browser nyata yang diotorisasi. Jangan auto-export profile. PII dari prompt/referensi ditangani lokal.
- Jalankan lint, unit, integration, migration, mock E2E dan regression; jangan disable test agar pass. Fixture asli yang diperlukan harus non-sensitive/sintetik.
- Tulis perubahan kecil per task ID; PR tidak memuat credential dan output media besar. Jika GitHub belum ada, jangan membuat/push repo tanpa otorisasi destination.

## 3a. Phase gate wajib
Setiap phase P0–P6 harus menjalankan use case dan regression dari docs/PHASE-EXIT-TESTS.md. Semua mandatory UC PASS, evidence nyata, report docs/phase-reports/Pn.md, dan gate reviewer harus menyatakan PASS sebelum lanjut. SKIP/NOT_RUN/BLOCKED bukan PASS. Tidak boleh melemahkan assertion atau melanjutkan phase saat gate gagal. G6A termasuk readiness Flow Agent; G6B wajib consent eksplisit per fitur, termasuk query teks dan refine Flow Agent; mock release tetap sah tanpa menyatakan live PASS.

## 4. Pembagian pekerjaan untuk agent implementer
| Domain | Owner logis | Output/contract |
|---|---|---|
| Foundation | Integrator | build, config, DB migrations, adapter registry |
| Engine | Provider adapter | capabilities, normalized job/result, mapping, mocks |
| Creative | Creative domain | brief/proposal/revisions, provider adapters including Flow Agent safe bridge, validation/apply, Story Studio UI contract |
| Production | Domain | queue/lease, ledger, snapshot, reconcile |
| UI | Frontend | views, forms, accessibility, mock API |
| Media | Post-production | file ingest, ffprobe, FFmpeg, captions & audio |
| QA | Test/QA | contract tests, adversarial tests, matrix, evidence |
Owner adalah pembagian tugas, tidak mewajibkan paralelisme. Jika ada beberapa agent, satu pemilik tiap file; set boundaries dahulu, integration owner merge setelah contract freeze. Agents tidak boleh saling overwrite. Semua live spending dikontrol operator.

## 5. DoD per task
- Requirement IDs, test IDs dan task IDs sesuai TRACEABILITY.
- Kode, migration, unit/integration tests; kompatibilitas existing flow-studio terjaga atau migration path didefinisikan.
- Error offline/login/credit/unavailable/restart diuji; UI tidak menampilkan sukses palsu.
- Data invariants dan side effects dilindungi; log tanpa token.
- Dokumentasi, README runbook dan capability matrix diperbarui. PR menjelaskan flags, fallback, batasan dan bukti tes.
- Paid testing tidak diperlukan untuk lulus mock; manual P6 terpisah, hanya user menyetujui aksi spesifik. Label NOT LIVETESTED pada fitur provider yang belum diuji.

## 6. Prompt handoff (untuk agent pengembang)
> Baca semua dokumen root, docs/, contracts/ dan examples/. Implementasikan roadmap P0–P6 berurutan dengan mock provider sebagai default. Jangan menebak perbedaan command/fitur upstream; verifikasi source pinned dan capability/help versi nyata. Pertahankan workflow existing, buat AI Story Studio mandatory (mock dan configurable creative adapters; Flow Agent live planner prioritas dengan fail-closed media guard dan structured JSON), adapter gflow-cli dan gate credit. Pisahkan proposal AI dari generation dan consent. Selesaikan semua P0–P5 dengan gate use-case wajib sebelum phase selanjutnya; simpan laporan gate dan hasil regresi. Selesaikan pekerjaan yang tidak membutuhkan login atau kredit, jalankan test, perbarui IMPLEMENTATION-NOTES.md serta traceability. P6 hanya smoke read-only sampai operator menyetujui query teks Flow Agent spesifik atau perintah paid spesifik secara terpisah. Jika safety tidak terbukti, Flow Agent tetap disabled; manual copy/import dan mock tetap tersedia. Laporkan blocker yang nyata, perubahan, hasil tes, dan cara menjalankan. Jangan push/publish atau menyimpan credential tanpa otorisasi.

## 7. Offline reference simulation
Run `python simulations/contract_simulation.py` (dependencies in simulations/README.md) as an optional early regression probe and use the assertions when implementing actual application tests. See docs/SIMULATION-REPORT.md. The reference test harness is not production code, mock app evidence, or a substitute for any phase-gate evidence. A simulation PASS neither authorizes live calls nor proves Google behavior. All mandatory implementation tests remain required.

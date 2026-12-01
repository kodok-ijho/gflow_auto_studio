# AI Video Studio — Dokumentasi Pengembangan

**Baseline v1.3 · 29 November 2026 · Documentation-first**

Aplikasi produksi video AI lokal untuk pengguna individual dan AI coding agents. Mode mock tersedia untuk alur brief hingga ekspor MP4. Aplikasi difork dari Flow Studio (bakhtiarrifai), mengintegrasikan gflow-cli (ffroliva) sebagai engine utama, serta mempertahankan kemampuan native Flow Studio sebagai engine alternatif yang dipilih secara sadar. Bukan aplikasi yang sudah selesai atau integrasi resmi Google.

## Product vision
Satu workspace lokal dari prompt ide awal hingga video final. Google Flow Agent adalah creative planner live yang diprioritaskan setelah lolos gate keamanan dan verifikasi, bukan engine render. AI Story Studio adalah fitur wajib v1: menghasilkan proposal cerita, karakter, environment, storyboard dan prompt/production plan, lalu review dan apply. Workspace mengelola naskah, karakter, storyboard, still, video, native extend, audio, subtitle, review, dan export MP4. Pengguna tetap mengendalikan kredit Google Flow. Produk mempermudah produksi video seperti iklan, edukasi, video tugas sekolah, dan konten pendek.

## Keputusan baseline
- Local-first, satu workspace dan satu operator; web panel localhost, bukan SaaS.
- Node.js >=22 (sesuai upstream), Python >=3.11 untuk gflow-cli; browser dengan akun Google pengguna; FFmpeg/ffprobe.
- UI clean minimalist, desktop lengkap, mobile responsif untuk review/monitoring; rendering berjalan di host.
- Dua engine terpisah: Creative Engine (mock default; Google Flow Agent prioritas live terverifikasi; OpenAI, Gemini, local/Ollama, MCP handoff alternatif) untuk structured planning dan Generation Engine (gflow/legacy) untuk rendering. Flow Agent memakai sesi Google Flow, tanpa API key Gemini/OpenAI tambahan; query teks mengikuti kuota Agent, media tetap dapat memakai kredit. Manual/mock/local/import tidak perlu login Google. Tidak ada auto-approve media dari planner.
- Satu controller, satu antrean render per akun, satu ledger kredit Flow; adapter engine terisolasi.
- gflow-cli eksternal, versi awal yang dikaji 0.108.0; verifikasi CLI & capabilities terhadap versi terpasang, jangan menebak flag.
- Native Extend dan last-frame chaining adalah mode berbeda. Dukungan bergantung akun, model, frontend, dan versi engine. Jangan menjanjikan multi-extend sebelum pengujian.
- Tidak ada paid test otomatis. Default mock mode, tidak meminta password/OTP/token di aplikasi.
- Data persisten lokal, SQLite sebagai metadata authority, aset original di filesystem; storyboard JSON merupakan format interoperabilitas, bukan database kedua.
- Repo target: https://github.com/kodok-ijho/gflow_auto_studio. Sumber upstream, dokumentasi, dan atribusi dipelihara bersama. Status verifikasi implementasi ada di [TEST-REPORT](docs/TEST-REPORT.md).

## Jalankan secara lokal

Siapkan Node.js 22 atau lebih baru serta FFmpeg dan ffprobe. Mode mock dapat digunakan tanpa akun Google.

```sh
npm ci
npm run studio
```

Buka alamat yang dicetak launcher, biasanya `http://127.0.0.1:8765`. Pilih **Buat Proyek Demo Mock** atau mulai dari **AI Story Studio**. Setelah render mock, tinjau dan pilih take, lalu buka **Export**. FFmpeg menghasilkan media sintetis yang bisa diputar. Proyek dan aset tersimpan di `STUDIO_HOME` atau `~/.ai-video-studio`.

Klip MP4 yang diunduh dari Google Flow dapat diunggah melalui **Karakter & Media**, lalu ditambahkan sebagai take dari Shot Inspector. Untuk perencanaan Flow Agent manual, salin prompt dengan skema dari Story Studio dan impor hasil StoryPlan JSON. Kedua alur tercatat sebagai pekerjaan lokal.

`npm start` menjalankan MCP stdio dengan tool `studio_*` pada runtime yang juga dipakai panel. Edit melalui MCP memerlukan daftar ID proyek yang diizinkan di `STUDIO_MCP_EDIT_PROJECTS` pada proses server. Render dan query eksternal memerlukan tinjauan operator di panel. [Kontrak REST/MCP](docs/API-MCP.md)

Status integrasi Google Flow live tercatat di [laporan G6A](docs/phase-reports/P6A.md). Fitur render live dan pengiriman otomatis Flow Agent tetap dinonaktifkan sampai bukti per provider dan mode terpenuhi.

## Dokumen
| File | Isi |
|---|---|
| [AGENTS.md](AGENTS.md) | Instruksi tunggal untuk coding agent; gate dan DoD |
| [PRD](docs/PRD.md) | Sasaran, scope, persona, user journeys, requirements |
| [AI-STORY-STUDIO](docs/AI-STORY-STUDIO.md) | Prompt-to-production, provider, revisi, apply dan guard biaya |
| [FLOW-AGENT-INTEGRATION](docs/FLOW-AGENT-INTEGRATION.md) | Spesifikasi planner Flow Agent, login, binding, kuota, safety, JSON dan fallback manual |
| [SYSTEM-DESIGN](docs/SYSTEM-DESIGN.md) | Arsitektur, stack, module map, sequence, persistence |
| [UI-UX](docs/UI-UX.md) | IA, screen specs, interaction, responsive, accessibility |
| [DESIGN-SYSTEM](docs/DESIGN-SYSTEM.md) | Design tokens dan komponen |
| [DATA-MODEL](docs/DATA-MODEL.md) | Entitas, state, schema, migrasi |
| [ENGINE-INTEGRATION](docs/ENGINE-INTEGRATION.md) | Capability matrix, adapter, CLI, mapping, error handling |
| [API-MCP](docs/API-MCP.md) | REST/MCP contracts, payload, errors, idempotency |
| [PRODUCTION-WORKFLOW](docs/PRODUCTION-WORKFLOW.md) | Shot planning, extend, audio, timeline, export |
| [SECURITY-CREDITS](docs/SECURITY-CREDITS.md) | Auth, budget, consent, fail-closed, data protection |
| [ROADMAP](docs/ROADMAP.md) | Fase, task owner, dependencies, acceptance gates |
| [TESTING-QA](docs/TESTING-QA.md) | Verification matrix, fake provider, test fixtures, manual smoke |
| [PHASE-EXIT-TESTS](docs/PHASE-EXIT-TESTS.md) | Mandatory use-case test dan exit gate setiap phase |
| [contracts/phase-gates.json](contracts/phase-gates.json) | Manifest gate untuk CI/agent |
| [examples/phase-exit-report.example.md](examples/phase-exit-report.example.md) | Template bukti kelulusan tiap phase |
| [DEPLOYMENT-OPERATIONS](docs/DEPLOYMENT-OPERATIONS.md) | Local install, config, backup, troubleshooting |
| [DECISIONS-SOURCES](docs/DECISIONS-SOURCES.md) | ADR, upstream snapshots, risiko, batasan aktual |
| [TRACEABILITY](docs/TRACEABILITY.md) | Requirement-to-task-to-test |
| [contracts/schema.sql](contracts/schema.sql) | SQLite draft schema v3 yang dapat diuji |
| [contracts/engine-contract.d.ts](contracts/engine-contract.d.ts) | Interface TypeScript untuk boundary Node/engine |
| [contracts/migrations/002-creative.sql](contracts/migrations/002-creative.sql) | Additive migration creative tables dari schema v1 |
| [contracts/migrations/003-flow-agent.sql](contracts/migrations/003-flow-agent.sql) | Migrasi v2→v3 (provider dan state guard Flow Agent) |
| [contracts/creative-engine-contract.d.ts](contracts/creative-engine-contract.d.ts) | Adapter creative LLM/MCP boundary |
| [contracts/story-plan.schema.json](contracts/story-plan.schema.json) | JSON Schema proposal AI |
| [examples/story-brief.example.json](examples/story-brief.example.json) | Brief awal contoh |
| [examples/story-plan.example.json](examples/story-plan.example.json) | Structured plan contoh |
| [examples/storyboard.example.json](examples/storyboard.example.json) | Contoh film latihan |
| [examples/.env.example](examples/.env.example) | Konfigurasi mock yang aman |
| [SIMULATION-REPORT](docs/SIMULATION-REPORT.md) | Executable offline contract simulation (33 probes), not phase-gate/live verification |
| [Simulation harness](simulations/README.md) | Repeatable Python + SQLite + FFmpeg probe, fake Flow replies |
| [VALIDATION.md](VALIDATION.md) | Hasil pemeriksaan paket dan batasan |

## Handoff
1. Gunakan checkout gflow_auto_studio dan pertahankan atribusi upstream di UPSTREAM-README.md dan THIRD-PARTY-NOTICES.md.
2. Baca AGENTS.md, PRD, AI-STORY-STUDIO, FLOW-AGENT-INTEGRATION, DECISIONS-SOURCES, SYSTEM-DESIGN, ENGINE-INTEGRATION dan ROADMAP.
3. Jalankan fase P0 discovery dan mock contract sebelum coding fitur berbayar. Pertahankan fitur yang existing dan jalankan baseline test.
4. Implementasikan urutan roadmap, jalankan seluruh mandatory use case per PHASE-EXIT-TESTS.md, simpan phase report; hanya lanjut jika gate PASS. Persiapkan manual smoke checklist.
5. User baru dibutuhkan untuk login Google (Flow Agent atau render live), persetujuan query teks Flow Agent, otorisasi transaksi kredit, approval perubahan scope atau konfigurasi eksternal yang diperlukan.

Semua requirement di sini adalah spesifikasi target, bukan klaim bahwa fitur sudah bekerja. Versi/batasan provider bersifat berubah; UI harus menampilkan kemampuan terdeteksi dan status validasi.

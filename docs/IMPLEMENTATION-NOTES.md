# Implementation Notes — AI Video Studio (P0 Baseline & Discovery)

Dokumen ini mencatat versi runtime aktual, keputusan implementasi, hasil discovery CLI/provider, audit keamanan upstream, serta diskrepansi dokumentasi atau baseline upstream yang ditemukan pada **Phase P0** (sesuai `AGENTS.md` §2 & §3).

---

## 1. Verified Host & Toolchain Baseline (Phase P0)

| Komponen | Versi Terverifikasi | Catatan |
|---|---|---|
| OS / Arch | Linux `6.17.0-PRoot-Distro` `aarch64` (`Ubuntu GLIBC 2.43`) | Primary dev host (Linux primary; Windows/macOS belum diuji smoke) |
| Node.js | `/usr/bin/node` `v22.22.1` (`linux-arm64`) | Built-in `node:sqlite` (`DatabaseSync`, SQLite `3.46.1`), `node:test` |
| npm | `11.19.1` | Dijalankan dengan `PATH="/usr/local/bin:/usr/bin:/bin:$PATH"` agar selalu memakai `/usr/bin/node` (`linux-arm64`), bukan runtime Termux `android-arm64` |
| SQLite Driver | `node:sqlite` (`DatabaseSync`, SQLite `3.46.1`) | Dipilih & dikunci di `src/infrastructure/db.js` (`WAL`, `foreign_keys = ON`, `busy_timeout = 5000`); bebas kompilasi addon C++ native pada `aarch64` |
| Python (isolated venv) | `/usr/bin/python3` `3.14.4` (`.venv-gflow`) | Host tidak menyediakan modul `ensurepip`; `scripts/setup-gflow-venv.sh` mendukung `python3 -m venv` standar dengan fallback otomatis `--without-pip` + `--python` bootstrap dan `--no-cache-dir` |
| FFmpeg / ffprobe | `8.1.2` | Terverifikasi tersedia di `PATH` |
| TypeScript (dev) | `typescript@5.9.3` (pure JS `tsc`) | Memvalidasi `contracts/*.d.ts` via `tsconfig.contracts.json` tanpa binary native eksternal |
| JSON Schema / Validation | `ajv@8.20.0` (Draft 2020-12), `zod@4.6.7` | Sudah terpin di `package-lock.json` upstream |
| Creative SDK Pins | `openai@7.65.0`, `@google/genai@3.6.1` | Dipasang dengan `--save-exact --ignore-scripts`; `0` panggilan jaringan di P0–P5 |

---

## 2. Upstream Baseline Import & Discrepancies

- **Sumber upstream:** `bakhtiarrifai/flow-studio` commit `ed709b08f9506757f95c5dbcb69bf6215149cf0d` (MIT License, Copyright (c) 2026 Bakhtiar Rifai).
- **Impor non-destruktif:** Seluruh dokumentasi target (`AGENTS.md`, `README.md`, `VALIDATION.md`, `docs/`, `contracts/`, `examples/`, `simulations/`, `graphify-out/`) dipertahankan 100% utuh (diverifikasi dengan SHA-256). `README.md` upstream disimpan sebagai `UPSTREAM-README.md`; `LICENSE` dan `THIRD-PARTY-NOTICES.md` mempertahankan seluruh pemberitahuan MIT.
- **Discrepancy port default:** Upstream `src/config.js` memakai default `FLOW_STUDIO_PORT = 8791`, sedangkan target `docs/DEPLOYMENT-OPERATIONS.md` menetapkan `STUDIO_PORT = 8765`. `src/infrastructure/config.js` mengutamakan `STUDIO_PORT` (default `8765`) dengan fallback kompatibilitas `FLOW_STUDIO_PORT` bila disetel.
- **Discrepancy keamanan upstream `src/server.js`:**
  1. Upstream menerima `?token=...` pada query string URL (melanggar `docs/SECURITY-CREDITS.md` §2: *No secrets in URL*). Pada P0 (`T02`), auth lokal dibatasi hanya melalui header `x-flow-token`.
  2. Upstream tidak memeriksa header `Origin` untuk pencegahan CSRF lintas-origin. Pada P0 (`T02`), `src/infrastructure/route-guard.js` menolak setiap `Host` maupun `Origin` non-loopback (`403 FORBIDDEN_HOST` / `403 FORBIDDEN_ORIGIN`).
  3. Upstream mengekspose seluruh 38 operasi `shapes` di `src/core.js` secara langsung lewat `POST /api/<op>` dan 31 tool MCP `flow_*` di `src/mcp.js`. Seluruh route berbayar/mutasi/eksternal kini diinventarisasi penuh, diblokir fail-closed (`403 PAID_ROUTE_DISABLED_IN_MOCK`) di `src/server.js`, dan ke-16 tool MCP direct-spend/remote-mutation (termasuk `flow_generate`, `flow_retry`, `flow_restyle`, `flow_agent_images`, `flow_motion_transfer`, `flow_resume`) **tidak didaftarkan** di `src/mcp.js` (`getAllowedMcpTools` + `invokeGuardedMcpOperation`, diverifikasi `tests/security/mcp-tool-guard.test.js`).
  4. Panel upstream `studio/index.html` mengharapkan objek `narration.google_key_saved` & `motion_transfer.kie_key_saved` dari `/api/status` dan membaca `data.error` sebagai string; `src/server.js` dan `studio/index.html` disesuaikan minimal agar mode `MOCK` tampil bersih tanpa error merah dan pesan error terstruktur `{ error: { code, message } }` terbaca utuh.

### Inventaris 38 Operasi Upstream `src/core.js` (`UPSTREAM_ROUTE_INVENTORY`)

| Kategori | Operasi | Status P0 (Mock Default) | Rencana Guard (P2/P5) |
|---|---|---|---|
| `paid_flow` (9) | `generate`, `retry`, `restyle`, `edit`, `continue_shot`, `agent_images`, `character`, `character_edit`, `resume` | **BLOCKED `403`** (`PAID_ROUTE_DISABLED_IN_MOCK`) | `retry` dilarang permanen untuk paid request (ADR-07); `agent_images` dipisah keras dari Flow Agent planner; lainnya wajib lewat `ProductionController` + approval nonce UI |
| `paid_external_p2` (4) | `motion_transfer`, `set_kie_key`, `kie_balance`, `set_key` | **BLOCKED `403`** (`PAID_ROUTE_DISABLED_IN_MOCK`) | Fitur P2 (`kie.ai` Kling & penyimpanan key plaintext di file); tetap disabled by default |
| `remote_mutation` (4) | `new_project`, `trash`, `account`, `download` | **BLOCKED `403`** (`PAID_ROUTE_DISABLED_IN_MOCK`) | Diatur melalui account binding terverifikasi & read-only download recovery (P2 `T06`/`T08`) |
| `remote_read` (2) | `assets`, `characters` | **BLOCKED `403`** (`PAID_ROUTE_DISABLED_IN_MOCK`) | Dialihkan ke SQLite canonical store (`P1`) & read-only catalog reconcile (`P2`) |
| `read_only` / `local_free` (19) | `status`, `wait`, `cancel`, `assemble`, `transcribe`, `captions`, `caption_preview`, `caption_setup`, `presenter`, `techniques`, `voices`, `narrate`, `cut`, `motion_plan`, `motion_join`, `motion_info`, `storyboard`, `outputs`, `discard` | Lokal non-spend (`status` mengembalikan status mock tanpa meluncurkan browser) | Diaudit lebih lanjut pada P1/P4 (`narrate` dilarang egress Google TTS tanpa opt-in) |

---

## 3. `ffroliva/gflow-cli` `0.108.0` Read-Only Discovery (`UC-P0-03`)

- **Wheel terverifikasi:** `gflow_cli-0.108.0-py3-none-any.whl` (`sha256:ea8345690428564ae350d1450c6c46b4a3b242e2f2486a2691d02c84a2e5d636`), diinstal terisolasi di `.venv-gflow` (`Python 3.14.4`).
- **Klasifikasi:** `offline_discovery` (`accountProbed: false`, `paidInvocations: 0`). Fixture tersimpan di `tests/fixtures/gflow/0.108.0/` (15 tangkapan CLI + `manifest.json`).
- **Temuan flag aktual versi `0.108.0`:**
  - `gflow video t2v`, `gflow video extend`, `gflow video edit` memiliki flag `--max-credits` dan `--json`.
  - `gflow video extend` pada `flow.google.com` hanya mendukung **1 segmen per pemanggilan** (`--segments > 1` keluar kode `36`), dan dokumentasi CLI mengonfirmasi panjang konten aktual `~7s` meskipun tagihan `8s` (selaras ADR-08 & ADR-12).
  - `gflow image t2i` memiliki `--json` tetapi **tidak** memiliki `--max-credits`; `gflow video upscale` (`--scale 4k` berbayar) **tidak** memiliki `--max-credits` maupun `--json`. Sesuai `docs/ENGINE-INTEGRATION.md` §4, operasi berbayar tanpa bukti cap guard wajib tetap nonaktif pada mode live sampai diverifikasi.
  - `gflow capabilities --json` adalah matriks offline kasar, **bukan** probe akun/host live.

---

## 4. Audit `RohaanA/google-flow-mcp` & Keputusan Desain Flow Agent (`UC-P0-07`)

- **Referensi diaudit:** `RohaanA/google-flow-mcp` commit `a357dc36b8b9c2e8c85c809e4d80210149652fd0` (MIT License, Copyright (c) 2026 Muhammad Rohaan Atique). **Tidak diinstal** di `package.json`/`package-lock.json` dan **0 tool** didaftarkan ke MCP Studio.
- **Temuan kritis yang menolak penggunaan langsung:**
  1. **Bug zero-credit auto-approve (`src/index.ts:L254-L264`):** `flow_agent_chat` menyetujui permintaan ketika `quoted_cost <= max_credits` dengan default `max_credits = 0`. Untuk media 0-kredit (`0 <= 0`), kondisi tersebut bernilai `true` sehingga memicu generasi media otomatis.
  2. **Penggunaan RPC privat (`rpc-map.json`, `src/protocol.ts`, `src/ui.ts:L15-L16`):** Mengakses endpoint `batchexecute` internal dan stream internal `FlowCreationAgentService/StreamChat`, melanggar `AGENTS.md` §3 dan `docs/FLOW-AGENT-INTEGRATION.md` §1.
  3. **Pembuatan sesi otomatis (`src/ui.ts:L261-L264`):** `startNewAgentSession()` membuka sesi baru secara otomatis, melanggar ketentuan binding sesi eksplisit operator.
- **Keputusan arsitektur & fallback:** Membangun guard clean-room (`src/creative/flow-agent/policy.js`) yang memaksakan `approveMedia: false` secara mutlak termasuk `cost === 0`, `confirmationPolicy === 'always'`, `maxQueries === 1`, local bounds, shared `account_leases`, durable block pada `flow_agent_runs.side_effect_state IN ('pending','unknown','incident')`, serta **fallback wajib Manual Copy Prompt + Validated JSON Import (`origin = 'manual'`)**. `STUDIO_ENABLE_FLOW_AGENT` tetap `false` (`NOT_LIVETESTED`) hingga lulus `G6A` dan `G6B`.

---

## 5. Rekonsiliasi Dokumentasi Gate (`contracts/phase-gates.json` vs `docs/PHASE-EXIT-TESTS.md`)

- Baris ringkasan bawah tabel pada `docs/PHASE-EXIT-TESTS.md` masih mencantumkan angka pra-v1.3 (`G0: 6 UC`, `G1: 6 UC`, `G2: 10 UC`, `G3: 9 UC`, `G4: 6 UC`, `G5: 7 UC`), sedangkan baris tabel dan manifest otoritatif `contracts/phase-gates.json` memuat total **63 UC** (`G0=7`, `G1=7`, `G2=13`, `G3=11`, `G4=7`, `G5=8`, `G6A=5`, `G6B=5`).
- `scripts/run-gate.mjs` menegakkan seluruh **63 UC** dari `contracts/phase-gates.json` secara ketat (`skip_is_failure: true`, `all_mandatory_pass: true`, `paid_tests_auto_run: false`).

## 6. Offline Reference Contract Simulation Probe (`AGENTS.md` §7)

- Dijalankan ulang secara lokal pada host ini: `.venv-gflow/bin/python simulations/contract_simulation.py` (`Python 3.14.4`, `jsonschema 4.26.0`, `SQLite 3.46.1`, `FFmpeg 8.1.2`).
- Hasil: **33/33 OK** (`18.414s`, export sintetik `31.021s`, 4 klip `320x180`, audio+video, hash sumber tidak berubah, soket non-loopback diblokir).
- Status: **SIM_CONTRACT PASS** sebagai early regression probe semata — **bukan** pengganti bukti `npm run gate:p0` ataupun verifikasi live Google Flow.

---

## 7. Ringkasan Implementasi Phase P1–P5 (Mock Release Candidate)

- **P1 (`G1` PASS):** Modul domain kanonik SQLite (`src/domain/{errors,projects,boards,assets,legacy-import}.js`, `src/infrastructure/backup.js`, `src/creative/{briefs,proposals}.js`, `src/creative/flow-agent/store.js`) dengan `SAVEPOINT` nested transactions, atomic asset ingest + SHA-256 dedup, idempotent legacy import, `VACUUM INTO` backup/restore, serta durable account block untuk `flow_agent_runs`.
- **P2 (`G2` PASS):** Global `account_leases` (`src/infrastructure/lease.js`), engine adapters (`src/engines/{mock,gflow,legacy-flow,router}.js`), `ProductionController` (`src/domain/production-controller.js`), `CreativeController` (`src/creative/controller.js`, `src/creative/providers/{mock,stubs}.js`), dan fail-closed Flow Agent safe bridge (`src/creative/flow-agent/bridge.js`).
- **P3 (`G3` PASS):** Take selection/review & continuity (`src/domain/{takes,continuity}.js`), authoritative `StudioRuntime` & `/api/v1/*` REST API dengan one-time UI approval/consent nonces (`src/api/{runtime,rest-v1}.js`, `src/server.js`), serta frontend responsif & XSS-safe (0 `innerHTML` di `studio/app.js`, 5-tab AI Story Studio, dialog persetujuan terpisah untuk render vs 1-query teks Flow Agent). Catatan host: headless Chromium tidak terpasang di PRoot Linux ini sehingga verifikasi UI dijalankan melalui server HTTP lokal nyata + inspeksi kontrak HTML/CSS/JS, a11y, breakpoint, dan benchmark 100-shot board `< 2s`.
- **P4 (`G4` PASS):** Non-destructive timeline continuity assembly (`src/domain/timeline.js`) dan local FFmpeg H.264/AAC exporter (`src/media/exporter.js`) lengkap dengan mixing audio, SRT/VTT, degradasi rapi saat Kokoro/Whisper absen, cleanup staging saat disk-full/cancel, serta manifest provenance penuh dari proposal AI / fake Flow Agent hingga output MP4.
- **P5 (`G5` PASS):** Guarded stdio MCP server `studio_*` (`src/api/mcp-studio.js`, diekspor via `src/mcp.js`, tetap pada `@modelcontextprotocol/sdk` v1 `^1.32.1` sesuai lockfile upstream; migrasi opsional ke v2 dapat dipertimbangkan pasca-v1), utilitas diagnostik read-only `scripts/doctor.mjs` (`npm run doctor`), serta full E2E & adversarial verification (**53/53 mock UCs PASS**).
- **Phase P6 (`G6A`/`G6B`):** Sengaja dihentikan (`NOT_RUN`); seluruh jalur live provider tetap nonaktif dan berlabel `NOT_LIVETESTED` sampai operator melakukan login manual dan memberi persetujuan eksplisit per fitur.

## Post-G5 audit follow-up

- T06/T08/T14 and QA-10/12/16/21/22/40. Legacy spend routes and the standalone P6 renderer now fail closed. The stdio entry point exposes the guarded Studio registry and delegates to the panel owner. The controller rechecks the quote, capability, approval deadline, job state, and account lease before writing the submit marker. Account commitments span projects; unknown charges hold the account.
- T21/T28 and QA-31/34/35/41. Story Studio supports read-only proposal review, local section edits, revision history and restoration, locked shot refinement, exact remote preview and separate consent, and manual Flow prompt/schema copy with validated JSON import. Mock mode disables cloud adapters.
- T10/T12/T13/T22 and QA-17/18/19/20. The panel wires queue actions and take review, assembles only explicitly selected takes, accepts local Flow MP4 imports as unreviewed takes, and exposes trim/order, audio gains, caption timing and local MP4 playback.
- T16/T31 and QA-27/28/37/43. Verified the pinned gflow CLI artifact and the documented CLI help on Linux x64. The live renderer still lacks a verified request-specific quote and account/project binding in Studio. The Flow Agent UI transport and no-media evidence likewise remain blockers. No live submit has been authorized or performed.

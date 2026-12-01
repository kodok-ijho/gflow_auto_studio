# Phase P6 — Gate G6A Read-Only Preflight Report

- Phase / gate: `P6 / G6A (Read-Only Preflight)`
- Status: BLOCKED
- Tested commit SHA / branch: `5d59580` / `feat/mock-rc-p0-p5`
- Date UTC: `2026-11-30T11:55:53Z`
- OS, Node, Python, FFmpeg, engine versions: Linux `6.17.0-PRoot-Distro aarch64` (headless Android PRoot), Node `v22.22.1`, Python `3.14.4`, `.venv-gflow` `gflow-cli==0.108.0`, FFmpeg/ffprobe `8.1.2`
- Mode: `LIVE_READ_ONLY`
- Prior gate PASS reference: `G5` (`docs/phase-reports/P5.md`, `PASS` — 53/53 mock UCs)
- Test command(s): `npm run gate:p6:readonly` (`GFLOW_CLI_TELEMETRY=0`)
- Network assertion: `0` paid invocations, `0` Flow Agent text queries sent, `0` credentials persisted
- Blocking issues / unverified OS or capability:
  1. Host PRoot Android saat ini headless (`DISPLAY=<unset>`, `WAYLAND_DISPLAY=<unset>`), tidak memiliki browser desktop (`google-chrome` / `chromium` tidak terpasang), dan ruang disk tersisa `1.7 GB`.
  2. `gflow auth list` menunjukkan `No profiles found` (0 profil sesi Google Flow). Login manual Google Flow **harus** dilakukan oleh operator lewat jendela browser nyata (dilarang meminta password/OTP atau menyalin cookie lintas-engine).
  3. Seluruh fitur live (`STUDIO_ENABLE_GFLOW`, `STUDIO_ENABLE_LEGACY`, `STUDIO_ENABLE_FLOW_AGENT`, `STUDIO_ENABLE_NATIVE_EXTEND`) tetap **`false` / `NOT_LIVETESTED`**. Mock Release Candidate (`P0–P5`) tetap 100% sah dan berfungsi penuh.

| UC ID | QA IDs | Expected | Actual | Status | Evidence path |
|---|---|---|---|---|---|
| UC-P6-01 | QA-28 | Pin runtime `gflow-cli 0.108.0`, manual login via real browser, verified account alias & project binding, 0 paid calls | `gflow 0.108.0` terverifikasi, tetapi 0 profil login & host PRoot tanpa browser desktop GUI | BLOCKED | `docs/evidence/p6a-readonly-output.txt` |
| UC-P6-02 | QA-28 | Read-only credits balance & model/capability catalog probe without paid generation | Menunggu sesi login Google Flow terverifikasi dari `UC-P6-01` | BLOCKED | `docs/evidence/p6a-readonly-output.txt` |
| UC-P6-03 | QA-28 | Disabled live engine/feature fails closed (0 submit, 0 billing); mock studio unaffected | `GflowEngineAdapter(enabled: false)` mengembalikan `ready: false`; `MockEngineAdapter` tetap `ready: true`; 0 invocations | PASS | `docs/evidence/p6a-readonly-output.txt` |
| UC-P6-07 | QA-32, QA-33, QA-36 | Non-Flow creative provider readiness with Google Flow disconnected; unconfigured keys disabled, 0 external calls/leaks | `openai` (`7.65.0`) & `gemini` (`3.6.1`) berstatus `UNCONFIGURED` (`ready: false`); `mock` & `mcp_handoff` siap (`ready: true`); `local` loopback-only; 0 egress | PASS | `docs/evidence/p6a-readonly-output.txt` |
| UC-P6-09 | QA-37 | Flow Agent read-only readiness: manual login, dedicated project/session, `Always` policy, no-media guard verified | Tetap fail-closed (`MOCK`, `STUDIO_ENABLE_FLOW_AGENT=false`); menunggu sesi browser Flow nyata dan audit UI no-media guard | BLOCKED | `docs/evidence/p6a-readonly-output.txt` |

## Safety and budget
- Unapproved paid calls: `0`. Flow Agent text queries sent: `0`. `GFLOW_CLI_TELEMETRY=0` enforced in both `src/engines/gflow.js` and `scripts/p6-readonly-preflight.mjs`.

## Exit decision
- All mandatory G6A UCs PASS: `no` (`2/5 PASS`, `3/5 BLOCKED` awaiting real browser login)
- G6B live tests allowed: `no` (requires G6A PASS + separate explicit operator consent per feature/query)
- Notes: Jalankan login manual `GFLOW_CLI_TELEMETRY=0 .venv-gflow/bin/gflow auth login` pada mesin dengan browser desktop nyata (Linux/macOS/Windows, atau Termux-X11 + Chromium dengan ruang disk cukup), lalu jalankan ulang `npm run gate:p6:readonly`.

## Read-only rerun on Linux x64

The rerun on 1 December 2026 used Node 24.22.3, Python 3.13.5, FFmpeg 7.1.5, system Chromium, and the SHA-256-verified gflow-cli 0.108.0 wheel. Version, help, and offline capabilities JSON were checked. The CLI reported no signed-in profile. No Google query, generation, or credit use occurred.

**G6A remains BLOCKED** with UC-P6-03 and UC-P6-07 passing. UC-P6-01 still requires verified account/project binding. UC-P6-02 requires evidence of a request-specific pre-submit quote. UC-P6-09 requires a verified Flow Agent conversation, Always confirmation, and a demonstrated text-only transport. G6B remains NOT_RUN. [Rerun output](../evidence/p6a-linux-x64-readonly.txt)

# Test Report — AI Video Studio (Mock Release Candidate · Gates G0–G5)

- **Date UTC:** `2026-11-30T01:18:35Z`
- **Branch / Commit:** `feat/mock-rc-p0-p5` (`8b7948a` + P5 docs)
- **Release Classification:** **Mock Release Candidate (Local-Only)** — `STUDIO_MODE=mock` default, `0` live accounts, `0` API keys, `0` outbound paid calls.

## 1. Gate Summary (Authoritative `contracts/phase-gates.json`)

| Phase | Gate | Mandatory UCs | Result | Paid Invocations | Report & Evidence |
|---|---|---|---|---|---|
| P0 | G0 | 7 (`UC-P0-01`..`UC-P0-07`) | **PASS (7/7)** | `0` | `docs/phase-reports/P0.md`, `docs/evidence/p0-gate-output.txt` |
| P1 | G1 | 7 (`UC-P1-01`..`UC-P1-07`) | **PASS (7/7)** + G0 reg | `0` | `docs/phase-reports/P1.md`, `docs/evidence/p1-gate-output.txt` |
| P2 | G2 | 13 (`UC-P2-01`..`UC-P2-13`) | **PASS (13/13)** + G0–G1 reg | `0` | `docs/phase-reports/P2.md`, `docs/evidence/p2-gate-output.txt` |
| P3 | G3 | 11 (`UC-P3-01`..`UC-P3-11`) | **PASS (11/11)** + G0–G2 reg | `0` | `docs/phase-reports/P3.md`, `docs/evidence/p3-gate-output.txt` |
| P4 | G4 | 7 (`UC-P4-01`..`UC-P4-07`) | **PASS (7/7)** + G0–G3 reg | `0` | `docs/phase-reports/P4.md`, `docs/evidence/p4-gate-output.txt` |
| P5 | G5 | 8 (`UC-P5-01`..`UC-P5-08`) | **PASS (8/8)** + G0–G4 reg | `0` | `docs/phase-reports/P5.md`, `docs/evidence/p5-gate-output.txt` |
| **Total Mock (P0–P5)** | **G0–G5** | **53** | **PASS (53/53)** | **`0`** | `npm run gate:p5` |
| P6 | G6A / G6B | 10 (`UC-P6-01`..`UC-P6-10`) | **G6A BLOCKED, G6B NOT_RUN** | `0` | [Read-only report](phase-reports/P6A.md) |

## 2. OS & Toolchain Verification Matrix

| Platform / Runtime | Status | Version / Details |
|---|---|---|
| Linux (`aarch64`, Ubuntu GLIBC 2.43 / PRoot) | **PASS (Primary)** | Node `v22.22.1` (`node:sqlite` `3.46.1`), Python `3.14.4` (`.venv-gflow` `gflow-cli==0.108.0`), FFmpeg/ffprobe `8.1.2`, TypeScript `5.9.3` |
| Windows (x64 / PowerShell) | **NOT_TESTED** | Not advertised as verified until Windows smoke is run |
| macOS (arm64 / x64) | **NOT_TESTED** | Not advertised as verified until macOS smoke is run |

## 3. Feature & Live Readiness Matrix

| Feature / Path | Mock Status | Live Status | Notes |
|---|---|---|---|
| SQLite v1→v2→v3 Persistence, Backup/Restore, Legacy Import | **PASS** | N/A (Local) | `VACUUM INTO`, WAL, `foreign_keys=ON`, excludes `profiles/` & `.env` |
| AI Story Studio (5-tab review, locks, refine, atomic apply, Manual/Hybrid JSON) | **PASS** | `NOT_LIVETESTED` (cloud/FA) | Mock & Manual/Hybrid require 0 login and 0 API key |
| Flow Agent Safe Planner Bridge (1-query text consent, fail-closed media guard) | **PASS (Fake Bridge)** | **NOT_LIVETESTED** (`STUDIO_ENABLE_FLOW_AGENT=false`) | Zero-credit (`cost===0`) & paid media approvals unconditionally blocked; shared `account_leases` + durable incident hold |
| `ProductionController`, Global Account Lease, Integer Credit Ledger | **PASS** | **NOT_LIVETESTED** | 1 approval → 1 job → 1 send; 0 auto-retry on paid/`UNKNOWN` |
| `gflow-cli==0.108.0` Subprocess Adapter (`shell: false` argv) | **PASS (Fake/Fixtures)** | **NOT_LIVETESTED** (`STUDIO_ENABLE_GFLOW=false`) | Wheel SHA-256 verified; 15 read-only fixtures; version drift disables cleanly |
| Legacy Flow Browser Adapter | **PASS (Disabled Default)** | **NOT_LIVETESTED** (`STUDIO_ENABLE_LEGACY=false`) | All direct paid routes blocked fail-closed in `src/server.js` |
| Local FFmpeg Timeline, Native Extend/Frame Chaining, Audio/SRT/VTT, Export | **PASS** | N/A (Local) | Real local FFmpeg verified (`8s+7s+7s=22s`, 16:9 & 9:16, original SHA-256 untouched) |
| Guarded Loopback REST `/api/v1/*` + Stdio MCP `studio_*` (16 tools + 2 resources) | **PASS** | N/A (Local) | UI-only one-time nonces for spend/consent; 0 approve/spend/raw Flow Agent MCP tools; `@modelcontextprotocol/sdk` v1 (`^1.32.1`) |
| Optional Local Kokoro TTS / Whisper Captions | **Graceful Disabled** | N/A (Local) | Clearly reported disabled when local models absent; core FFmpeg export unaffected |

## Local regression on 1 December 2026

- Linux x64, Node 24.22.3, FFmpeg 7.1.5. Syntax checks and contract typechecks passed.
- The complete Node suite passed 60/60, including the actual stdio MCP entry point.
- G5 and its G0–G4 regressions passed. [Gate output](evidence/p5-local-regression.txt)
- G6A remains blocked and G6B remains unrun. [Read-only preflight](phase-reports/P6A.md)
- Chromium headless at 390 × 844 with touch emulation passed Manual brief, proposal edit and single-shot refine, Apply, mock render, explicit take selection, trim, MP4 playback, and local MP4 import as an unreviewed take. No external requests. [Browser check](evidence/mobile-mock-validation.txt)

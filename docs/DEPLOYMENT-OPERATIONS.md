# Local deployment, operations and support

## 1. Target
App runs on user's PC/laptop; binding loopback port 8765 proposed; if existing server config differs, preserve compatible migration and document. One worker process; browser and media dependencies on host; no cloud server, tunneling, public external access or multi-tenant SaaS. Linux primary, Windows and macOS target after verified smoke. Storage path chosen by user, default home/.ai-video-studio; browser profiles provider-managed separated.

## 2. Setup phases
Development Agent:
- Clone repo target kodok-ijho/gflow_auto_studio dan import source upstream sesuai commit DECISIONS-SOURCES tanpa menghapus dokumentasi (documents-first; bukan fork lengkap saat baseline docs). Review lock and upstream npm scripts, install with npm ci. Select compatible Node >=22, Python >=3.11, SQLite driver and FFmpeg/ffprobe, record tested versions. Check licenses/platform packages. 
- Install gflow-cli 0.108.0 in isolated venv using verified release (example: python -m venv .venv; use pip within venv to install gflow-cli==0.108.0), verify actual version/help and hashes; avoid global conflict. Do not install unknown package from prompt.
- Use `npm run studio` to launch the local panel and controller, and `npm run doctor` for read-only diagnostics. Confirm the loopback URL printed by the launcher. Mock mode default; fixture copy from examples. `npm run check` baseline + test commands. If gflow missing, still start in mock.
Operator:
1) Install supported runtimes from trusted sources; choose workspace path with sufficient disk, run doctor.
2) Open localhost, create project and test mock.
3) Enable engine in Settings after verification. Open provider's login window via documented login; sign in manually. Verify account alias, bind project, fetch capability and balance. Do not request credentials via app.
4) Prepare shot, approve cap clearly; queue progress. Export locally. Backup.
5) Enable second provider only if needed, separate profile and verify same identity if applicable. Do not use alternative accounts to evade provider restrictions.
Windows: PowerShell, Python venv Scripts path, FFmpeg executable path with spaces, Windows process stop, no symlink assumptions. macOS: app path, quarantine permissions legitimate install, ARM64 check. Linux: executable path and file permissions. Record platform-specific commands during P0/P5; do not promise parity until tested.

## 3. Configuration (target keys; no secrets in example)
| Key | Default | Description |
|---|---|---|
| STUDIO_MODE | mock | mock/live; live opt-in by operator |
| STUDIO_HOST | 127.0.0.1 | loopback only |
| STUDIO_PORT | 8765 | host port |
| STUDIO_HOME | ~/.ai-video-studio | local workspace |
| GFLOW_BIN | configured installed runtime | allowlisted absolute executable |
| FFMPEG_BIN / FFPROBE_BIN | verified PATH | local tools |
| STUDIO_ENABLE_GFLOW | false | main provider enabled after preflight |
| STUDIO_ENABLE_LEGACY | false | existing adapter optional |
| STUDIO_ENABLE_NATIVE_EXTEND | false | account/mode validation required |
| STUDIO_APPROVAL_TTL_SEC | 300 | 60–900 bounds |
| STUDIO_LOCAL_WORKERS | 2 | FFmpeg heavy one |
| STUDIO_ACCOUNT_CONCURRENCY | 1 | fixed default max 1 v1 |
| STUDIO_MAX_UPLOAD_MB | 500 | configurable range, stream; check disk |
| STUDIO_LOG_RETENTION_DAYS | 7 | redacted local logs |
| STUDIO_TELEMETRY | false | disable where supported; verify settings |
The controller owns local secret generation and stores protected config outside repo. Google/OAuth keys never in .env. Optional upstream TTS/Kling disabled by default; if enabled, operator explicitly provisions their own credentials in isolated OS secret store, never commit. No user-required credentials for mock. 
```text
# .env.example (illustrative)
STUDIO_MODE=mock
STUDIO_HOST=127.0.0.1
STUDIO_PORT=8765
STUDIO_ENABLE_GFLOW=false
STUDIO_ENABLE_LEGACY=false
STUDIO_ENABLE_NATIVE_EXTEND=false
STUDIO_APPROVAL_TTL_SEC=300
STUDIO_TELEMETRY=false
```

## 4. Runbook
| Problem | Action |
|---|---|
| Wrong account or not signed in | pause jobs; manual sign-in/profile recheck; don't reuse another session automatically |
| Provider says unusual activity / policy | stop, notify and respect restrictions; do not retry/rotate account to avoid controls |
| Native Extend unavailable | inspect recorded caps/host; draft frame chaining; separate approval |
| Cap/quote changed | reprepare and review, no automatic spend |
| gflow version changed | disable live, pin or retest help/mapping; upgrade migration |
| Unknown job / browser closed | reconcile catalog/read-only status; no rerender; charge uncertain hold |
| Download failed | recover existing result if provider supports; otherwise user downloads via browser, import as linked asset; no re-generation |
| FFmpeg not found / unsupported codec | diagnostic, install verified binary or choose supported local preset; preserve original |
| Port conflict | check owner/process, use config override and one controller; never kill unrelated PID |
| Disk full | pause jobs before submit, release only safe reservations, cleanup temp after evidence, preserve assets |
| UI update broke locator | disable capability/adapter; update tested adapter; mock remains usable |

## 5. Backup/update/recovery
Backup manifest + consistent SQLite snapshot + assets; exclude profiles/secrets/temp; validate hashes before copy; use explicit user-selected target local folder. Restore into new workspace first, DB migrates version, validate project/asset refs and reconcile unknown pending jobs before resuming; do not auto-render. Back up before update; retain upstream tracking separate from release tags, review diffs and licenses, run mock tests and read-only capability check; disable live if contract changed. Never run migrations destructive without backup and confirmation. Uninstall app binary/config only on request; keep projects independent.

## 6. Support/release
Local health export redacted (versions, capability reasons, counts, recent error codes and IDs). No signed URLs, raw headers, passwords, prompts, email or file contents. User can review before sharing. Release only after gate G5; live claims only based on G6 observed evidence.

## 7. Creative provider setup (mandatory module)
Default `STUDIO_CREATIVE_PROVIDER=mock`, no Google login/API key. Configurable provider IDs mock/flow_agent/openai/gemini/local/mcp_handoff; choose model after runtime discovery, API SDK pinned in P0. For OpenAI/Gemini use operator-provided key via OS secret store/secure environment (separate from Google Flow session; possible API billing). Never put real keys in .env.example, git, DB or UI. Local: operator-installed Ollama-compatible runtime/model, verified loopback endpoint (no external URL default), local compute. MCP handoff: export brief/schema and import validated plan via scoped MCP; agent may have external billing, app sends nothing itself. Set input/output token bounds for API providers, local input/output bounds for Flow Agent, and require per-request remote consent. Diagnose only readiness/config/provider model without paid invocation; missing provider doesn't block manual/mock. Live verification per provider, no auto fallback. `STUDIO_CREATIVE_MAX_INPUT_TOKENS` default 16000, `STUDIO_CREATIVE_MAX_OUTPUT_TOKENS` default 8000 (adjust via validated model/context limits); unknown SDK enforcement disables cloud API calls; Flow Agent instead requires local bounds, one text query and separately verified no-media guard. Real model IDs dynamic, no hardcoded tariff.

## 8. Flow Agent live setup/runbook
- Default STUDIO_ENABLE_FLOW_AGENT=false. Suggested live planner settings only after P6 evidence: operator selects flow_agent explicitly or system recommends it among verified/ready options; never silently switch from mock. No separate Google API key. Manual login in provider-managed dedicated Chrome profile; select verified Flow project and dedicated Agent conversation; confirm Always before sending. Reuse account identity if renderer uses same account, not cookies; separate profile if backend requires it.
- P0 audit reference repo commit/license, dependencies and UI chat/response protocol; no third-party raw tools in MCP registry/agent. P6 read-only preflight then two independently consented text queries (plan and scoped refinement). If UI does not guarantee no-media path or structured response validation fails, leave disabled. Use Manual/Hybrid local editor or prompt copy/paste import; alternative remote provider only after explicit selection.
- Quota limit → show observed status; do not retry/switch account. Expired or challenged session → stop, user logs in manually, revalidate; not auto-retry attempted message. Unsafe/changed confirmation → block, operator fixes via normal UI. Pending approval/unexpected media → no approval, block account, inspect history/credit evidence and reconcile before render. Any evidence unavailable stays blocked. 
- Report matrix: account alias (redacted), Flow UI/provider/bridge version, session/project binding verification, policy/guard evidence, query limit observed or unknown, validated response/refine and no media/charge evidence, status and reason. No login or real query needed for mock P0–P5. Never claim ready solely from reference README.

## Mock and MCP operation

The panel creates playable synthetic MP4 takes by default. Use `FLOW_STUDIO_NO_OPEN=1` to skip launching a desktop browser. `STUDIO_PORT` selects the panel port and `FLOW_STUDIO_PORT` remains an alias. Set `STUDIO_MCP_EDIT_PROJECTS` on the process that owns the panel to a comma-separated list of project IDs before granting MCP write tools permission to edit.

G6A diagnostics use the pinned wheel and can check a specific signed-in profile through `GFLOW_PREFLIGHT_PROFILE`. A verified CLI session alone does not mark the Studio account or project as verified. `npm run p6:live` offers read-only diagnostics and directs G6B reviews to Studio controllers. See [P6A](phase-reports/P6A.md).

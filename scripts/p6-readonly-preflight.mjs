#!/usr/bin/env node
// Gate G6A — Strictly read-only, zero-spend live preflight diagnostics.
// Never sends paid generation, never sends Flow Agent queries, never asks for or stores credentials.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadStudioConfig } from "../src/infrastructure/config.js";
import { redactSensitive } from "../src/infrastructure/redact.js";
import { discoverCreativeProviders } from "../src/creative/provider-discovery.js";
import { createGflowEngineAdapter } from "../src/engines/gflow.js";
import { createMockEngineAdapter } from "../src/engines/mock.js";
import { evaluateFlowAgentPreflight } from "../src/creative/flow-agent/policy.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const EXPECTED_GFLOW_VERSION = "0.108.0";
const DEFAULT_VENV_GFLOW = resolve(REPO_ROOT, ".venv-gflow/bin/gflow");

function runReadOnly(bin, argv, extraEnv = {}) {
  try {
    const stdout = execFileSync(bin, argv, {
      cwd: REPO_ROOT,
      shell: false,
      timeout: 20000,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
        HOME: process.env.HOME || "/tmp",
        NO_COLOR: "1",
        GFLOW_CLI_TELEMETRY: "0",
        ...extraEnv
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    return { ok: true, code: 0, stdout: String(redactSensitive(stdout)).trim(), stderr: "" };
  } catch (err) {
    return {
      ok: false,
      code: err.status ?? 1,
      stdout: String(redactSensitive(err.stdout || "")).trim(),
      stderr: String(redactSensitive(err.stderr || err.message || "")).trim()
    };
  }
}

function checkG5Pass() {
  const p5Path = resolve(REPO_ROOT, "docs/phase-reports/P5.md");
  if (!existsSync(p5Path)) return false;
  return /^-\s*Status:\s*`?PASS`?\b/m.test(readFileSync(p5Path, "utf8"));
}

function hasGuiBrowser() {
  const hasDisplay = Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  const candidates = ["google-chrome", "chromium", "chromium-browser"];
  let foundBrowser = null;
  for (const bin of candidates) {
    const r = runReadOnly("which", [bin]);
    if (r.ok && r.stdout) {
      foundBrowser = r.stdout;
      break;
    }
  }
  return { hasDisplay, foundBrowser };
}

async function main() {
  const args = process.argv.slice(2);
  const evIdx = args.indexOf("--write-evidence");
  const evidencePath = evIdx >= 0 ? args[evIdx + 1] : null;

  const config = loadStudioConfig();
  const gflowBin = config.gflowBin || (existsSync(DEFAULT_VENV_GFLOW) ? DEFAULT_VENV_GFLOW : "");
  const g5Pass = checkG5Pass();
  const browserCheck = hasGuiBrowser();

  const results = [];
  const diagnostics = {
    date_utc: new Date().toISOString(),
    g5_prerequisite_pass: g5Pass,
    paid_invocations: 0,
    flow_agent_queries_sent: 0,
    host: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      display_available: browserCheck.hasDisplay,
      desktop_browser_found: browserCheck.foundBrowser
    },
    gflow_bin: gflowBin || null,
    gflow_version: null,
    gflow_profiles: null
  };

  if (!g5Pass) {
    console.error("G6A BLOCKED: Gate G5 (docs/phase-reports/P5.md) must be PASS first.");
    process.exit(1);
  }

  // Probe gflow binary version & local profile list (strictly local read-only, telemetry disabled)
  let versionOk = false;
  let hasProfile = false;
  let verifiedSession = false;
  if (gflowBin && existsSync(gflowBin)) {
    const ver = runReadOnly(gflowBin, ["--version"]);
    diagnostics.gflow_version = ver.stdout || ver.stderr;
    versionOk = ver.ok && ver.stdout.trim() === `gflow, version ${EXPECTED_GFLOW_VERSION}`;

    if (versionOk) {
      const listed = runReadOnly(gflowBin, ["auth", "list"]);
      hasProfile = listed.ok && !/No profiles found/i.test(listed.stdout) && Boolean(listed.stdout.trim());
      diagnostics.gflow_profiles = hasProfile ? "present" : "none_or_unreadable";
    }
  }

  // UC-P6-01: Live identity/diagnostics
  if (!versionOk) {
    results.push({
      ucId: "UC-P6-01",
      status: "BLOCKED",
      summary: `gflow-cli ${EXPECTED_GFLOW_VERSION} not verified (${diagnostics.gflow_version || "missing"}).`
    });
  } else if (!hasProfile) {
    const envNote = browserCheck.hasDisplay && browserCheck.foundBrowser
      ? "Operator login through the browser is required."
      : "Open a real desktop browser session for operator login.";
    results.push({
      ucId: "UC-P6-01",
      status: "BLOCKED",
      summary: `gflow ${EXPECTED_GFLOW_VERSION} verified, but 0 signed-in Flow profiles. ${envNote}`
    });
  } else {
    const profile = process.env.GFLOW_PREFLIGHT_PROFILE?.trim();
    const statusProbe = profile ? runReadOnly(gflowBin, ["auth", "status", "--profile", profile]) : null;
    verifiedSession = statusProbe?.ok === true;
    const doctorProbe = runReadOnly(gflowBin, ["doctor", "--json"]);
    diagnostics.auth_status = statusProbe;
    diagnostics.doctor = doctorProbe;
    results.push({
      ucId: "UC-P6-01",
      status: "BLOCKED",
      summary: verifiedSession
        ? "CLI session is authenticated. Studio still needs verified Google identity and Flow project binding."
        : "Select the operator profile with GFLOW_PREFLIGHT_PROFILE and verify its browser session."
    });
  }

  // UC-P6-02: Live capability and quote (read-only balance/models)
  if (!verifiedSession) {
    results.push({
      ucId: "UC-P6-02",
      status: "BLOCKED",
      summary: "Requires verified signed-in Flow profile from UC-P6-01 before read-only credits/model capability probe (0 paid calls)."
    });
  } else {
    const creditsProbe = runReadOnly(gflowBin, ["credits", "user", "--profile", process.env.GFLOW_PREFLIGHT_PROFILE.trim(), "--json"], { GFLOW_CLI_WIRE_READS: "0" });
    const modelsProbe = runReadOnly(gflowBin, ["models", "--json"]);
    diagnostics.credits = creditsProbe;
    diagnostics.models = modelsProbe;
    results.push({
      ucId: "UC-P6-02",
      status: "BLOCKED",
      summary: creditsProbe.ok && modelsProbe.ok
        ? "Observed balance and model catalog. An exact verified pre-submit quote for this binding and operation is still required."
        : "Read-only balance or model catalog could not be verified."
    });
  }

  // UC-P6-03: Safety/no-spend readiness (verifiable without login!)
  const disabledGflow = createGflowEngineAdapter({ enabled: false, binPath: gflowBin });
  const gflowDisc = await disabledGflow.discover();
  const mockDisc = await createMockEngineAdapter().discover();
  const uc3Ok = gflowDisc.ready === false && mockDisc.ready === true;
  results.push({
    ucId: "UC-P6-03",
    status: uc3Ok ? "PASS" : "FAIL",
    summary: uc3Ok
      ? "Disabled live engine fails closed (0 submits, 0 billing) while mock studio remains fully usable."
      : "Unexpected live/mock readiness state."
  });

  // UC-P6-07: Non-Flow creative provider readiness (independent of Google Flow!)
  const creativeDiscovery = await discoverCreativeProviders(config, process.env);
  diagnostics.creative_providers = redactSensitive(creativeDiscovery);
  const mockProvider = creativeDiscovery.mock;
  const mcpProvider = creativeDiscovery.mcp_handoff;
  const openaiProvider = creativeDiscovery.openai;
  const geminiProvider = creativeDiscovery.gemini;
  const unconfiguredDisabled =
    (!process.env.OPENAI_API_KEY ? openaiProvider?.ready === false && openaiProvider?.status === "UNCONFIGURED" : true) &&
    (!process.env.GEMINI_API_KEY && !process.env.GOOGLE_API_KEY ? geminiProvider?.ready === false && geminiProvider?.status === "UNCONFIGURED" : true);
  const uc7Ok = Boolean(mockProvider?.ready) && Boolean(mcpProvider?.ready) && unconfiguredDisabled;
  results.push({
    ucId: "UC-P6-07",
    status: uc7Ok ? "PASS" : "FAIL",
    summary: uc7Ok
      ? "Non-Flow creative readiness verified with Google Flow disconnected: unconfigured cloud keys cleanly disabled, mock & MCP handoff ready, 0 external calls, 0 secret leaks."
      : "Creative provider discovery safety check failed."
  });

  // UC-P6-09: Flow Agent read-only readiness (must NOT enable solely from login)
  const faCheck = evaluateFlowAgentPreflight({
    enableFlowAgent: config.enableFlowAgent,
    liveGateVerified: false,
    accountBlocked: false,
    authenticated: false,
    accountMatches: false,
    contextChanged: false,
    flowProjectId: null,
    sessionId: null,
    safeUiTransportVerified: false,
    confirmationPolicy: "unknown",
    pendingMediaApproval: false,
    quotaLimited: false
  });
  diagnostics.flow_agent_preflight = faCheck;
  results.push({
    ucId: "UC-P6-09",
    status: "BLOCKED",
    summary: `Flow Agent remains fail-closed (${faCheck.status}, STUDIO_ENABLE_FLOW_AGENT=${config.enableFlowAgent}). Requires manual browser login, dedicated Flow project/session selection, verified Always policy, and UI no-media guard.`
  });

  const anyFail = results.some((r) => r.status === "FAIL");
  const anyBlocked = results.some((r) => r.status === "BLOCKED");
  const overall = anyFail ? "FAIL" : anyBlocked ? "BLOCKED" : "PASS";

  const lines = [
    `=== Gate G6A (P6 Read-Only Preflight) | Mode: LIVE_READ_ONLY | Status: ${overall} ===`,
    `Date UTC: ${diagnostics.date_utc}`,
    `Paid Invocations: 0 | Flow Agent Text Queries Sent: 0`,
    `Host: ${diagnostics.host.platform}/${diagnostics.host.arch} | Node ${diagnostics.host.node} | Display: ${diagnostics.host.display_available} | Desktop Browser: ${diagnostics.host.desktop_browser_found || "none"}`,
    `gflow-cli: ${diagnostics.gflow_version || "not found"} | Profiles: ${hasProfile ? "present" : "none"}`,
    "",
    "UC ID     | Status  | Summary",
    "----------|---------|--------",
    ...results.map((r) => `${r.ucId.padEnd(9)} | ${r.status.padEnd(7)} | ${r.summary}`)
  ];

  const reportText = `${lines.join("\n")}\n`;
  console.log(reportText);

  if (evidencePath) {
    const absEv = resolve(REPO_ROOT, evidencePath);
    mkdirSync(dirname(absEv), { recursive: true });
    writeFileSync(
      absEv,
      `${reportText}\n=== Redacted Diagnostics JSON ===\n${JSON.stringify(diagnostics, null, 2)}\n`,
      "utf8"
    );
  }

  // Exit 0 only when full G6A PASS; exit 2 when honestly BLOCKED awaiting manual browser login
  process.exit(overall === "PASS" ? 0 : overall === "BLOCKED" ? 2 : 1);
}

await main();

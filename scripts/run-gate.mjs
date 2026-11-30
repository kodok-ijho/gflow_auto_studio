#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const DEFAULT_MANIFEST = resolve(REPO_ROOT, "contracts/phase-gates.json");
const DEFAULT_REPORTS_DIR = resolve(REPO_ROOT, "docs/phase-reports");

const NODE_TEST_FLAGS = ["--no-warnings=ExperimentalWarning", "--test"];

export const DEFAULT_GATE_UC_MAP = Object.freeze({
  P0: {
    "UC-P0-01": [
      { bin: process.execPath, argv: ["scripts/check.js"] },
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/storyboard-merge.test.js", "tests/contract/bootstrap-attribution.test.js"] }
    ],
    "UC-P0-02": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/mock-first-run.test.js"] }
    ],
    "UC-P0-03": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/contract/gflow-discovery.test.js"] }
    ],
    "UC-P0-04": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/unit/config-redact.test.js", "tests/security/p0-security-defaults.test.js", "tests/security/mcp-tool-guard.test.js"] }
    ],
    "UC-P0-05": [
      { bin: process.execPath, argv: ["node_modules/typescript/bin/tsc", "-p", "tsconfig.contracts.json", "--noEmit"] },
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/contract/schema-migrations-freeze.test.js", "tests/integration/architecture-traceability.test.js", "tests/contract/gate-runner.test.js"] }
    ],
    "UC-P0-06": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/unit/story-plan-validator.test.js", "tests/contract/creative-discovery.test.js"] }
    ],
    "UC-P0-07": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/contract/flow-agent-guard-contract.test.js"] }
    ]
  },
  P1: {
    "UC-P1-01": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p1-projects-boards.test.js"] }
    ],
    "UC-P1-02": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p1-projects-boards.test.js"] }
    ],
    "UC-P1-03": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p1-assets-characters.test.js"] }
    ],
    "UC-P1-04": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p1-legacy-import.test.js"] }
    ],
    "UC-P1-05": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p1-backup-restore.test.js"] }
    ],
    "UC-P1-06": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p1-creative-persistence.test.js"] }
    ],
    "UC-P1-07": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p1-flow-agent-persistence.test.js"] }
    ]
  },
  P2: {
    "UC-P2-01": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/contract/p2-engines-gflow.test.js"] }
    ],
    "UC-P2-02": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p2-production-controller.test.js"] }
    ],
    "UC-P2-03": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p2-production-controller.test.js"] }
    ],
    "UC-P2-04": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p2-production-controller.test.js"] }
    ],
    "UC-P2-05": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p2-production-controller.test.js"] }
    ],
    "UC-P2-06": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p2-production-controller.test.js"] }
    ],
    "UC-P2-07": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/contract/p2-engines-gflow.test.js"] }
    ],
    "UC-P2-08": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p2-production-controller.test.js"] }
    ],
    "UC-P2-09": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p2-creative-adapters.test.js"] }
    ],
    "UC-P2-10": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p2-creative-adapters.test.js"] }
    ],
    "UC-P2-11": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p2-flow-agent-bridge.test.js"] }
    ],
    "UC-P2-12": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p2-flow-agent-bridge.test.js"] }
    ],
    "UC-P2-13": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p2-flow-agent-bridge.test.js"] }
    ]
  },
  P3: {
    "UC-P3-01": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p3-operational-api-ui.test.js"] }
    ],
    "UC-P3-02": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p3-operational-api-ui.test.js"] }
    ],
    "UC-P3-03": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p3-operational-api-ui.test.js"] }
    ],
    "UC-P3-04": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p3-takes-continuity.test.js"] }
    ],
    "UC-P3-05": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p3-takes-continuity.test.js"] }
    ],
    "UC-P3-06": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p3-operational-api-ui.test.js", "tests/integration/p3-takes-continuity.test.js"] }
    ],
    "UC-P3-07": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p3-operational-api-ui.test.js"] }
    ],
    "UC-P3-08": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p3-story-studio-flow-agent-ui.test.js"] }
    ],
    "UC-P3-09": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p3-story-studio-flow-agent-ui.test.js"] }
    ],
    "UC-P3-10": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p3-story-studio-flow-agent-ui.test.js"] }
    ],
    "UC-P3-11": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p3-story-studio-flow-agent-ui.test.js"] }
    ]
  },
  P4: {
    "UC-P4-01": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p4-timeline-export.test.js"] }
    ],
    "UC-P4-02": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p4-timeline-export.test.js"] }
    ],
    "UC-P4-03": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p4-timeline-export.test.js"] }
    ],
    "UC-P4-04": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p4-timeline-export.test.js"] }
    ],
    "UC-P4-05": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p4-edit-upscale-provenance.test.js"] }
    ],
    "UC-P4-06": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p4-edit-upscale-provenance.test.js"] }
    ],
    "UC-P4-07": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p4-edit-upscale-provenance.test.js"] }
    ]
  },
  P5: {
    "UC-P5-01": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p5-api-mcp-parity.test.js"] }
    ],
    "UC-P5-02": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p5-e2e-film-and-story.test.js"] }
    ],
    "UC-P5-03": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/security/p5-security-adversarial.test.js"] }
    ],
    "UC-P5-04": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p5-ops-recovery-release.test.js"] }
    ],
    "UC-P5-05": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p5-ops-recovery-release.test.js"] }
    ],
    "UC-P5-06": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p5-ops-recovery-release.test.js"] }
    ],
    "UC-P5-07": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p5-e2e-film-and-story.test.js"] }
    ],
    "UC-P5-08": [
      { bin: process.execPath, argv: [...NODE_TEST_FLAGS, "tests/integration/p5-unified-flow-adversarial.test.js"] }
    ]
  },
  P6: {}
});

function gateIdToPhase(gateId) {
  const m = String(gateId).match(/^G(\d+)/);
  return m ? `P${m[1]}` : gateId;
}

function hasPassedPriorReport(priorReportsDir, gateId) {
  const phase = gateIdToPhase(gateId);
  const reportPath = join(priorReportsDir, `${phase}.md`);
  if (!existsSync(reportPath)) return false;
  const content = readFileSync(reportPath, "utf8");
  return /^-\s*Status:\s*`?PASS`?\b/m.test(content);
}

function runCommandList(commands, memo = null) {
  const started = Date.now();
  const outputs = [];
  const offlineEnv = {
    ...process.env,
    STUDIO_MODE: "mock",
    STUDIO_OFFLINE_TEST: "1",
    STUDIO_ENABLE_GFLOW: "false",
    STUDIO_ENABLE_LEGACY: "false",
    STUDIO_ENABLE_FLOW_AGENT: "false"
  };

  for (const cmd of commands) {
    const cacheKey = `${cmd.bin}\0${cmd.argv.join("\0")}`;
    if (memo && memo.has(cacheKey)) {
      const cached = memo.get(cacheKey);
      if (cached.status !== "PASS") return cached;
      outputs.push(cached.output);
      continue;
    }
    try {
      const out = execFileSync(cmd.bin, cmd.argv, {
        cwd: REPO_ROOT,
        shell: false,
        timeout: 60000,
        encoding: "utf8",
        env: offlineEnv,
        stdio: ["ignore", "pipe", "pipe"]
      });
      if (/skipped\s+[1-9]\d*/i.test(out)) {
        const res = { status: "SKIP", durationMs: Date.now() - started, summary: "Test runner reported skipped test(s)", output: out };
        if (memo) memo.set(cacheKey, res);
        return res;
      }
      const chunk = `$ ${cmd.argv.join(" ")}\n${out.trim()}`;
      if (memo) memo.set(cacheKey, { status: "PASS", output: chunk });
      outputs.push(chunk);
    } catch (err) {
      const out = `${err.stdout || ""}\n${err.stderr || ""}`.trim();
      const res = {
        status: "FAIL",
        durationMs: Date.now() - started,
        summary: `Command failed (exit ${err.status ?? 1}): ${cmd.argv.join(" ")}`,
        output: out
      };
      if (memo) memo.set(cacheKey, res);
      return res;
    }
  }
  return { status: "PASS", durationMs: Date.now() - started, summary: `${commands.length} check(s) passed`, output: outputs.join("\n\n") };
}

export async function evaluateGatePhase({
  phase,
  manifestPath = DEFAULT_MANIFEST,
  priorReportsDir = DEFAULT_REPORTS_DIR,
  ucRunners = null,
  _skipPriorRecursion = false,
  _memo = new Map()
}) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const phaseDef = manifest.phases?.[phase];
  if (!phaseDef) {
    throw new Error(`Unknown phase '${phase}' in ${manifestPath}`);
  }

  for (const reqGate of phaseDef.requires ?? []) {
    if (!hasPassedPriorReport(priorReportsDir, reqGate)) {
      return {
        phase,
        gate: phaseDef.gate,
        status: "BLOCKED",
        reason: `Prerequisite gate ${reqGate} has no PASS report in ${priorReportsDir}.`,
        results: []
      };
    }
  }

  const priorRegressions = [];
  if (phaseDef.regress_prior_gates && !ucRunners && !_skipPriorRecursion) {
    const phaseOrder = ["P0", "P1", "P2", "P3", "P4", "P5"];
    const idx = phaseOrder.indexOf(phase);
    for (let i = 0; i < idx; i++) {
      const priorPhase = phaseOrder[i];
      const priorRes = await evaluateGatePhase({ phase: priorPhase, manifestPath, priorReportsDir, _skipPriorRecursion: true, _memo });
      priorRegressions.push({ phase: priorPhase, gate: priorRes.gate, status: priorRes.status });
      if (priorRes.status !== "PASS") {
        return {
          phase,
          gate: phaseDef.gate,
          mode: phaseDef.mode,
          status: "FAIL",
          reason: `Prior gate regression ${priorRes.gate} (${priorPhase}) failed with status ${priorRes.status}.`,
          priorRegressions,
          paidInvocations: 0,
          results: []
        };
      }
    }
  }

  const results = [];
  const defaultMap = DEFAULT_GATE_UC_MAP[phase] ?? {};

  for (const ucId of phaseDef.mandatory) {
    if (ucRunners) {
      const runner = ucRunners[ucId];
      if (!runner) {
        results.push({ ucId, status: "NOT_RUN", durationMs: 0, summary: "No UC runner mapped" });
        continue;
      }
      const res = await runner();
      results.push({ ucId, ...res });
    } else {
      const cmds = defaultMap[ucId];
      if (!cmds || cmds.length === 0) {
        results.push({ ucId, status: "NOT_RUN", durationMs: 0, summary: "No automated checks mapped yet" });
        continue;
      }
      const res = runCommandList(cmds, _memo);
      results.push({ ucId, ...res });
    }
  }

  const anyFail = results.some((r) => r.status === "FAIL");
  const anySkip = manifest.rules?.skip_is_failure && results.some((r) => r.status === "SKIP");
  const anyNotRun = results.some((r) => r.status === "NOT_RUN" || r.status === "BLOCKED");
  const allPass = results.length === phaseDef.mandatory.length && results.every((r) => r.status === "PASS");

  let status = "PASS";
  let reason = "";
  if (anyFail) {
    status = "FAIL";
    reason = "One or more mandatory UCs failed.";
  } else if (anySkip) {
    status = "FAIL";
    reason = "Skipped tests are treated as failures (skip_is_failure: true).";
  } else if (anyNotRun || !allPass) {
    status = "BLOCKED";
    reason = "One or more mandatory UCs are NOT_RUN or BLOCKED.";
  }

  return {
    phase,
    gate: phaseDef.gate,
    mode: phaseDef.mode,
    status,
    reason,
    paidInvocations: 0,
    results
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const phase = (args[0] || "P0").toUpperCase();
  const evidenceIdx = args.indexOf("--write-evidence");
  const evidencePath = evidenceIdx >= 0 ? args[evidenceIdx + 1] : null;

  if (phase === "P6") {
    console.error("Phase P6 requires G5 PASS plus explicit manual operator login and separate per-feature consent. Auto-execution is disabled (paid_tests_auto_run: false).");
    process.exit(2);
  }

  const outcome = await evaluateGatePhase({ phase });
  const lines = [
    `=== Gate ${outcome.gate} (${outcome.phase}) | Mode: ${outcome.mode ?? "mock"} | Status: ${outcome.status} ===`,
    `Date UTC: ${new Date().toISOString()}`,
    `Paid Invocations: ${outcome.paidInvocations ?? 0}`,
    ...(outcome.reason ? [`Reason: ${outcome.reason}`] : []),
    "",
    "UC ID     | Status  | Duration(ms) | Summary",
    "----------|---------|--------------|--------",
    ...outcome.results.map(
      (r) => `${r.ucId.padEnd(9)} | ${r.status.padEnd(7)} | ${String(r.durationMs ?? 0).padEnd(12)} | ${r.summary ?? ""}`
    )
  ];

  const reportText = `${lines.join("\n")}\n`;
  console.log(reportText);

  if (evidencePath) {
    const absEvidence = resolve(REPO_ROOT, evidencePath);
    mkdirSync(dirname(absEvidence), { recursive: true });
    const fullEvidence = [
      reportText,
      "=== Detailed Command Output ===",
      ...outcome.results.map((r) => `\n--- ${r.ucId} (${r.status}) ---\n${r.output || r.summary || ""}`)
    ].join("\n");
    writeFileSync(absEvidence, `${fullEvidence}\n`, "utf8");
  }

  process.exit(outcome.status === "PASS" ? 0 : 1);
}

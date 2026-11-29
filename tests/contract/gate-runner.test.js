import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_GATE_UC_MAP,
  evaluateGatePhase
} from "../../scripts/run-gate.mjs";

test("G0 gate runner: fails closed when any mandatory UC is unmapped (NOT_RUN) or skipped (SKIP)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-runner-test-"));
  try {
    const manifestPath = join(dir, "phase-gates.json");
    writeFileSync(
      manifestPath,
      JSON.stringify({
        schema: 1,
        rules: { all_mandatory_pass: true, skip_is_failure: true, evidence_required: true, paid_tests_auto_run: false },
        phases: {
          P0: { phase: "P0", gate: "G0", requires: [], mode: "mock", mandatory: ["UC-P0-01", "UC-P0-02"], allow_skips: false }
        }
      }),
      "utf8"
    );

    // Missing UC-P0-02 -> NOT_RUN -> BLOCKED
    const missingRes = await evaluateGatePhase({
      phase: "P0",
      manifestPath,
      priorReportsDir: dir,
      ucRunners: {
        "UC-P0-01": async () => ({ status: "PASS", summary: "ok", durationMs: 1 })
      }
    });
    assert.equal(missingRes.status, "BLOCKED");
    assert.equal(missingRes.results.find((r) => r.ucId === "UC-P0-02").status, "NOT_RUN");

    // Skipped UC -> FAIL/BLOCKED (skip_is_failure: true)
    const skipRes = await evaluateGatePhase({
      phase: "P0",
      manifestPath,
      priorReportsDir: dir,
      ucRunners: {
        "UC-P0-01": async () => ({ status: "PASS", summary: "ok", durationMs: 1 }),
        "UC-P0-02": async () => ({ status: "SKIP", summary: "skipped", durationMs: 0 })
      }
    });
    assert.notEqual(skipRes.status, "PASS");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("G0 gate runner: blocks P1 unless prior gate G0 report explicitly records Status: PASS", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-runner-prior-"));
  try {
    const manifestPath = join(dir, "phase-gates.json");
    writeFileSync(
      manifestPath,
      JSON.stringify({
        schema: 1,
        rules: { all_mandatory_pass: true, skip_is_failure: true, evidence_required: true, paid_tests_auto_run: false },
        phases: {
          P0: { phase: "P0", gate: "G0", requires: [], mode: "mock", mandatory: ["UC-P0-01"], allow_skips: false },
          P1: { phase: "P1", gate: "G1", requires: ["G0"], mode: "mock", mandatory: ["UC-P1-01"], allow_skips: false }
        }
      }),
      "utf8"
    );

    const blockedNoReport = await evaluateGatePhase({
      phase: "P1",
      manifestPath,
      priorReportsDir: dir,
      ucRunners: {
        "UC-P1-01": async () => ({ status: "PASS", summary: "ok", durationMs: 1 })
      }
    });
    assert.equal(blockedNoReport.status, "BLOCKED");
    assert.match(blockedNoReport.reason, /G0/);

    writeFileSync(join(dir, "P0.md"), "# Phase P0\n- Status: `PASS`\n", "utf8");
    const passed = await evaluateGatePhase({
      phase: "P1",
      manifestPath,
      priorReportsDir: dir,
      ucRunners: {
        "UC-P1-01": async () => ({ status: "PASS", summary: "ok", durationMs: 1 })
      }
    });
    assert.equal(passed.status, "PASS");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("G0 gate runner: default P0 mapping covers all 7 mandatory UCs in contracts/phase-gates.json", () => {
  const expected = ["UC-P0-01", "UC-P0-02", "UC-P0-03", "UC-P0-04", "UC-P0-05", "UC-P0-06", "UC-P0-07"];
  for (const uc of expected) {
    assert.ok(Array.isArray(DEFAULT_GATE_UC_MAP.P0[uc]) && DEFAULT_GATE_UC_MAP.P0[uc].length > 0, `Missing default command mapping for ${uc}`);
  }
});

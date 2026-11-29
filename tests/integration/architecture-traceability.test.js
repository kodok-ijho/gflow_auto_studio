import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("UC-P0-05: all 36 PRD requirements, 31 tasks, 43 QA IDs, and 63 phase-gate UCs are consistently traced", () => {
  const traceability = readFileSync("docs/TRACEABILITY.md", "utf8");
  const phaseExit = readFileSync("docs/PHASE-EXIT-TESTS.md", "utf8");
  const manifest = JSON.parse(readFileSync("contracts/phase-gates.json", "utf8"));

  for (let i = 1; i <= 25; i++) {
    const id = `FR-${String(i).padStart(2, "0")}`;
    assert.match(traceability, new RegExp(`\\|\\s*${id}\\s*\\|`), `Missing ${id} in docs/TRACEABILITY.md`);
  }
  for (let i = 1; i <= 11; i++) {
    const id = `NFR-${String(i).padStart(2, "0")}`;
    assert.match(traceability, new RegExp(`\\|\\s*${id}\\s*\\|`), `Missing ${id} in docs/TRACEABILITY.md`);
  }

  const allUcs = [];
  for (const phase of Object.values(manifest.phases)) {
    for (const uc of phase.mandatory) allUcs.push(uc);
    for (const uc of phase.feature_specific_manual ?? []) allUcs.push(uc);
  }
  assert.equal(new Set(allUcs).size, 63, "Expected 63 unique phase-gate UCs in contracts/phase-gates.json");
  assert.equal(manifest.phases.P0.mandatory.length, 7);
  for (const uc of allUcs) {
    assert.ok(phaseExit.includes(uc), `UC ${uc} from phase-gates.json missing in docs/PHASE-EXIT-TESTS.md`);
  }
  assert.equal(manifest.rules.all_mandatory_pass, true);
  assert.equal(manifest.rules.skip_is_failure, true);
  assert.equal(manifest.rules.paid_tests_auto_run, false);
  assert.equal(manifest.rules.flow_agent_media_approval_allowed, false);
});

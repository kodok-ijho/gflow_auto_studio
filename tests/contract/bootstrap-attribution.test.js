import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

test("UC-P0-01: preserved target docs exist intact alongside upstream MIT license and attribution", () => {
  const mustExist = [
    "AGENTS.md",
    "README.md",
    "VALIDATION.md",
    "UPSTREAM-README.md",
    "LICENSE",
    "THIRD-PARTY-NOTICES.md",
    "docs/PRD.md",
    "docs/ROADMAP.md",
    "docs/PHASE-EXIT-TESTS.md",
    "docs/TRACEABILITY.md",
    "docs/DECISIONS-SOURCES.md",
    "docs/FLOW-AGENT-INTEGRATION.md",
    "docs/AI-STORY-STUDIO.md",
    "contracts/schema.sql",
    "contracts/phase-gates.json",
    "contracts/story-plan.schema.json",
    "examples/story-brief.example.json",
    "examples/story-plan.example.json",
    "simulations/contract_simulation.py",
    "package.json",
    "package-lock.json"
  ];
  for (const path of mustExist) {
    assert.equal(existsSync(path), true, `Required file missing: ${path}`);
  }

  const license = readFileSync("LICENSE", "utf8");
  assert.match(license, /MIT License/);
  assert.match(license, /Bakhtiar Rifai/);

  const notices = readFileSync("THIRD-PARTY-NOTICES.md", "utf8");
  assert.match(notices, /ed709b08f9506757f95c5dbcb69bf6215149cf0d/);
  assert.match(notices, /0\.108\.0/);
  assert.match(notices, /a357dc36b8b9c2e8c85c809e4d80210149652fd0/);
});

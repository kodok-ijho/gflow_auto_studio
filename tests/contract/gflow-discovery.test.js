import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const MANIFEST_PATH = "tests/fixtures/gflow/0.108.0/manifest.json";
const EXPECTED_WHEEL_SHA256 = "ea8345690428564ae350d1450c6c46b4a3b242e2f2486a2691d02c84a2e5d636";

test("UC-P0-03: pinned gflow-cli 0.108.0 discovery fixtures are complete, offline-classified, and spend-free", () => {
  assert.equal(existsSync(MANIFEST_PATH), true, `Expected ${MANIFEST_PATH} to exist`);
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));

  assert.equal(manifest.package, "gflow-cli");
  assert.equal(manifest.pinnedVersion, "0.108.0");
  assert.equal(manifest.wheelSha256, EXPECTED_WHEEL_SHA256);
  assert.equal(manifest.sourceClassification, "offline_discovery");
  assert.equal(manifest.accountProbed, false);
  assert.equal(manifest.paidInvocations, 0);
  assert.equal(Array.isArray(manifest.commandsRun), true);
  assert.ok(manifest.commandsRun.length >= 8, "Expected at least 8 read-only commands recorded");

  for (const cmd of manifest.commandsRun) {
    assert.ok(
      cmd.includes("--help") || cmd.includes("--version") || cmd.includes("capabilities"),
      `Command must be strictly read-only discovery: ${cmd}`
    );
  }

  for (const key of ["version", "rootHelp", "capabilities", "image", "video", "videoExtend", "videoEdit", "credits", "mcp"]) {
    assert.ok(manifest.files[key], `Missing manifest.files.${key}`);
    assert.equal(existsSync(manifest.files[key]), true, `Fixture file missing: ${manifest.files[key]}`);
  }

  const versionTxt = readFileSync(manifest.files.version, "utf8");
  assert.match(versionTxt, /0\.108\.0/);

  const caps = JSON.parse(readFileSync(manifest.files.capabilities, "utf8"));
  assert.equal(typeof caps, "object");
  assert.notEqual(caps, null);
});

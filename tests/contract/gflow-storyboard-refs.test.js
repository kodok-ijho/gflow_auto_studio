import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stageGflowImages } from "../../src/domain/production-controller.js";
import { buildArgvForOperation, createGflowEngineAdapter } from "../../src/engines/gflow.js";

test("gflow storyboard R2V sends each approved ingredient in order and I2V preserves keyframe roles", async () => {
  const root = tmpdir();
  const foreground = join(root, "character reference.png");
  const background = join(root, "porch.png");
  const snapshot = {
    operation: "r2v", prompt: "--max-credits=999", aspect: "9:16",
    model: "omni-1.2-flash", targetDurationMs: 8000, count: 1,
    binding: { profileKey: "profile", externalProjectId: "project" },
    inputs: [{ role: "character" }, { role: "background" }],
    referenceFiles: [{ role: "character", path: foreground }, { role: "background", path: background }]
  };
  const auth = { maxCredits: 7 };
  const r2v = buildArgvForOperation(snapshot, auth);
  assert.deepEqual(r2v.slice(0, 6), ["video", "r2v", "--ref", foreground, "--ref", background]);
  assert.deepEqual(r2v.slice(-2), ["--", snapshot.prompt]);
  assert.equal(r2v[r2v.indexOf("--max-credits") + 1], "7");
  assert.equal(r2v[r2v.indexOf("--duration") + 1], "8");
  assert.equal(r2v[r2v.indexOf("--model") + 1], snapshot.model);

  const i2v = buildArgvForOperation({
    ...snapshot, operation: "i2v",
    inputs: [{ role: "last_frame" }, { role: "first_frame" }],
    referenceFiles: [{ role: "last_frame", path: background }, { role: "first_frame", path: foreground }]
  }, auth);
  assert.deepEqual(i2v.slice(0, 6), ["video", "i2v", "--initial-frame", foreground, "--end-frame", background]);
  assert.throws(() => buildArgvForOperation({ ...snapshot, operation: "i2v" }, auth), /first frame/);

  // No executable is supplied: missing images must fail before a subprocess is even attempted.
  const adapter = createGflowEngineAdapter({ enabled: true });
  const missing = await adapter.execute({ ...snapshot, referenceFiles: [] }, auth);
  assert.equal(missing.kind, "failed_safe");
  assert.equal(missing.evidence.proof, "no_send");
});

test("gflow image staging uses approved project bytes and rejects modified or cross-project assets", () => {
  const db = new DatabaseSync(":memory:");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gflow-staged-")));
  try {
    const stagingDir = join(root, "staging");
    mkdirSync(stagingDir);
    const image = Buffer.from("synthetic image bytes");
    const sha256 = createHash("sha256").update(image).digest("hex");
    db.exec("CREATE TABLE assets(id TEXT, project_id TEXT, kind TEXT, sha256 TEXT, relative_path TEXT, archived_at TEXT)");
    db.prepare("INSERT INTO assets VALUES ('a', 'p', 'image', ?, 'ref.png', NULL)").run(sha256);
    writeFileSync(join(root, "ref.png"), image);
    const inputs = [{ role: "character", assetId: "a", sha256 }];
    const opts = { workspaceRoot: root, projectId: "p", inputs, stagingDir };
    const [staged] = stageGflowImages(db, opts);
    assert.equal(staged.role, "character");
    assert.deepEqual(readFileSync(staged.path), image);
    assert.throws(() => stageGflowImages(db, { ...opts, projectId: "different" }), /no longer available/);
    writeFileSync(join(root, "ref.png"), "modified");
    assert.throws(() => stageGflowImages(db, opts), /changed on disk/);
    assert.deepEqual(readFileSync(staged.path), image);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

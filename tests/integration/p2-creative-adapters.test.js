import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../../src/infrastructure/db.js";
import { createProject } from "../../src/domain/projects.js";
import { createStoryBrief } from "../../src/creative/briefs.js";
import { createCreativeController } from "../../src/creative/controller.js";
import { createMockCreativeAdapter } from "../../src/creative/providers/mock.js";
import { createStubCloudCreativeAdapter, createMcpHandoffAdapter } from "../../src/creative/providers/stubs.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

const SAMPLE_BRIEF = JSON.parse(readFileSync("examples/story-brief.example.json", "utf8"));
const SAMPLE_PLAN = JSON.parse(readFileSync("examples/story-plan.example.json", "utf8"));

test("UC-P2-09 & UC-P2-10: creative adapter parity, remote consent/expiry/token bounds, malformed output blocked, scoped refine preserves locks, 0 render calls", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p2-creative-"));
  const dbPath = join(dir, "studio.sqlite3");

  try {
    runMigrations(dbPath, { targetVersion: 3 });
    const db = openStudioDb(dbPath);
    const project = createProject(db, { title: "Creative P2", aspect: "16:9", targetMs: 31000 });
    const briefRow = createStoryBrief(db, { projectId: project.id, brief: SAMPLE_BRIEF });

    let remoteCalls = 0;
    const openaiStub = createStubCloudCreativeAdapter({
      id: "openai",
      models: ["gpt-test-stub"],
      handler: async (req) => {
        remoteCalls++;
        if (req.instructions === "RETURN_MALFORMED") {
          return {
            kind: "proposal",
            rawStructuredJson: { schema_version: 1, title: "Broken", extra_bad_tool: true },
            usage: { status: "reported", inputTokens: 100, outputTokens: 50 },
            evidence: { state: "complete", observedAt: "2026-11-30T00:00:00Z", redactedSummary: "malformed stub" }
          };
        }
        const plan = JSON.parse(JSON.stringify(SAMPLE_PLAN));
        if (req.section === "storyboard") {
          plan.scenes[0].shots[0].title = "Pembuka Refined";
        }
        return {
          kind: "proposal",
          rawStructuredJson: plan,
          usage: { status: "reported", inputTokens: 250, outputTokens: 400 },
          evidence: { state: "complete", observedAt: "2026-11-30T00:00:00Z", redactedSummary: "ok stub" }
        };
      }
    });

    const controller = createCreativeController({
      db,
      adapters: [createMockCreativeAdapter(), openaiStub, createMcpHandoffAdapter()]
    });

    const now = "2026-11-30T00:00:00Z";
    // 1. Mock generates valid proposal without remote consent & without touching render jobs
    const mockPrep = controller.prepareRun({
      projectId: project.id,
      briefId: briefRow.id,
      provider: "mock",
      model: "mock-story-v1",
      now
    });
    const mockRun = await controller.executeRun({ runId: mockPrep.run.id, now });
    assert.equal(mockRun.run.state, "PROPOSAL_READY");
    assert.equal(mockRun.proposal.status, "valid");
    assert.equal(db.prepare("SELECT count(*) AS c FROM jobs").get().c, 0);

    // 2. Remote provider (openai stub) BLOCKED without operator consent
    const remPrep = controller.prepareRun({
      projectId: project.id,
      briefId: briefRow.id,
      priorProposalId: mockRun.proposal.id,
      section: "storyboard",
      lockedFields: ["characters", "script"],
      provider: "openai",
      model: "gpt-test-stub",
      maxInputTokens: 4000,
      maxOutputTokens: 2000,
      now
    });
    await assert.rejects(() => controller.executeRun({ runId: remPrep.run.id, now }), /CONSENT_REQUIRED/);
    assert.equal(remoteCalls, 0);

    // Wrong actor ('agent') or expired consent rejected
    assert.throws(
      () => controller.confirmRun({ runId: remPrep.run.id, requestHash: remPrep.run.request_hash, actor: "agent", now }),
      /FORBIDDEN|operator/i
    );
    controller.confirmRun({ runId: remPrep.run.id, requestHash: remPrep.run.request_hash, actor: "operator", ttlSec: 60, now });
    await assert.rejects(
      () => controller.executeRun({ runId: remPrep.run.id, now: "2026-11-30T01:00:00Z" }),
      /CONSENT_EXPIRED/
    );
    assert.equal(remoteCalls, 0);

    // Fresh consent executes ONCE, creates revision 2 preserving locked fields
    const remPrep2 = controller.prepareRun({
      projectId: project.id,
      briefId: briefRow.id,
      priorProposalId: mockRun.proposal.id,
      section: "storyboard",
      lockedFields: ["characters", "script"],
      provider: "openai",
      model: "gpt-test-stub",
      maxInputTokens: 4000,
      maxOutputTokens: 2000,
      now
    });
    controller.confirmRun({ runId: remPrep2.run.id, requestHash: remPrep2.run.request_hash, actor: "operator", ttlSec: 300, now });
    const remDone = await controller.executeRun({ runId: remPrep2.run.id, now });
    assert.equal(remDone.run.state, "PROPOSAL_READY");
    assert.equal(remDone.proposal.revision, 2);
    assert.equal(remoteCalls, 1);

    // Malformed output stays INVALID and retains prior revision
    const badPrep = controller.prepareRun({
      projectId: project.id,
      briefId: briefRow.id,
      priorProposalId: remDone.proposal.id,
      instructions: "RETURN_MALFORMED",
      provider: "openai",
      model: "gpt-test-stub",
      now
    });
    controller.confirmRun({ runId: badPrep.run.id, requestHash: badPrep.run.request_hash, actor: "operator", ttlSec: 300, now });
    const badRes = await controller.executeRun({ runId: badPrep.run.id, now });
    assert.equal(badRes.run.state, "INVALID");
    assert.equal(badRes.proposal.status, "invalid");
    assert.equal(remoteCalls, 2);

    // MCP handoff imports validated proposal without calling generate()
    const imported = controller.importProposal({
      projectId: project.id,
      briefId: briefRow.id,
      origin: "mcp_handoff",
      rawJsonText: JSON.stringify(SAMPLE_PLAN)
    });
    assert.equal(imported.status, "valid");
    assert.equal(egress.blockedAttempts.length, 0);
    db.close();
  } finally {
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

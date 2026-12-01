import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioRuntime } from "../../src/api/runtime.js";
import { createStudioHttpServer } from "../../src/server.js";
import { createStudioMcpServer, STUDIO_MCP_TOOL_NAMES, assertStudioMcpRegistrySafe } from "../../src/api/mcp-studio.js";
import { loadStudioConfig } from "../../src/infrastructure/config.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

const SAMPLE_BRIEF = JSON.parse(readFileSync("examples/story-brief.example.json", "utf8"));
const SAMPLE_PLAN = JSON.parse(readFileSync("examples/story-plan.example.json", "utf8"));

test("UC-P5-01: REST & MCP studio_* parity, SSE reconnect cursor, Idempotency-Key replay/409, MCP read-only default & zero approve/spend tools", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p5-mcp-rest-"));
  const runtime = createStudioRuntime({ workspaceRoot: dir });
  const config = loadStudioConfig({ STUDIO_MODE: "mock", STUDIO_HOST: "127.0.0.1", STUDIO_PORT: "0" });
  const { server, token } = createStudioHttpServer({ studio: { working: false, jobs: new Map() }, config, runtime });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function req(path, { method = "GET", body, headers = {} } = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "x-flow-token": token,
        "x-studio-ui": "1",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, json: await res.json().catch(() => null), headers: res.headers };
  }

  try {
    // 1. Verify MCP registry safety: all 16 normative studio_* tools, ZERO approve/spend/chat/respond tools
    const mcpReadOnly = createStudioMcpServer({ runtime, allowEdit: false, uiBaseUrl: baseUrl });
    assert.deepEqual(mcpReadOnly.registeredTools, [...STUDIO_MCP_TOOL_NAMES]);
    assertStudioMcpRegistrySafe(mcpReadOnly.registeredTools);
    for (const forbidden of ["studio_approve_render", "studio_spend", "flow_agent_chat", "flow_agent_respond", "flow_generate"]) {
      await assert.rejects(() => mcpReadOnly.callTool(forbidden, {}), /TOOL_NOT_REGISTERED/);
    }

    // 2. Create project via REST with Idempotency-Key -> replay 200, payload mismatch 409
    const p1 = await req("/api/v1/projects", {
      method: "POST",
      headers: { "idempotency-key": "idem-proj-1" },
      body: { title: "Parity Film", aspect: "16:9", target_ms: 31000 }
    });
    assert.equal(p1.status, 201);
    const projectId = p1.json.project.id;

    const p1Replay = await req("/api/v1/projects", {
      method: "POST",
      headers: { "idempotency-key": "idem-proj-1" },
      body: { title: "Parity Film", aspect: "16:9", target_ms: 31000 }
    });
    assert.equal(p1Replay.status, 200);
    assert.equal(p1Replay.json.project.id, projectId);

    const p1Conflict = await req("/api/v1/projects", {
      method: "POST",
      headers: { "idempotency-key": "idem-proj-1" },
      body: { title: "DIFFERENT TITLE", aspect: "16:9", target_ms: 31000 }
    });
    assert.equal(p1Conflict.status, 409);
    assert.equal(p1Conflict.json.error.code, "IDEMPOTENCY_CONFLICT");

    // 3. MCP shares exact same StudioRuntime DB & controller
    const listed = await mcpReadOnly.callTool("studio_list_projects", {});
    assert.equal(listed.projects.length, 1);
    assert.equal(listed.projects[0].id, projectId);

    // Default read-only MCP rejects studio_save_draft
    await assert.rejects(
      () => mcpReadOnly.callTool("studio_save_draft", { project_id: projectId, title: "Shot A", prompt: "Test" }),
      /EDIT_MODE_DISABLED/
    );

    // Opt-in scoped edit MCP creates draft & prepares render (returns UI review link ONLY, 0 sends!)
    const mcpScoped = createStudioMcpServer({ runtime, allowEdit: true, allowedProjectIds: [projectId], uiBaseUrl: baseUrl });
    const draft = await mcpScoped.callTool("studio_save_draft", { project_id: projectId, title: "MCP Draft Shot", prompt: "Wide morning porch" });
    assert.ok(draft.shot.id);

    const prepRender = await mcpScoped.callTool("studio_prepare_render", {
      project_id: projectId,
      shot_revision_id: draft.shot.active_revision_id,
      operation: "t2v",
      prompt: "Wide morning porch"
    });
    assert.equal(prepRender.approval_required, true);
    assert.match(prepRender.ui_review_url, /review_plan=/);
    assert.equal(runtime.mockAdapter.invocationCount, 0);

    // MCP story proposal handoff validates & imports without mutating board!
    const briefRes = await req(`/api/v1/projects/${projectId}/story-briefs`, { method: "POST", body: SAMPLE_BRIEF });
    const handoff = await mcpScoped.callTool("studio_submit_story_proposal", {
      project_id: projectId,
      brief_id: briefRes.json.brief.id,
      plan: SAMPLE_PLAN
    });
    assert.equal(handoff.origin, "mcp_handoff");
    assert.equal(handoff.status, "valid");
    assert.equal(handoff.applied_to_board, false);

    // MCP prepare_creative_run returns UI consent URL only (never confirms/spends)
    const prepCreative = await mcpScoped.callTool("studio_prepare_creative_run", {
      project_id: projectId,
      brief_id: briefRes.json.brief.id,
      provider: "mock"
    });
    assert.match(prepCreative.ui_consent_url, /review_creative_run=/);

    // 4. SSE /api/v1/events reconnect with Last-Event-ID cursor catches missed events cleanly with 0 secrets
    const ac = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/v1/events?cursor=0`, {
      headers: { "x-flow-token": token, "last-event-id": "0" },
      signal: ac.signal
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    const sseText = new TextDecoder().decode(firstChunk.value);
    assert.match(sseText, /id:\s*1/);
    assert.match(sseText, /event:\s*project\.created/);
    assert.equal(sseText.includes(token), false);
    ac.abort();

    assert.equal(egress.blockedAttempts.length, 0);
  } finally {
    server.closeAllConnections?.();
    await new Promise((ok) => server.close(ok));
    runtime.close();
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UC-P5-01: the installed stdio entry point exposes Studio tools through the local owner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-stdio-"));
  const client = new Client({ name: "studio-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["src/mcp.js"],
    env: {
      STUDIO_MODE: "mock",
      STUDIO_HOST: "127.0.0.1",
      STUDIO_PORT: "0",
      STUDIO_HOME: join(dir, "workspace"),
      FLOW_STUDIO_HOME: join(dir, "legacy"),
      FLOW_STUDIO_OUTPUT: join(dir, "media")
    }
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name), [...STUDIO_MCP_TOOL_NAMES]);
    const status = await client.callTool({ name: "studio_status", arguments: {} });
    assert.equal(status.isError, undefined);
    assert.equal(JSON.parse(status.content[0].text).allow_edit, false);
    const project = await client.callTool({ name: "studio_list_projects", arguments: {} });
    assert.deepEqual(JSON.parse(project.content[0].text).projects, []);
    assert.equal((await client.listResources()).resources[0].uri, "studio://capabilities");
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

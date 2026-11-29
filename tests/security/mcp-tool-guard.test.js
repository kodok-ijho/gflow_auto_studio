import test from "node:test";
import assert from "node:assert/strict";
import { loadStudioConfig } from "../../src/infrastructure/config.js";
import { FORBIDDEN_EXTERNAL_FLOW_AGENT_TOOLS, assertNoForbiddenMcpTools } from "../../src/creative/flow-agent/policy.js";
import { UPSTREAM_MCP_TOOLS, getAllowedMcpTools, invokeGuardedMcpOperation } from "../../src/mcp.js";

test("UC-P0-04 / UC-P0-07: MCP server never registers direct-spend, remote-mutation, or Flow Agent raw tools", () => {
  const config = loadStudioConfig({});
  const allowed = getAllowedMcpTools(config);
  const allowedNames = Object.keys(allowed);

  // Must not register any forbidden Flow Agent tool (including upstream flow_agent_images and RohaanA tools)
  assertNoForbiddenMcpTools(allowedNames);
  for (const forbidden of FORBIDDEN_EXTERNAL_FLOW_AGENT_TOOLS) {
    assert.equal(allowedNames.includes(forbidden), false, `Forbidden tool registered in MCP: ${forbidden}`);
  }

  // Must NOT register any direct-spend or remote-mutation upstream MCP tools
  const blockedMcpTools = [
    "flow_generate",
    "flow_retry",
    "flow_restyle",
    "flow_edit",
    "flow_continue",
    "flow_agent_images",
    "flow_character",
    "flow_character_edit",
    "flow_resume",
    "flow_motion_transfer",
    "flow_new_project",
    "flow_trash",
    "flow_account",
    "flow_download",
    "flow_assets",
    "flow_characters"
  ];
  for (const tool of blockedMcpTools) {
    assert.ok(Object.hasOwn(UPSTREAM_MCP_TOOLS, tool), `Expected ${tool} in UPSTREAM_MCP_TOOLS inventory`);
    assert.equal(allowedNames.includes(tool), false, `Direct-spend/remote MCP tool must not be registered: ${tool}`);
  }

  // Read-only / local no-spend tools remain available
  for (const safeTool of ["flow_status", "flow_techniques", "flow_voices", "flow_storyboard", "flow_cut"]) {
    assert.equal(allowedNames.includes(safeTool), true, `Expected safe read-only/local MCP tool ${safeTool} to remain available`);
  }
});

test("UC-P0-04: invokeGuardedMcpOperation fails closed on paid/mutation operations and returns mock status without browser", async () => {
  const config = loadStudioConfig({});
  const calls = [];
  const fakeInvoker = async (op) => {
    calls.push(op);
    return { ok: true };
  };

  for (const blockedOp of ["generate", "retry", "restyle", "agent_images", "motion_transfer", "resume"]) {
    await assert.rejects(
      () => invokeGuardedMcpOperation(blockedOp, {}, { config, callOperation: fakeInvoker }),
      /PAID_ROUTE_DISABLED_IN_MOCK/
    );
  }
  assert.equal(calls.length, 0);

  const mockStatus = await invokeGuardedMcpOperation("status", {}, { config, callOperation: fakeInvoker });
  assert.equal(mockStatus.mode, "mock");
  assert.equal(mockStatus.signedIn, false);
  assert.equal(calls.length, 0);
});

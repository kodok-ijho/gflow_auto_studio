#!/usr/bin/env node
// MCP entry point, over stdio. Enforces fail-closed mock/controller guard:
// direct-spend, remote-mutation, and raw Flow Agent tools are NOT registered to MCP agents.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { OUT } from "./config.js";
import { Studio, shapes } from "./core.js";
import { loadStudioConfig } from "./infrastructure/config.js";
import { UPSTREAM_ROUTE_INVENTORY, evaluateUpstreamRouteAccess } from "./infrastructure/route-guard.js";
import { assertNoForbiddenMcpTools } from "./creative/flow-agent/policy.js";
import { createStudioMcpServer, STUDIO_MCP_TOOL_NAMES } from "./api/mcp-studio.js";
import { ownerGone, remoteStudio, startServer } from "./server.js";

export { createStudioMcpServer, STUDIO_MCP_TOOL_NAMES };

// Complete upstream MCP tool inventory: name -> [operation, description].
export const UPSTREAM_MCP_TOOLS = Object.freeze({
  flow_status: ["status", "Check the local Studio status (mock mode safe, no spend)."],
  flow_generate: ["generate", "Direct-spend upstream tool — disabled fail-closed until guarded controller."],
  flow_wait: ["wait", "Wait for local queued work status."],
  flow_cancel: ["cancel", "Cancel a job that has not started."],
  flow_retry: ["retry", "Direct-spend upstream retry — disabled fail-closed (ADR-07 forbids paid auto-retry)."],
  flow_assets: ["assets", "Remote Flow project asset listing — disabled in mock."],
  flow_download: ["download", "Remote Flow download — disabled in mock."],
  flow_trash: ["trash", "Remote Flow trash mutation — disabled in mock."],
  flow_character: ["character", "Direct Flow character portrait generation — disabled fail-closed."],
  flow_character_edit: ["character_edit", "Direct Flow character redraw — disabled fail-closed."],
  flow_characters: ["characters", "Remote Flow character list — disabled in mock."],
  flow_restyle: ["restyle", "Direct-spend V2V restyle without quote — disabled fail-closed."],
  flow_agent_images: ["agent_images", "Flow Agent batch image generation — forbidden from planner/agent MCP."],
  flow_continue: ["continue_shot", "Direct-spend continuation — disabled fail-closed."],
  flow_edit: ["edit", "Direct-spend V2V edit — disabled fail-closed."],
  flow_new_project: ["new_project", "Remote Flow project mutation — disabled in mock."],
  flow_assemble: ["assemble", "Assemble local clips, voiceover, music, and loudness normalization with FFmpeg. Free."],
  flow_transcribe: ["transcribe", "Transcribe a local video or audio file with Whisper on CPU. Free."],
  flow_captions: ["captions", "Transcribe and burn captions locally. Free."],
  flow_presenter: ["presenter", "Local presenter overlay with FFmpeg. Free."],
  flow_techniques: ["techniques", "List local camera/style technique presets. Read-only."],
  flow_voices: ["voices", "List local narrator voice metadata. Read-only."],
  flow_narrate: ["narrate", "Record local narration WAV. Free (local mode)."],
  flow_cut: ["cut", "Join local clips into one MP4 with FFmpeg. No credits."],
  flow_storyboard: ["storyboard", "Read or save a film's local storyboard JSON. Free."],
  flow_resume: ["resume", "Direct-spend storyboard resume — disabled fail-closed."],
  flow_account: ["account", "Remote Flow account inspection/switch — disabled in mock."],
  flow_motion_plan: ["motion_plan", "Prepare local motion plan from reference video. Free."],
  flow_motion_info: ["motion_info", "Read local motion plan metadata. Read-only."],
  flow_motion_transfer: ["motion_transfer", "Paid external kie.ai Kling service (P2) — disabled fail-closed."],
  flow_motion_join: ["motion_join", "Retime and join local clips with FFmpeg. Free."],
});

export function getAllowedMcpTools(config = loadStudioConfig()) {
  const allowed = {};
  for (const [toolName, tuple] of Object.entries(UPSTREAM_MCP_TOOLS)) {
    const [operation] = tuple;
    const entry = UPSTREAM_ROUTE_INVENTORY[operation];
    if (!entry || !entry.allowedInMock) continue;
    // Even if live flags change later, direct-spend upstream tools stay unregistered here
    // until replaced by guarded studio_* tools in P5 (T14).
    if (entry.requiresApproval) continue;
    allowed[toolName] = tuple;
  }
  assertNoForbiddenMcpTools(Object.keys(allowed));
  return allowed;
}

export async function invokeGuardedMcpOperation(operation, args = {}, { config = loadStudioConfig(), callOperation }) {
  const decision = evaluateUpstreamRouteAccess({
    method: "POST",
    pathname: `/api/${operation}`,
    headers: { host: `${config.host}:${config.port}` },
    config,
  });
  if (!decision.allowed) {
    throw new Error(`${decision.code}: ${decision.message}`);
  }
  if (operation === "status" && config.mode === "mock") {
    return {
      mode: "mock",
      provider: "mock",
      signedIn: false,
      signed_in: false,
      inProject: false,
      plan: "MOCK",
      account: "local-mock",
      credits_remaining: null,
      hint: "Mode MOCK aktif (0 login, 0 kredit — edit storyboard lokal siap)",
      output_dir: OUT,
      narration: { google_key_saved: false },
      motion_transfer: { kie_key_saved: false },
    };
  }
  return callOperation(operation, args);
}

export function createGuardedMcpServer({ config = loadStudioConfig(), callOperation }) {
  const server = new McpServer({ name: "flow-studio", version: "0.1.0" });
  const tools = getAllowedMcpTools(config);

  for (const [name, [operation, description]] of Object.entries(tools)) {
    server.registerTool(name, { description, inputSchema: shapes[operation] }, async (args) => {
      try {
        const result = await invokeGuardedMcpOperation(operation, args ?? {}, { config, callOperation });
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    });
  }

  return { server, registeredTools: Object.keys(tools) };
}

async function startMcpCli() {
  const config = loadStudioConfig();
  const local = new Studio();
  const remote = remoteStudio();
  let studio = local;
  const claim = async () => {
    studio = (await startServer(local, { config, onHandover: () => (studio = remote) })) === "client" ? remote : local;
  };
  await claim();

  async function call(operation, args) {
    try {
      return await studio[operation](args);
    } catch (err) {
      if (studio !== remote || !(await ownerGone())) throw err;
      await claim();
      return studio[operation](args);
    }
  }

  const { server } = createGuardedMcpServer({ config, callOperation: call });
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await startMcpCli();
}

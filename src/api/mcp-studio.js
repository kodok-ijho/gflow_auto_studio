import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { DomainError } from "../domain/errors.js";
import { getProject, listProjects } from "../domain/projects.js";
import { createScene, createShot, getBoard, patchShot } from "../domain/boards.js";
import { selectTake } from "../domain/takes.js";
import { prepareRenderPlan } from "../domain/production-controller.js";
import { exportTimeline } from "../media/exporter.js";
import { listStoryBriefs } from "../creative/briefs.js";
import { listStoryProposals } from "../creative/proposals.js";
import { assertNoForbiddenMcpTools } from "../creative/flow-agent/policy.js";
import { getAccountBlockStatus } from "../creative/flow-agent/store.js";
import { redactSensitive } from "../infrastructure/redact.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const STORY_PLAN_SCHEMA = JSON.parse(readFileSync(resolve(REPO_ROOT, "contracts/story-plan.schema.json"), "utf8"));

export const STUDIO_MCP_TOOL_NAMES = Object.freeze([
  "studio_status",
  "studio_list_projects",
  "studio_get_board",
  "studio_save_draft",
  "studio_capabilities",
  "studio_prepare_render",
  "studio_get_job",
  "studio_reconcile_job",
  "studio_list_assets",
  "studio_select_take",
  "studio_export",
  "studio_get_story_brief",
  "studio_get_story_plan_schema",
  "studio_submit_story_proposal",
  "studio_list_story_proposals",
  "studio_prepare_creative_run"
]);

export function assertStudioMcpRegistrySafe(toolNames) {
  assertNoForbiddenMcpTools(toolNames);
  for (const name of toolNames) {
    if (/(?:approve|spend|confirm|charge|pay|chat|respond|generate|retry)/i.test(name)) {
      throw new DomainError(
        "FORBIDDEN_MCP_TOOL",
        `MCP tool '${name}' violates spend/approval/Flow-Agent guard policy.`,
        403
      );
    }
  }
}

export function createStudioMcpServer({
  runtime = null,
  invokeTool = null,
  allowEdit = false,
  allowedProjectIds = [],
  uiBaseUrl = null
}) {
  const { db, workspaceRoot, engineRouter, creativeController, config } = runtime ?? {};
  const baseUrl = uiBaseUrl || (config && `http://${config.host}:${config.port}`);
  const allowedSet = new Set(allowedProjectIds);

  function requireEditScope(projectId) {
    if (!allowEdit) {
      throw new DomainError(
        "EDIT_MODE_DISABLED",
        "MCP server is running in default read-only mode; operator opt-in edit permission is required.",
        403
      );
    }
    if (allowedSet.size > 0 && !allowedSet.has(projectId)) {
      throw new DomainError(
        "PROJECT_OUT_OF_SCOPE",
        `MCP edit permission does not include project '${projectId}'.`,
        403
      );
    }
  }

  const handlers = {
    async studio_status() {
      const jobs = db.prepare("SELECT state, count(*) AS c FROM jobs GROUP BY state").all();
      const blockStatus = getAccountBlockStatus(db, "acc-mock-local");
      return {
        mode: config.mode,
        allow_edit: allowEdit,
        queue_counts: Object.fromEntries(jobs.map((r) => [r.state, Number(r.c)])),
        account_blocked: blockStatus.blocked,
        flow_agent_enabled: config.enableFlowAgent
      };
    },

    async studio_list_projects({ include_archived = false } = {}) {
      return { projects: listProjects(db, { includeArchived: Boolean(include_archived) }) };
    },

    async studio_get_board({ project_id }) {
      return getBoard(db, project_id);
    },

    async studio_save_draft({ project_id, scene_id, shot_id, expected_version, title, prompt, operation }) {
      requireEditScope(project_id);
      if (shot_id) {
        const shot = patchShot(db, {
          projectId: project_id,
          shotId: shot_id,
          expectedVersion: expected_version,
          title,
          prompt,
          operation
        });
        return { shot };
      }
      let targetSceneId = scene_id;
      if (!targetSceneId) {
        const sc = createScene(db, { projectId: project_id, title: title || "Draft Scene" });
        targetSceneId = sc.id;
      }
      const shot = createShot(db, {
        projectId: project_id,
        sceneId: targetSceneId,
        title: title || "Draft Shot",
        operation: operation || "t2v",
        prompt: prompt || ""
      });
      return { scene_id: targetSceneId, shot };
    },

    async studio_capabilities({ binding_id, engine = "mock" } = {}) {
      let binding = binding_id ? db.prepare("SELECT * FROM provider_projects WHERE id = ?").get(binding_id) : null;
      if (!binding) binding = { id: "unbound", engine, accountId: "acc-mock-local" };
      return engineRouter.capabilities({ ...binding, engine: binding.engine || engine });
    },

    async studio_prepare_render({
      project_id,
      shot_revision_id = null,
      binding_id,
      operation,
      prompt,
      aspect = "16:9",
      target_duration_ms = 8000,
      count = 1
    }) {
      getProject(db, project_id);
      const resolvedBindingId = binding_id || runtime.ensureMockBinding(project_id).id;
      const plan = await prepareRenderPlan(db, {
        router: engineRouter,
        projectId: project_id,
        shotRevisionId: shot_revision_id,
        bindingId: resolvedBindingId,
        operation,
        prompt,
        aspect,
        targetDurationMs: target_duration_ms,
        count
      });
      return {
        plan_id: plan.id,
        request_hash: plan.request_hash,
        state: plan.state,
        max_credits: plan.quote_amount,
        expires_at: plan.expires_at,
        approval_required: true,
        ui_review_url: `${baseUrl}/?review_plan=${encodeURIComponent(plan.id)}`,
        note: "MCP cannot approve or spend credits; operator must review and approve in the local Studio UI."
      };
    },

    async studio_get_job({ job_id }) {
      const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(job_id);
      if (!job) throw new DomainError("NOT_FOUND", `Job '${job_id}' not found.`, 404);
      return {
        job,
        next_action: job.state === "UNKNOWN" ? "operator_reconcile_required" : "none"
      };
    },

    async studio_reconcile_job({ job_id }) {
      const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(job_id);
      if (!job) throw new DomainError("NOT_FOUND", `Job '${job_id}' not found.`, 404);
      const attempts = db.prepare("SELECT id, ordinal, charge_status, charge_amount, external_handle FROM attempts WHERE job_id = ?").all(job_id);
      return {
        job_id: job.id,
        state: job.state,
        read_only: true,
        attempts: redactSensitive(attempts),
        note: job.state === "UNKNOWN"
          ? "Status pengiriman belum pasti; rekonsiliasi final memerlukan tinjauan bukti oleh operator."
          : "No unresolved ambiguity."
      };
    },

    async studio_list_assets({ project_id, kind } = {}) {
      getProject(db, project_id);
      const assets = kind
        ? db.prepare("SELECT id, project_id, kind, origin, sha256, mime, bytes, duration_ms, width, height, created_at FROM assets WHERE project_id = ? AND kind = ? AND archived_at IS NULL").all(project_id, kind)
        : db.prepare("SELECT id, project_id, kind, origin, sha256, mime, bytes, duration_ms, width, height, created_at FROM assets WHERE project_id = ? AND archived_at IS NULL").all(project_id);
      return { assets };
    },

    async studio_select_take({ shot_id, take_id, expected_version }) {
      const row = db.prepare("SELECT sc.project_id FROM shots s JOIN scenes sc ON sc.id = s.scene_id WHERE s.id = ?").get(shot_id);
      if (!row) throw new DomainError("NOT_FOUND", `Shot '${shot_id}' not found.`, 404);
      requireEditScope(row.project_id);
      const shot = selectTake(db, { shotId: shot_id, takeId: take_id, expectedShotVersion: expected_version });
      return { shot };
    },

    async studio_export({ timeline_id, preset = "preview_16_9", fit = "contain", fps = 30 }) {
      const tl = db.prepare("SELECT project_id FROM timelines WHERE id = ?").get(timeline_id);
      if (!tl) throw new DomainError("NOT_FOUND", `Timeline '${timeline_id}' not found.`, 404);
      requireEditScope(tl.project_id);
      const out = exportTimeline(db, { workspaceRoot, timelineId: timeline_id, preset, fit, fps });
      return { export_id: out.export.id, status: out.export.status, asset_id: out.asset.id, manifest_path: out.manifestPath };
    },

    async studio_get_story_brief({ project_id }) {
      return { briefs: listStoryBriefs(db, project_id) };
    },

    async studio_get_story_plan_schema() {
      return { schema_version: 1, schema: STORY_PLAN_SCHEMA };
    },

    async studio_submit_story_proposal({ project_id, brief_id, plan, parent_id = null }) {
      requireEditScope(project_id);
      const proposal = creativeController.importProposal({
        projectId: project_id,
        briefId: brief_id,
        parentId: parent_id,
        origin: "mcp_handoff",
        rawJsonText: typeof plan === "string" ? plan : JSON.stringify(plan)
      });
      return {
        proposal_id: proposal.id,
        revision: proposal.revision,
        status: proposal.status,
        origin: proposal.origin,
        applied_to_board: false,
        note: "Proposal imported for operator review in UI; board is untouched until operator applies."
      };
    },

    async studio_list_story_proposals({ project_id }) {
      return { proposals: listStoryProposals(db, project_id) };
    },

    async studio_prepare_creative_run({
      project_id,
      brief_id,
      provider = "mock",
      model,
      prior_proposal_id = null,
      section = null,
      target_shot_id = null,
      locked_fields = [],
      instructions = "",
      max_input_tokens = 16000,
      max_output_tokens = 8000,
      flow_agent_context = null
    }) {
      if (max_input_tokens > config.creativeMaxInputTokens || max_output_tokens > config.creativeMaxOutputTokens) {
        throw new DomainError("INVALID_INPUT", "Requested token bounds exceed operator configuration.", 422);
      }
      const prepared = creativeController.prepareRun({
        projectId: project_id,
        briefId: brief_id,
        priorProposalId: prior_proposal_id,
        section,
        targetShotId: target_shot_id,
        lockedFields: locked_fields,
        instructions,
        provider,
        model,
        maxInputTokens: max_input_tokens,
        maxOutputTokens: max_output_tokens,
        flowAgentContext: flow_agent_context
      });
      return {
        run_id: prepared.run.id,
        provider: prepared.run.provider,
        model: prepared.run.model,
        request_hash: prepared.run.request_hash,
        requires_consent: prepared.requiresConsent,
        ui_consent_url: `${baseUrl}/?review_creative_run=${encodeURIComponent(prepared.run.id)}`,
        note: "MCP cannot run or confirm creative requests; operator must review and consent in the local Studio UI."
      };
    }
  };

  assertStudioMcpRegistrySafe(Object.keys(handlers));

  const schemas = {
    studio_status: {},
    studio_list_projects: { include_archived: z.boolean().optional() },
    studio_get_board: { project_id: z.string().min(1) },
    studio_save_draft: {
      project_id: z.string().min(1),
      scene_id: z.string().optional(),
      shot_id: z.string().optional(),
      expected_version: z.number().int().optional(),
      title: z.string().optional(),
      prompt: z.string().optional(),
      operation: z.string().optional()
    },
    studio_capabilities: { binding_id: z.string().optional(), engine: z.string().optional() },
    studio_prepare_render: {
      project_id: z.string().min(1),
      shot_revision_id: z.string().optional(),
      binding_id: z.string().optional(),
      operation: z.string().min(1),
      prompt: z.string().min(1),
      aspect: z.enum(["16:9", "9:16"]).optional(),
      target_duration_ms: z.number().int().optional(),
      count: z.number().int().min(1).max(2).optional()
    },
    studio_get_job: { job_id: z.string().min(1) },
    studio_reconcile_job: { job_id: z.string().min(1) },
    studio_list_assets: { project_id: z.string().min(1), kind: z.string().optional() },
    studio_select_take: { shot_id: z.string().min(1), take_id: z.string().min(1), expected_version: z.number().int().optional() },
    studio_export: {
      timeline_id: z.string().min(1),
      preset: z.string().optional(),
      fit: z.enum(["contain", "crop"]).optional(),
      fps: z.number().int().optional()
    },
    studio_get_story_brief: { project_id: z.string().min(1) },
    studio_get_story_plan_schema: {},
    studio_submit_story_proposal: {
      project_id: z.string().min(1),
      brief_id: z.string().min(1),
      plan: z.any(),
      parent_id: z.string().optional()
    },
    studio_list_story_proposals: { project_id: z.string().min(1) },
    studio_prepare_creative_run: {
      project_id: z.string().min(1),
      brief_id: z.string().min(1),
      provider: z.string().optional(),
      model: z.string().optional(),
      prior_proposal_id: z.string().optional(),
      section: z.string().optional(),
      target_shot_id: z.string().optional(),
      locked_fields: z.array(z.string()).optional(),
      instructions: z.string().optional(),
      max_input_tokens: z.number().int().optional(),
      max_output_tokens: z.number().int().optional(),
      flow_agent_context: z.any().optional()
    }
  };

  async function callTool(name, args = {}) {
    if (!Object.hasOwn(schemas, name)) {
      throw new DomainError("TOOL_NOT_REGISTERED", "MCP tool is unavailable.", 403);
    }
    const validated = z.object(schemas[name]).safeParse(args);
    if (!validated.success) {
      throw new DomainError("INVALID_INPUT", "Invalid arguments for the selected MCP tool.", 400);
    }
    return invokeTool ? invokeTool(name, validated.data) : handlers[name](validated.data);
  }

  const server = new McpServer({ name: "ai-video-studio", version: "1.0.0-mock-rc" });

  for (const name of STUDIO_MCP_TOOL_NAMES) {
    server.registerTool(
      name,
      { description: `AI Video Studio guarded tool: ${name}`, inputSchema: schemas[name] },
      async (args) => {
        try {
          const out = await callTool(name, args ?? {});
          return { content: [{ type: "text", text: JSON.stringify(redactSensitive(out), null, 2) }] };
        } catch (err) {
          return {
            isError: true,
            content: [{ type: "text", text: JSON.stringify({ error: { code: err?.code || "MCP_ERROR", message: String(redactSensitive(err?.message || err)) } }) }]
          };
        }
      }
    );
  }

  server.registerResource(
    "studio_capabilities",
    "studio://capabilities",
    { description: "Read-only Studio engine capability metadata", mimeType: "application/json" },
    async () => {
      const caps = await callTool("studio_capabilities");
      return { contents: [{ uri: "studio://capabilities", mimeType: "application/json", text: JSON.stringify(caps) }] };
    }
  );

  server.registerResource(
    "studio_project_board",
    new ResourceTemplate("studio://project/{id}/board", { list: undefined }),
    { description: "Ordered project storyboard metadata", mimeType: "application/json" },
    async (uri, { id }) => {
      const board = await callTool("studio_get_board", { project_id: String(id) });
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(board) }] };
    }
  );

  return {
    server,
    registeredTools: [...STUDIO_MCP_TOOL_NAMES],
    callTool
  };
}

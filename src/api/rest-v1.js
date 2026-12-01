import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { DomainError, nowIso } from "../domain/errors.js";
import { createWorkspaceBackup } from "../infrastructure/backup.js";
import { archiveProject, createProject, getProject, listProjects, restoreProject, updateProject } from "../domain/projects.js";
import { createScene, createShot, duplicateShot, getBoard, patchShot, reorderShots } from "../domain/boards.js";
import { attachCharacterRef, createCharacter, ingestAssetBuffer, resolveWorkspacePath } from "../domain/assets.js";
import { importTake, listTakesForShot, reviewTake, selectTake } from "../domain/takes.js";
import { prepareFrameChainDraft, validateNativeExtendSource } from "../domain/continuity.js";
import { assembleContinuityClips, createTimelineVersion, getTimeline } from "../domain/timeline.js";
import { exportTimeline } from "../media/exporter.js";
import {
  approveAndEnqueue,
  cancelJob,
  executeQueuedJob,
  getAccountBudgetProjection,
  prepareRenderPlan,
  reconcileJob,
  recoverDownload
} from "../domain/production-controller.js";
import { createStoryBrief, listStoryBriefs } from "../creative/briefs.js";
import { applyStoryProposal, createStoryProposal, listStoryProposals } from "../creative/proposals.js";
import { composeFlowAgentPlanningPrompt } from "../creative/flow-agent/policy.js";
import { getAccountBlockStatus, reconcileFlowAgentRun } from "../creative/flow-agent/store.js";
import { sha256Canonical } from "../creative/canonical-json.js";
import { redactSensitive } from "../infrastructure/redact.js";

function parseJsonBody(rawBuffer) {
  if (!rawBuffer || rawBuffer.length === 0) return {};
  try {
    return JSON.parse(rawBuffer.toString("utf8"));
  } catch {
    throw new DomainError("INVALID_JSON", "Request body must be valid JSON.", 400);
  }
}

function getIdempotencyReplay(db, scope, key, payload) {
  if (!key) return null;
  const payloadHash = sha256Canonical(payload);
  const existing = db.prepare("SELECT * FROM idempotency_keys WHERE scope = ? AND key = ?").get(scope, key);
  if (!existing) return { scope, key, payloadHash, replayed: false };
  if (existing.payload_hash !== payloadHash) {
    throw new DomainError("IDEMPOTENCY_CONFLICT", "Idempotency-Key reused with different payload.", 409);
  }
  return {
    scope,
    key,
    payloadHash,
    replayed: true,
    response: JSON.parse(existing.response_json)
  };
}

function saveIdempotency(db, rec, responseObj) {
  if (!rec || rec.replayed) return;
  const expiresAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  db.prepare(
    "INSERT OR REPLACE INTO idempotency_keys(scope, key, payload_hash, response_json, expires_at) VALUES(?, ?, ?, ?, ?)"
  ).run(rec.scope, rec.key, rec.payloadHash, JSON.stringify(responseObj), expiresAt);
}

function parseIfMatch(headers, bodyVal) {
  if (bodyVal !== undefined && bodyVal !== null) return Number(bodyVal);
  const raw = headers["if-match"];
  if (!raw) return undefined;
  const cleaned = String(raw).replace(/^W\//, "").replace(/"/g, "").trim();
  const n = Number(cleaned);
  return Number.isInteger(n) ? n : undefined;
}

export function createRestV1Handler({ runtime, send, sendError, readBody }) {
  const { db, workspaceRoot, engineRouter, creativeController, eventBus } = runtime;

  return async function handleRestV1(req, res, url, requestId) {
    const pathname = url.pathname;
    if (!pathname.startsWith("/api/v1/")) return false;

    const method = req.method ?? "GET";
    const idempotencyKey = req.headers["idempotency-key"] ? String(req.headers["idempotency-key"]) : null;
    const isInteractiveUi = req.headers["x-studio-ui"] === "1";

    try {
      // GET /api/v1/events (SSE)
      if (method === "GET" && pathname === "/api/v1/events") {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-store",
          connection: "keep-alive",
          "x-request-id": requestId
        });
        const lastId = req.headers["last-event-id"] || url.searchParams.get("cursor") || 0;
        const missed = eventBus.since(lastId);
        for (const ev of missed) {
          res.write(`id: ${ev.id}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        const unsub = eventBus.subscribe((ev) => {
          res.write(`id: ${ev.id}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        });
        req.on("close", () => unsub());
        return true;
      }

      // POST /api/v1/ui-nonces — UI-only one-time nonce challenge (agents/MCP cannot mint!)
      if (method === "POST" && pathname === "/api/v1/ui-nonces") {
        if (!isInteractiveUi) {
          return sendError(res, 403, "UI_SESSION_REQUIRED", "Approval/consent nonces can only be issued to the local interactive UI.", requestId), true;
        }
        const payload = parseJsonBody(await readBody(req, 64 * 1024));
        const purpose = payload.purpose === "creative_consent" ? "creative_consent" : "render_approve";
        const issued = runtime.mintUiNonce({ purpose, entityId: payload.entity_id || null });
        return send(res, 201, issued, requestId), true;
      }

      // GET /api/v1/providers
      if (method === "GET" && pathname === "/api/v1/providers") {
        const discovered = await engineRouter.discoverAll();
        return send(res, 200, { mode: runtime.config.mode, providers: discovered }, requestId), true;
      }

      // GET /api/v1/providers/:id/capabilities
      let m = pathname.match(/^\/api\/v1\/providers\/([^/]+)\/capabilities$/);
      if (method === "GET" && m) {
        const engineId = decodeURIComponent(m[1]);
        const bindingId = url.searchParams.get("binding_id");
        let binding = bindingId ? db.prepare("SELECT * FROM provider_projects WHERE id = ?").get(bindingId) : null;
        if (!binding) {
          binding = { id: "unbound", engine: engineId, accountId: "acc-mock-local" };
        }
        const caps = await engineRouter.capabilities({ ...binding, engine: engineId });
        return send(res, 200, caps, requestId), true;
      }

      // GET /api/v1/accounts
      if (method === "GET" && pathname === "/api/v1/accounts") {
        const accounts = db.prepare("SELECT id, alias, state, balance_credits, balance_at, created_at FROM accounts ORDER BY created_at ASC").all();
        const enriched = accounts.map((a) => ({ ...a, block_status: getAccountBlockStatus(db, a.id) }));
        return send(res, 200, { accounts: enriched }, requestId), true;
      }

      // GET/POST /api/v1/projects
      if (pathname === "/api/v1/projects") {
        if (method === "GET") {
          const includeArchived = url.searchParams.get("include_archived") === "true";
          const projects = listProjects(db, { includeArchived });
          return send(res, 200, { projects }, requestId), true;
        }
        if (method === "POST") {
          const payload = parseJsonBody(await readBody(req, 256 * 1024));
          const idem = getIdempotencyReplay(db, "POST:/api/v1/projects", idempotencyKey, payload);
          if (idem?.replayed) return send(res, 200, idem.response, requestId), true;

          const project = createProject(db, {
            title: payload.title,
            aspect: payload.aspect ?? "16:9",
            targetMs: payload.target_ms ?? payload.targetMs ?? 31000,
            budgetCredits: payload.budget_credits ?? payload.budgetCredits ?? 100,
            script: payload.script ?? ""
          });
          const binding = runtime.ensureMockBinding(project.id);
          const response = { project, default_binding: binding };
          saveIdempotency(db, idem, response);
          eventBus.publish({ type: "project.created", entityId: project.id, entityVersion: project.version, summary: { title: project.title } });
          return send(res, 201, response, requestId), true;
        }
      }

      // GET/PATCH /api/v1/projects/:id
      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)$/);
      if (m) {
        const projectId = decodeURIComponent(m[1]);
        if (method === "GET") {
          const project = getProject(db, projectId);
          const bindings = db.prepare("SELECT * FROM provider_projects WHERE project_id = ?").all(projectId);
          return send(res, 200, { project, bindings }, requestId), true;
        }
        if (method === "PATCH") {
          const payload = parseJsonBody(await readBody(req, 256 * 1024));
          const expectedVersion = parseIfMatch(req.headers, payload.expected_version ?? payload.expectedVersion);
          const project = updateProject(db, projectId, {
            title: payload.title,
            aspect: payload.aspect,
            targetMs: payload.target_ms ?? payload.targetMs,
            budgetCredits: Object.hasOwn(payload, "budget_credits") ? payload.budget_credits : payload.budgetCredits,
            script: payload.script,
            expectedVersion
          });
          eventBus.publish({ type: "project.updated", entityId: project.id, entityVersion: project.version, summary: { title: project.title } });
          return send(res, 200, { project }, requestId), true;
        }
      }

      // POST /api/v1/projects/:id/archive & restore
      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/(archive|restore)$/);
      if (method === "POST" && m) {
        const projectId = decodeURIComponent(m[1]);
        const project = m[2] === "archive" ? archiveProject(db, projectId) : restoreProject(db, projectId);
        return send(res, 200, { project }, requestId), true;
      }

      // GET /api/v1/projects/:id/board
      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/board$/);
      if (method === "GET" && m) {
        const projectId = decodeURIComponent(m[1]);
        const board = getBoard(db, projectId);
        const bindings = db.prepare("SELECT * FROM provider_projects WHERE project_id = ?").all(projectId);
        // Attach takes summary per shot
        for (const sc of board.scenes) {
          for (const sh of sc.shots) {
            sh.takes = listTakesForShot(db, sh.id);
          }
        }
        return send(res, 200, { ...board, bindings }, requestId), true;
      }

      // POST /api/v1/projects/:id/scenes
      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/scenes$/);
      if (method === "POST" && m) {
        const projectId = decodeURIComponent(m[1]);
        const payload = parseJsonBody(await readBody(req, 256 * 1024));
        const scene = createScene(db, { projectId, title: payload.title, script: payload.script ?? "", ordinal: payload.ordinal });
        return send(res, 201, { scene }, requestId), true;
      }

      // POST /api/v1/scenes/:id/shots
      m = pathname.match(/^\/api\/v1\/scenes\/([^/]+)\/shots$/);
      if (method === "POST" && m) {
        const sceneId = decodeURIComponent(m[1]);
        const scene = db.prepare("SELECT * FROM scenes WHERE id = ?").get(sceneId);
        if (!scene) throw new DomainError("NOT_FOUND", `Scene '${sceneId}' not found.`, 404);
        const payload = parseJsonBody(await readBody(req, 256 * 1024));
        const shot = createShot(db, {
          projectId: scene.project_id,
          sceneId,
          title: payload.title,
          operation: payload.operation ?? "t2v",
          prompt: payload.prompt ?? "",
          params: payload.params ?? {},
          ordinal: payload.ordinal,
          refs: payload.refs ?? []
        });
        return send(res, 201, { shot }, requestId), true;
      }

      // POST /api/v1/scenes/:id/reorder
      m = pathname.match(/^\/api\/v1\/scenes\/([^/]+)\/reorder$/);
      if (method === "POST" && m) {
        const sceneId = decodeURIComponent(m[1]);
        const scene = db.prepare("SELECT * FROM scenes WHERE id = ?").get(sceneId);
        if (!scene) throw new DomainError("NOT_FOUND", `Scene '${sceneId}' not found.`, 404);
        const payload = parseJsonBody(await readBody(req, 256 * 1024));
        const shots = reorderShots(db, { projectId: scene.project_id, sceneId, shotIds: payload.shot_ids ?? payload.shotIds });
        return send(res, 200, { shots }, requestId), true;
      }

      // PATCH /api/v1/shots/:id
      m = pathname.match(/^\/api\/v1\/shots\/([^/]+)$/);
      if (method === "PATCH" && m) {
        const shotId = decodeURIComponent(m[1]);
        const shotRow = db
          .prepare("SELECT s.id, sc.project_id FROM shots s JOIN scenes sc ON sc.id = s.scene_id WHERE s.id = ?")
          .get(shotId);
        if (!shotRow) throw new DomainError("NOT_FOUND", `Shot '${shotId}' not found.`, 404);
        const payload = parseJsonBody(await readBody(req, 256 * 1024));
        const expectedVersion = parseIfMatch(req.headers, payload.expected_version ?? payload.expectedVersion);
        const updated = patchShot(db, {
          projectId: shotRow.project_id,
          shotId,
          expectedVersion,
          title: payload.title,
          operation: payload.operation,
          prompt: payload.prompt,
          params: payload.params,
          refs: payload.refs
        });
        // Invalidate prepared render plans for old revision when shot changes
        db.prepare("UPDATE render_plans SET state = 'invalidated' WHERE state = 'prepared' AND shot_revision_id IN (SELECT id FROM shot_revisions WHERE shot_id = ?)").run(shotId);
        return send(res, 200, { shot: updated }, requestId), true;
      }

      // POST /api/v1/shots/:id/duplicate
      m = pathname.match(/^\/api\/v1\/shots\/([^/]+)\/duplicate$/);
      if (method === "POST" && m) {
        const shotId = decodeURIComponent(m[1]);
        const shotRow = db
          .prepare("SELECT s.id, sc.project_id FROM shots s JOIN scenes sc ON sc.id = s.scene_id WHERE s.id = ?")
          .get(shotId);
        if (!shotRow) throw new DomainError("NOT_FOUND", `Shot '${shotId}' not found.`, 404);
        const duplicated = duplicateShot(db, { projectId: shotRow.project_id, shotId });
        return send(res, 201, { shot: duplicated }, requestId), true;
      }

      // GET /api/v1/shots/:id/takes
      m = pathname.match(/^\/api\/v1\/shots\/([^/]+)\/takes$/);
      if (method === "GET" && m) {
        const shotId = decodeURIComponent(m[1]);
        return send(res, 200, { takes: listTakesForShot(db, shotId) }, requestId), true;
      }

      m = pathname.match(/^\/api\/v1\/shots\/([^/]+)\/import-take$/);
      if (method === "POST" && m) {
        const payload = parseJsonBody(await readBody(req, 64 * 1024));
        const take = importTake(db, {
          shotId: decodeURIComponent(m[1]),
          assetId: payload.asset_id,
          expectedShotVersion: parseIfMatch(req.headers, payload.expected_shot_version)
        });
        return send(res, 201, { take }, requestId), true;
      }

      // POST /api/v1/shots/:id/extract-last-frame (Frame Chaining draft)
      m = pathname.match(/^\/api\/v1\/shots\/([^/]+)\/extract-last-frame$/);
      if (method === "POST" && m) {
        const shotId = decodeURIComponent(m[1]);
        const shotRow = db
          .prepare("SELECT s.*, sc.project_id FROM shots s JOIN scenes sc ON sc.id = s.scene_id WHERE s.id = ?")
          .get(shotId);
        if (!shotRow) throw new DomainError("NOT_FOUND", `Shot '${shotId}' not found.`, 404);
        const payload = parseJsonBody(await readBody(req, 64 * 1024));
        const sourceTakeId = payload.source_take_id || shotRow.selected_take_id;
        if (!sourceTakeId) throw new DomainError("INVALID_INPUT", "source_take_id or selected take is required.", 400);
        const draft = prepareFrameChainDraft(db, { projectId: shotRow.project_id, sourceTakeId, workspaceRoot });
        return send(res, 201, draft, requestId), true;
      }

      // POST /api/v1/takes/:id/select & PATCH /api/v1/takes/:id/review
      m = pathname.match(/^\/api\/v1\/takes\/([^/]+)\/(select|unselect|review)$/);
      if (m) {
        const takeId = decodeURIComponent(m[1]);
        const payload = parseJsonBody(await readBody(req, 64 * 1024));
        if (method === "POST" && (m[2] === "select" || m[2] === "unselect")) {
          const take = db.prepare("SELECT * FROM takes WHERE id = ?").get(takeId);
          if (!take) throw new DomainError("NOT_FOUND", `Take '${takeId}' not found.`, 404);
          const expectedShotVersion = parseIfMatch(req.headers, payload.expected_shot_version ?? payload.expected_version);
          const shot = selectTake(db, { shotId: take.shot_id, takeId, expectedShotVersion, unselect: m[2] === "unselect" });
          eventBus.publish({ type: m[2] === "unselect" ? "take.unselected" : "take.selected", entityId: shot.id, entityVersion: shot.version, summary: { take_id: takeId } });
          return send(res, 200, { shot }, requestId), true;
        }
        if (method === "PATCH" && m[2] === "review") {
          const take = reviewTake(db, {
            takeId,
            reviewState: payload.review_state ?? payload.reviewState,
            note: payload.note
          });
          return send(res, 200, { take }, requestId), true;
        }
      }

      // GET/POST /api/v1/projects/:id/assets
      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/assets$/);
      if (m) {
        const projectId = decodeURIComponent(m[1]);
        getProject(db, projectId);
        if (method === "GET") {
          const kind = url.searchParams.get("kind");
          const assets = kind
            ? db.prepare("SELECT * FROM assets WHERE project_id = ? AND kind = ? AND archived_at IS NULL ORDER BY created_at DESC").all(projectId, kind)
            : db.prepare("SELECT * FROM assets WHERE project_id = ? AND archived_at IS NULL ORDER BY created_at DESC").all(projectId);
          return send(res, 200, { assets }, requestId), true;
        }
        if (method === "POST") {
          const ct = String(req.headers["content-type"] || "");
          const isJson = ct.includes("application/json");
          const limit = Math.min(runtime.config.maxUploadMb * 1024 * 1024, (isJson ? 32 : 50) * 1024 * 1024);
          if (Number(req.headers["content-length"]) > limit) {
            throw new DomainError("FILE_TOO_LARGE", `Upload limit is ${Math.floor(limit / 1024 / 1024)} MiB for this request.`, 413);
          }
          let buffer;
          let filename = url.searchParams.get("filename") || "upload.bin";
          let declaredMime = url.searchParams.get("mime") || "";
          if (isJson) {
            const payload = parseJsonBody(await readBody(req, limit));
            if (!payload.content_base64) throw new DomainError("INVALID_INPUT", "content_base64 is required.", 400);
            buffer = Buffer.from(payload.content_base64, "base64");
            filename = payload.filename || filename;
            declaredMime = payload.mime || declaredMime;
          } else {
            buffer = await readBody(req, limit);
            declaredMime ||= ct.startsWith("application/octet-stream") ? "" : ct.split(";")[0].trim();
          }
          const result = ingestAssetBuffer(db, { workspaceRoot, projectId, buffer, filename, declaredMime, origin: "import" });
          return send(res, result.deduplicated ? 200 : 201, result, requestId), true;
        }
      }

      // GET /api/v1/assets/:id/content (workspace-confined Range stream)
      m = pathname.match(/^\/api\/v1\/assets\/([^/]+)\/content$/);
      if (method === "GET" && m) {
        const assetId = decodeURIComponent(m[1]);
        const asset = db.prepare("SELECT * FROM assets WHERE id = ?").get(assetId);
        if (!asset) throw new DomainError("NOT_FOUND", `Asset '${assetId}' not found.`, 404);
        const abs = resolveWorkspacePath(workspaceRoot, asset.relative_path);
        if (!existsSync(abs) || !statSync(abs).isFile()) throw new DomainError("NOT_FOUND", "Asset file missing.", 404);
        const { size } = statSync(abs);
        const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
        if (range) {
          const start = range[1] ? Number(range[1]) : 0;
          const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
          if (start > end || start >= size) {
            res.writeHead(416, { "content-range": `bytes */${size}` });
            res.end();
            return true;
          }
          res.writeHead(206, {
            "content-type": asset.mime,
            "accept-ranges": "bytes",
            "content-range": `bytes ${start}-${end}/${size}`,
            "content-length": end - start + 1,
            "x-content-type-options": "nosniff"
          });
          createReadStream(abs, { start, end }).pipe(res);
          return true;
        }
        res.writeHead(200, {
          "content-type": asset.mime,
          "accept-ranges": "bytes",
          "content-length": size,
          "x-content-type-options": "nosniff"
        });
        createReadStream(abs).pipe(res);
        return true;
      }

      // GET/POST /api/v1/projects/:id/characters
      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/characters$/);
      if (m) {
        const projectId = decodeURIComponent(m[1]);
        getProject(db, projectId);
        if (method === "GET") {
          const chars = db.prepare("SELECT * FROM characters WHERE project_id = ? AND archived_at IS NULL ORDER BY created_at ASC").all(projectId);
          const enriched = chars.map((c) => ({
            ...c,
            refs: db.prepare("SELECT cr.*, a.relative_path, a.mime FROM character_refs cr JOIN assets a ON a.id = cr.asset_id WHERE cr.character_id = ? ORDER BY cr.ordinal ASC").all(c.id)
          }));
          return send(res, 200, { characters: enriched }, requestId), true;
        }
        if (method === "POST") {
          const payload = parseJsonBody(await readBody(req, 128 * 1024));
          const character = createCharacter(db, {
            projectId,
            name: payload.name,
            description: payload.description ?? "",
            voicePreference: payload.voice_preference ?? null
          });
          if (payload.asset_id) {
            attachCharacterRef(db, { projectId, characterId: character.id, assetId: payload.asset_id, role: "character", ordinal: 0 });
          }
          return send(res, 201, { character }, requestId), true;
        }
      }

      // POST /api/v1/projects/:id/bindings
      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/bindings$/);
      if (method === "POST" && m) {
        const projectId = decodeURIComponent(m[1]);
        getProject(db, projectId);
        const payload = parseJsonBody(await readBody(req, 64 * 1024));
        const bindingId = randomUUID();
        const engine = payload.engine || "mock";
        const accountId = payload.account_id || "acc-mock-local";
        const profileKey = payload.profile_key || `profile-${engine}`;
        const externalProjectId = payload.external_project_id || (engine === "mock" ? `mock-proj-${projectId.slice(0, 8)}` : null);
        const account = db.prepare("SELECT state FROM accounts WHERE id = ?").get(accountId);
        if (!account || account.state === "locked" || !externalProjectId || (engine !== "mock" && account.state === "mock")) {
          throw new DomainError("INVALID_BINDING", "Choose a valid account and explicit Flow project.", 422);
        }
        const status = await engineRouter.sessionStatus({ id: bindingId, projectId, accountId, engine, profileKey, externalProjectId });
        if (!status.ready || !status.accountMatches) throw new DomainError("UNVERIFIED_BINDING", "The provider did not verify this account and project.", 422);
        db.prepare(
          "INSERT INTO provider_projects(id, project_id, account_id, engine, profile_key, external_project_id, verified_at) VALUES(?, ?, ?, ?, ?, ?, ?)"
        ).run(bindingId, projectId, accountId, engine, profileKey, externalProjectId, nowIso());
        const binding = db.prepare("SELECT * FROM provider_projects WHERE id = ?").get(bindingId);
        return send(res, 201, { binding }, requestId), true;
      }

      // POST /api/v1/render-plans (Prepare & Quote only — ZERO spend!)
      if (method === "POST" && pathname === "/api/v1/render-plans") {
        const payload = parseJsonBody(await readBody(req, 256 * 1024));
        const projectId = payload.project_id;
        getProject(db, projectId);
        const bindingId = payload.binding_id || runtime.ensureMockBinding(projectId).id;

        // If native_extend, enforce binding + source compatibility before quote
        if (payload.operation === "native_extend") {
          const check = await validateNativeExtendSource(db, {
            projectId,
            sourceTakeId: payload.source_take_id,
            bindingId,
            engineRouter
          });
          if (!check.compatible) {
            return sendError(res, 422, check.reasonCode, check.message, requestId, {
              operation: "native_extend",
              fallback_action: check.fallbackAction || "frame_chain"
            }), true;
          }
          payload.source = {
            assetId: check.sourceAssetId,
            providerMediaId: check.providerMediaId,
            bindingId: check.bindingId,
            durationMs: check.actualDurationMs
          };
        }

        const plan = await prepareRenderPlan(db, {
          router: engineRouter,
          projectId,
          shotRevisionId: payload.shot_revision_id ?? null,
          bindingId,
          operation: payload.operation,
          prompt: payload.prompt,
          model: payload.model,
          aspect: payload.aspect ?? "16:9",
          targetDurationMs: payload.target_duration_ms ?? 8000,
          count: payload.count ?? 1,
          inputs: payload.inputs ?? [],
          source: payload.source ?? null,
          approvalTtlSec: runtime.config.approvalTtlSec
        });
        return send(res, 201, {
          plan,
          quote: JSON.parse(plan.quote_json),
          max_credits: plan.quote_amount,
          warnings: []
        }, requestId), true;
      }

      m = pathname.match(/^\/api\/v1\/render-plans\/([^/]+)$/);
      if (method === "GET" && m) {
        const plan = db.prepare("SELECT * FROM render_plans WHERE id = ?").get(decodeURIComponent(m[1]));
        if (!plan) throw new DomainError("NOT_FOUND", "Render plan not found.", 404);
        return send(res, 200, { plan, quote: JSON.parse(plan.quote_json), max_credits: plan.quote_amount }, requestId), true;
      }

      // POST /api/v1/render-plans/:id/approve (UI-only with one-time nonce!)
      m = pathname.match(/^\/api\/v1\/render-plans\/([^/]+)\/approve$/);
      if (method === "POST" && m) {
        const planId = decodeURIComponent(m[1]);
        const payload = parseJsonBody(await readBody(req, 64 * 1024));
        if (!isInteractiveUi || payload.confirm !== true) {
          return sendError(res, 403, "OPERATOR_UI_APPROVAL_REQUIRED", "Spend approval requires explicit interactive UI confirmation.", requestId), true;
        }
        const nonceOk = runtime.consumeUiNonce({ nonce: payload.approval_nonce, purpose: "render_approve", entityId: planId });
        if (!nonceOk) {
          return sendError(res, 403, "INVALID_APPROVAL_NONCE", "Missing, expired, or already-used UI approval nonce.", requestId), true;
        }
        const approved = approveAndEnqueue(db, {
          planId,
          requestHash: payload.request_hash,
          maxCredits: payload.max_credits,
          actor: "operator",
          idempotencyKey: idempotencyKey || `ui-approve-${planId}-${payload.approval_nonce}`
        });
        eventBus.publish({ type: "job.queued", entityId: approved.job.id, entityVersion: approved.job.version, summary: { state: approved.job.state } });

        // Optionally execute immediately in mock mode when auto_run=true (keeps HTTP test fast & deterministic)
        let executed = null;
        if (payload.execute_now === true && runtime.config.mode === "mock") {
          executed = await executeQueuedJob(db, { router: engineRouter, workspaceRoot, jobId: approved.job.id });
          eventBus.publish({ type: "job.updated", entityId: executed.job.id, entityVersion: executed.job.version, summary: { state: executed.job.state } });
        }
        return send(res, approved.replayed ? 200 : 202, {
          replayed: approved.replayed,
          approval: approved.approval,
          job: executed ? executed.job : approved.job,
          takes: executed ? executed.takes : []
        }, requestId), true;
      }

      // GET /api/v1/jobs & GET /api/v1/jobs/:id & POST /api/v1/jobs/:id/{run,cancel,reconcile,recover-download}
      if (method === "GET" && pathname === "/api/v1/jobs") {
        const projectId = url.searchParams.get("project_id");
        const jobs = projectId
          ? db.prepare("SELECT * FROM jobs WHERE project_id = ? ORDER BY queued_at DESC").all(projectId)
          : db.prepare("SELECT * FROM jobs ORDER BY queued_at DESC LIMIT 100").all();
        return send(res, 200, { jobs }, requestId), true;
      }
      m = pathname.match(/^\/api\/v1\/jobs\/([^/]+)$/);
      if (method === "GET" && m) {
        const jobId = decodeURIComponent(m[1]);
        const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
        if (!job) throw new DomainError("NOT_FOUND", `Job '${jobId}' not found.`, 404);
        const attempts = db.prepare("SELECT * FROM attempts WHERE job_id = ? ORDER BY ordinal ASC").all(jobId);
        const ledger = db.prepare("SELECT * FROM ledger_events WHERE job_id = ? ORDER BY created_at ASC").all(jobId);
        return send(res, 200, { job, attempts, ledger }, requestId), true;
      }
      m = pathname.match(/^\/api\/v1\/jobs\/([^/]+)\/(run|cancel|reconcile|recover-download)$/);
      if (method === "POST" && m) {
        const jobId = decodeURIComponent(m[1]);
        const action = m[2];
        const payload = parseJsonBody(await readBody(req, 64 * 1024));
        if (action === "run") {
          if (!isInteractiveUi) throw new DomainError("UI_SESSION_REQUIRED", "Only the operator can start an approved render.", 403);
          const out = await executeQueuedJob(db, { router: engineRouter, workspaceRoot, jobId });
          eventBus.publish({ type: "job.updated", entityId: out.job.id, entityVersion: out.job.version, summary: { state: out.job.state } });
          return send(res, 200, out, requestId), true;
        }
        if (action === "cancel") {
          const job = cancelJob(db, { jobId });
          eventBus.publish({ type: "job.updated", entityId: job.id, entityVersion: job.version, summary: { state: job.state } });
          return send(res, 200, { job }, requestId), true;
        }
        if (action === "reconcile") {
          if (!isInteractiveUi) throw new DomainError("UI_SESSION_REQUIRED", "Reconciliation requires operator review.", 403);
          const out = await reconcileJob(db, {
            jobId,
            resolution: payload.resolution,
            chargeAmount: payload.charge_amount,
            operatorNote: payload.operator_note
          });
          return send(res, 200, out, requestId), true;
        }
        if (action === "recover-download") {
          const out = await recoverDownload(db, { router: engineRouter, workspaceRoot, jobId });
          return send(res, 200, out, requestId), true;
        }
      }

      // GET /api/v1/projects/:id/ledger
      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/ledger$/);
      if (method === "GET" && m) {
        const projectId = decodeURIComponent(m[1]);
        getProject(db, projectId);
        const accountId = url.searchParams.get("account_id") || "acc-mock-local";
        const projection = getAccountBudgetProjection(db, { projectId, accountId });
        const events = db.prepare("SELECT * FROM ledger_events WHERE project_id = ? ORDER BY created_at DESC LIMIT 200").all(projectId);
        return send(res, 200, { projection, events, block_status: getAccountBlockStatus(db, accountId) }, requestId), true;
      }

      // === Creative / AI Story Studio & Flow Agent ===
      if (method === "GET" && pathname === "/api/v1/creative/providers") {
        const providers = creativeController.listProviders();
        const flowAgentReadiness = await runtime.flowAgentAdapter.inspectReadiness({ accountId: "acc-mock-local" });
        return send(res, 200, {
          default_provider: runtime.config.creativeProvider,
          providers,
          flow_agent: {
            model: "flow-agent-managed",
            readiness: redactSensitive(flowAgentReadiness)
          }
        }, requestId), true;
      }

      // GET/POST /api/v1/projects/:id/story-briefs
      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/story-briefs$/);
      if (m) {
        const projectId = decodeURIComponent(m[1]);
        if (method === "GET") {
          return send(res, 200, { briefs: listStoryBriefs(db, projectId) }, requestId), true;
        }
        if (method === "POST") {
          const payload = parseJsonBody(await readBody(req, 256 * 1024));
          const brief = createStoryBrief(db, { projectId, brief: payload.brief ?? payload });
          return send(res, 201, { brief }, requestId), true;
        }
      }

      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/flow-agent-manual-prompt$/);
      if (method === "POST" && m) {
        const projectId = decodeURIComponent(m[1]);
        const payload = parseJsonBody(await readBody(req, 64 * 1024));
        const briefRow = db.prepare("SELECT brief_json FROM story_briefs WHERE id = ? AND project_id = ?").get(payload.brief_id, projectId);
        if (!briefRow) throw new DomainError("NOT_FOUND", "Story brief not found in this project.", 404);
        const prompt = composeFlowAgentPlanningPrompt({ brief: JSON.parse(briefRow.brief_json) });
        return send(res, 200, { text: prompt.text }, requestId), true;
      }

      // POST /api/v1/projects/:id/creative-runs/prepare
      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/creative-runs\/prepare$/);
      if (method === "POST" && m) {
        const projectId = decodeURIComponent(m[1]);
        const payload = parseJsonBody(await readBody(req, 256 * 1024));
        // Explicitly reject forbidden raw media approval / browser command fields
        if (payload.approve_media !== undefined || payload.max_credits !== undefined || payload.tool_name !== undefined) {
          return sendError(res, 400, "FORBIDDEN_FIELD", "Creative planner never accepts approve_media, max_credits, or raw tool_name.", requestId), true;
        }
        if ((payload.max_input_tokens ?? 0) > runtime.config.creativeMaxInputTokens || (payload.max_output_tokens ?? 0) > runtime.config.creativeMaxOutputTokens) {
          throw new DomainError("INVALID_INPUT", "Requested token bounds exceed operator configuration.", 422);
        }
        const prepared = creativeController.prepareRun({
          projectId,
          briefId: payload.brief_id,
          priorProposalId: payload.prior_proposal_id ?? null,
          section: payload.section ?? null,
          targetShotId: payload.target_shot_id ?? null,
          lockedFields: payload.locked_fields ?? [],
          instructions: payload.instructions ?? "",
          provider: payload.provider || "mock",
          model: payload.model,
          maxInputTokens: payload.max_input_tokens ?? runtime.config.creativeMaxInputTokens,
          maxOutputTokens: payload.max_output_tokens ?? runtime.config.creativeMaxOutputTokens,
          flowAgentContext: payload.flow_agent_context ?? null
        });
        // If local mock and execute_now requested, run immediately (no remote spend/consent required)
        if (!prepared.requiresConsent && payload.execute_now === true) {
          const executed = await creativeController.executeRun({ runId: prepared.run.id });
          return send(res, 201, { ...prepared, ...executed }, requestId), true;
        }
        return send(res, 201, { ...prepared, preview: creativeController.previewRun(prepared.run.id) }, requestId), true;
      }

      // POST /api/v1/creative-runs/:id/confirm (UI-only consent nonce for remote / Flow Agent; local mock can execute directly)
      m = pathname.match(/^\/api\/v1\/creative-runs\/([^/]+)\/confirm$/);
      if (method === "POST" && m) {
        const runId = decodeURIComponent(m[1]);
        const payload = parseJsonBody(await readBody(req, 64 * 1024));
        if (payload.approve_media !== undefined) {
          return sendError(res, 400, "FLOW_AGENT_MEDIA_APPROVAL_FORBIDDEN", "Media approval is never permitted in creative consent.", requestId), true;
        }
        const runRow = db.prepare("SELECT * FROM creative_runs WHERE id = ?").get(runId);
        if (!runRow) throw new DomainError("NOT_FOUND", `Creative run '${runId}' not found.`, 404);

        if (runRow.provider !== "mock") {
          if (!isInteractiveUi || payload.confirm !== true) {
            return sendError(res, 403, "OPERATOR_UI_CONSENT_REQUIRED", "Remote/Flow Agent creative consent requires local interactive UI.", requestId), true;
          }
          const okNonce = runtime.consumeUiNonce({ nonce: payload.consent_nonce, purpose: "creative_consent", entityId: runId });
          if (!okNonce) {
            return sendError(res, 403, "INVALID_CONSENT_NONCE", "Missing, expired, or reused creative consent nonce.", requestId), true;
          }
          creativeController.confirmRun({
            runId,
            requestHash: payload.request_hash,
            actor: "operator",
            ttlSec: payload.ttl_sec ?? 300
          });
        }

        const executed = await creativeController.executeRun({ runId });
        return send(res, 200, executed, requestId), true;
      }

      // GET /api/v1/creative-runs/:id
      m = pathname.match(/^\/api\/v1\/creative-runs\/([^/]+)$/);
      if (method === "GET" && m) {
        const runId = decodeURIComponent(m[1]);
        const run = db.prepare("SELECT * FROM creative_runs WHERE id = ?").get(runId);
        if (!run) throw new DomainError("NOT_FOUND", `Creative run '${runId}' not found.`, 404);
        const flowAgentRun = db.prepare("SELECT * FROM flow_agent_runs WHERE run_id = ?").get(runId) || null;
        return send(res, 200, { run, flow_agent_run: flowAgentRun, preview: creativeController.previewRun(runId) }, requestId), true;
      }

      // POST /api/v1/creative-runs/:id/reconcile (Flow Agent incident reconcile)
      m = pathname.match(/^\/api\/v1\/creative-runs\/([^/]+)\/reconcile$/);
      if (method === "POST" && m) {
        const runId = decodeURIComponent(m[1]);
        if (!isInteractiveUi) throw new DomainError("UI_SESSION_REQUIRED", "Flow Agent reconciliation requires operator review.", 403);
        const payload = parseJsonBody(await readBody(req, 64 * 1024));
        const reconciled = reconcileFlowAgentRun(db, {
          runId,
          chargeCredits: payload.charge_credits,
          operatorNote: payload.operator_note,
          evidence: payload.evidence
        });
        return send(res, 200, { flow_agent_run: reconciled }, requestId), true;
      }

      // GET/POST /api/v1/projects/:id/story-proposals
      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/story-proposals$/);
      if (m) {
        const projectId = decodeURIComponent(m[1]);
        if (method === "GET") {
          return send(res, 200, { proposals: listStoryProposals(db, projectId) }, requestId), true;
        }
        if (method === "POST") {
          const payload = parseJsonBody(await readBody(req, 512 * 1024));
          const proposal = creativeController.importProposal({
            projectId,
            briefId: payload.brief_id,
            parentId: payload.parent_id ?? null,
            origin: payload.origin || "manual",
            rawJsonText: payload.raw_json_text ?? JSON.stringify(payload.plan),
            lockedFields: payload.locked_fields ?? [],
            allowedScope: payload.allowed_scope ?? null
          });
          return send(res, proposal.status === "valid" ? 201 : 422, { proposal }, requestId), true;
        }
      }

      // POST /api/v1/story-proposals/:id/revisions (local manual edit / revert creating new immutable revision)
      m = pathname.match(/^\/api\/v1\/story-proposals\/([^/]+)\/revisions$/);
      if (method === "POST" && m) {
        const parentId = decodeURIComponent(m[1]);
        const parent = db.prepare("SELECT * FROM story_proposals WHERE id = ?").get(parentId);
        if (!parent) throw new DomainError("NOT_FOUND", `Story proposal '${parentId}' not found.`, 404);
        const payload = parseJsonBody(await readBody(req, 512 * 1024));
        const briefRow = db.prepare("SELECT * FROM story_briefs WHERE id = ?").get(parent.brief_id);
        const proposal = createStoryProposal(db, {
          projectId: parent.project_id,
          briefId: parent.brief_id,
          runId: null,
          parentId: parent.id,
          origin: "manual",
          plan: payload.plan,
          brief: JSON.parse(briefRow.brief_json),
          priorPlan: JSON.parse(parent.plan_json),
          lockedFields: payload.locked_fields ?? [],
          allowedScope: payload.allowed_scope ?? null
        });
        return send(res, proposal.status === "valid" ? 201 : 422, { proposal }, requestId), true;
      }

      // POST /api/v1/story-proposals/:id/apply
      m = pathname.match(/^\/api\/v1\/story-proposals\/([^/]+)\/apply$/);
      if (method === "POST" && m) {
        const proposalId = decodeURIComponent(m[1]);
        const proposal = db.prepare("SELECT * FROM story_proposals WHERE id = ?").get(proposalId);
        if (!proposal) throw new DomainError("NOT_FOUND", `Story proposal '${proposalId}' not found.`, 404);
        const payload = parseJsonBody(await readBody(req, 64 * 1024));
        const expectedProjectVersion = parseIfMatch(req.headers, payload.expected_project_version);
        const applied = applyStoryProposal(db, {
          projectId: proposal.project_id,
          proposalId,
          expectedProjectVersion,
          planHash: payload.plan_hash,
          mode: payload.mode || "append",
          requestKey: idempotencyKey || payload.request_key
        });
        eventBus.publish({ type: "story_proposal.applied", entityId: proposal.project_id, entityVersion: applied.resultingProjectVersion, summary: { proposal_id: proposalId } });
        return send(res, applied.replayed ? 200 : 201, applied, requestId), true;
      }

      // GET/POST /api/v1/projects/:id/timelines
      m = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/timelines$/);
      if (m) {
        const projectId = decodeURIComponent(m[1]);
        getProject(db, projectId);
        if (method === "GET") {
          const rows = db.prepare("SELECT * FROM timelines WHERE project_id = ? ORDER BY revision DESC").all(projectId);
          return send(res, 200, { timelines: rows.map((r) => getTimeline(db, r.id)) }, requestId), true;
        }
        if (method === "POST") {
          const payload = parseJsonBody(await readBody(req, 256 * 1024));
          const clips = payload.take_ids
            ? assembleContinuityClips(db, { projectId, takeIds: payload.take_ids, selectedOnly: payload.selected_only === true }).map((clip) => {
                const trim = payload.trims?.[clip.takeId];
                return trim ? { ...clip, inMs: trim.in_ms, outMs: trim.out_ms } : clip;
              }).concat(payload.audio_clips ?? [])
            : payload.clips;
          const timeline = createTimelineVersion(db, { projectId, clips, settings: payload.settings ?? {} });
          return send(res, 201, { timeline }, requestId), true;
        }
      }

      // POST /api/v1/timelines/:id/export
      m = pathname.match(/^\/api\/v1\/timelines\/([^/]+)\/export$/);
      if (method === "POST" && m) {
        const timelineId = decodeURIComponent(m[1]);
        const payload = parseJsonBody(await readBody(req, 128 * 1024));
        const out = exportTimeline(db, {
          workspaceRoot,
          timelineId,
          preset: payload.preset || "preview_16_9",
          fit: payload.fit || "contain",
          fps: payload.fps || 30,
          captions: payload.captions || [],
          burnCaptions: Boolean(payload.burn_captions)
        });
        eventBus.publish({ type: "export.complete", entityId: out.export.id, entityVersion: 1, summary: { asset_id: out.asset.id } });
        return send(res, 201, out, requestId), true;
      }

      // GET /api/v1/exports/:id
      m = pathname.match(/^\/api\/v1\/exports\/([^/]+)$/);
      if (method === "GET" && m) {
        const exportId = decodeURIComponent(m[1]);
        const row = db.prepare("SELECT * FROM exports WHERE id = ?").get(exportId);
        if (!row) throw new DomainError("NOT_FOUND", `Export '${exportId}' not found.`, 404);
        return send(res, 200, { export: row, manifest: JSON.parse(row.manifest_json || "{}") }, requestId), true;
      }

      // GET /api/v1/logs/recent (Redacted diagnostic log viewer)
      if (method === "GET" && pathname === "/api/v1/logs/recent") {
        const limit = Number(url.searchParams.get("limit") || 50);
        const entries = runtime.logger ? runtime.logger.readRecent(limit) : [];
        return send(res, 200, { log_path: runtime.logger?.logPath || null, entries }, requestId), true;
      }

      // POST /api/v1/workspace/backup (Consistent VACUUM INTO backup excluding profiles/secrets)
      if (method === "POST" && pathname === "/api/v1/workspace/backup") {
        const bak = createWorkspaceBackup({
          workspaceRoot,
          targetDir: join(workspaceRoot, "backups")
        });
        runtime.logger?.info("workspace.backup.created", {
          phase: "runtime",
          summary: `Backup ${bak.backupId} created (${bak.manifest.assets.length} assets, profiles/secrets excluded)`
        });
        return send(res, 201, {
          backup_id: bak.backupId,
          backup_path: bak.backupPath,
          asset_count: bak.manifest.assets.length,
          excluded: bak.manifest.excluded
        }, requestId), true;
      }

      return sendError(res, 404, "NOT_FOUND", `Unknown API route: ${method} ${pathname}`, requestId), true;
    } catch (err) {
      if (err instanceof DomainError) {
        runtime.logger?.warn("rest.domain_error", {
          phase: "runtime",
          operation: `${method} ${pathname}`,
          errorCode: err.code,
          summary: err.message
        });
        return sendError(res, err.status || 400, err.code, err.message, requestId, err.details), true;
      }
      runtime.logger?.error("rest.internal_error", {
        phase: "runtime",
        operation: `${method} ${pathname}`,
        errorCode: "INTERNAL_ERROR",
        summary: err instanceof Error ? err.message : String(err)
      });
      return sendError(res, 500, "INTERNAL_ERROR", err instanceof Error ? err.message : String(err), requestId), true;
    }
  };
}

import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openStudioDb, runMigrations } from "../infrastructure/db.js";
import { loadStudioConfig } from "../infrastructure/config.js";
import { nowIso } from "../domain/errors.js";
import { createMockEngineAdapter } from "../engines/mock.js";
import { createGflowEngineAdapter } from "../engines/gflow.js";
import { createLegacyFlowEngineAdapter } from "../engines/legacy-flow.js";
import { createEngineRouter } from "../engines/router.js";
import { createCreativeController } from "../creative/controller.js";
import { createMockCreativeAdapter } from "../creative/providers/mock.js";
import { createMcpHandoffAdapter } from "../creative/providers/stubs.js";
import { createOpenAiCreativeAdapter } from "../creative/providers/openai.js";
import { createGeminiCreativeAdapter } from "../creative/providers/gemini.js";
import { createLocalOllamaCreativeAdapter } from "../creative/providers/local-ollama.js";
import { createFlowAgentBridgeAdapter } from "../creative/flow-agent/bridge.js";
import { createLiveLogger } from "../infrastructure/live-logger.js";
import { recoverAfterRestart } from "../domain/production-controller.js";

export function createEventBus(maxHistory = 200) {
  let seq = 0;
  const history = [];
  const listeners = new Set();

  return {
    publish({ type, entityId, entityVersion = 1, summary = {} }) {
      const event = {
        id: ++seq,
        type,
        entity_id: entityId ?? null,
        entity_version: entityVersion,
        timestamp: nowIso(),
        summary
      };
      history.push(event);
      if (history.length > maxHistory) history.shift();
      for (const fn of listeners) {
        try {
          fn(event);
        } catch {
          // ignore broken SSE client listeners
        }
      }
      return event;
    },
    since(lastId = 0) {
      const n = Number(lastId) || 0;
      return history.filter((e) => e.id > n);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }
  };
}

export function createStudioRuntime({
  workspaceRoot,
  dbPath,
  config = loadStudioConfig(),
  mockEngineOptions = {},
  extraCreativeAdapters = [],
  flowAgentTransport = null,
  enableFlowAgentForTest = false,
  flowAgentLiveGateVerifiedForTest = false
} = {}) {
  const root = workspaceRoot || config.workspaceDir || config.home;
  mkdirSync(root, { recursive: true });
  const logger = createLiveLogger({ workspaceRoot: root });
  const resolvedDbPath = dbPath || join(root, "studio.sqlite3");

  runMigrations(resolvedDbPath, { targetVersion: 3 });
  const db = openStudioDb(resolvedDbPath);

  // Crash recovery on startup (moves any interrupted SUBMITTING jobs to UNKNOWN hold)
  recoverAfterRestart(db);
  db.prepare(`
    UPDATE creative_runs SET state = 'UNKNOWN', finished_at = ?, version = version + 1
    WHERE state IN ('RUNNING','VALIDATING')
  `).run(nowIso());

  // Ensure a default local mock account exists for zero-login mock workflow
  const existingMockAcc = db.prepare("SELECT id FROM accounts WHERE id = 'acc-mock-local'").get();
  if (!existingMockAcc) {
    db.prepare(
      "INSERT INTO accounts(id, alias, identity_fingerprint, state, balance_credits, balance_at, created_at) VALUES('acc-mock-local', 'Mock Demo Local', 'mock-local-fp', 'mock', 500, ?, ?)"
    ).run(nowIso(), nowIso());
  }

  const mockAdapter = createMockEngineAdapter({
    workspaceRoot: root,
    syntheticVideoRealFfmpeg: process.env.STUDIO_MOCK_REAL_VIDEO === "1",
    syntheticDurationSec: Number(process.env.STUDIO_MOCK_VIDEO_SEC || 8),
    ...mockEngineOptions
  });
  const gflowAdapter = createGflowEngineAdapter({
    binPath: config.gflowBin,
    enabled: config.mode === "live" && config.enableGflow
  });
  const legacyAdapter = createLegacyFlowEngineAdapter({
    enabled: config.mode === "live" && config.enableLegacy
  });
  const engineRouter = createEngineRouter({
    adapters: [mockAdapter, gflowAdapter, legacyAdapter]
  });

  const flowAgentAdapter = createFlowAgentBridgeAdapter({
    db,
    transport: flowAgentTransport,
    enableFlowAgent: enableFlowAgentForTest || config.enableFlowAgent,
    liveGateVerified: flowAgentLiveGateVerifiedForTest
  });

  const creativeController = createCreativeController({
    db,
    adapters: [
      createMockCreativeAdapter(),
      createOpenAiCreativeAdapter({ logger, enabled: config.mode === "live" }),
      createGeminiCreativeAdapter({ logger, enabled: config.mode === "live" }),
      createLocalOllamaCreativeAdapter({ logger }),
      flowAgentAdapter,
      createMcpHandoffAdapter(),
      ...extraCreativeAdapters
    ]
  });

  const eventBus = createEventBus();
  const uiNonces = new Map(); // nonce -> { purpose, entityId, expiresAt }

  function mintUiNonce({ purpose, entityId, ttlSec = 300 }) {
    const nonce = `ui-${randomBytes(16).toString("hex")}`;
    const expiresAt = Date.now() + ttlSec * 1000;
    uiNonces.set(nonce, { purpose, entityId, expiresAt });
    return { nonce, expires_at: new Date(expiresAt).toISOString() };
  }

  function consumeUiNonce({ nonce, purpose, entityId }) {
    if (!nonce || typeof nonce !== "string") return false;
    const rec = uiNonces.get(nonce);
    if (!rec) return false;
    uiNonces.delete(nonce);
    if (Date.now() > rec.expiresAt) return false;
    if (rec.purpose !== purpose) return false;
    if (entityId && rec.entityId && rec.entityId !== entityId) return false;
    return true;
  }

  function ensureMockBinding(projectId) {
    const existing = db
      .prepare("SELECT * FROM provider_projects WHERE project_id = ? AND engine = 'mock'")
      .get(projectId);
    if (existing) return existing;
    const id = randomUUID();
    const ts = nowIso();
    db.prepare(
      "INSERT INTO provider_projects(id, project_id, account_id, engine, profile_key, external_project_id, verified_at) VALUES(?, ?, 'acc-mock-local', 'mock', 'mock-profile', ?, ?)"
    ).run(id, projectId, `mock-proj-${projectId.slice(0, 8)}`, ts);
    return db.prepare("SELECT * FROM provider_projects WHERE id = ?").get(id);
  }

  return {
    config,
    workspaceRoot: root,
    dbPath: resolvedDbPath,
    db,
    logger,
    mockAdapter,
    gflowAdapter,
    legacyAdapter,
    engineRouter,
    flowAgentAdapter,
    creativeController,
    eventBus,
    mintUiNonce,
    consumeUiNonce,
    ensureMockBinding,
    close() {
      try {
        db.close();
      } catch {
        // ignore if already closed
      }
    }
  };
}

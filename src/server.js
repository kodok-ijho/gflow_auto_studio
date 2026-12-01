// The control panel and its JSON API, on loopback only (127.0.0.1 / ::1).
// Whichever process starts this first owns the local studio controller; all direct paid/mutation
// upstream routes fail closed in mock mode until guarded by the Production Controller (P2).
import { randomBytes, randomUUID } from "node:crypto";
import { accessSync, constants, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { HOME, OUT, UPLOAD_DIR } from "./config.js";
import { shapes } from "./core.js";
import { loadStudioConfig } from "./infrastructure/config.js";
import { redactSensitive } from "./infrastructure/redact.js";
import { evaluateUpstreamRouteAccess, isLoopbackHostHeader, isLoopbackOriginHeader } from "./infrastructure/route-guard.js";
import { createStudioRuntime } from "./api/runtime.js";
import { createRestV1Handler } from "./api/rest-v1.js";
import { createStudioMcpServer } from "./api/mcp-studio.js";

const NAME = "flow-studio";
const STUDIO_DIR = fileURLToPath(new URL("../studio/", import.meta.url));
const PANEL = fileURLToPath(new URL("../studio/index.html", import.meta.url));
const MAX_UPLOAD = 300 * 1024 * 1024;

// The newest modification time of the code this process loaded.
const SRC = dirname(fileURLToPath(import.meta.url));
const VERSION = Math.max(statSync(PANEL).mtimeMs, ...readdirSync(SRC).filter((f) => f.endsWith(".js")).map((f) => statSync(join(SRC, f)).mtimeMs));
const busy = (studio) => Boolean(studio.working) || [...(studio.jobs?.values() ?? [])].some((j) => j.status === "queued" || j.status === "running");
const MIME = {
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4",
};

const send = (res, code, data, requestId) => {
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  if (requestId) headers["x-request-id"] = requestId;
  res.writeHead(code, headers);
  res.end(JSON.stringify(data));
};

const sendError = (res, status, code, message, requestId, details) => {
  const payload = {
    error: {
      code,
      message: String(redactSensitive(message)),
      request_id: requestId,
      ...(details ? { details: redactSensitive(details) } : {}),
      retryable: false,
    },
  };
  return send(res, status, payload, requestId);
};

function body(req, limit) {
  return new Promise((ok, fail) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        fail(new Error("That file is too large."));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => ok(Buffer.concat(chunks)));
    req.on("error", fail);
  });
}

const inside = (file, dir) => resolve(file).startsWith(resolve(dir) + sep);

function media(req, res, file, requestId) {
  if (!(inside(file, OUT) || inside(file, UPLOAD_DIR)) || !existsSync(file) || !statSync(file).isFile()) {
    return sendError(res, 404, "NOT_FOUND", "Not found.", requestId);
  }
  const { size } = statSync(file);
  const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(206, { "content-type": type, "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { "content-type": type, "accept-ranges": "bytes", "content-length": size });
  createReadStream(file).pipe(res);
}

function isExecutableAvailable(binPath) {
  if (!binPath) return false;
  try {
    accessSync(binPath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function buildV1Health(studio, config) {
  const gflowPresent = isExecutableAvailable(config.gflowBin);
  return {
    status: "ok",
    name: "ai-video-studio",
    mode: config.mode,
    version: VERSION,
    busy: busy(studio),
    paid_paths_enabled: false,
    gflow: {
      enabled: config.enableGflow,
      ready: false,
      reason: config.enableGflow ? (gflowPresent ? "requires_verified_account_and_quote" : "binary_not_found") : "disabled_in_mock",
    },
    legacy: {
      enabled: config.enableLegacy,
      ready: false,
      reason: config.enableLegacy ? "requires_live_preflight" : "disabled_by_default",
    },
    creative: {
      default_provider: config.creativeProvider,
      mock_ready: true,
    },
    flow_agent: {
      enabled: config.enableFlowAgent,
      status: config.enableFlowAgent ? "NOT_LIVETESTED" : "MOCK",
      model: "flow-agent-managed",
    },
    queue: {
      active: studio.jobs?.size ?? 0,
      unknown_holds: 0,
    },
  };
}

export function createStudioHttpServer({ studio, config = loadStudioConfig(), runtime = null, onHandover = () => {}, token = randomBytes(32).toString("hex") }) {
  let activeRuntime = runtime;
  let studioMcp;
  let restV1Handler = activeRuntime ? createRestV1Handler({ runtime: activeRuntime, send, sendError, readBody: body }) : null;

  function hasActiveWork() {
    return busy(studio) || Boolean(activeRuntime?.db.prepare(`
      SELECT 1 FROM jobs WHERE state IN ('QUEUED','RUNNING','SUBMITTING','SUBMITTED','DOWNLOADING')
      UNION ALL SELECT 1 FROM creative_runs WHERE state IN ('RUNNING','VALIDATING')
      LIMIT 1
    `).get());
  }

  function ensureRestHandler() {
    if (!restV1Handler) {
      activeRuntime = createStudioRuntime({ config, mockEngineOptions: { syntheticVideoRealFfmpeg: process.env.STUDIO_MOCK_REAL_VIDEO !== "0" } });
      restV1Handler = createRestV1Handler({ runtime: activeRuntime, send, sendError, readBody: body });
    }
    return restV1Handler;
  }

  const server = createServer(async (req, res) => {
    const requestId = randomUUID();
    try {
      const hostHeader = req.headers.host ?? "";
      if (!isLoopbackHostHeader(hostHeader)) {
        return sendError(res, 403, "FORBIDDEN_HOST", "Only loopback Host headers (127.0.0.1, localhost, [::1]) are permitted.", requestId);
      }
      if (!isLoopbackOriginHeader(req.headers.origin)) {
        return sendError(res, 403, "FORBIDDEN_ORIGIN", "Cross-origin requests from non-loopback origins are forbidden.", requestId);
      }

      const safeHostForUrl = hostHeader || `${config.host}:${config.port}`;
      const url = new URL(req.url ?? "/", `http://${safeHostForUrl}`);

      if (req.method === "GET" && url.pathname === "/api/health") {
        return send(res, 200, { name: NAME, version: VERSION, mode: config.mode, busy: hasActiveWork() }, requestId);
      }
      if (req.method === "GET" && url.pathname === "/api/v1/health") {
        return send(res, 200, buildV1Health(studio, config), requestId);
      }
      if (url.pathname === "/favicon.ico") return void res.writeHead(204).end();
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self';"
        });
        return res.end(readFileSync(PANEL, "utf8").replace("__TOKEN__", token));
      }
      if (req.method === "GET" && (url.pathname === "/studio/styles.css" || url.pathname === "/studio/app.js")) {
        const assetFile = join(STUDIO_DIR, basename(url.pathname));
        if (!existsSync(assetFile)) return sendError(res, 404, "NOT_FOUND", "Static asset not found.", requestId);
        const ct = url.pathname.endsWith(".css") ? "text/css; charset=utf-8" : "application/javascript; charset=utf-8";
        res.writeHead(200, { "content-type": ct, "cache-control": "no-store", "x-content-type-options": "nosniff" });
        return res.end(readFileSync(assetFile, "utf8"));
      }

      // Security control: require local session secret strictly in header (no secrets in URL query params).
      if (req.headers["x-flow-token"] !== token) {
        return sendError(res, 401, "UNAUTHORIZED", "Missing or invalid local session token. Reload the panel.", requestId);
      }

      if (req.method === "POST" && url.pathname === "/internal/studio-mcp") {
        ensureRestHandler();
        if (!studioMcp) {
          const allowedProjectIds = (process.env.STUDIO_MCP_EDIT_PROJECTS || "").split(",").map((id) => id.trim()).filter(Boolean);
          studioMcp = createStudioMcpServer({
            runtime: activeRuntime,
            allowEdit: allowedProjectIds.length > 0,
            allowedProjectIds,
            uiBaseUrl: studioUrl(config.host, server.address().port)
          });
        }
        const { name, args } = JSON.parse((await body(req, 2 * 1024 * 1024)).toString());
        try {
          return send(res, 200, redactSensitive(await studioMcp.callTool(name, args)), requestId);
        } catch (err) {
          return sendError(res, err.status ?? 400, err.code ?? "MCP_ERROR", err.message, requestId);
        }
      }

      // Mount authoritative v1 REST API (shares ProductionController, CreativeController & SQLite store)
      if (url.pathname.startsWith("/api/v1/")) {
        const handled = await ensureRestHandler()(req, res, url, requestId);
        if (handled) return;
      }

      const access = evaluateUpstreamRouteAccess({
        method: req.method ?? "GET",
        pathname: url.pathname,
        headers: req.headers,
        config,
      });
      if (!access.allowed) {
        return sendError(res, access.status ?? 403, access.code ?? "FORBIDDEN", access.message ?? "Forbidden.", requestId);
      }

      if (req.method === "POST" && url.pathname === "/api/handover") {
        if (hasActiveWork()) return send(res, 200, { ok: false, reason: "The queue is not empty." }, requestId);
        send(res, 200, { ok: true }, requestId);
        server.close();
        server.closeAllConnections();
        onHandover();
        return;
      }
      if (req.method === "GET" && url.pathname === "/media") return media(req, res, url.searchParams.get("path") ?? "", requestId);
      if (req.method === "POST" && url.pathname === "/api/upload") {
        mkdirSync(UPLOAD_DIR, { recursive: true });
        const name = basename(url.searchParams.get("name") ?? "upload").replace(/[^\w.-]+/g, "_");
        const path = join(UPLOAD_DIR, `${randomBytes(4).toString("hex")}-${name}`);
        writeFileSync(path, await body(req, MAX_UPLOAD));
        return send(res, 200, { path }, requestId);
      }
      const method = url.pathname.match(/^\/api\/(\w+)$/)?.[1];
      if (req.method === "POST" && method && Object.hasOwn(shapes, method)) {
        const args = z.object(shapes[method]).parse(JSON.parse((await body(req, 1024 * 1024)).toString() || "{}"));
        if (method === "status" && config.mode === "mock") {
          return send(res, 200, {
            mode: "mock",
            provider: "mock",
            signedIn: false,
            signed_in: false,
            inProject: false,
            plan: "MOCK",
            account: "local-mock",
            credits_remaining: null,
            hint: "Mode MOCK aktif (0 login, 0 kredit — edit storyboard lokal siap)",
            queue_busy: busy(studio),
            queue: { running: null, queued: 0, failed: 0 },
            output_dir: OUT,
            narration: { google_key_saved: false },
            motion_transfer: { kie_key_saved: false },
          }, requestId);
        }
        return send(res, 200, await studio[method](args), requestId);
      }
      return sendError(res, 404, "NOT_FOUND", "Not found.", requestId);
    } catch (err) {
      const message = err instanceof z.ZodError ? err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") : err instanceof Error ? err.message : String(err);
      return sendError(res, 400, "BAD_REQUEST", message, requestId);
    }
  });

  if (!runtime) server.once("close", () => activeRuntime?.close());
  return { server, token, config };
}

function studioUrl(host, port) {
  return `http://${host === "::1" ? "[::1]" : host}:${port}`;
}

async function health(url) {
  return fetch(`${url}/api/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json(), () => null);
}

function tokenPath(url) {
  const port = new URL(url).port || "80";
  return join(HOME, port === "8791" ? "token" : `token-${port}`);
}

async function requestHandover(url) {
  try {
    const res = await fetch(`${url}/api/handover`, {
      method: "POST",
      headers: { "x-flow-token": readFileSync(tokenPath(url), "utf8").trim() },
      signal: AbortSignal.timeout(5000),
    });
    return res.ok && (await res.json()).ok === true;
  } catch {
    return false;
  }
}

export async function startServer(studio, { onHandover = () => {}, config = loadStudioConfig() } = {}) {
  const { server, token } = createStudioHttpServer({ studio, config, onHandover });
  const url = studioUrl(config.host, config.port);

  const listen = () => new Promise((ok) => {
    const failed = () => ok(false);
    server.once("error", failed);
    server.listen(config.port, config.host, () => {
      server.off("error", failed);
      ok(true);
    });
  });
  const own = () => {
    const actualUrl = studioUrl(config.host, server.address().port);
    mkdirSync(HOME, { recursive: true });
    writeFileSync(tokenPath(actualUrl), token, { mode: 0o600 });
    return { role: "owner", url: actualUrl };
  };
  if (await listen()) return own();
  for (let attempt = 0; attempt < 6; attempt++) {
    const other = await health(url);
    if (other?.name === NAME) {
      if (typeof other.version === "number" && other.version < VERSION && !other.busy && await requestHandover(url)) {
        for (let i = 0; i < 10; i++) {
          if (await listen()) return own();
          await new Promise((r) => setTimeout(r, 300));
        }
      }
      return { role: "client", url };
    }
    if (other || config.port === 0) break;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { role: "none", url };
}

export async function callStudioMcp(url, name, args) {
  const res = await fetch(`${url}/internal/studio-mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-flow-token": readFileSync(tokenPath(url), "utf8").trim() },
    body: JSON.stringify({ name, args })
  });
  const data = await res.json();
  if (!res.ok) {
    const error = new Error(data.error?.message ?? `Studio MCP request failed with HTTP ${res.status}.`);
    error.code = data.error?.code;
    throw error;
  }
  return data;
}

#!/usr/bin/env node
// Strictly READ-ONLY Flow Agent DOM / Policy Probe (UC-P6-09 helper).
// Connects ONLY to a loopback Chrome DevTools URL (e.g. http://127.0.0.1:9222) after operator manually logs in.
// ZERO clicks, ZERO typing, ZERO queries sent, ZERO media approvals, ZERO credentials logged.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadStudioConfig } from "../src/infrastructure/config.js";
import { createLiveLogger } from "../src/infrastructure/live-logger.js";
import { redactSensitive } from "../src/infrastructure/redact.js";

export function assertLoopbackCdpUrl(urlStr) {
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error(`INVALID_CDP_URL: '${urlStr}' is not a valid URL.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
    throw new Error(`FORBIDDEN_NON_LOOPBACK_CDP: refusing non-loopback host '${host}'.`);
  }
  return parsed.origin;
}

export async function probeLoopbackCdp({ cdpUrl = "http://127.0.0.1:9222", fetchImpl = globalThis.fetch, logger = null } = {}) {
  const origin = assertLoopbackCdpUrl(cdpUrl);
  const started = Date.now();
  try {
    const [verRes, listRes] = await Promise.all([
      fetchImpl(`${origin}/json/version`, { signal: AbortSignal.timeout(5000) }),
      fetchImpl(`${origin}/json/list`, { signal: AbortSignal.timeout(5000) })
    ]);
    if (!verRes.ok || !listRes.ok) {
      throw new Error(`CDP HTTP status version=${verRes.status}, list=${listRes.status}`);
    }
    const version = await verRes.json();
    const targets = await listRes.json();
    const flowPages = (Array.isArray(targets) ? targets : [])
      .filter((t) => t.type === "page" && /flow\.google\.com|labs\.google/i.test(String(t.url || "")))
      .map((t) => ({
        title: String(redactSensitive(t.title || "")),
        host: (() => { try { return new URL(t.url).host; } catch { return "unknown"; } })(),
        pathname: (() => { try { return new URL(t.url).pathname; } catch { return "/"; } })()
      }));

    const summary = {
      ok: true,
      read_only: true,
      queries_sent: 0,
      clicks_sent: 0,
      browser: String(redactSensitive(version.Browser || "unknown")),
      flow_pages_detected: flowPages.length,
      flow_pages: flowPages
    };
    logger?.info("p6.flow_agent.probe.ok", {
      phase: "G6A",
      provider: "flow_agent",
      operation: "readonly_cdp_probe",
      durationMs: Date.now() - started,
      summary: `Browser=${summary.browser}, flow_pages=${flowPages.length} (0 clicks, 0 queries)`,
      details: summary
    });
    return summary;
  } catch (err) {
    const msg = String(redactSensitive(err?.message || err));
    logger?.error("p6.flow_agent.probe.error", {
      phase: "G6A",
      provider: "flow_agent",
      operation: "readonly_cdp_probe",
      durationMs: Date.now() - started,
      errorCode: "CDP_UNAVAILABLE",
      summary: msg
    });
    return { ok: false, read_only: true, queries_sent: 0, clicks_sent: 0, error: msg };
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cdpUrl = process.argv[2] || "http://127.0.0.1:9222";
  const config = loadStudioConfig();
  const logger = createLiveLogger({ workspaceRoot: config.home });
  const result = await probeLoopbackCdp({ cdpUrl, logger });
  console.log(JSON.stringify({ ...result, log_path: logger.logPath }, null, 2));
  process.exit(result.ok ? 0 : 2);
}

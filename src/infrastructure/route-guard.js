export const UPSTREAM_ROUTE_INVENTORY = Object.freeze({
  // Paid Google Flow generation / mutation paths (MUST pass approval controller; blocked in mock)
  generate: { classification: "paid_flow", requiresApproval: true, allowedInMock: false },
  retry: { classification: "paid_flow", requiresApproval: true, allowedInMock: false },
  restyle: { classification: "paid_flow", requiresApproval: true, allowedInMock: false },
  edit: { classification: "paid_flow", requiresApproval: true, allowedInMock: false },
  continue_shot: { classification: "paid_flow", requiresApproval: true, allowedInMock: false },
  agent_images: { classification: "paid_flow", requiresApproval: true, allowedInMock: false },
  character: { classification: "paid_flow", requiresApproval: true, allowedInMock: false },
  character_edit: { classification: "paid_flow", requiresApproval: true, allowedInMock: false },
  resume: { classification: "paid_flow", requiresApproval: true, allowedInMock: false },

  // Paid external third-party / API key endpoints (P2 out-of-scope; disabled by default)
  motion_transfer: { classification: "paid_external_p2", requiresApproval: true, allowedInMock: false },
  set_kie_key: { classification: "paid_external_p2", requiresApproval: true, allowedInMock: false },
  kie_balance: { classification: "paid_external_p2", requiresApproval: true, allowedInMock: false },
  set_key: { classification: "paid_external_p2", requiresApproval: true, allowedInMock: false },

  // Remote Flow browser mutations / account switching / downloads (blocked in mock)
  new_project: { classification: "remote_mutation", requiresApproval: true, allowedInMock: false },
  trash: { classification: "remote_mutation", requiresApproval: true, allowedInMock: false },
  account: { classification: "remote_mutation", requiresApproval: true, allowedInMock: false },
  download: { classification: "remote_mutation", requiresApproval: false, allowedInMock: false },
  assets: { classification: "remote_read", requiresApproval: false, allowedInMock: false },
  characters: { classification: "remote_read", requiresApproval: false, allowedInMock: false },

  // Local read-only / local media processing (no provider spend)
  status: { classification: "read_only", requiresApproval: false, allowedInMock: true },
  wait: { classification: "read_only", requiresApproval: false, allowedInMock: true },
  cancel: { classification: "local_free", requiresApproval: false, allowedInMock: true },
  assemble: { classification: "local_free", requiresApproval: false, allowedInMock: true },
  transcribe: { classification: "local_free", requiresApproval: false, allowedInMock: true },
  captions: { classification: "local_free", requiresApproval: false, allowedInMock: true },
  caption_preview: { classification: "local_free", requiresApproval: false, allowedInMock: true },
  caption_setup: { classification: "local_free", requiresApproval: false, allowedInMock: true },
  presenter: { classification: "local_free", requiresApproval: false, allowedInMock: true },
  techniques: { classification: "read_only", requiresApproval: false, allowedInMock: true },
  voices: { classification: "read_only", requiresApproval: false, allowedInMock: true },
  narrate: { classification: "local_free", requiresApproval: false, allowedInMock: true },
  cut: { classification: "local_free", requiresApproval: false, allowedInMock: true },
  motion_plan: { classification: "local_free", requiresApproval: false, allowedInMock: true },
  motion_join: { classification: "local_free", requiresApproval: false, allowedInMock: true },
  motion_info: { classification: "read_only", requiresApproval: false, allowedInMock: true },
  storyboard: { classification: "local_free", requiresApproval: false, allowedInMock: true },
  outputs: { classification: "read_only", requiresApproval: false, allowedInMock: true },
  discard: { classification: "local_free", requiresApproval: false, allowedInMock: true }
});

const LOOPBACK_HOST_PATTERN = /^(?:127\.0\.0\.1|localhost|\[::1\]|::1)(?::\d{1,5})?$/i;

export function isLoopbackHostHeader(hostHeader) {
  if (!hostHeader || typeof hostHeader !== "string") return false;
  return LOOPBACK_HOST_PATTERN.test(hostHeader.trim());
}

export function isLoopbackOriginHeader(originHeader) {
  if (!originHeader) return true;
  if (typeof originHeader !== "string") return false;
  try {
    const parsed = new URL(originHeader);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1" || parsed.hostname === "[::1]";
  } catch {
    return false;
  }
}

export function evaluateUpstreamRouteAccess({ method, pathname, headers = {}, config }) {
  const hostHeader = headers.host ?? headers.Host ?? "";
  if (!isLoopbackHostHeader(hostHeader)) {
    return {
      allowed: false,
      status: 403,
      code: "FORBIDDEN_HOST",
      message: "Only loopback Host headers (127.0.0.1, localhost, [::1]) are permitted.",
      classification: "blocked"
    };
  }

  const originHeader = headers.origin ?? headers.Origin;
  if (!isLoopbackOriginHeader(originHeader)) {
    return {
      allowed: false,
      status: 403,
      code: "FORBIDDEN_ORIGIN",
      message: "Cross-origin requests from non-loopback origins are forbidden.",
      classification: "blocked"
    };
  }

  if (pathname === "/" || pathname === "/favicon.ico" || pathname === "/api/health" || pathname === "/api/v1/health") {
    return { allowed: true, classification: "read_only" };
  }

  const match = pathname.match(/^\/api\/(\w+)$/);
  if (method === "POST" && match) {
    const op = match[1];
    const entry = UPSTREAM_ROUTE_INVENTORY[op];
    if (entry && !entry.allowedInMock) {
      if (config.mode === "mock" || !config.enableLegacy) {
        return {
          allowed: false,
          status: 403,
          code: "PAID_ROUTE_DISABLED_IN_MOCK",
          message: `Direct upstream operation '/api/${op}' (${entry.classification}) is disabled fail-closed. Use guarded render plans and operator approval.`,
          classification: entry.classification
        };
      }
    }
    return { allowed: true, classification: entry?.classification ?? "unknown" };
  }

  return { allowed: true, classification: "local_free" };
}

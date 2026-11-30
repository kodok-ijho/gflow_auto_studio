import { sha256Canonical } from "../creative/canonical-json.js";

const ALL_OPS = ["t2i", "i2i", "t2v", "i2v", "r2v", "native_extend", "frame_chain", "v2v_edit", "upscale"];

export function createLegacyFlowEngineAdapter({ enabled = false } = {}) {
  return {
    id: "legacy",
    async discover() {
      return {
        version: "flow-studio-ed709b08",
        ready: false,
        reason: enabled ? "NOT_LIVETESTED: requires manual browser login & P6 preflight" : "STUDIO_ENABLE_LEGACY=false (disabled by default)"
      };
    },
    async sessionStatus(binding) {
      return {
        ready: false,
        accountAlias: binding.profileKey,
        accountMatches: false,
        reason: "Legacy adapter disabled by default; explicit opt-in fallback only."
      };
    },
    async capabilities(binding) {
      const modes = ALL_OPS.map((operation) => ({
        operation,
        status: "unavailable",
        reason: operation === "native_extend"
          ? "Upstream Flow Studio does not support native extend"
          : enabled
            ? "NOT_LIVETESTED: requires P6 verification"
            : "STUDIO_ENABLE_LEGACY=false",
        quoteGuard: false,
        accountVerified: false
      }));
      const base = {
        schema: 1,
        engine: "legacy",
        version: "flow-studio-ed709b08",
        bindingId: binding.id,
        host: "unknown",
        observedAt: new Date().toISOString(),
        source: "offline_discovery",
        modes,
        serverCancel: false,
        providerIdempotency: false
      };
      return { ...base, capabilityHash: sha256Canonical({ engine: base.engine, version: base.version, modes }) };
    },
    async quote(snapshot) {
      return {
        quoteId: `legacy-q-${snapshot.planId}`,
        planId: snapshot.planId,
        requestHash: snapshot.requestHash,
        status: "unknown",
        unit: "unknown",
        observedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        reason: "Legacy quote unavailable in mock mode"
      };
    },
    async execute() {
      return {
        kind: "failed_safe",
        code: "CAPABILITY_UNAVAILABLE",
        message: "Legacy Flow Studio adapter disabled fail-closed in mock mode.",
        evidence: { observedAt: new Date().toISOString(), chargeStatus: "none_proven", proof: "no_send", summary: "legacy disabled" }
      };
    },
    async reconcile(_binding, evidence) {
      return { kind: "unknown", code: "SUBMIT_UNKNOWN", message: "Legacy reconcile requires P6", evidence };
    },
    async recoverDownload(_binding, evidence) {
      return { kind: "download_failed", code: "DOWNLOAD_FAILED", message: "Legacy download recovery disabled", evidence };
    },
    async stopLocal() {
      return { stopped: true, serverCancel: false };
    }
  };
}

import { execFile } from "node:child_process";
import { accessSync, constants, mkdirSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";
import { sha256Canonical } from "../creative/canonical-json.js";
import { redactSensitive } from "../infrastructure/redact.js";

const execFileAsync = promisify(execFile);

// Verified cap-guarded operations in gflow-cli 0.108.0 discovery fixtures:
// image t2i & video upscale lack --max-credits and remain disabled until verified.
const CAP_GUARDED_OPS = new Set(["t2v", "i2v", "r2v", "native_extend", "v2v_edit"]);
const ALL_OPS = ["t2i", "i2i", "t2v", "i2v", "r2v", "native_extend", "frame_chain", "v2v_edit", "upscale"];

export function buildArgvForOperation(snapshot, authorization) {
  if (!CAP_GUARDED_OPS.has(snapshot.operation)) {
    throw new Error(`CAPABILITY_UNSUPPORTED: operation '${snapshot.operation}' lacks verified --max-credits cap guard in gflow 0.108.0.`);
  }
  const needsReferences = snapshot.operation === "i2v" || snapshot.operation === "r2v";
  const base = [];
  if (snapshot.operation === "native_extend") {
    if (!snapshot.source?.externalMediaId) {
      throw new Error("INVALID_INPUT: native_extend requires externalMediaId in same Flow project.");
    }
    base.push("video", "extend", snapshot.source.externalMediaId, snapshot.prompt);
  } else if (snapshot.operation === "v2v_edit") {
    if (!snapshot.source?.externalMediaId) {
      throw new Error("INVALID_INPUT: v2v_edit requires source externalMediaId.");
    }
    base.push("video", "edit", snapshot.source.externalMediaId, snapshot.prompt);
  } else {
    base.push("video", snapshot.operation);
    if (!needsReferences) base.push(snapshot.prompt);
  }

  if (needsReferences) {
    const files = snapshot.referenceFiles ?? [];
    const approved = snapshot.inputs ?? [];
    if (!files.length || files.length !== approved.length ||
        files.some((file, index) => !file.path || !isAbsolute(file.path) || file.role !== approved[index].role)) {
      throw new Error("INVALID_INPUT: Google Flow requires the approved image references.");
    }
    if (snapshot.operation === "i2v") {
      const first = files.filter((file) => file.role === "first_frame");
      const last = files.filter((file) => file.role === "last_frame");
      if (first.length !== 1 || last.length > 1 || first.length + last.length !== files.length) {
        throw new Error("INVALID_INPUT: Google Flow I2V requires one first frame and optionally one last frame.");
      }
      base.push("--initial-frame", first[0].path);
      if (last.length) base.push("--end-frame", last[0].path);
    } else {
      const ingredients = new Set(["character", "background", "prop", "style"]);
      if (files.some((file) => !ingredients.has(file.role))) {
        throw new Error("INVALID_INPUT: Google Flow R2V requires image ingredients.");
      }
      for (const file of files) base.push("--ref", file.path);
    }
    if (snapshot.model) base.push("--model", snapshot.model);
    if (snapshot.targetDurationMs !== undefined) {
      const seconds = snapshot.targetDurationMs / 1000;
      if (!Number.isInteger(seconds) || seconds < 3 || seconds > 15) {
        throw new Error("INVALID_INPUT: Google Flow requires a whole-second duration between 3 and 15 seconds.");
      }
      base.push("--duration", String(seconds));
    }
    if (snapshot.count !== undefined) {
      if (!Number.isInteger(snapshot.count) || snapshot.count < 1 || snapshot.count > 4) {
        throw new Error("INVALID_INPUT: Google Flow video count must be 1–4.");
      }
      base.push("--count", String(snapshot.count));
    }
  }

  base.push(
    "--project", snapshot.binding.externalProjectId,
    "--profile", snapshot.binding.profileKey,
    "--max-credits", String(authorization.maxCredits),
    "--json"
  );
  if (snapshot.aspect) base.push("--aspect", snapshot.aspect);
  if (needsReferences) base.push("--", snapshot.prompt);
  return base;
}

export function createGflowEngineAdapter({ enabled = false, binPath = "", expectedVersion = "0.108.0", timeoutMs = 60000 } = {}) {
  const safeBin = binPath ? resolve(binPath) : "";

  function isBinExecutable() {
    if (!safeBin) return false;
    try {
      accessSync(safeBin, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  async function runSubprocess(argv, signal) {
    if (!isBinExecutable()) {
      throw new Error("CAPABILITY_UNAVAILABLE: gflow executable not found or not allowlisted.");
    }
    const sanitizedEnv = {
      PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
      HOME: process.env.HOME || "/tmp",
      NO_COLOR: "1",
      GFLOW_CLI_TELEMETRY: "0",
      ...(process.env.FAKE_GFLOW_MODE ? { FAKE_GFLOW_MODE: process.env.FAKE_GFLOW_MODE } : {})
    };
    return execFileAsync(safeBin, argv, {
      shell: false,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      encoding: "utf8",
      env: sanitizedEnv,
      signal
    });
  }

  return {
    id: "gflow",
    async discover() {
      if (!enabled) return { version: "disabled", ready: false, reason: "STUDIO_ENABLE_GFLOW=false" };
      if (!isBinExecutable()) return { version: "missing", ready: false, reason: "GFLOW_BIN not executable" };
      try {
        const { stdout } = await runSubprocess(["--version"]);
        const match = stdout.match(/(\d+\.\d+\.\d+)/);
        const version = match ? match[1] : stdout.trim();
        if (version !== expectedVersion) {
          return { version, ready: false, reason: `VERSION_MISMATCH: expected ${expectedVersion}, got ${version}` };
        }
        return { version, ready: true };
      } catch (err) {
        return { version: "error", ready: false, reason: String(redactSensitive(err.message)) };
      }
    },
    async sessionStatus(binding) {
      if (!enabled) return { ready: false, accountMatches: false, reason: "GFLOW disabled in mock mode" };
      return { ready: false, accountAlias: binding.profileKey, accountMatches: false, reason: "NOT_LIVETESTED: requires P6 read-only auth check" };
    },
    async capabilities(binding) {
      const modes = ALL_OPS.map((operation) => ({
        operation,
        status: enabled && CAP_GUARDED_OPS.has(operation) ? "conditional" : "unavailable",
        reason: !enabled
          ? "STUDIO_ENABLE_GFLOW=false (mock default)"
          : CAP_GUARDED_OPS.has(operation)
            ? "NOT_LIVETESTED: requires P6 account probe"
            : "No verified --max-credits cap guard in gflow 0.108.0",
        quoteGuard: CAP_GUARDED_OPS.has(operation),
        accountVerified: false
      }));
      const base = {
        schema: 1,
        engine: "gflow",
        version: expectedVersion,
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
        quoteId: `gflow-q-${snapshot.planId}`,
        planId: snapshot.planId,
        requestHash: snapshot.requestHash,
        status: "unknown",
        unit: "unknown",
        observedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        reason: "NOT_LIVETESTED: live quote requires authenticated P6 preflight"
      };
    },
    async execute(snapshot, authorization, _onEvent, signal) {
      const observedAt = new Date().toISOString();
      if (!enabled) {
        return {
          kind: "failed_safe",
          code: "CAPABILITY_UNAVAILABLE",
          message: "GFLOW adapter is disabled.",
          evidence: { observedAt, chargeStatus: "none_proven", proof: "no_send", summary: "adapter disabled" }
        };
      }
      let argv;
      try {
        argv = buildArgvForOperation(snapshot, authorization);
      } catch (err) {
        return {
          kind: "failed_safe",
          code: "INVALID_INPUT",
          message: err.message,
          evidence: { observedAt, chargeStatus: "none_proven", proof: "no_send", summary: "invalid pre-send args" }
        };
      }

      mkdirSync(authorization.stagingDir, { recursive: true });
      try {
        const { stdout } = await runSubprocess(argv, signal);
        let parsed;
        try {
          parsed = JSON.parse(stdout);
        } catch {
          return {
            kind: "unknown",
            code: "SUBMIT_UNKNOWN",
            message: "Malformed JSON stdout after gflow invocation; outcome uncertain.",
            evidence: { observedAt, chargeStatus: "unknown", proof: "ambiguous", summary: "malformed JSON stdout" }
          };
        }
        if (!parsed || typeof parsed !== "object" || parsed.status !== "ok") {
          return {
            kind: "unknown",
            code: "SUBMIT_UNKNOWN",
            message: "Unexpected JSON envelope from gflow; holding as UNKNOWN.",
            evidence: { observedAt, chargeStatus: "unknown", proof: "ambiguous", summary: "unexpected JSON envelope" }
          };
        }
        return {
          kind: "complete",
          artifacts: parsed.artifacts ?? [],
          evidence: {
            externalHandle: parsed.external_id,
            observedAt,
            chargeStatus: Number.isInteger(parsed.credits_charged) ? "confirmed" : "unknown",
            chargeAmount: Number.isInteger(parsed.credits_charged) ? parsed.credits_charged : undefined,
            proof: "final_result",
            summary: "gflow subprocess completed"
          }
        };
      } catch (err) {
        // Exit 36 on flow.google.com documented as pre-billing refusal; all other nonzero exits MUST be UNKNOWN (never assume free!)
        const exitCode = typeof err.code === "number" ? err.code : null;
        const stderr = String(redactSensitive(err.stderr || err.message || ""));
        if (exitCode === 36 || /POLICY_DENIED/.test(stderr)) {
          return {
            kind: "failed_safe",
            code: "PROVIDER_DENIED",
            message: "Provider refused request pre-accept (exit 36).",
            evidence: { rawCode: String(exitCode ?? "DENIED"), observedAt, chargeStatus: "unknown", proof: "provider_refusal", summary: stderr.slice(0, 200) }
          };
        }
        return {
          kind: "unknown",
          code: "SUBMIT_UNKNOWN",
          message: "Subprocess exited abnormally after invocation; charge status UNKNOWN (no auto-retry).",
          evidence: { rawCode: String(exitCode ?? "ERR"), observedAt, chargeStatus: "unknown", proof: "ambiguous", summary: stderr.slice(0, 200) }
        };
      }
    },
    async reconcile(_binding, evidence) {
      return {
        kind: "unknown",
        code: "SUBMIT_UNKNOWN",
        message: "Read-only gflow reconciliation requires P6 live catalog check.",
        evidence: { ...evidence, observedAt: new Date().toISOString() }
      };
    },
    async recoverDownload(_binding, evidence) {
      return {
        kind: "download_failed",
        code: "DOWNLOAD_FAILED",
        message: "Live download recovery disabled until P6.",
        evidence: { ...evidence, observedAt: new Date().toISOString() }
      };
    },
    async stopLocal() {
      return { stopped: true, serverCancel: false };
    }
  };
}

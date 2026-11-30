import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Canonical } from "../creative/canonical-json.js";

const ALL_OPS = ["t2i", "i2i", "t2v", "i2v", "r2v", "native_extend", "frame_chain", "v2v_edit", "upscale"];

// Minimal valid 1x1 PNG buffer for fast synthetic image fixtures
const SYNTHETIC_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex"
);

function generateSyntheticMp4(outPath, { durationSec = 2, width = 320, height = 180, color = "0x1d4ed8", freq = 440, ffmpegBin = "ffmpeg" } = {}) {
  execFileSync(
    ffmpegBin,
    [
      "-y",
      "-f", "lavfi", "-i", `color=c=${color}:s=${width}x${height}:r=30:d=${durationSec}`,
      "-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=48000:duration=${durationSec}`,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
      "-c:a", "aac", "-ar", "48000", "-shortest",
      outPath
    ],
    { shell: false, timeout: 30000, stdio: "ignore" }
  );
}

export function createMockEngineAdapter(options = {}) {
  const unsupported = new Set(options.unsupportedModes ?? []);
  const adapter = {
    id: "mock",
    invocationCount: 0,
    quoteAmount: options.quoteAmount ?? 5,
    quoteStatus: options.quoteStatus ?? "verified",
    actualCharge: options.actualCharge ?? null,
    outcome: options.outcome ?? "complete",
    outputKind: options.outputKind ?? "standalone",
    syntheticVideoRealFfmpeg: options.syntheticVideoRealFfmpeg ?? false,
    syntheticDurationSec: options.syntheticDurationSec ?? 2,
    async discover() {
      return { version: "mock-1.0.0", ready: true };
    },
    async sessionStatus(binding) {
      return { ready: true, accountAlias: `Mock(${binding.accountId})`, accountMatches: true };
    },
    async capabilities(binding) {
      const modes = ALL_OPS.map((operation) => ({
        operation,
        status: unsupported.has(operation) ? "unavailable" : "available",
        reason: unsupported.has(operation) ? "Disabled in mock fixture config" : undefined,
        quoteGuard: !unsupported.has(operation),
        accountVerified: true,
        models: operation.includes("i") && !operation.includes("v") ? ["mock-imagen"] : ["mock-veo"],
        durationsMs: [7000, 8000],
        aspects: ["16:9", "9:16"],
        maxRefs: 3,
        maxCount: 2,
        endFrame: true,
        refsWithFrames: false
      }));
      const base = {
        schema: 1,
        engine: "mock",
        version: "mock-1.0.0",
        bindingId: binding.id,
        host: "unknown",
        observedAt: new Date().toISOString(),
        source: "mock",
        modes,
        serverCancel: false,
        providerIdempotency: false
      };
      return { ...base, capabilityHash: sha256Canonical({ engine: base.engine, version: base.version, modes }) };
    },
    async quote(snapshot) {
      const now = Date.now();
      return {
        quoteId: `mock-q-${snapshot.planId}`,
        planId: snapshot.planId,
        requestHash: snapshot.requestHash,
        status: adapter.quoteStatus,
        unit: adapter.quoteStatus === "unknown" ? "unknown" : "credit",
        amount: adapter.quoteStatus === "unknown" ? undefined : adapter.quoteAmount,
        observedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 300_000).toISOString(),
        reason: adapter.quoteStatus === "unknown" ? "Simulated unknown quote" : undefined
      };
    },
    async execute(snapshot, authorization, onEvent) {
      adapter.invocationCount++;
      const observedAt = new Date().toISOString();
      const handle = `mock-handle-${authorization.attemptId}`;

      if (adapter.outcome === "provider_denied") {
        return {
          kind: "failed_safe",
          code: "PROVIDER_DENIED",
          message: "Mock pre-accept denial",
          evidence: { rawCode: "MOCK_DENIED", observedAt, chargeStatus: "none_proven", proof: "provider_refusal", summary: "denied pre-accept" }
        };
      }
      if (adapter.outcome === "ambiguous_submit") {
        return {
          kind: "unknown",
          code: "SUBMIT_UNKNOWN",
          message: "Simulated lost response after submit",
          evidence: { externalHandle: handle, observedAt, chargeStatus: "unknown", proof: "ambiguous", summary: "ambiguous response" }
        };
      }

      const chargeAmount = adapter.actualCharge ?? authorization.maxCredits;
      await onEvent({
        type: "accepted",
        evidence: { externalHandle: handle, observedAt, chargeStatus: "pending", proof: "accepted", summary: "mock accepted" }
      });

      if (adapter.outcome === "download_failed") {
        return {
          kind: "download_failed",
          code: "DOWNLOAD_FAILED",
          message: "Simulated download interruption after accept",
          evidence: { externalHandle: handle, observedAt, chargeStatus: "confirmed", chargeAmount, proof: "accepted", summary: "accepted but download failed" }
        };
      }

      mkdirSync(authorization.stagingDir, { recursive: true });
      const isImage = snapshot.operation === "t2i" || snapshot.operation === "i2i";
      const fileName = isImage ? `${authorization.attemptId}.png` : `${authorization.attemptId}.mp4`;
      const outPath = join(authorization.stagingDir, fileName);

      if (isImage) {
        writeFileSync(outPath, SYNTHETIC_PNG);
      } else if (adapter.syntheticVideoRealFfmpeg) {
        const durSec = snapshot.operation === "native_extend" ? 7 : Math.max(1, Math.min(adapter.syntheticDurationSec, Math.round((snapshot.targetDurationMs ?? adapter.syntheticDurationSec * 1000) / 1000)));
        const isPortrait = snapshot.aspect === "9:16";
        const palette = {
          t2v: "0x1d4ed8",
          i2v: "0x2459a5",
          r2v: "0x086d63",
          native_extend: "0x087545",
          frame_chain: "0x0f766e",
          v2v_edit: "0x9a5b05",
          upscale: "0x059669"
        };
        generateSyntheticMp4(outPath, {
          durationSec: Math.min(durSec, 8),
          width: isPortrait ? 180 : 320,
          height: isPortrait ? 320 : 180,
          color: palette[snapshot.operation] || "0x1d4ed8",
          freq: 400 + (adapter.invocationCount % 10) * 35
        });
      } else {
        // Lightweight valid ftyp MP4 header bytes for fast unit/integration tests
        writeFileSync(outPath, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d]));
      }

      const kind = snapshot.operation === "native_extend"
        ? (adapter.outputKind === "standalone" ? "continuation_only" : adapter.outputKind)
        : "standalone";

      return {
        kind: "complete",
        artifacts: [{
          controlledRelativePath: fileName,
          externalMediaId: handle,
          outputKind: kind,
          expectedMime: isImage ? "image/png" : "video/mp4"
        }],
        evidence: {
          externalHandle: handle,
          observedAt,
          chargeStatus: "confirmed",
          chargeAmount,
          proof: "final_result",
          summary: "mock generation complete"
        }
      };
    },
    async reconcile(_binding, evidence) {
      return {
        kind: "unknown",
        code: "SUBMIT_UNKNOWN",
        message: "Mock read-only reconcile requires explicit operator resolution",
        evidence: { ...evidence, observedAt: new Date().toISOString() }
      };
    },
    async recoverDownload(_binding, evidence, stagingDir) {
      mkdirSync(stagingDir, { recursive: true });
      const fileName = `recovered-${Date.now()}.mp4`;
      writeFileSync(
        join(stagingDir, fileName),
        Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d])
      );
      return {
        kind: "complete",
        artifacts: [{
          controlledRelativePath: fileName,
          externalMediaId: evidence.externalHandle,
          outputKind: "standalone",
          expectedMime: "video/mp4"
        }],
        evidence: { ...evidence, observedAt: new Date().toISOString(), proof: "final_result", summary: "recovered existing artifact without re-render" }
      };
    },
    async stopLocal() {
      return { stopped: true, serverCancel: false };
    }
  };
  return adapter;
}

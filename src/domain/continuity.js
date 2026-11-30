import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DomainError } from "./errors.js";
import { ingestAssetBuffer, probeMediaFile, resolveWorkspacePath } from "./assets.js";

export async function validateNativeExtendSource(
  db,
  { projectId, sourceTakeId, bindingId, engineRouter = null }
) {
  const take = db
    .prepare(
      `SELECT t.*, s.scene_id, sc.project_id, a.duration_ms, a.metadata_json AS asset_metadata_json, rp.binding_id AS job_binding_id
       FROM takes t
       JOIN shots s ON s.id = t.shot_id
       JOIN scenes sc ON sc.id = s.scene_id
       JOIN assets a ON a.id = t.asset_id
       LEFT JOIN jobs j ON j.id = t.job_id
       LEFT JOIN approvals ap ON ap.id = j.approval_id
       LEFT JOIN render_plans rp ON rp.id = ap.plan_id
       WHERE t.id = ?`
    )
    .get(sourceTakeId);

  if (!take) {
    return { compatible: false, reasonCode: "SOURCE_TAKE_NOT_FOUND", message: `Source take '${sourceTakeId}' not found.` };
  }
  if (take.project_id !== projectId) {
    return {
      compatible: false,
      reasonCode: "PROJECT_MISMATCH",
      message: "Source take belongs to a different project; Native Extend requires same-project media."
    };
  }

  const binding = db.prepare("SELECT * FROM provider_projects WHERE id = ?").get(bindingId);
  if (!binding || binding.project_id !== projectId) {
    return {
      compatible: false,
      reasonCode: "BINDING_MISMATCH",
      message: "Target project binding does not match this project."
    };
  }

  const assetMeta = JSON.parse(take.asset_metadata_json || "{}");
  const paRow = db
    .prepare("SELECT external_id FROM provider_assets WHERE provider_project_id = ? AND asset_id = ?")
    .get(bindingId, take.asset_id);
  const sourceBindingId = take.job_binding_id || assetMeta.bindingId || (paRow ? bindingId : null);
  const providerMediaId = paRow?.external_id || assetMeta.providerMediaId || assetMeta.externalMediaId || null;

  if (!sourceBindingId || sourceBindingId !== bindingId) {
    return {
      compatible: false,
      reasonCode: "BINDING_MISMATCH",
      message: "Source take is not bound to the same Flow account/project binding.",
      fallbackAction: "frame_chain"
    };
  }
  if (!providerMediaId) {
    return {
      compatible: false,
      reasonCode: "MISSING_PROVIDER_MEDIA_ID",
      message: "Source take lacks a verified provider media handle for Native Extend.",
      fallbackAction: "frame_chain"
    };
  }
  if (take.output_kind === "unknown") {
    return {
      compatible: false,
      reasonCode: "UNKNOWN_OUTPUT_KIND",
      message: "Source take output_kind is unknown; cannot safely compute continuation.",
      fallbackAction: "frame_chain"
    };
  }

  if (engineRouter) {
    const cap = await engineRouter.capabilities(binding);
    const modeCap = Array.isArray(cap?.modes)
      ? cap.modes.find((m) => m.operation === "native_extend")
      : cap?.modes?.native_extend;
    if (!modeCap || (modeCap.status !== "available" && modeCap.status !== "supported")) {
      return {
        compatible: false,
        reasonCode: "CAPABILITY_UNKNOWN",
        message: "Native Extend belum terverifikasi atau tidak tersedia pada akun/engine ini.",
        fallbackAction: "frame_chain"
      };
    }
  }

  return {
    compatible: true,
    engine: binding.engine,
    bindingId: binding.id,
    sourceTakeId: take.id,
    sourceAssetId: take.asset_id,
    providerMediaId,
    outputKind: take.output_kind,
    actualDurationMs: take.duration_ms ?? null,
    hopLimit: 1
  };
}

export function extractLastFrame({
  videoPath,
  outputPngPath,
  workspaceRoot,
  ffmpegBin = "ffmpeg",
  ffprobeBin = "ffprobe"
}) {
  const safeIn = resolveWorkspacePath(workspaceRoot, videoPath);
  const safeOut = resolveWorkspacePath(workspaceRoot, outputPngPath);
  if (!existsSync(safeIn)) {
    throw new DomainError("NOT_FOUND", `Source video '${videoPath}' does not exist.`, 404);
  }
  mkdirSync(dirname(safeOut), { recursive: true });

  // Extract actual decoded last frame using -sseof -0.15; fallback to first frame for ultra-short clips
  try {
    execFileSync(
      ffmpegBin,
      ["-y", "-sseof", "-0.15", "-i", safeIn, "-update", "1", "-frames:v", "1", safeOut],
      { shell: false, timeout: 30000, stdio: ["ignore", "pipe", "pipe"] }
    );
  } catch {
    execFileSync(
      ffmpegBin,
      ["-y", "-i", safeIn, "-update", "1", "-frames:v", "1", safeOut],
      { shell: false, timeout: 30000, stdio: ["ignore", "pipe", "pipe"] }
    );
  }

  if (!existsSync(safeOut) || statSync(safeOut).size === 0) {
    execFileSync(
      ffmpegBin,
      ["-y", "-i", safeIn, "-update", "1", "-frames:v", "1", safeOut],
      { shell: false, timeout: 30000, stdio: ["ignore", "pipe", "pipe"] }
    );
  }

  const bytes = readFileSync(safeOut);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const probe = probeMediaFile(safeOut, ffprobeBin);
  return {
    path: safeOut,
    bytes: bytes.length,
    sha256,
    width: probe.width,
    height: probe.height
  };
}

export function prepareFrameChainDraft(
  db,
  { projectId, sourceTakeId, workspaceRoot, ffmpegBin = "ffmpeg", ffprobeBin = "ffprobe" }
) {
  const take = db
    .prepare(
      `SELECT t.*, sc.project_id, a.id AS asset_id, a.relative_path, a.kind
       FROM takes t
       JOIN shots s ON s.id = t.shot_id
       JOIN scenes sc ON sc.id = s.scene_id
       JOIN assets a ON a.id = t.asset_id
       WHERE t.id = ?`
    )
    .get(sourceTakeId);

  if (!take || take.project_id !== projectId) {
    throw new DomainError("NOT_FOUND", `Source take '${sourceTakeId}' not found in project '${projectId}'.`, 404);
  }
  if (take.kind !== "video") {
    throw new DomainError("INVALID_INPUT", "Frame Chaining requires a video take as source.", 400);
  }

  const tmpRel = join("projects", projectId, "derived", `last-frame-${sourceTakeId}.png`);
  const extracted = extractLastFrame({
    videoPath: take.relative_path,
    outputPngPath: tmpRel,
    workspaceRoot,
    ffmpegBin,
    ffprobeBin
  });

  const pngBuffer = readFileSync(extracted.path);
  const ingested = ingestAssetBuffer(db, {
    workspaceRoot,
    projectId,
    buffer: pngBuffer,
    filename: `last-frame-${sourceTakeId}.png`,
    declaredMime: "image/png",
    origin: "derived",
    sourceAssetId: take.asset_id,
    metadata: {
      derivedFromTakeId: take.id,
      extractionMethod: "ffmpeg_decoded_last_frame",
      continuityMode: "frame_chain"
    },
    ffprobeBin
  });

  return {
    mode: "frame_chain",
    nextOperation: "i2v",
    sourceTakeId: take.id,
    sourceAssetId: take.asset_id,
    derivedAsset: ingested.asset,
    deduplicated: ingested.deduplicated,
    audioCaveat:
      "Frame Chaining menggunakan frame terakhir sebagai input I2V baru. Audio asli tidak diteruskan otomatis dan memerlukan persetujuan render terpisah."
  };
}

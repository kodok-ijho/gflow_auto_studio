import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, fsyncSync, lstatSync, mkdirSync, openSync, closeSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { DomainError, nowIso, withTransaction } from "./errors.js";
import { getProject } from "./projects.js";

const ALLOWED_SIGNATURES = [
  { mime: "image/png", kind: "image", ext: ".png", match: (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { mime: "image/jpeg", kind: "image", ext: ".jpg", match: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/webp", kind: "image", ext: ".webp", match: (b) => b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP" },
  { mime: "image/gif", kind: "image", ext: ".gif", match: (b) => b.length >= 6 && (b.toString("ascii", 0, 6) === "GIF87a" || b.toString("ascii", 0, 6) === "GIF89a") },
  { mime: "video/mp4", kind: "video", ext: ".mp4", match: (b) => b.length >= 12 && b.toString("ascii", 4, 8) === "ftyp" },
  { mime: "audio/wav", kind: "audio", ext: ".wav", match: (b) => b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WAVE" },
  { mime: "audio/mpeg", kind: "audio", ext: ".mp3", match: (b) => b.length >= 3 && (b.toString("ascii", 0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) },
  { mime: "text/vtt", kind: "caption", ext: ".vtt", match: (b) => b.toString("utf8", 0, 16).trimStart().startsWith("WEBVTT") },
  { mime: "application/x-subrip", kind: "caption", ext: ".srt", match: (b) => /^\s*1\r?\n\d{2}:\d{2}:\d{2},\d{3}\s+-->/.test(b.toString("utf8", 0, 128)) }
];

export function detectAssetSignature(buffer, declaredMime = "") {
  for (const sig of ALLOWED_SIGNATURES) {
    if (sig.match(buffer)) {
      if (declaredMime && declaredMime.split("/")[0] !== sig.mime.split("/")[0] && sig.kind !== "caption") {
        throw new DomainError("INVALID_MIME", `Declared MIME '${declaredMime}' does not match detected '${sig.mime}'.`, 400);
      }
      return sig;
    }
  }
  throw new DomainError("INVALID_MIME", `Unsupported or invalid file signature (declared MIME: '${declaredMime || "none"}').`, 400);
}

export function resolveWorkspacePath(workspaceRoot, relPath) {
  if (!relPath || typeof relPath !== "string" || relPath.includes("\0")) {
    throw new DomainError("INVALID_PATH", "Invalid relative workspace path.", 400);
  }
  const canonicalRoot = realpathSync(workspaceRoot);
  const candidate = resolve(canonicalRoot, relPath);
  if (candidate !== canonicalRoot && !candidate.startsWith(canonicalRoot + sep)) {
    throw new DomainError("PATH_TRAVERSAL", `Path traversal outside workspace rejected: '${relPath}'.`, 403);
  }
  if (existsSync(candidate)) {
    const stat = lstatSync(candidate);
    if (stat.isSymbolicLink()) {
      const targetReal = realpathSync(candidate);
      if (targetReal !== canonicalRoot && !targetReal.startsWith(canonicalRoot + sep)) {
        throw new DomainError("SYMLINK_ESCAPE", `Symlink escape outside workspace rejected: '${relPath}'.`, 403);
      }
      throw new DomainError("SYMLINK_FORBIDDEN", `Symlinks are not permitted inside workspace: '${relPath}'.`, 403);
    }
  }
  return candidate;
}

export function probeMediaFile(filePath, ffprobeBin = "ffprobe") {
  try {
    const out = execFileSync(
      ffprobeBin,
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath],
      { shell: false, timeout: 15000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    );
    const parsed = JSON.parse(out);
    const vStream = (parsed.streams ?? []).find((s) => s.codec_type === "video");
    const durationSec = Number.parseFloat(parsed.format?.duration ?? vStream?.duration ?? "0");
    return {
      durationMs: Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec * 1000) : null,
      width: vStream?.width ? Number(vStream.width) : null,
      height: vStream?.height ? Number(vStream.height) : null,
      hasAudio: (parsed.streams ?? []).some((s) => s.codec_type === "audio"),
      codec: vStream?.codec_name ?? null
    };
  } catch {
    return { durationMs: null, width: null, height: null, hasAudio: false, codec: null };
  }
}

export function ingestAssetBuffer(
  db,
  {
    workspaceRoot,
    projectId,
    buffer,
    filename = "asset",
    declaredMime = "",
    origin = "import",
    maxBytes = 500 * 1024 * 1024,
    sourceAssetId = null,
    metadata = {},
    ffprobeBin = "ffprobe"
  }
) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new DomainError("INVALID_INPUT", "Asset buffer must be non-empty.", 400);
  }
  if (buffer.length > maxBytes) {
    throw new DomainError("FILE_TOO_LARGE", `Asset size (${buffer.length} bytes) exceeds limit (${maxBytes} bytes).`, 413);
  }
  const sig = detectAssetSignature(buffer, declaredMime);
  const sha256 = createHash("sha256").update(buffer).digest("hex");

  getProject(db, projectId);
  const existing = db.prepare("SELECT * FROM assets WHERE project_id = ? AND sha256 = ?").get(projectId, sha256);
  if (existing) {
    return { deduplicated: true, asset: existing };
  }

  const ext = extname(filename).toLowerCase() === sig.ext ? sig.ext : sig.ext;
  const relDir = join("projects", projectId, origin === "derived" ? "derived" : origin === "export" ? "exports" : "originals");
  const absDir = resolveWorkspacePath(workspaceRoot, relDir);
  mkdirSync(absDir, { recursive: true });

  const assetId = randomUUID();
  const storedName = origin === "import" || origin === "generate" || origin === "mock" ? `${sha256}${ext}` : `${assetId}${ext}`;
  const relPath = join(relDir, storedName).split(sep).join("/");
  const absPath = resolveWorkspacePath(workspaceRoot, relPath);
  const tmpPath = `${absPath}.${randomUUID()}.tmp`;

  // Atomic staged write + fsync + rename
  writeFileSync(tmpPath, buffer);
  const fd = openSync(tmpPath, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, absPath);

  const probe = sig.kind === "video" || sig.kind === "audio" || sig.kind === "image"
    ? probeMediaFile(absPath, ffprobeBin)
    : { durationMs: null, width: null, height: null, hasAudio: false, codec: null };

  const ts = nowIso();
  const mergedMeta = {
    ...metadata,
    originalFilename: filename.replace(/[^\w.-]+/g, "_"),
    hasAudio: probe.hasAudio,
    codec: probe.codec
  };

  withTransaction(db, () => {
    db.prepare(
      "INSERT INTO assets(id, project_id, kind, origin, sha256, relative_path, mime, bytes, duration_ms, width, height, source_asset_id, metadata_json, archived_at, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)"
    ).run(
      assetId,
      projectId,
      sig.kind,
      origin,
      sha256,
      relPath,
      sig.mime,
      buffer.length,
      probe.durationMs,
      probe.width,
      probe.height,
      sourceAssetId,
      JSON.stringify(mergedMeta),
      ts
    );
  });

  const asset = db.prepare("SELECT * FROM assets WHERE id = ?").get(assetId);
  return { deduplicated: false, asset, absolutePath: absPath, relativePath: relative(workspaceRoot, absPath) };
}

export function createCharacter(db, { projectId, name, description = "", voicePreference = null }) {
  return withTransaction(db, () => {
    getProject(db, projectId);
    if (!name || !name.trim()) throw new DomainError("INVALID_INPUT", "Character name is required.", 400);
    const id = randomUUID();
    const ts = nowIso();
    db.prepare(
      "INSERT INTO characters(id, project_id, name, description, voice_preference, version, archived_at, created_at) VALUES(?, ?, ?, ?, ?, 1, NULL, ?)"
    ).run(id, projectId, name.trim(), description, voicePreference, ts);
    return db.prepare("SELECT * FROM characters WHERE id = ?").get(id);
  });
}

export function attachCharacterRef(db, { projectId, characterId, assetId, role = "character", ordinal = 0 }) {
  return withTransaction(db, () => {
    const char = db.prepare("SELECT * FROM characters WHERE id = ?").get(characterId);
    if (!char || char.project_id !== projectId) {
      throw new DomainError("NOT_FOUND", `Character '${characterId}' not found in project '${projectId}'.`, 404);
    }
    const asset = db.prepare("SELECT * FROM assets WHERE id = ?").get(assetId);
    if (!asset || asset.project_id !== projectId) {
      throw new DomainError("FORBIDDEN", `Asset '${assetId}' does not belong to same project '${projectId}'.`, 403);
    }
    db.prepare(
      "INSERT OR REPLACE INTO character_refs(character_id, asset_id, role, ordinal) VALUES(?, ?, ?, ?)"
    ).run(characterId, assetId, role, ordinal);
    db.prepare("UPDATE characters SET version = version + 1 WHERE id = ?").run(characterId);
    return db.prepare("SELECT * FROM characters WHERE id = ?").get(characterId);
  });
}

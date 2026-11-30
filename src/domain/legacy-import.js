import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { DomainError, nowIso, withTransaction } from "./errors.js";
import { createProject } from "./projects.js";
import { createScene, createShot } from "./boards.js";
import { attachCharacterRef, createCharacter, ingestAssetBuffer } from "./assets.js";

const KNOWN_BOARD_KEYS = new Set(["title", "aspect_ratio", "style", "style_preset", "script", "cast", "locations", "props", "scenes", "flow_projects"]);

function resolveSafeLegacyAsset(sourceDir, relPath) {
  if (!relPath || typeof relPath !== "string" || relPath.includes("\0")) return null;
  if (relPath.startsWith("asset:")) return { externalPlaceholder: relPath };
  const canonicalDir = realpathSync(sourceDir);
  const candidate = resolve(canonicalDir, relPath);
  if (!candidate.startsWith(canonicalDir + sep)) {
    throw new DomainError("INVALID_REF", `Legacy reference escapes source directory: '${relPath}'.`, 400);
  }
  if (!existsSync(candidate)) {
    throw new DomainError("INVALID_REF", `Legacy reference file missing: '${relPath}'.`, 400);
  }
  return { absPath: candidate };
}

export function importLegacyStoryboard(db, { workspaceRoot, boardPath, dryRun = false }) {
  const rawBytes = readFileSync(boardPath);
  const sourceHash = createHash("sha256").update(rawBytes).digest("hex");
  const board = JSON.parse(rawBytes.toString("utf8"));
  const sourceDir = dirname(resolve(boardPath));

  const skippedFields = Object.keys(board).filter((k) => !KNOWN_BOARD_KEYS.has(k));
  const errors = [];
  const assetPlans = [];

  for (const member of board.cast ?? []) {
    if (member.image) {
      try {
        const resolved = resolveSafeLegacyAsset(sourceDir, member.image);
        if (resolved?.absPath) assetPlans.push({ kind: "cast", name: member.name, absPath: resolved.absPath });
      } catch (err) {
        errors.push(err.message);
      }
    }
  }
  for (const loc of board.locations ?? []) {
    if (loc.image) {
      try {
        const resolved = resolveSafeLegacyAsset(sourceDir, loc.image);
        if (resolved?.absPath) assetPlans.push({ kind: "location", name: loc.name, absPath: resolved.absPath });
      } catch (err) {
        errors.push(err.message);
      }
    }
  }

  if (dryRun) {
    return {
      dryRun: true,
      valid: errors.length === 0,
      sourceHash,
      errors,
      skippedFields,
      plannedShots: (board.scenes ?? []).length,
      plannedAssets: assetPlans.length
    };
  }

  if (errors.length > 0) {
    throw new DomainError("INVALID_LEGACY_IMPORT", `Legacy storyboard has invalid references: ${errors.join("; ")}`, 400);
  }

  const existingJournal = db.prepare("SELECT * FROM import_journal WHERE source_hash = ?").get(sourceHash);
  if (existingJournal) {
    return {
      dryRun: false,
      replayed: true,
      projectId: existingJournal.project_id,
      sourceHash,
      skippedFields
    };
  }

  const aspect = board.aspect_ratio === "9:16" ? "9:16" : "16:9";
  const project = createProject(db, {
    title: board.title || "Imported Legacy Project",
    aspect,
    script: board.script || ""
  });

  const charByName = new Map();
  let importedAssets = 0;

  for (const member of board.cast ?? []) {
    const desc = [member.physical, member.clothing, member.look].filter(Boolean).join(", ");
    const char = createCharacter(db, { projectId: project.id, name: member.name, description: desc });
    charByName.set(member.name, char);
    if (member.image) {
      const resolved = resolveSafeLegacyAsset(sourceDir, member.image);
      if (resolved?.absPath) {
        const ingested = ingestAssetBuffer(db, {
          workspaceRoot,
          projectId: project.id,
          buffer: readFileSync(resolved.absPath),
          filename: member.image,
          origin: "import"
        });
        if (!ingested.deduplicated) importedAssets++;
        attachCharacterRef(db, { projectId: project.id, characterId: char.id, assetId: ingested.asset.id, role: "character", ordinal: 0 });
      }
    }
  }

  const scene = createScene(db, { projectId: project.id, title: "Imported Scene 1", script: board.script || "" });
  let importedShots = 0;
  const sortedScenes = [...(board.scenes ?? [])].sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  for (const item of sortedScenes) {
    const refs = [];
    for (const refName of item.references ?? []) {
      const char = charByName.get(refName);
      if (char) refs.push({ characterId: char.id, role: "character" });
    }
    createShot(db, {
      projectId: project.id,
      sceneId: scene.id,
      title: `Scene ${item.number ?? importedShots + 1}`,
      operation: refs.length > 0 ? "r2v" : "t2v",
      prompt: item.prompt || item.visual || "",
      params: { legacyNumber: item.number, style: board.style, stylePreset: board.style_preset },
      refs
    });
    importedShots++;
  }

  withTransaction(db, () => {
    db.prepare("INSERT INTO import_journal(source_hash, project_id, created_at) VALUES(?, ?, ?)").run(
      sourceHash,
      project.id,
      nowIso()
    );
  });

  return {
    dryRun: false,
    replayed: false,
    projectId: project.id,
    sourceHash,
    importedShots,
    importedAssets,
    skippedFields
  };
}

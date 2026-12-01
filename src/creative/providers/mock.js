import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const SAMPLE_PLAN = JSON.parse(
  readFileSync(resolve(REPO_ROOT, "examples/story-plan.example.json"), "utf8")
);

function buildShotDurations(targetMs) {
  const clamped = Math.max(4000, Math.min(1800000, Math.round(targetMs)));
  if (clamped === 31000) return [8000, 7000, 8000, 8000];
  const count = Math.max(4, Math.min(40, Math.round(clamped / 8000)));
  const base = Math.floor(clamped / count);
  const durations = new Array(count).fill(base);
  durations[count - 1] += clamped - base * count;
  return durations;
}

function buildPlanFromBrief(brief) {
  const isCanonicalSample =
    brief.title === SAMPLE_PLAN.title &&
    brief.target_duration_ms === SAMPLE_PLAN.target_duration_ms &&
    brief.aspect === SAMPLE_PLAN.aspect &&
    brief.language === SAMPLE_PLAN.language;

  if (isCanonicalSample) {
    return JSON.parse(JSON.stringify(SAMPLE_PLAN));
  }

  const title = (brief.title && brief.title.trim()) || "Cerita Mock Studio";
  const aspect = brief.aspect || "16:9";
  const language = brief.language || "id-ID";
  const targetMs = brief.target_duration_ms || 31000;
  const durations = buildShotDurations(targetMs);

  const modes = ["r2v", "native_extend", "frame_chain", "i2v"];
  const shots = durations.map((dur, idx) => {
    const mode = idx < modes.length ? modes[idx] : idx % 2 === 0 ? "r2v" : "i2v";
    const id = `shot_${idx + 1}`;
    const prevId = idx > 0 ? `shot_${idx}` : undefined;
    const refs =
      mode === "native_extend"
        ? [{ role: "source_video", description: "Selected prior take in same Flow project" }]
        : mode === "frame_chain" || mode === "i2v"
          ? [{ role: "first_frame", description: "Extracted last frame or selected keyframe after review" }]
          : [
              { role: "character", description: "Selected character reference after generation/import", draft_entity_id: "char_lead" },
              { role: "background", description: "Selected environment reference", draft_entity_id: "env_main" }
            ];
    return {
      id,
      title: `Shot ${idx + 1}`,
      ordinal: idx,
      duration_ms: dur,
      framing: idx === 0 ? "wide shot" : "medium shot",
      camera: idx === 0 ? "Wide static camera" : idx === 1 ? "Continue camera motion" : "Tracking camera",
      action: `Beat ${idx + 1}: ${brief.prompt.slice(0, 120)}`,
      visuals: "Consistent fictional protagonist, wardrobe, and natural lighting.",
      audio: {
        dialogue: "",
        narration: idx === durations.length - 1 ? `${title} — penutup narasi.` : "",
        ambient: "Natural room and environmental ambience"
      },
      prompt: `Cinematic realistic scene (${aspect}). Beat ${idx + 1}: ${brief.prompt.slice(0, 200)}. Maintain consistent fictional character and setting.`,
      storyboard_image_prompt: `Storyboard still (${aspect}): Beat ${idx + 1} of ${title}.`,
      mode_suggestion: mode,
      character_ids: ["char_lead"],
      environment_ids: ["env_main"],
      ...(mode === "native_extend" || mode === "frame_chain" ? { source_shot_id: prevId } : {}),
      reference_requirements: refs
    };
  });

  return {
    schema_version: 1,
    title,
    synopsis: `Ringkasan cerita berdasarkan brief: ${brief.prompt.slice(0, 240)}`,
    story_beats: shots.map((_, i) => `Beat ${i + 1}`),
    script: `Naskah lengkap untuk ${title}. ${brief.prompt.slice(0, 400)}`,
    aspect,
    target_duration_ms: targetMs,
    language,
    characters: [
      {
        id: "char_lead",
        name: "Tokoh Utama Mock",
        appearance: "Karakter fiktif ramah dengan detail konsisten",
        wardrobe: "Busana kasual biru sederhana tanpa logo",
        personality: "Tenang dan komunikatif",
        voice: `Suara narator ${language}, hangat; referensi suara belum dipilih`,
        character_sheet_prompt: "Cinematic realistic fictional lead character, neutral backdrop, front/side/rear turnaround sheet."
      }
    ],
    environments: [
      {
        id: "env_main",
        name: "Lokasi Utama Mock",
        description: "Set fiktif utama dengan pencahayaan konsisten",
        lighting: "soft warm natural light",
        props: ["properti utama"],
        image_prompt: `Wide reference photo of fictional main set (${aspect}), soft natural lighting.`
      }
    ],
    scenes: [
      {
        id: "scene_1",
        title: "Adegan Utama",
        ordinal: 0,
        summary: `Adegan utama untuk ${title}`,
        shots
      }
    ],
    assumptions: ["Asset IDs are draft placeholders; references not yet generated."],
    warnings: ["Mock creative plan generated locally without external calls; verify live capabilities before production."]
  };
}

function applyScopedMockRefine(priorPlan, { section, targetShotId, lockedFields = [], instructions = "" }) {
  const next = JSON.parse(JSON.stringify(priorPlan));
  const locked = new Set(lockedFields);
  const note = (instructions && instructions.trim()) || "refined";

  if (!section || section === "storyboard" || section === "production") {
    const shot = targetShotId
      ? next.scenes?.flatMap((scene) => scene.shots).find((item) => item.id === targetShotId)
      : next.scenes?.[0]?.shots?.[0];
    if (!locked.has("scenes") && shot) shot.title = `${shot.title} (${note.slice(0, 24)})`;
  } else if (section === "story") {
    if (!locked.has("synopsis")) {
      next.synopsis = `${next.synopsis} [${note.slice(0, 40)}]`;
    }
  } else if (section === "characters") {
    if (!locked.has("characters") && next.characters?.[0]) {
      next.characters[0].personality = `${next.characters[0].personality} (${note.slice(0, 24)})`;
    }
  } else if (section === "environments") {
    if (!locked.has("environments") && next.environments?.[0]) {
      next.environments[0].lighting = `${next.environments[0].lighting}, ${note.slice(0, 24)}`;
    }
  }
  return next;
}

export function createMockCreativeAdapter() {
  return {
    id: "mock",
    models: ["mock-story-v1"],
    requiresRemoteConsent: false,
    isLocal: true,
    isFlowAgent: false,

    async generate({ brief, priorPlan = null, section = null, targetShotId = null, lockedFields = [], instructions = "", now }) {
      const plan = priorPlan
        ? applyScopedMockRefine(priorPlan, { section, targetShotId, lockedFields, instructions })
        : buildPlanFromBrief(brief);

      return {
        kind: "proposal",
        rawStructuredJson: plan,
        usage: {
          status: "estimated",
          inputTokens: Math.ceil(JSON.stringify(brief).length / 4),
          outputTokens: Math.ceil(JSON.stringify(plan).length / 4)
        },
        evidence: {
          state: "complete",
          observedAt: now || new Date().toISOString(),
          redactedSummary: "Deterministic local mock story plan generated (0 outbound calls)."
        }
      };
    }
  };
}

# Production workflow and media pipeline

## 1. Film lifecycle
Brief/manual material → Full AI / Manual / Hybrid → AI Story Studio Proposal → Review/refine/apply → Assets → Board → Generate stills (optional) → Generate shots → Review takes → Assemble timeline → Audio/captions → Export → Archive/backup. Local project can operate fully in mock mode. Agents propose structured drafts; operator approves spending and final take selection.

## 2. Storyboard contract
Each scene has ordered shots, title/brief/narration; each shot has immutable revision:
- prompt (exact text; optional negative prompt only if provider supports); style, aspect, desired duration_ms, model preference, count (default 1), mode.
- local reference asset IDs, role (character/background/prop/style/first_frame/last_frame/source_video/audio), order, character version.
- continuity source: prior selected take ID + source mode, not just scene index; dependency unresolved until chosen.
- audio plan: use generated audio yes/no; narration text, voice preference, music asset (optional).
- preview thumbnails, expected output; state independent from job.
Import example in examples/storyboard.example.json. IDs in example are local draft identifiers; importer maps them to UUIDs, validates all references, and never triggers generation. If references have placeholders, mark shot blocked until media supplied. No direct user prompt execution.

## 3. Mode guidance
| Mode | Use | Constraints |
|---|---|---|
| T2V | establishing shot, new subject | no refs if text-only |
| I2V | exact first frame; optional last | local image(s) required; no ingredient mix unless verified |
| R2V | consistent identity, props | ref count/role determined by provider account/model |
| Native Extend | continuous camera/motion from previous video | same provider project/source handle, supported native mode, quote gate per hop |
| Frame Chaining | continue when native unavailable or creative cut | extract last frame, I2V, different quality/audio continuity; explicit selection |
| V2V edit | adjust existing take, style/weather | original preserved; source cap/time |
| Image generation | keyframes, characters, B-roll still | quota/credits checked |
All modes allow preview/proposal, no automatic cost. UI can recommend based on constraints (e.g. native extend vs chain), but no silent routing after approval. 
For a 1-minute story, plan 8 or more shots as rough budget; actual duration is measured per take. Native output extension might be continuation-only or combined. Store `output_kind` and timeline trim accordingly, reject ambiguous assembly until manually clarified.

## 4. Example prior project (illustration)
School video environmental message:
| Shot | Instruction | Mode | Source |
|---|---|---|---|
| 01 | Wide morning porch, boy notices litter | R2V | reference character, porch |
| 02 | Boy bends and picks up plastic | Native Extend | selected Shot 01 take (same provider) |
| 03 | Boy walks to bin and drops plastic | Native Extend or I2V chaining (explicit draft) | selected prior take |
| 04 | Medium shot, friendly closing message | I2V / R2V | chosen keyframe or character |
Each shot reviewed independently; if shot 02 fails, future dependency blocked; create new plan only after resolution. Use actual media lengths instead of assuming all 8s. Child actor/reference media requires appropriate permission and handling; avoid exposing identities in logs/exports not needed.

## 5. Local media pipeline
- Ingest original immutable. Store SHA-256, byte count, duration, width/height, rotation/codec/audio, frame rate (rational), origin and rights note. Proxy thumbnail/transcode derived, never substitute source by default.
- Timeline video track order explicit. Clip in/out milliseconds, trim valid (0 <= in < out <= source actual duration); offset computed cumulatively for v1. Gap/overlap disallowed unless explicit feature; source combined extend not double-appended.
- Extract last frame from decoded video (not blindly metadata minus 1 frame); ffprobe for duration, robust seek and verify resulting image; test VFR and rotated media.
- Normalize each clip to output aspect/fps and audio format: fit contain or crop based on explicit setting; default preserve frame via letterbox/pillarbox; sample aspect ratio 1; FFmpeg H.264 + AAC, yuv420p, 48 kHz audio, fps 30 default. Add silent audio if missing; do not infer audio continuity. Re-encode when needed, stream-copy only if validated compatible. Avoid freeze padding known issue; trim true media boundaries.
- Mixing: original clip audio toggle, narration, optional music from user-provided/rightfully licensed assets; numeric dB controls, safe mix/limiter and fade. Kokoro local TTS optional model download and license, locale voice support checked. Whisper local captions optional dependency/model, no cloud by default. Editable text/timings; SRT/VTT export, optional burn-in (font support).
- Export preset: 1080p landscape (1920x1080), portrait (1080x1920); 720p equivalents, preview 540p, fps 24/25/30 explicit; 4K upscale not required. Upscale export is local resize unless user explicitly chooses provider paid upscale. Store metadata to distinguish.
- Use staging and ffprobe QA: exists, not zero, valid playable video, dimensions, duration within ±1 frame for concat per clip (allow codec rounding measured in tests), audio stream if requested; validate durations/captions <= output. Preview actual file, unique path, source manifest including shot/take/revision/asset hashes, trim and options. No overwrite. Disk estimate before encode; cleanup on failure only temporary files.
- Long tasks local job type independent from paid job; can cancel without Google interaction, mark partial export not complete. Keep failed export logs bounded and actionable.

## 6. Review + recovery
Select take without deleting sibling. Rerender new approval. If user edits prompt mid-render, result belongs frozen old revision; mark stale relative to board but keep take. Timeline export freezes selected takes; changing selection after export doesn't mutate archived output. Export reproducible from saved manifest and assets. Recovery reconciles provider metadata and only downloads known existing output.

## 7. From AI proposal to real production
Source of storyboard may be AI Story Studio, manual editor or legacy import. Brief-to-plan produces draft only; approval/apply establishes canonical board revisions and placeholder reference requirements. Character sheet prompt, environment still and per-shot still prompt are separate asset generation preparations (T2I/I2I with explicit quote and approval); when actual result is selected, attach internal asset ID. Video modes and native Extend dependencies validated against current render capability and selected take only. Plan may suggest approximate duration; export uses actual durations. Include story proposal revision/map provenance in export manifest where available. Never mark storyboard thumbnail generated until actual asset validated. Story edits after render create revision and do not mutate existing takes; no auto re-render. See [AI-STORY-STUDIO.md](AI-STORY-STUDIO.md).

## 8. Unified Flow planning and rendering
Flow Agent can generate the text character bible, story/shot/storyboard and prompts via safe text-only query after explicit consent; review/refine/Apply is local. User's own storyline, profiles, shot list, references and prompts may be entered/imported with locks; no forced AI or login in Manual mode. Provider-independent requested mode/length stays suggestion until render preflight. Actual character sheet, visual storyboard, environment still, video and Extend each use separate Generation Engine prepare/quote/approval, including zero-credit media. Flow Agent quota is not render budget. Planner never approves generation or uploads reference bytes. Unexpected media/pending action blocks Flow account sends until reconciliation; see [FLOW-AGENT-INTEGRATION.md](FLOW-AGENT-INTEGRATION.md).

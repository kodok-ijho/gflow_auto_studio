# UI/UX Specification — clean minimal, production-first

## 1. Principles
Desktop full workspace; mobile compact review/monitoring. User never needs to know CLI syntax. Progressive disclosure; concise copy, show detail only when needed; distinguish rendering status and media review. Not a visual copy of Google Flow. Prefer existing Flow Studio panel and incremental components, custom identity. Labels Indonesian default, translation keys ready for EN (not required full localization). Dates local, durations mm:ss, cost actual/quote/unknown. Mode label "Native Extend" vs "Frame Chaining".

## 2. Information architecture
```text
Studio
  Home / Projects
  Project workspace
    Overview | AI Story Studio | Script | Storyboard | Characters | Media | Timeline | Export
  Production Queue
  Credits & Activity
  Settings
    General | Engines & Accounts | Diagnostics | Storage & Backup
```
Global: project switcher, mock/live badge, account status, credit snapshot+timestamp, queue indicator; dark/light follows preference. Sidebar collapsible 240px (desktop), icon rail on medium, bottom tabs (Home/Board/Queue/More) on narrow. Never put account secrets in URL.

## 3. Screens and workflows
| Screen | Primary content | Interactions / states |
|---|---|---|
| Onboarding | workspace location, mock vs live, toolchain status | start in mock, diagnostics; enable provider, manual login, account mapping; offline usable |
| Projects | compact list/card, aspect, scenes, progress, updated | create/import, rename/archive/restore; filters; empty CTA |
| Workspace Overview | project metadata, timeline length estimate/actual, rendered/total, spend/remaining/holds | project cap, open board, next action; unknown cost warning |
| AI Story Studio | brief composer; model/provider picker, five review tabs | generate proposal, editable sections, AI refine by scope, diff/revert, validate & apply; no render |
| Script | text editor, scene sections | save/import text, create ordered shots manually; revision; AI suggestions P2 |
| Storyboard | ordered scene cards, shot thumbnails, status, mode, target time, take count | reorder drag + keyboard arrows, duplicate/revise, prompt, references, queue prepare |
| Shot inspector | prompt, mode selector, character/references, model/duration/aspect/count | validate live constraints; conditional fields; quote preview, submit review |
| Characters | avatar tiles + version, reference images, description, voice | import/edit, archive, select stable reference; provider character mapping only if supported |
| Media library | thumbnails, type/filter/source, dimensions/duration | upload, preview, attach, archive; duplicates show reused asset; invalid file error |
| Queue | active job card, ordered queue, confirmed/uncertain state, dependency | inspect, cancel before submit, local stop after submit, reconcile, download recovery; no auto retry |
| Take review | video/image preview, prompt & source revision, duration, actual/unknown cost | approve selected take, reject with note, compare, explicit rerender preparation |
| Timeline | ordered track list and waveform/proxy preview optional | trim in/out, reorder, narration/music/captions, live duration, export draft |
| Credits/Activity | balance + timestamp; project cap, reserved, confirmed, unknown holds, event history | filter job/project, reconciliation, CSV export (local redacted), no topup automation |
| Export | preset/resolution/framerate/aspect, subtitle options, audio | local preview, validate inputs, export, playback, download/save, version history |
| Settings | adapter matrix, runtime/version, account/profile alias, storage/test mode | enable/disable, diagnostics, cap, backup/restore; destructive action confirmation |

## 4. Desktop wireframe (not pixel-exact)
```text
+-----------------------------------------------------------------------------+
| AI Video Studio  /  Project A         [MOCK] [Credits: --] [Queue 2] [⚙]    |
+---------------+-------------------------------------------------------------+
| Home          | Storyboard             [Scene +] [Prepare selected]        |
| Projects      | Scene 01 · Teras                    3 shots  22s target    |
| Script        | +----------------+ +----------------+ +----------------+    |
| Storyboard  * | | Thumbnail      | | Thumbnail      | | Empty preview  |    |
| Characters    | | Shot 01 T2V    | | Shot 02 Extend | | Shot 03 I2V    |    |
| Media         | | Complete · 8s  | | Ready · +7s    | | Blocked         |    |
| Timeline      | +----------------+ +----------------+ +----------------+    |
| Export        |--------------------------------------+--------------------|
|---------------| Queue mini: rendering / unresolved  | Inspector           |
| Queue         | Selected take: preview                | Prompt [textarea]   |
| Credits       | Timeline: [01][02][03]                 | Mode [select]       |
| Settings      |                                     | Model/aspect/dur.   |
|               |                                     | [Review cost]       |
+---------------+-------------------------------------+---------------------+
```
Desktop 1440px: collapsible left rail + center board + inspector width 360px. ≤1180 inspector drawer; ≤768 one column, controls bottom sticky; ≥768 landscape board 2 columns; ≥1280 up to 3/4 cards as width permits. Mobile shot details full-page or bottom sheet; use thumbnail proxies. Timeline dense editing primarily desktop, mobile allow ordered clip list and trims by numeric fields. Never hide approval reason, mode restrictions, or uncertain spend.

## 5. Critical dialogs
Prepare: validate all selected items, list excluded with reason; user sees total only for prepared items. Quote panel shows operation/provider/account/project/source, prompt snippet, input refs, model/duration/count, cost/unit, quote timestamp/cap, project cap, available/unknown balance, expiry. Checkbox/primary action "Setujui & masukkan antrean — maksimum X kredit" with exact snapshot. Multi-item approval presents per-item quotes and sum, excludes unresolved dependencies. No default prechecked approval, no hidden fees. Quote unknown -> disabled action, explanation.
Confirm rerender: new take, potentially new charge, old retained. Changing input or quote invalidates approval. 
Unknown job drawer: show "Status pengiriman belum pasti. Google mungkin sudah memproses dan menagih. Jangan ulangi." Show reconcile button and evidence; manual resolution requires evidence & note; do not falsely imply cancellation.
Native Extend unavailable dialog: show provider reason and offer "Buat draft Frame Chaining" (no submission). Chaining preview shows extracted frame and clear continuity caveat.
Export: output duration from actual clip lengths, warnings mismatch/audio/subtitles, path, keep existing file; verify file after success.

## 6. Status taxonomy
Draft (gray); Ready/Prepared (blue); Awaiting approval (amber); Queued (slate); Running/Submitting (blue animated small indicator, reduced motion); Submitted (blue); Downloading (blue); Complete (green); Blocked/Unknown/Abandoned (amber with explanation); Failed (red); Canceled safe (gray with no-spend proof). Review status independent: unreviewed, selected, rejected. Job stage from data; percent only if measured. Screen reader announcement polite for stage changes, assertive only blocking.

## 7. Responsive/accessibility
Focus visible, semantic heading/landmark, modal focus trap and restore; keyboard access to reorder, buttons accessible names; skip nav; status aria-live. Contrast AA target; labels above fields, errors inline + summary; target 44px touch, reduced motion, captions control. Empty/loading/skeleton/error states; don't block project editing on Flow connection failure. Use local video preview with play controls, object-fit contain, poster; no autoplay sound. Test 360/768/1024/1440 width, 200% zoom, keyboard-only, dark theme and long prompts.

## 8. UX acceptance
- First-run mock demo accessible within 3 actions without login.
- Operator can complete project + four shots + review/mock export and see timeline without CLI.
- All spending requires explicit approval from UI; MCP preparation only can produce review links.
- Every disabled feature has reason and path forward; native extend and chaining visually distinct.
- No unlabeled controls or color-only status; no horizontal scroll on 360px except deliberate timeline with alternative list.

## 9. AI Story Studio screen specification (mandatory)
Entry: project navigation **AI Story Studio**, Home primary CTA "Buat dari ide", empty board secondary "Generate production plan". Default mock visible.
- Brief form: free text multiline (mandatory), title, purpose/audience, style/tone, language, aspect, target duration, constraints; optional project context inclusion. Planning mode Full AI/Manual/Hybrid; provider selector shows mock/Flow Agent/local/remote/MCP, readiness and verified selection; Flow Agent provider-managed model and quota rather than guaranteed tokens; cloud API token budget/cost separately. Draft autosave; CTA "Buat Proposal AI" (planning only).
- Review wizard: Cerita (synopsis, beats, dialog/narration); Karakter (appearance, wardrobe, personality, voice, sheet prompt, reference placeholder); Set & Environment (props/light/image prompt); Storyboard (scene/shot cards, storyboard still prompt, duration, camera/action/audio); Prompts & Production (generation prompt, suggested mode/model, dependency, reference requirements, duration/capability warning; estimated credits unknown until real quote). Desktop split review/inspector; mobile one tab at a time, cards, sticky footer.
- Action "Revisi dengan AI" accepts instruction + scope; show old/new diff, lock fields, locally edit and Save Draft. Revisions history/revert by creating revision. Never replace unsaved work silently. Show invalid proposal, missing credential, local model offline, malformed output, timeout/unknown usage and fix action. Do not show generated imagery before image assets exist.
- Apply dialog displays project version, count of new/changed scenes/shots/characters, append default, explicit existing draft replacement review if offered. CTA "Terapkan ke Storyboard" — no render/no Flow charge. Result links to board and asset plan; generation buttons "Siapkan character sheet" / "Siapkan gambar storyboard" / "Siapkan render" invoke existing quote/approve workflow. Remote API planning consent dialog displays destination/provider/model, text being sent, possible separate API expense, token caps, expiry; Flow Agent instead uses the exact one-query consent and local bounds in §10; no global authorization by default.
- Settings adds **Creative providers** tab (non-secret model/provider/config status; secure key setup outside DB, local endpoint loopback, no auto provider switch); Google Flow connection status identifies account/project/session for Flow Agent and generation independently, can share account identity but never credentials or approval.
Acceptance: create from one prompt without Google login using mock; edit/section refine, apply valid plan exactly once and show placeholders; duplicate/stale/rejected apply no board mutation; accessibility requirements remain.

## 10. Flow Agent experience
- First run: mock; live selector recommends Google Flow Agent only if READY and G6 verified. Show “Hubungkan Google Flow” manual login; if render already connected, discover same account binding safely, not copied cookies. Badge for Flow Agent (live verified / not tested / needs login / limit / blocked). Select project/conversation explicitly. Show "Model dikelola Flow" and query allowance if available; unknown not zero. 
- Planning Mode segmented choices: **Full AI** (brief → draft), **Manual** (local text/JSON/board + reference library), **Hybrid** (existing material + locked fields, choose AI target). Imported plaintext stays manual until user maps it. Lock indicators on character identity, story beat, shot/dialog or individual field; compare changes and reject forbidden diffs. 
- Query review dialog shows exact text and selected context (no files), account/project/session, one Agent query, confirmation policy Always, local size caps and expiry, notes current text-query quota policy and no media approval. Buttons “Kirim query teks” vs “Batal”; disabled for unsafe/unknown policy/session. API providers display separate SDK caps. Show no progress %, no “free unlimited”.
- Pending Agent media approval or uncertain side effect: banner “Agent meminta pembuatan media — perencanaan dihentikan”; no approve button; decline verified safe or direct operator to reject in Flow UI. Block render for same account while unresolved; link read-only evidence/reconcile. No auto resubmit or fallback.
- Fallback: “Salin prompt untuk Flow”, then “Tempel / impor JSON” (validated before apply); sample schema link and useful parse errors; manual provenance. Missing/invalid/oversize response retains draft, offer explicit new query or manual edit. 
- Five review tabs stay; “Buat character sheet” or “Buat gambar storyboard” starts separate asset render preparation, not chat action. Show actual previews only after selected asset. Footer apply never spends; separate quote/approval for real assets/video/Extend.

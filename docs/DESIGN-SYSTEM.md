# Design System — AI Video Studio

## Brand
Working name AI Video Studio (not final trademark), understated creator tool. Visual tone calm, professional, minimalist; emphasize content thumbnails and time, not decoration. Never imply official Google branding. Use neutral surfaces, teal primary, amber caution, restrained accent. 
## Tokens
CSS custom properties; example values light/dark; test contrast over actual surfaces rather than assuming.
| Token | Light | Dark |
|---|---|---|
| --bg | #F7F8FA | #111827 |
| --surface | #FFFFFF | #182232 |
| --surface-muted | #EEF2F5 | #243042 |
| --text | #172033 | #EEF2F7 |
| --text-muted | #526075 | #B9C4D3 |
| --border | #D8E0E8 | #415169 |
| --primary | #086D63 | #53D3BC |
| --on-primary | #FFFFFF | #0F2623 |
| --success | #087545 | #7DDEAA |
| --warning | #9A5B05 | #FFC36B |
| --danger | #B42318 | #FFA199 |
| --info | #2459A5 | #91B9FF |
| --focus | #2563EB | #95BCFF |

Typography system font Inter if already bundled, fallback system-ui, no mandatory network fonts; size 12 caption, 14 compact, 16 body, 18 section, 22 title, 28 project heading, line height 1.4–1.6. Tabular numbers for seconds and credit. Spacing 4/8/12/16/20/24/32/48; radius 6 input, 8 buttons/cards, 12 modal, 999 badge. Thin border, subtle elevation for modal only. Icons consistent line 16/20/24, never icon alone without aria label. Minimum control 44px tall mobile, 36–40px desktop. Grid gap 16, sidebar 220–248.

## Components
| Component | Variant / states | Rules |
|---|---|---|
| Button | primary, secondary, ghost, destructive; hover/focus/disabled/loading | action-specific text; no conflicting primary actions |
| Badge | status, mode, MOCK/LIVE, provider | text+color/icon; tooltip not sole explanation |
| Form field | text, number, textarea, select, file | label, helper, validation; no hidden unknown defaults |
| Shot card | empty, planned, blocked, selected, job active, take ready | stable aspect preview; mode/length/quality; keyboard context actions |
| Asset card | image/video/audio, selected, upload pending, invalid | metadata and origin; open preview/details |
| Quote card | verified, expired, estimate, unknown | exact values/timestamp; approval disabled if uncertain |
| Job row | stage, attempt, reason, elapsed | no fabricated progress; unknown action separate |
| Timeline clip | video, audio, caption, missing | clip order/in/out/duration + accessible list |
| Dialog/drawer | review, confirm, inspect, errors | accessible focus; no auto-dismiss important errors |
| Toast | info, success, error | supplemental; blocking error persists in screen |
| Empty state | project, board, media, queue, offline | short reason, one primary action |

## Motion & media
150–220ms simple transitions; disable in prefers-reduced-motion. No skeleton shimmer when reduced motion. Thumbnails aspect contain, 16:9/9:16 badges; preview media not stretched. Use object URL/local endpoint; revoke as needed.

## UX copy examples
"Siapkan render" (no spend), "Setujui maksimum 25 kredit" (only if verified), "Menunggu login", "Butuh rekonsiliasi", "Extend asli tidak tersedia di akun ini", "Buat draft chaining". Credit counts never presented as official universal price. Use Indonesian first, EN tech terms when clear.

## Creative-specific components
BriefComposer (multiline, select/range and draft state), ProviderBadge (Mock/Flow Agent/Local/Cloud/MCP + readiness), ProposalTabs (5 tabs with completeness/error counters), RevisionDiff (old/new, lock indicators, revert), PlannedAssetCard (placeholder/reference role/prompt; no synthetic "ready" badge), ShotPlanCard (target duration/mode suggestion/blocked dependency), CreativeConsentCard (destination, model, input preview, token cap, possible separate cost), ApplyPlanDialog (append/revise selection, count and warning). Distinguish "proposal siap" from "media selesai" by label/icon. Use existing tokens, accessible controls and mobile one-column review.

Flow Agent elements: ModeSelector (Full AI/Manual/Hybrid), AccountSessionBadge (alias, mapped project, known/unknown status, not fake Connected), QueryConsentCard (one text query, exact context and local bounds, daily query allowance distinct from media-credit chip), ApprovalPolicyIndicator (Always verified or disabled), ManualImportPanel (copy prompt/import JSON), IncidentBanner (account blocked, evidence/reconcile action, no auto approval). Status has text/icon, not color alone; no claim of an internal model ID or guaranteed token usage.

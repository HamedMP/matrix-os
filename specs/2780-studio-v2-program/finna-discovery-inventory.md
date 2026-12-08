# finna-discovery inventory (for Matrix J11 v2)

Source: /home/hamed/projects/finna-discovery (read-only). Apps: dashboard (Next.js), api (Hono/Bun), agents (Python), desktop (Tauri capture app), extension (Chrome capture), landing.
"Old J11" = Matrix's existing J11 frames in Figma before section 78. Coverage column is filled after reading Figma (see bottom).

## Dashboard: home and discovery
| Page / route | What it does | Key states |
|---|---|---|
| `/` Home | Totals: findings, interviews, questionnaire responses, teams; DiscoveryOverview (started/completed/analysed/reviewed, processes, pain points, exceptions) and AdoptionHubOverview | empty org, populated |
| `/discovery` | Programme page: interviews completed, questionnaire responses, analysed, findings with evidence; list of interviews with Open/Results | no interviews yet, to review, analysed |
| `/discovery/interviews` | Interview templates list | empty, draft, published, archived |
| `/discovery/interviews/new`, `[id]/edit` | TemplateForm: title, description, goals (ordered list), topics with suggested questions + priority, style (structured / hybrid / conversational), language, max duration 5-30 min, custom system prompt | draft, validation |
| `/discovery/interviews/[id]` | Template detail: goals, topics, settings, assignments (members, teams, company wide), invitations table, shareable public link, sessions, first 3 insights | no sessions, no results, archive confirm |
| InvitationDialog / ShareableLinkCard | Email invites (bulk paste), personal message, due date; public link `/interview/s/[slug]` | sent, pending, completed, expired |
| `[id]/start`, `session/[id]` (ActiveInterview) | Live voice interview (Gemini Live): mic test, lobby, waveform, live transcript, progress across topics, end/cancel dialogs | ready, connecting, speaking, connection lost, connection failed, cancel, complete |
| `session/[id]/review` (TranscriptReview) | Respondent/admin verifies transcript, edits lines (marked edited), notes, findings from this interview | no transcript, edited |
| `[id]/results` | Tabs: Findings, Map, Steps, Compare, Divergences, Exceptions, Opportunities; topic coverage (fully/partially covered); key insights; action items; discovered processes (Create SOP); Export PDF | no results yet |
| ProcessMap | Swimlane-like map: steps, who does it, where work lands, exceptions, "owner unclear", "step not stated", "same in every team"; click a step to see quotes ("Described by", "What interviewees said") | no quote stored, no interviewee tied |
| WorkflowComparison | Compares how teams do the same work; handoff/ownership; "interview-reported, not measured" | |
| EvidenceFindingsCard | Key finding + backing quotes | |
| `/discovery/interviews/analytics` | Across interviews: started/completed per week, avg length, findings, exceptions, tools mentioned per interview, teams, progress per interview | no analysed interviews |
| `/discovery/interviews/sessions` | All interview sessions | |
| InterviewReportPDF | Executive summary, goals, key insights, discovered processes by potential, pain points, topic coverage, session highlights, action items, recommended next steps | no data |
| `/discovery/questionnaires` (+new, edit, preview, responses) | Builder from templates (Sales, Finance, IT, HR, Ops, General); question types: short, long, single, multi, scale 1-5, number, voice*, screen recording*, process entry*, tool usage* (*desktop only, written on web); preview; responses with completion per person | draft, published, closed |
| `/q/[id]` public form | Respondent form | not found, closed, error, submitted |
| `/discovery/responses` (+[id]) | All responses, per-response detail with transcripts | empty, failed |

## Public interview pages
| `/interview/invite/[token]` | Invite landing with email verification code | invalid invitation |
| `/interview/s/[slug]`, `/interview/start` | Public link entry, lobby ("Before you begin": voice-based, duration, be yourself, tips) | loading, unable to load |
| `/interview/session/[id]` | Live session for external respondent | loading, completed, unable to load |
| `/interview/complete` | Thank you | |

## Capture
| `/sessions` | Recorded work: captures, captured time per app, recorded steps per website, tools observed | nothing recorded |
| `/sessions/[id]` (session-detail) | Desktop capture: screenshots with prev/next, steps, apps, length, "sensitive data detected"; automation candidates (score, weekly occurrences, weekly savings, apps, cross-app, confidence, example frames) | no candidates |
| `/sessions/browser/[id]` | Extension capture: steps (click/entry/page change), websites, longest wait, timeline table | capture not found |
| capture-ui | How-to for Chrome extension and desktop recorder; "Run interviews instead" | |
| Desktop app | Record, history, SOPs, discovery questionnaires offline, settings: excluded apps, PII detection, capture rate, storage, sync | permissions guide, offline queue |
| Extension | Login, record/stop, URL exclusions, generate SOP (Gemini) | |

## SOPs
| `/sops` | Library, search, filters (category, difficulty), auto-refresh while processing | processing, failed to load |
| `/sops/new` QuickRecordModal | Start a recording to make an SOP; title, category, difficulty | recording error |
| `/sops/[id]` | Viewer: prerequisites, steps with action type (click, navigate, type, select, scroll, upload, verify, wait) + screenshot, share, delete, "Was this helpful?" | draft, delete confirm |
| `/sops/[id]/edit` | Block editor: steps, tips/warnings/notes/images, frame gallery to swap screenshots, prerequisites, common mistakes, autosave | no steps |
| `/sops/bookmarks` | Bookmarked SOPs | empty |

## Adoption hub
| `/adoption-hub` | Hub index: Library, Ideas, Projects, Playbooks, Maturity, readiness reminder | assessment not taken |
| `/onboarding` | Interactive readiness assessment wizard with company website analysis | already complete |
| `/ideas` (+new, [id]) | Ideas ranked by benefit, effort and evidence; filter by status/source; votes; idea detail: area, benefit, effort, votes, all evidence, project link, why declined | open, in review, converted, declined |
| `/projects` (+[id]) | Kanban: Discovery, Evaluation, Pilot, Deployment, Monitoring; detail: evidence from discovery, main assumption to validate, team, attachments, activity | |
| `/library` (+[id]) | Automation patterns, "Seen in your discovery", filters by area/benefit/effort; detail: typical sequence, pilot checks | |
| `/automations` | Redirect stub (to library) | |
| `/maturity` | 6 dimensions (Strategy, Data, Technology, People, Governance, Adoption), 5 levels (Initial, Defined, Adopted, Managed, Optimized), history, actions to improve | no assessment yet |
| `/playbooks` | Categories: getting started, evaluation, change management, governance, scaling; interactive: readiness checklist, opportunity assessment matrix (impact vs effort) | none in category |

## Analytics, settings, admin
| `/analytics` | Recording-based: totals, app usage, time trends, user activity, activity types, filters, export | nothing recorded |
| `/settings` | Organization, plan, integrations | |
| `/settings/integrations` | Slack incoming webhook, which events post | not in plan, load error |
| `/settings/sso` | Company identity provider sign-in | |
| `/settings/billing`, `/upgrade` | Plan and usage meters | |
| `/admin/users` (+[id]) | User list, invite, detail | |

## Not in finna-discovery (Matrix additions)
- ERP/event-log import (no implementation found in finna; add as a Matrix source).
- Data retention and per-source consent settings (desktop has excluded apps + PII detection only).
- Turning an idea into a running automation (finna stops at project kanban).
- Personal search / Rewind-like timeline (spec 012) - partially reflected via capture timeline; full personal search left out (see report).
- Academy (spec 015) - out of scope.

## Coverage by the old Matrix J11 (section 3142:107995, frames 32.1-32.9)
Old J11 had one frame each for: connect systems, process mining, voice interviews (list + live panel), survey, document/SOP analysis, opportunity map, build an agent, pilot run, ROI tracking.
- Covered (shallow, one frame): voice interview live view, questionnaire, opportunity map, agent from opportunity, pilot, ROI.
- Not covered: interview create/invite, public join/consent, transcript review, results and analytics, questionnaire builder/preview/responses, capture consent and session timeline, process map with evidence, SOP library/viewer/editor/bookmarks, idea detail with ROI and risks, adoption hub (onboarding, projects, library, playbooks, maturity), report PDF, analytics, SSO/integrations, privacy and retention, empty and error states.

## New coverage: section 78 (3180:146300)
Every row above maps to a 78.x frame; see the 78.0b mapping table in Figma. Left out: personal search (spec 012, belongs with 74 Brain), Finna Academy (015), billing/org/admin (existing 53 Settings).

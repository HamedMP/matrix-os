# 2790: Discover & automate (J11 v2, port of finna-discovery)

Status: Draft · Owner: WS-12 · Ticket: ENG-768 (parent ENG-756) · Program: `specs/2780-studio-v2-program` · Design: Figma `USFVlYYFZ3WKJBAzFZSceC`, section 78 (`3180:146300`) · Flags: `studio_v2` AND `studio_v2_discover`, plus kill switches `discover_voice`, `discover_capture`, `discover_public_links`

## Goal and users

Find the work worth automating, prove it with evidence, then hand it to a rabbit, an app or a schedule on the company Matrix computer, and measure what it saved.

- **Runs it:** ops and finance leads, FDEs (org admins). Web Desktop, Web Canvas, Electron Desktop.
- **Takes part:** employees and contractors. Any browser or phone, no Matrix account needed.
- **Rabbits per programme (hatched through WS-6):** Tully interviews, Ledger analyses captures and logs, Quill writes SOPs. Automations hatched from ideas (for example Tally) report back here.

Principles (78.0): consent first; evidence on every claim; data stays on the company computer; findings become work in one step. **Names are hidden by default. Voice is provider-agnostic.** The `finna-discovery` repo is a read-only source: we port its data shapes, prompts, templates, catalogue content and pure functions (for example `apps/api/src/services/voice-interview-workflow.ts`), not its runtime (Drizzle, Redis, Inngest, the Python gRPC agents, the Tauri app, the Chrome extension).

### Verified facts that override the gap reports

- No discovery code exists on `origin/main`. `git grep -i -E "process.?mining|voice.?interview|opportunity.?map" -- packages shell desktop` has one hit, a comment about the legacy onboarding voice interview (`gateway/src/onboarding/ws-handler.ts:370`). The other `interview` hits are project-setup chat (`gateway/src/chat/agent-context.ts:67`). Both are unrelated.
- `gaps-agy.md` puts discovery tables in **platform** Postgres. That conflicts with 78.33 ("Data stays on the company Matrix computer") and with Constitution I. Content lives in the **host computer's owner Postgres**. Platform keeps only a public-link routing index.
- The gap docs give this workstream spec number 2784. The program table assigns **2790**, and 2784 belongs to Rabbits.
- Voice already has a platform-held-key relay: `platform/src/gemini-live-proxy.ts:12` (`/internal/containers/:handle/gemini-live`) and the gateway client `gateway/src/onboarding/gemini-live.ts:85-93`. WS-14 (spec 2791) **replaces** that proxy with `/internal/speech/live-sessions/:id/relay` (2791 B2) and exposes `voice.sessions.open({ mode: "interview", briefId })` (2791 HR-2, D1) with the `VoiceClientFrame`/`VoiceServerFrame` contracts. This spec consumes that API. There is no `RealtimeVoicePort` or `client.voice.catalog`; personas come from `voice.capabilities().talk.personas`.
- WS-14's `/api/voice/*` is owner-only (2791 security table). Discover respondents are not the owner, so this spec needs a host-internal interview opener from WS-14 (see "Needs from other workstreams").
- finna's catalogues are smaller than Figma's copy: 3 questionnaire templates (`apps/api/src/db/seeds/questionnaire-templates.ts:31`: Process discovery, Month-end close, AI readiness; the selector also labels Sales, IT and HR, but has no seeds for them), 11 automation patterns (`SEED_PATTERNS`, `apps/api/src/services/adoption-hub/automations.ts:464`) and 6 playbooks in 5 categories (`services/adoption-hub/playbooks.ts`). Figma shows 6 templates, 42 patterns and 11 guides. R14, R28 and R30 say what is ported and what is new content.
- The WS-2 operation registry is the App OS registry (`packages/contracts/src/app-os/operations.ts` and `scopes.ts`, PR #3948, not yet on `main`). There is no `packages/contracts/src/api/registry.ts`.
- There is no org-owned computer in code (no hits in `platform/src/computer-repository.ts`). WS-11 provides it. Until then, a programme's host is its creator's computer (R1).
- Spreadsheet parsing exists dependency-free in `@matrix-os/office/xlsx` (`packages/office/package.json` exports). Public relay to a machine exists in `platform/src/sites/machine-upstream.ts:21`, and the mailer pattern in `platform/src/sites/invitation-mailer.ts:17`.

## Scope by Figma frame

| Frame (node) | Req |
|---|---|
| 78.0 Journey card (3189:149772), 78.0b Mapping (3189:149844) | Acceptance index, R0 |
| 78.1 / 78.1d Discovery home (3181:121311 / 3181:123647) | R2, R41 |
| 78.2 Interview create (3181:123801) | R4 |
| 78.3 Interview invite (3181:124441) | R5 |
| 78.4 Join and consent (3182:120421) | R6 |
| 78.5 / 78.5d Live (3182:120501 / 3182:120651) | R8 |
| 78.6 Review transcript (3183:120662) | R10 |
| 78.7 Results (3183:120804) | R11 |
| 78.7b Reveal a name (3190:155572), 78.7c Person's side (3190:156157) | R12 |
| 78.8 Interviews analytics (3183:121433), scope "All programmes · last 6 weeks" | R13 |
| 78.9 Questionnaire builder (3183:121996) | R14 |
| 78.10 Preview and public form (3183:122568) | R15 |
| 78.11 Responses (3184:127352) | R16 |
| 78.12 Capture consent (3184:127940) | R17 |
| 78.13 Capture timeline (3184:128498) | R18 |
| 78.14 / 78.14d Process map (3185:131611 / 3185:132241) | R21 |
| 78.15 ERP and log import (3185:132360) | R20 |
| 78.16 SOP library (3186:129800) | R22 |
| 78.17 SOP from capture (3186:130448) | R23 |
| 78.18 SOP editor (3186:131035) | R24 |
| 78.19 / 78.19d Opportunities (3186:131565 / 3186:132107) | R25 |
| 78.20 Idea detail (3186:139570) | R26 |
| 78.21 Readiness (3186:140152) | R29 |
| 78.22 Projects board (3186:140664) | R27 |
| 78.23 Automations library (3186:141230) | R28 |
| 78.24 Playbooks (3188:142532) | R30 |
| 78.25 Maturity (3188:143077) | R31 |
| 78.26 Report (3188:143630) | R32 |
| 78.27 Turn into automation (3188:144203) | R33 |
| 78.28 Hatch from discovery (3188:144772) | R34 |
| 78.29 Build an internal app (3188:146551) | R35 |
| 78.30 Measured impact (3188:147052) | R37 |
| 78.31 Captured work (3188:147582) | R19 |
| 78.32 Integrations and SSO (3188:148173) | R38 (incl. Slack post, "Require SSO for staff", voice provider row) |
| Settings nav item "People and roles" (in 78.32/78.33, **no frame**) | R38b; Figma follow-up |
| 78.33 Privacy, consent, retention (3188:148722) | R39 |
| 78.34 First discovery (3188:199506) | R3 |
| 78.35 Empty states (3188:199997) | R3 |
| 78.36 Consent declined (3188:200153) | R7 |
| 78.37 Abandoned and resumed (3188:200208) | R9 |
| 78.38 Errors and edge cases (3188:200274) | R40 |
| Pointer, local components (3203:6924) | R0: use the promoted `Discover/Stat`, `Discover/Evidence chip`, `Discover/Browser bar` and bookmark icons from 03 Components (build them in `packages/ui` first) |

| Section header (3180:146301) and the 46 `Note / 78.x` annotation frames | Copy source: each note is the acceptance copy for its frame; R0 comparisons include it |

Checked against `get_metadata` on section `3180:146300` (2026-12-07): 94 direct children: 47 content frames, 46 notes and the section header. All 47 content frames are covered: 42 screens (78.1–78.38 plus the 4 dark variants 78.1d, 78.5d, 78.14d, 78.19d), the journey card, the mapping table, 78.7b, 78.7c and the pointer. The 0b rows "53 Settings" (billing, org, admin) and "012 personal search → 74 Brain" are out of scope.

**Figma details checked against the requirements (each is now in its R-line):** 78.3 shows elapsed minutes per person ("Paused at 6 min"); 78.6 adds an `Opinion` finding kind; 78.8 is cross-programme; 78.11 lists people by name with progress only; 78.12 includes the admin capture list; 78.13's header shows "Jonas B." (allowed only with name consent); 78.14 has a system lane ("ERP"); 78.18 shows category and difficulty; 78.20 shows an idea status ("In review"); 78.21 offers "Not sure · Tully will ask the team"; 78.26 has a Sections outline; 78.30 shows a schedule's "0 failures this month"; 78.31 shows time per app and activity categories.

**Figma fixes to request** (design, not code): 78.2 labels the interview title field "SOP title"; 78.3/78.4 show the `acme.matrix-os.com` URL (Risk 1); 78.32/78.33 show the voice provider by name in a dropdown, which conflicts with WS-14's "provider and model are never shown" (Risk 8); "People and roles" has no frame.

## Requirements

**Programme and home**
- **R0** Each UI PR cites its frame ids and attaches a side-by-side comparison. Dark frames (78.1d, 78.5d, 78.14d, 78.19d) are verified by token swap, not redrawn.
- **R1** An org admin creates a programme (title, purpose, teams, 1–26 week plan). Host = WS-11 `OrgComputerRef` (the company computer). If none exists, the creator's own computer, shown as "Runs on <computer>". Creating a programme hatches Tully, Ledger and Quill through WS-6 (`client.rabbits.drafts.create({ source: "discovery", ... })` then `drafts.hatch`; the programme row stores each `draftId` and the resulting `rabbitId`), editable in R4. Hatching runs after the programme commits; a failed hatch leaves the programme usable with the built-in persona and a "Retry hatch" item on home. If WS-6 is off, the programme uses unnamed built-in personas with the same prompts.
- **R2** Home shows five stats (interviews of invited, responses, captures with hours, processes mapped, opportunities with quick wins), coverage by team, the rabbits on the programme (status, timestamped activity line) and the top 4 opportunities. **Every number is a link** to the filtered evidence list it counts.
- **R3** First run (78.34) shows three paths plus import. Every list uses the 78.35 empty-state copy verbatim, with a single CTA.

**Interviews**
- **R4** A 5-step form: Basics; Goals (1–10, ordered); Audience (teams and people from WS-11, plus an optional public link); Topics (1–12, required/optional, ≤8 suggested questions each; required topics are asked first); Interviewer (rabbit look, voice persona from WS-14 `voice.capabilities().talk.personas`, style Structured/Hybrid/Chatty, length 5–30 min, language, play sample). Privacy: "Employee reviews the transcript" is on and locked. "Keep audio on the company computer" defaults on, with retention from R39. Also Preview as employee, Save draft, Publish. Every save is revision-checked.
- **R5** Email invites (≤100 per request, ≤5,000 per programme), personal message (≤1,000 chars), due date. A share link (email-code verification on by default, expiry 1–30 days, default 14). States are `invited | in_progress | done | declined | abandoned | expired`. Remind is limited to 2 per person per interview, at least 24 h apart. The organiser sees each person's **status** by name, plus coarse progress metadata ("Paused at 6 min", "Left after 4 min · resume link sent", 78.3), never their content. Org members invited from inside Matrix answer in the `__discover__` window from their WS-4 inbox item, authenticated by their request principal, not the public link. "Start my own interview" runs R8 for the admin the same way.
- **R6** Public join at `https://app.matrix-os.com/talk/<slug>` (see Risk 1). It takes a 6-digit email code (10 min TTL, 5 attempts), then shows a versioned consent card stating exactly what is recorded, the audio retention and the stop rule. Then a mic check. Buttons: "I agree, start", "Not now", "Answer in writing". The consent decision and the hash of the policy text go to the consent record.
- **R7** Declined (78.36): no session content is created. The person can answer in writing, choose "Remind me Friday" (one more reminder, then stop), or "Talk to a person" (notifies the organiser). The organiser sees only `declined`.
- **R8** Live: voice with live captions, a topic progress bar, a timer against the length limit (hard stop at limit + 2 min), and "Captured so far" notes (step, exception, tool, wait, unwritten rule, opinion; 78.6 shows `Opinion`) linked to transcript segments. Notes never classify emotion, sentiment or personality. Controls: Pause, Type instead, End interview.
- **R9** Abandoned and resumed: after 10 min without a connection the session becomes `abandoned` and a resume link is sent (valid 7 days). Partial answers stay visible only to the respondent. The resume page shows topic progress, "Keep my partial answers" (off means deleted at expiry), Delete what I said, Start over and Resume, and resumes at the same topic.
- **R10** Review: the respondent edits lines (marked "Edited"; the original is discarded on Share), keeps or drops each finding, toggles "Show my name" (default off) and "Keep the audio" (off deletes now), can Delete everything, and presses Share. The "Show my name" helper text says what each choice means: on, the programme can read this transcript under the person's name; off, the answers only count toward findings and totals and are never shown as a transcript (R11, launch decision B). **Nothing is readable by the programme until Share.**
- **R11** Results: tabs Findings · Map · Steps · Compare · Exceptions · Opportunities. Stats, key findings sorted by mention count with evidence chips, topic coverage (full/partial/not covered), Actions → idea, Export PDF (R32 engine), Re-run analysis.
  - **Transcripts (launch decision B, Hamed, 2026-12-09):** only a person who chose "Show my name" has an individual transcript readable by the programme, under their name. Hidden-name answers are **never** returned as an individual transcript, list item, excerpt sequence, export row, search result or UI view by any API, export (CSV, PDF, report), search index or relay path. They appear only as aggregate evidence: findings with mention counts, evidence chips, topic coverage and stats, and quotes inside a finding shown **without** a name or label. The respondent still sees their own transcript. Individual hidden-name transcripts, with cohort and label rules, are a post-launch follow-up that needs its own review.
- **R12** Names hidden: under decision B, quotes inside findings carry no attribution. The `role, team` labels below apply to the aggregate views that use them (R16 CSV, R18, R19). Attribution is `role, team`. If fewer than 3 shared participants hold that role in that team, it shows `team` only; if the team has fewer than 3, it shows `a participant`. "Ask to show name" requires a reason (≤300 chars). States are `asked | revealed | declined`. The person decides by mail or in the Matrix inbox (78.7c). No is one click, needs no reason, and can be changed later. The organiser never sees why. Every request and answer is logged in the consent record.
- **R13** Analytics (78.8 defaults to "All programmes · last 6 weeks", with a programme filter): started, completed, average length against target, abandoned (and resumed), declined, completions per week, tools named per interview, progress per interview. CSV export. A Sessions tab (status rows only, R5 rules). Cross-programme reads cover only programmes the principal can administer.

**Questionnaires**
- **R14** The builder starts from six team templates. Three are ported from finna (`apps/api/src/db/seeds/questionnaire-templates.ts:31`: Ops = Process discovery, Finance = Month-end close, General = AI readiness). Sales, IT and HR are new content written in this workstream and reviewed in the B2 PR. Types: short, long, single, multi, scale 1–5, number; desktop-only types are voice, screen recording, process entry and tool usage. Each question can be Required and Allow "Other". Max 50 questions and 20 options. "Ask Tully to suggest" adds questions.
- **R15** One page serves preview and respondents (`/q/<slug>`). Preview shows a banner and makes no writes. Each answer autosaves. Desktop-only types fall back to a long-text answer on web and phones.
- **R16** Responses: people done/open/not started with progress ("3 of 6 answered", 78.11), per-question summaries (scale histogram and mean, option counts, number mean and total), remind, CSV export. Submitting is sharing. The organiser sees **who** answered but never **what** one person answered: summaries are aggregate, any breakdown by team or role needs ≥3 respondents, and the CSV carries R12 attribution labels, never names or emails, unless that person opted in to show their name.

**Capture**
- **R17** A capture request arrives in the employee's WS-4 inbox. Electron Desktop shows the consent dialog: what is recorded, what is never recorded, scope (This computer / Browser only), Not this time, Schedule for later, Start. ⌥⌘P pauses. Apps on the never-record list auto-pause capture (78.38 tile). The admin side of 78.12 lists capture sessions (count, total hours, then per session the attribution label, scope desktop/browser and length).
- **R18** Timeline: a screenshot per click with prev/next, steps with waits, the count of blurred fields, steps Ledger derived, and "Good fit for a rabbit" (weekly repeats and hours, labelled with their source). Actions: Add to process map, Write an SOP. Frames stay on the employee's machine until they share. The header shows the R12 attribution label; a name ("Jonas B.", 78.13) appears only when that person consented.
- **R19** Captured-work analytics (78.31): time per app, time by activity category (data entry, checking, messages, searching, other; classified by Ledger from shared steps), hours by role. Roles by default, with the same k≥3 rule as R12. "Show names" shows only people who consented. Filters by team and date, CSV export. There are no per-person rankings.

**Process**
- **R20** Import an event log in 3 steps. Sources: an ERP connector (shown when an integration advertises an `eventLog` read capability), CSV or XLSX (≤50 MB, ≤200k rows, ≤64 columns), or a database query (a read-only WS-11 connector, hidden until available). Ledger guesses the column mapping (case id, activity, timestamp, who, extras). User IDs become roles during import, and raw files stay on the host. Output: cases, median cycle, rework %, and "Differs from interviews" statements, each tagged `disputed` until confirmed. A bad row stops the import at that row and offers to fix the mapping and resume.
- **R21** Process map: swimlanes by role, plus system lanes (for example "ERP", from log imports); steps carry per-source counts; normal path, exception, and unwritten rule (dashed). The step panel shows described-by counts, quotes, measured median and waits, frequency and exceptions. Tabs Map / Steps / Compare teams / Exceptions, filtered by team. The map is available only after ≥3 shared interviews or ≥1 shared capture; before that, the 78.35 empty state. "Turn into automation" is available on any step.

**SOPs**
- **R22** Library: tabs All / Bookmarks / Drafts, search, team filter. Every card shows its source. States: published, needs review, writing. A Quill suggestion banner, "Ask Quill to write one", "Record a task".
- **R23** Viewer: prerequisites; steps with action type (click, navigate, type, select, scroll, upload, verify, wait) and screen; tips and warnings; where it came from; who uses it (rabbits following it, from WS-6); open count; "Was this helpful?". Actions: Bookmark, Edit, Hand to a rabbit.
- **R24** Editor: title, team, difficulty (Beginner / Intermediate / Advanced, 78.18), blocks (step, tip, warning, note, screenshot), swap a screen from the capture frames, autosave, Discard, "Publish vN" (immutable version).

**Decide**
- **R25** Opportunities: an impact × effort scatter where dot size is the number of sources and quick wins sit top-left. A ranked list, score = `impact(1–3) × 2 − effort(1–3) + min(sources, 12)/4`, ties broken by hours/week. Add one.
- **R26** Idea detail covers the problem, evidence (every source), Return (hours/week, value/year, setup, payback), confidence, risks with mitigations, and the assumption to test first. Confidence is **High** with ≥2 measured sources (capture or log), **Medium** with 1, and **Low** when interview-only. Statuses: `open | in_review | project | declined`, with "found by <rabbit or person>" (78.20). Actions: Decline (reason), Make a project, Turn into automation. Status changes are revision-checked.
- **R27** Projects board: Discovery → Evaluation → Pilot → Deployment → Monitoring. Cards show evidence count and the rabbit or app doing the work. A move is revision-checked.
- **R28** Automations library: a catalogue of patterns. 11 are ported from finna `SEED_PATTERNS` (`services/adoption-hub/automations.ts:464`); Figma's "42 patterns" needs 31 new ones (Risk 9). The header count is computed from the catalogue, never hard-coded. "Seen in your discovery" matches patterns against findings. Filters. Each pattern shows its typical sequence, pilot checks and "Hatch a rabbit for this".
- **R29** Readiness: 12 questions with save and finish later. "Not sure · Tully will ask the team" (78.21) adds the question as an optional topic on the programme's next draft interview. Tully reads the org's **verified** domain (SSRF-guarded, R-Sec) and pre-fills industry, size, teams and tools.
- **R30** Playbooks: 11 guides in 5 categories (6 ported from finna `services/adoption-hub/playbooks.ts`; 5 new, including the ones Figma names: "Write an AI use policy", "Run a two-week pilot", "Bring the team along", "Score your opportunities" where not already ported), recommended by maturity and the weakest area, with interactive checklists that persist progress.
- **R31** Maturity: 6 areas × 5 levels, overall score, history, next actions. Discovery signals adjust areas: a connected log raises Data +0.2, live automations raise Adoption +0.3, and no AI policy caps Governance at 2.
- **R32** Report: an immutable versioned snapshot of the live programme with a Sections outline (Summary, Maturity, Next steps; 78.26) and a version list with participant counts, a PDF download, an org-members-only share link, and compare with the previous version.

**Act and measure**
- **R33** "Turn into automation" from an idea or a process step offers three kinds: Hatch a rabbit, Build an app, Schedule it. The SOP, evidence, connectors (draft-only by default), ask-a-person rules, success criterion, computer and pilot length carry over.
- **R34** Hatch creates a WS-6 draft (`client.rabbits.drafts.create({ source: "discovery", payload: DiscoveryHatchBrief })`) and opens WS-6's `HatchFlow` on it. The automation row is written first with `status: draft` and the `draftId`. On WS-6's `rabbit.hatched{rabbitId, operation}` event, Discover refetches the rabbit, matches its source draft id, and links the rabbit to the idea exactly once. A draft not hatched within 7 days is discarded through `drafts.discard` and the row becomes `abandoned_draft`.
- **R35** Build app opens a build chat (WS-5) with a `DiscoveryAppBrief`. The app lands in Apps and is shared with the idea's teams through WS-11.
- **R36** Schedule proposes a routine through the existing routines API (`gateway/src/bots/routine-routes.ts`, `routine-management.ts`). Its outcomes for R37 ("Saving 5 h/week · 0 failures this month", 78.30) come from the routine's own run history, read by Discover; routines do not need the MCP token.
- **R37** Measured impact: per automation, hours saved against the estimate, quality against the goal, handed-back cases, a weekly chart, Widen, and new findings with "Make it an idea". **Saved** = handled cases × the measured baseline minutes. With no measured baseline, it is labelled "estimate".

**Settings, errors, shell**
- **R38** Integrations and SSO: the status and purpose of each connector (Gmail "Send invites and reminders", Slack "Post when an interview is done or an idea is new", Drive, HubSpot, ERP) with Connect for missing ones. Slack posts are content-free (counts and a link, never quotes or names) and go through the WS-13 Slack route; the row is hidden while WS-13 is off. SSO status comes from WS-11 `team.sso.status`. "Require SSO for staff" is shown read-only with "Managed in Team settings" because WS-11 v1 only reports status. "Email codes for outside respondents" is an admin toggle (default on). Voice: the admin picks a **persona**; the provider row follows Risk 8 (until decided, it shows "Matrix voice" with no provider name, per WS-14).
- **R38b** People and roles (no frame): lists programme participants with the `role_label` and `team_label` that R12 uses. Members default to their WS-11 roster role and team; externals get labels from the invite. Admins can edit labels (revision-checked). Changing a label recomputes attribution for that person's shared findings.
- **R39** Privacy: review-before-share and blur-typed-text are on and locked. "Hide names by default" is on; turning it off only adds a "show my name" opt-in to the consent card and never reveals a name without consent. Never-record apps (≤100). Retention: audio 30 days (1–90), screenshots 90 days and then steps only (7–365), transcripts while open (max 2 years after close). Consent record counts and CSV download. Where data lives. Delete a person's data removes their transcripts, captures and quotes, then recounts findings.
- **R40** The six 78.38 errors are implemented with the exact copy and actions shown there.
- **R41** The Team sidebar shows a Discovery group (Programmes, Interviews, Questionnaires, Capture sessions, Process maps, SOPs, Opportunities, Adoption, Discovery settings), with live counts.
- **R42** Every action is in ⌘K. Shortcuts: `N` new interview, `R` remind, `E` export, `⌥⌘P` pause capture. Single-key shortcuts fire only when focus is not in a text field.
- **R43** Withdraw consent (78.33 "Withdrew later"): the share confirmation mail and the person's Matrix inbox item carry a "Withdraw" link valid while the programme is open. Withdrawing writes a `withdrawn` consent row and runs the R39 erase for that person's sessions, captures and answers in this programme, then recounts findings. It is not undoable and uses a typed confirmation.
- **R44** CLI parity: every Discover operation registered in the App OS registry gets the WS-2 CLI binding (`matrix discover …`, 2773 C5). Operations not yet merged stay listed as `missing` there, never stubbed.

## UX rules from the quality bar, applied

- **Perceived latency:** tabs and rows prefetch on hover or focus. Skeletons appear only after 150 ms. The live page opens the Discover WebSocket in `pending` state and fetches the persona and topics while the consent card is open, so "I agree, start" leads to Tully's first audio in under 1.5 s. **Nothing is captured or sent to a voice provider before consent:** the microphone stream from the mic check stays local, and the WS-14 interview session (and its funding reserve) is opened only on "I agree, start". Optimistic UI shows the topic bar and "Tully is joining" within one frame of the click.
- **Optimistic UI:** keep/drop finding, bookmark, vote, project move, remind, idea status and SOP autosave apply instantly and reconcile on `revision`. On a 409 the user's version stays visible, with "Their change / Keep mine". Transcript edits are never reverted silently.
- **Coyote time:** live audio shows "Reconnecting" after 800 ms without a heartbeat and "Connection lost. Your answers so far are saved" after 5 s. Remove invitee, delete SOP draft, decline idea and archive interview have a 5 s undo. **Delete everything (R10) and erase a person (R39) are not undoable:** they use a typed confirmation instead.
- **Hitstop:** a 70 ms settle and one accent pulse only on Share transcript, Hatch from discovery, Publish SOP and an idea → project. Skipped under reduced motion.
- **Graceful degradation:** no voice provider, or `discover_voice` off, leads to "Answer in writing". Web has no capture: "Open Matrix Desktop to do this". A missing ERP connector shows "Connect in Settings". No AI credit puts jobs in `needs_credit`, with a clear prompt on home. An offline host computer gives cached read-only views with a stale timestamp. A failed analysis keeps earlier results.
- **Progressive disclosure:** the interviewer's prompt, model and topic weights are behind "Advanced". Settings shows privacy first.
- **Information scent:** every count is a link; evidence chips name their kind (Quote · AP clerk, Finance; Capture · AP coding; ERP log). Sidebar counts are live. A label never hides an empty target (the empty state shows instead).
- **Liveness:** each rabbit status line carries a timestamp and is marked stale after 2 min. A watchdog turns any job or session past its deadline into `stalled` with Retry. Every wait (hatch draft, name request, capture request) has an expiry (7, 14 and 7 days) and an owner.
- **Deadlock freedom:** locks are taken in a fixed order (programme → interview → session or SOP), with no network calls inside a transaction. Bridge waits are one-directional (Discover waits on WS-6 events, never the reverse).
- **Linearizability:** sessions, name reveals, SOP versions and automations each have one writer with `WHERE revision = :base`. A name reveal is applied once: `UPDATE … WHERE status='asked'`. All Discover views read the one ordered `discovery.*` event stream.
- **Zero-bug policy:** a WS-12 bug found in the daily dev build is fixed within 2 days (high) or 7 days (low), or marked won't-fix with a reason. While a WS-12 high bug is open, no new WS-12 feature layer is opened. Privacy defects (a name, quote or frame visible before Share or without consent) are always high.
- **Vacuously true:** coverage % needs ≥1 topic, and a team's coverage needs ≥1 invited person (otherwise "—", not 0% or 100%). "Saved" needs ≥1 measured week. "0 failures" needs ≥1 run. Patterns need ≥5 shared interviews ("Ledger needs 5 interviews", 78.38). The consent record shows real counts or its empty state. A required test lane must assert that ≥1 test executed.

## Data model

Owner Postgres on the host computer, via Kysely. A versioned runner (pattern `gateway/src/bots/database-migrations.ts`) records versions in `discovery_schema_migrations`, one transaction per version. Every row carries `programme_id` or `org_id`; CHECK constraints mirror the Zod bounds.

- **Identity (separate from content):** `discovery_participants` (id, programme_id, kind member|external, actor_id?, email_hmac, email_enc, display_name, role_label, team_label).
- **Interviews:** `discovery_programmes`, `discovery_programme_rabbits` (role interviewer|analyst|writer, rabbit_id?), `discovery_interviews` (goals, topics jsonb ≤64 KiB, style, language, max_minutes, voice_id, privacy, status, revision), `discovery_invitations`, `discovery_interview_sessions` (state machine `pending→consented→active⇄paused→ended→shared`, or `declined|abandoned|failed|deleted`; current_topic; resume_expires_at; keep_audio; revision), `discovery_transcript_segments` (≤2,000 per session, text ≤4 KiB, edited), `discovery_session_notes`.
- **Insight:** `discovery_findings` (kind, statement, status supported|disputed|confirmed|dropped, mention_count, revision), `discovery_evidence` (finding_id, source kind and id, segment/frame/log-row/answer ref, quote, participant_id), `discovery_name_reveals`, and `discovery_consents` (append-only: participant, subject, decision agreed|declined|withdrawn, policy_version, text_sha256, channel, at).
- **Questionnaires:** `discovery_questionnaires`, `_questions`, `_responses`, `_answers` (≤8 KiB).
- **Capture:** `discovery_capture_requests`, `_sessions`, `_frames` (object path, app, blurred_count, at), `_steps`.
- **Process:** `discovery_log_imports` (mapping, status, stopped_at_row, error_code), `discovery_log_events` (case_id, activity, at, role, extras ≤1 KiB), `discovery_process_maps` (graph jsonb, revision).
- **SOPs:** `discovery_sops`, `_sop_versions` (immutable), `_sop_bookmarks`, `_sop_feedback`.
- **Decide and act:** `discovery_ideas`, `_idea_votes`, `_projects`, `_assessments`, `_maturity_snapshots`, `_playbook_progress`, `_reports` (version, snapshot jsonb ≤2 MiB, pdf path), `_automations` (kind, target_ref, status draft|pilot|live|stopped, estimate, success), `_automation_reports` (week, handled, handed_back, measured_minutes_saved, failures; unique on automation and week, upsert `ON CONFLICT`).
- **Settings and plumbing:** `discovery_settings` (revision), `discovery_jobs` (kind, target, status, lease_until, attempts ≤3), `discovery_events` (bigserial seq, programme_id, type, payload ≤4 KiB; kept 30 days or 100k rows per programme).

Files live under `$MATRIX_HOME/data/discovery/<programmeId>/{audio,frames,imports,reports}`, created with `{flag:'wx'}` through `resolveWithinHome`. **Platform** (Kysely migration under `platform/src/discovery/`) adds `discovery_public_links` (slug, kind interview|questionnaire|review|resume|name_request, org_id, machine_id, expires_at, status), `discovery_email_codes` (code hash, attempts), `discovery_respondent_sessions` (session-id hash, link, email_hmac, expires_at), `discovery_rate_buckets` (key hash, window, count; upsert `ON CONFLICT`) and `discovery_assertion_jti` (jti, exp; replay guard, pruned at exp). It stores no content.

Owner-Postgres additions from this review: `discovery_participants` gains `labels_revision`; `discovery_ideas` carries `status open|in_review|project|declined`, `found_by` and `revision`; `discovery_programme_rabbits` carries `draft_id`; `discovery_automations` carries `draft_id` and status `abandoned_draft`. All file writes use `fs/promises` (no sync I/O in handlers).

**Expand → migrate → contract.** Every table is new (expand only). The previous host bundle ignores them. Rollback is a flag flip, and the tables stay. Any later column change follows expand (nullable, dual-write), backfill job, then contract one release later.

## Contracts

- **`@matrix-os/contracts/discovery`** (new subpath, `packages/contracts/src/discovery/*.ts`, `zod/v4`): `ProgrammeSchema`, `InterviewDraftSchema`, `TopicSchema`, `InvitationBatchSchema`, `ConsentCardSchema`, `SessionStateSchema`, `TranscriptSegmentSchema`, `LiveFrameSchema` (a discriminated union of `audio | text | control | caption | note | state`), `FindingSchema` (attribution `{ kind: "role_team" | "team" | "anonymous" | "named", label }`, never raw identity), `EvidenceRefSchema`, `NameRevealRequestSchema`, `QuestionnaireSchema` (question union by `type`), `CaptureRequestSchema`, `CaptureFrameMetaSchema`, `LogMappingSchema`, `ProcessMapSchema`, `SopBlockSchema` (union by `type`), `IdeaSchema`, `RoiSchema`, `AutomationBridgeRequestSchema` (union by `kind: rabbit | app | schedule`), `AutomationReportSchema`, `DiscoverySettingsSchema`, `DiscoveryEventSchema`, and the briefs `DiscoveryHatchBrief`, `DiscoveryAppBrief` and `DiscoveryRoutineBrief`.
- **Analysis schemas** port finna `ExtractedInterviewData` (`apps/api/src/db/schema.ts:1397-1430`) and the workflow types after it (`InterviewEvidenceRef`, `InterviewWorkflowStep`, `InterviewWorkflowVariant`, `InterviewWorkflowException`, lines 1433-1487), without `sentiment` and `demo`. `processes[].participants` and person-type `entities` become role labels, never names. A contract test fails on any field named for emotion, sentiment or personality (EU AI Act Art. 5(1)(f)). The pure functions ported from `voice-interview-workflow.ts` are `resolveEvidence` (:97), `buildWorkflowComparison` (:183), `aggregateFindings` (:341), `buildProcessMap` (:576), `sanitizeWorkflow` (:903) and `sanitizeFindings` (:985).
- **OpenAPI** (generated from the WS-2 App OS registry, `packages/contracts/src/app-os/operations.ts`; one operation per route, each with its `PUBLIC_API_BINDINGS` line and scope):
  - `/api/discovery/analytics/interviews[.csv]?programmeId=` (cross-programme, R13), `/api/discovery/programmes[/{pid}]`, `/{pid}/participants[/{id}]` (R38b), `/{pid}/overview`, `/{pid}/interviews[/{iid}]` (+`publish`, `archive`, `invitations`, `invitations/remind`, `links`, `results`, `analysis/rerun`).
  - `/{pid}/findings[/{fid}]`, `/{pid}/findings/{fid}/name-requests`, `/{pid}/analytics/{interviews|captures}[.csv]`, `/{pid}/questionnaires/...`, `/{pid}/captures/...`, `/{pid}/log-imports/...`, `/{pid}/maps/{mid}`, `/{pid}/sops/...`.
  - `/{pid}/ideas/...` (+`votes`, `project`, `automations`), `/{pid}/projects/...`, `/catalog/{automations|playbooks}`, `/{pid}/readiness`, `/{pid}/maturity`, `/{pid}/reports/{v}[.pdf]`, `/{pid}/automations/{aid}/reports`, `/settings`, `/{pid}/consents[.csv]`, `/{pid}/participants/{id}/erase`.
  - Respondent routes `/api/discovery/respondent/*`, reached only through the platform relay.
  - Platform public paths: `/api/discovery/public/{slug}/{verify|consent|decline|session|transcript|share|answers|name-request|withdraw}` and the public live WebSocket `/api/discovery/public/{slug}/live` (under the cookie path, see Security).
  - Member WebSocket `/ws/discovery/live/{sessionId}` (in Matrix, R5), registered as a pattern in `WS_QUERY_TOKEN_PATH_PATTERNS` (`gateway/src/auth.ts:129`; the exact-path list cannot match a session id) with a single-use 60 s ticket.
- **SDK** (`@matrix-os/client`): `client.discovery.{programmes, interviews, invitations, findings, nameRequests, analytics, questionnaires, captures, logImports, maps, sops, ideas, projects, catalog, readiness, maturity, reports, automations, settings, consents}` with list/get/create/update methods returning `{ items, nextCursor }` pages (≤100), plus `client.discovery.live.connect(sessionId)`.
- **Events** (topic `discovery:<pid>` on the WS-2 stream, resumable by `after=<seq>`; like WS-6's events, each carries IDs and allowlisted state only, never names, emails, quotes or transcript text; clients refetch): `programme.updated`, `invitation.changed`, `session.state`, `session.shared`, `finding.upserted`, `name_reveal.changed`, `capture.changed`, `import.progress`, `map.updated`, `sop.changed`, `idea.changed`, `project.moved`, `automation.report`, `job.state`.
- **MCP tools** (scope `discovery.automation`, added to `packages/contracts/src/app-os/scopes.ts`, grantable to tokens only, bound to one automation id): `discovery.get_sop`, `discovery.report_outcome`, `discovery.add_finding`.

## Security architecture

| Route group | Auth | Who |
|---|---|---|
| Programme admin routes, settings, participants, erase, consents, reports, cross-programme analytics | `requireRequestPrincipal` (`gateway/src/request-principal.ts:170`) + WS-11 `resolveOrgPrincipal(actorId, orgId)` with role `org:admin`, or the host owner | admin |
| Read-only results, SOP viewer, report share link | org member of the programme's org | member |
| Capture requests, own interview sessions in Matrix, member WS `/ws/discovery/live/*` | org member who is also the participant (ticket bound to principal and session) | employee |
| `/api/discovery/respondent/*` and the relayed public live WS | platform runtime bearer + HMAC respondent assertion header (linkId, participantId, sessionId, method, path, exp ≤5 min, `jti` single-use, platform secret) | respondent |
| `/api/discovery/public/*` (platform) | public; email code, then an opaque HttpOnly, Secure, SameSite=Lax session cookie with `Path=/api/discovery/public/<slug>` (4 h), so it reaches the public API and live WS but no other route | anyone with the link |
| `.../automations/{aid}/reports`, MCP tools | WS-2 scoped token, scope `discovery.automation`, bound to one automation | rabbit or app |
| Erase, withdraw, Delete everything | as above, plus a typed confirmation field validated server-side | admin / respondent |

- **Validation:** Zod on every body, path and query. Path ids use prefixed regexes (`dpg_`, `div_`, `dss_`, …). `bodyLimit` on every mutating route, DELETE included: 64 KiB JSON, 2 MiB SOP, 50 MiB import upload streamed to disk, 1.5 MiB frame. A WebSocket frame is ≤64 KiB and validated with `LiveFrameSchema`. Files resolve only via `resolveWithinHome`.
- **Public links:** slugs are 128-bit random (base32), never derived from ids or names. Every public POST checks `Origin` against the app origin (cookie + SameSite=Lax is not the only CSRF defence). `verify` answers the same way whether or not the email is invited (no enumeration).
- **Uploads:** capture frames must sniff as PNG or WebP (magic bytes, not the header) and decode within the size cap; imports must parse as CSV/XLSX. **CSV exports** (R13, R16, R19, R39) prefix any cell starting with `= + - @ \t \r` with `'` (formula injection).
- **Rate limits (platform):** verify 5 per minute per IP, 20 per hour per link and email; code sends 3 per hour per email and 500 per day per programme; respondent writes (autosave, segments) 10 per second per respondent session. Counters live in Postgres (`discovery_rate_buckets`, pruned hourly), not in memory.
- **Website read (R29):** only the org's verified domain. DNS resolve, then reject private, loopback, link-local and metadata ranges. `redirect: "error"`, 10 s timeout, 2 MiB cap. A residual DNS-rebinding risk is documented.
- **Errors:** stable codes (`discovery_link_expired`, `discovery_capacity`, `voice_unavailable`, `import_row_invalid`, `needs_credit`, `not_enough_sources`) map to 78.38 copy. WS-14 `SafeVoiceErrorCode` values map as `session_limit_reached → discovery_capacity`, `unavailable | provider_unavailable | timeout → voice_unavailable`, `allowance_exhausted → needs_credit`, `microphone_denied → mic blocked tile`. Never send provider names, Postgres errors, paths or Zod issues. Missing dependencies (no host key, no Kysely) return a generic 503, never 404. The client allowlists the codes above and shows generic copy for anything else. Logs carry coarse error classes only, and never audio, transcript text or emails.
- **Credentials:** voice keys stay on the platform (WS-14 relay); connector tokens stay with the integrations broker and WS-11 vault; email is stored as an HMAC plus AES-GCM ciphertext with a host key (`MATRIX_HOME`-scoped secret, created on first start with `{flag:'wx'}`, mode 0600, never logged). The platform sees an outside respondent's email only in transit to send the code and keeps only its HMAC.

## Integration wiring

- **Gateway startup:** `server.ts` gets one line, `discovery = await startDiscovery({ kysely, homePath, eventBus, voice, rabbits, routines, integrations, orgPrincipal, flags })` (`gateway/src/startup/discovery.ts`). Every dependency is injected and checked at registration (a missing required one fails startup with a coarse log; an optional one, such as WS-6 or WS-14 being off, selects the degraded state). No `globalThis`. It runs migrations, then the job worker (concurrency 2, lease 2 min, claims with `FOR UPDATE SKIP LOCKED`), then the retention sweeper (hourly) and the temp sweeper (hourly, `lstat`, symlink-safe), then subscribes to `rabbit.hatched` from its stored cursor, then mounts routes. `discovery.close()` is on the shutdown path, before the Kysely pool closes: stop accepting live sessions, send each one a `state: paused` frame, end their WS-14 sessions, stop timers, release leases, close the event subscription.
- **Platform startup:** `platform/src/discovery/wiring.ts`, one registration line in `platform/src/main.ts`. Public routes relay via `resolveSiteMachineUpstream` (`sites/machine-upstream.ts:21`, which returns null for an offline machine → generic 503 "This interview is paused"). WS upgrades follow the existing upgrade pattern; the relay registry is capped (2,000 sockets, 8 per machine), swept by `lastTouched` and drained on platform shutdown.
- **Desktop main:** `desktop/src/main/discovery-capture/` registers IPC `discovery-capture:{request,start,pause,stop,frames,share}`, typed and validated in main; the channels are added to the preload allowlist in `desktop/src/preload/index.ts`.
- **Shell:** public pages `shell/src/app/talk/[slug]` and `shell/src/app/q/[slug]` render on the platform-owned app shell, so they need a platform deploy (AGENTS.md pre-VPS rule). `/talk/` and `/q/` are added to `isPublicShellPath` (`shell/src/lib/proxy-routes.ts:47`) and `isPublicPilotShellPath` (`shell/src/lib/pilot-cohort-access.ts:5`), and their assets are platform-served (no customer-VPS asset URLs). The built-in `__discover__` is handled in both `Desktop.tsx` and `canvas/CanvasWindow.tsx` and never falls through to `AppViewer`.
- **Flags:** UI and routes require `studio_v2 && studio_v2_discover`. `discover_voice`, `discover_capture` and `discover_public_links` (platform `PLATFORM_FEATURE_FLAGS`, one line) are kill switches; each fails closed to its degraded state.

**Consumes**
- WS-2: `@matrix-os/client`, the App OS operation registry and scopes (PR #3948), the S5 event stream `client.computer(slot).subscribe("discovery.events", { after })` on the host computer, scoped tokens, the CLI binding (2773 C5).
- WS-3: `packages/ui` Studio primitives (Empty state `3032:443`, Toast, Dialog), the Team sidebar slot.
- WS-4: inbox item push and inbox kinds registration.
- WS-5: `client.chats.create({intent:"build-app"})`, Error banner.
- WS-6: `client.rabbits.drafts.{create,get,hatch,discard}` with `source: "discovery"`, `HatchFlow`, event `rabbit.hatched{rabbitId,operation}`, `rabbit.status`, `client.rabbits.get`.
- WS-9: built-in window registry, routed-browser navigation hook for "Browser only" capture.
- WS-10: `@matrix-os/office/xlsx` (already on `main`).
- WS-11: `OrgComputerRef`, `resolveOrgPrincipal(actorId, orgId)`, `client.team.members.list`, `team.sso.status`, app sharing, read-only `connectors.query` (10 s, 5,000 rows).
- WS-13: Slack outbound post (R38), optional.
- WS-14: `voice.capabilities()` (personas), `voice.sessions.open({ mode: "interview", briefId })`, `VoiceClientFrame` / `VoiceServerFrame`, `SafeVoiceErrorCode`, the `mock` adapter for tests.
- WS-15: Matrix AI readiness and credit.
- WS-16: Gmail send.
- WS-17: push for inbox kinds.

**Needs from other workstreams** (each lands as a contract PR through the WS-2 coordinator before the consuming layer; until then the consuming layer stays behind its flag):
1. **WS-14:** a host-internal interview opener, `voice.sessions.openForRespondent({ briefId, maxSessionMs: 32 min, locale, persona })`, callable only in-process by the Discover service. The respondent is not the owner, so `/api/voice/sessions` (owner-only) cannot be used. Funding comes from the host computer (Risk 6). Frames are proxied by Discover; the respondent never gets a WS-14 ticket.
2. **WS-6:** `rabbit.hatched` (or the rabbit record) exposes the source `draftId`, so R34 can correlate without guessing; a server-side `rabbits.tasks.run(rabbitId, { input, outputSchema, authorizedEffects: ["read"], timeoutMs })` for Ledger and Quill analysis jobs. Without it, analysis jobs call the Matrix AI model route directly with the rabbit's persona prompt, and the rabbit's activity line is written by Discover.
3. **WS-4:** inbox kinds `discovery.capture_request`, `discovery.name_request`, `discovery.sop_review`, `discovery.interview_invite`.
4. **WS-3 / WS-11:** the Team sidebar slot for the Discovery group (2789 R-05).

**Produces:** the items above, the Discover operations in the App OS registry, and the four inbox kinds above.

## Failure modes

- **Timeouts:**
  - voice open 8 s;
  - a provider silence of 20 s → reconnect once, then "Type instead";
  - analysis job 120 s per call, 3 attempts with backoff 30 s / 2 min / 10 min, then `failed` with Retry;
  - website read 10 s, mailer 10 s, connector read 30 s;
  - every `fetch` has `AbortSignal.timeout`.
- **Concurrency:**
  - ≤8 live sessions per host; the next one gets `discovery_capacity` ("Tully is in other interviews, try again in a minute");
  - invitation batches are idempotent on `(interview, email_hmac)` with `ON CONFLICT DO NOTHING`;
  - findings recount inside one transaction;
  - remind uses `UPDATE … WHERE last_reminded_at < now()-24h`.
- **Crash recovery:**
  - the transcript is persisted per final segment, so a crash loses at most the in-flight partial;
  - sessions left `active` at boot become `paused`, resumable for 10 min, then `abandoned`;
  - leased jobs expire and retry;
  - imports resume from `stopped_at_row`;
  - frames are written to tmp then renamed.
- **Offline and reconnect:**
  - the respondent client buffers ≤10 s of audio while reconnecting, then drops it and shows "Type instead";
  - admin views resume from the event cursor;
  - Electron capture queues frames locally (≤300 MB) and uploads on Share with per-frame idempotency keys.
- **Dependency failure:**
  - WS-14 cuts the session for budget (`allowance_exhausted`) → the transcript so far is saved, the session pauses, and the respondent is offered "Answer in writing"; the organiser home shows `needs_credit`;
  - a gap in the `rabbit.hatched` subscription (cursor expired) → a reconcile job lists Discover automations in `draft` and checks each draft through `drafts.get`;
  - PDF render: 60 s timeout in the job worker, ≤50 pages, then `failed` with Retry; the snapshot stays valid without a PDF.
- **Partial failure:** Share commits transcript visibility, findings and the consent row in one transaction. Audio deletion runs after commit; on failure the sweeper retries. Erase deletes rows in one transaction, files afterwards, and recounts.

## Resource management

- **In-memory:** the live session registry (cap 8, swept every 30 s by `lastTouched` > 60 s, drained on shutdown), outbound buffer ≤2 MiB per session (exceed → close 1013), captions ≤200 kept in memory, a per-session pending-audio buffer ≤10 s. The platform relay registry is capped as in Integration wiring. Email-code attempts, rate buckets and assertion `jti`s live in Postgres, not memory. Eviction of a live session clears its timers, its WS-14 handle and its buffers together.
- **Disk:** audio and frame retention (R39), temp imports 24 h TTL, report PDFs ≤20 per programme (oldest unreferenced pruned), the Electron pending-capture dir pruned after 7 days. Per-programme disk quota 5 GiB (audio + frames + imports); over quota, new captures and uploads get `discovery_capacity` and home shows the usage.
- **Postgres:** events kept 30 days or 100k per programme; jobs: terminal rows pruned after 14 days.
- **Third-party data flow (shown on the consent card and in 78.33):** live audio and text go to the platform-selected voice provider for the call only. Analysis text goes to the rabbit's model route. Nothing is used for training.

## Performance budgets (CI)

| Budget | Target | Measured by (file · CI lane) |
|---|---|---|
| Home overview API (60 interviews, 500 findings) | p95 < 300 ms | `tests/perf/discovery/overview.perf.ts` (Vitest bench on real Postgres) · `perf-discovery` |
| Discover view/tab switch, warm | < 100 ms | `tests/e2e/discovery/perf/tab-switch.spec.ts` (Playwright trace mark), Web Desktop + Electron · `e2e-perf` |
| Findings and responses lists, 10k rows | 60 fps scroll (p95 frame < 16.7 ms), virtualised | `.../perf/lists.spec.ts` frame-timing · `e2e-perf` |
| Opportunity matrix, 200 dots | input-to-paint < 50 ms | `.../perf/matrix.spec.ts` Event Timing · `e2e-perf` |
| Transient UI (toasts, undo, reconnect banner) | CLS = 0 | `.../perf/layout-shift.spec.ts` · `e2e-perf` |
| Consent → first Tully audio | p75 < 1.5 s over 20 runs | `tests/e2e/discovery/voice-latency.spec.ts` with WS-14's `mock` adapter (frames validated by the real `VoiceServerFrame` schema) + injected 150 ms RTT · `e2e-perf` |
| Caption after final segment | < 500 ms | same harness |
| Barge-in stops playback | < 200 ms | same harness |
| SOP editor keystroke | input-to-paint < 50 ms; autosave debounce 600 ms | `.../perf/sop-editor.spec.ts` · `e2e-perf` |
| Public form and join page on mid-tier phone profile | TTI < 2 s, JS ≤ 150 KB gz | Lighthouse CI mobile on `/q/<fixture>` and `/talk/<fixture>` · `lighthouse` |
| Import of 200k rows / map of 50k events | < 60 s / < 3 s | `tests/perf/discovery/{import,map}.perf.ts` · `perf-discovery` |

A regression fails the PR. Each perf lane asserts that ≥1 measurement ran (no vacuous pass). The real-provider voice latency is measured separately in a scoped, cost-bounded `voice-provider` lane on a preview VPS (not a PR gate; results go to the S2 record).

## Observability

- PostHog events (no names, emails or content; programme id hashed): `discovery_programme_created`, `discovery_interview_published`, `discovery_session_consented`, `discovery_session_shared`, `discovery_session_declined`, `discovery_capture_shared`, `discovery_import_completed`, `discovery_sop_published`, `discovery_idea_to_automation`, `discovery_automation_live`.
- Error tracking with coarse classes only, per the error policy.
- WS-12 SLO dashboard: consent → first audio p75, session completion rate, share rate, job failure rate, stalled-job count, relay 5xx rate.

## Surface matrix

| Surface | UI | Behavior | State/recovery | Automated tests | Real evidence |
|---|---|---|---|---|---|
| Web Canvas | pass (`__discover__` window, all admin screens; member's own interview in the window) | pass, except capture → "Open Matrix Desktop" | pass (event cursor resume, offline host → cached read-only) | pass (component + e2e on the canvas route) | pass (preview VPS) |
| Web Desktop | pass (Team rail group + `__discover__`) | pass, except capture | pass | pass (journey e2e) | pass (preview VPS) |
| Electron Desktop | pass (reference) | pass, including capture | pass, including the pending-capture queue across restart | pass (journey e2e + packaged macOS build for capture) | pass (Mac) |
| Web Mobile | pass for respondent pages (78.4, 78.5, 78.6, 78.7c, 78.10, 78.36, 78.37, 78.38 link tile); admin: read-only home and results | pass | pass (reconnect, resume link) | pass (mobile viewport, WebKit + Chromium) | pass (real iOS Safari and Android Chrome) |
| Native Mobile | N/A for admin screens: no Figma frames; name, capture and invite requests arrive as WS-17 push and open the Web Mobile pages | N/A* | N/A* | push payload contract test only | push → Web Mobile page on a device |

Recorded parity exceptions, which need Hamed's approval: (1) capture is Electron-only, macOS-only in v1 (OS permissions, native input hook; Risk 4); (2) Native Mobile has no admin Discover and no native respondent screens; (3) Web Mobile admin is read-only (no Figma frames for mobile admin); (4) public respondent pages exist only on the web (they are reached without a Matrix account).

## Acceptance: journey e2e (Web Desktop and Electron; respondent rows also on Web Mobile)

Journey matrix for the privacy-critical paths (format from `docs/dev/testing-effectiveness.md`). All run against the real gateway, real Postgres and the real platform relay; only the voice provider is the WS-14 `mock` adapter, and only WS-6/WS-5 hatch and build are fixtures where those workstreams are off.

| Actor and start | Action | Observable completion | Failure / recovery | Authority / data boundary | Surface · lane |
|---|---|---|---|---|---|
| Outside respondent with an invite link (E2) | code → consent → talk → review → Share | organiser sees `done` and findings with role, team labels; respondent's edits persisted | socket drop at 800 ms / 5 s, resume same topic (E4) | no segment readable by admin before Share; platform rows hold no content | Web Desktop, Web Mobile · `e2e-discovery` |
| Respondent who declines (E3) | "Not now" | organiser sees `declined` only | "Remind me Friday" sends one more, then stops | zero session/segment rows; one consent row | Web Mobile · `e2e-discovery` |
| Admin asks to show a name (E5) | Ask with reason → person declines | finding still shows role, team; record shows the request | double-click reveal applies once | organiser never sees the decline reason | Web Desktop + inbox · `e2e-discovery` |
| Person withdraws later (R43) | Withdraw → typed confirm | their quotes are gone, counts recomputed | crash between rows and files → sweeper finishes | consent row `withdrawn` | Web Mobile · `e2e-discovery` |
| Employee asked to capture (E7) | consent → pause on 1Password → share | timeline and SOP draft visible to admin | app restart with pending frames → upload resumes, no duplicates | frames unreadable before Share; secure field withheld | Electron (packaged macOS) · `e2e-electron` |
| Admin turns idea into a rabbit (E11) | Hatch → WS-6 hatches | automation row linked once; reports show "estimate" until a measured week | replayed `rabbit.hatched` → no duplicate | token scope bound to one automation | Web Desktop, Electron · `e2e-discovery` |

Every required lane asserts that ≥1 test executed and fails on skips or missing configuration.

- **E1** First run → plan interview → publish (78.34, 78.2, 78.35).
- **E2** Invite → email code → consent → live with the fake voice adapter → end → review → share; the organiser sees `done` (78.3, 78.4, 78.5, 78.6).
- **E3** Decline: nothing stored; the organiser sees `declined` (78.36).
- **E4** Drop the connection mid-interview → resume at the same topic; delete partials (78.37, 78.38).
- **E5** Results show anonymised attribution, then ask, reveal and decline (78.7, 78.7b, 78.7c, 78.33 record).
- **E6** Questionnaire build → preview (no writes) → public answer → responses and CSV (78.9–78.11).
- **E7** Capture request → consent → pause on a never-record app → share → timeline → SOP draft (78.12, 78.13, 78.17); Electron only.
- **E8** Import a CSV with a bad row → fix → resume → map shows a disputed step (78.15, 78.14).
- **E9** SOP edit, autosave conflict, publish v3, bookmark (78.16, 78.18).
- **E10** Opportunities → idea → project → playbook progress → maturity → report v2 PDF (78.19–78.26).
- **E11** Turn into automation → hatch (WS-6 fixture) → reports → measured impact → new finding becomes an idea (78.27, 78.28, 78.30).
- **E12** Build app brief opens a chat (78.29).
- **E13** Analytics with k-anonymity and CSV (78.8, 78.31).
- **E14** Settings: retention change, erase a person, then recount (78.32, 78.33).
- **E15** Each 78.38 error tile through fault injection.
- **E16** Withdraw consent after Share, then the recount (R43, 78.33 "Withdrew later").
- **E17** People and roles: change a role label → attribution on shared findings updates; k<3 falls back to `team` (R38b, R12).

## Dead code removed

None exists in this area on `origin/main` (git grep above). I checked these candidates and keep them:
- `gateway/src/onboarding/gemini-live.ts`: live, imported at runtime by `onboarding/ws-handler.ts:11` and `vocal/ws-handler.ts:7` (`server/voice-ws-routes.ts:6` and `server.ts:150` import only its type). WS-14 replaces the relay (2791 B2) and owns any cleanup.
- Figma 32.1–32.9: design-only, kept for reference by the journey board.

If WS-14's port replaces direct Gemini use, the onboarding cleanup belongs to WS-14.

## Risks and open questions for Hamed

1. **Public URL.** Figma shows `acme.matrix-os.com/talk/...`, but AGENTS.md forbids per-handle subdomains. This spec uses `app.matrix-os.com/talk/<slug>`. Approve, and update Figma 78.3/78.4.
2. **Company computer.** It doesn't exist until WS-11. Is the creator's-computer fallback acceptable, with a programme export/import to move to the org computer later?
3. **Legal.** GDPR, works councils, and AI Act Art. 5(1)(f) for workplace interviews and capture. Keep `studio_v2_discover` internal-only until a DPIA and legal review are done. Who owns that?
4. **Capture spike S1.** Per-click capture needs a native input hook (`uiohook-napi`) and macOS Accessibility plus Screen Recording. Field blur uses the AX focused-element frame; when AX is missing the frame is withheld (fail closed). Windows and Linux capture are out of v1.
5. **Voice spike S2.** A server relay (respondent ↔ platform ↔ host gateway ↔ WS-14 platform speech relay ↔ provider) keeps voice provider-agnostic and the keys hidden, but adds two hops compared with finna's client-direct ephemeral token. If p75 first audio exceeds 1.5 s, should we accept a higher budget or add a client-direct mode behind WS-14's API?
6. **Analysis and voice cost.** Both are charged to the host computer's Matrix AI credit (WS-14 funds voice per session). Confirm, or charge the org pool (WS-15). A 15-minute interview × 60 people is the sizing case.
7. **Not ported:** the Chrome extension and the Tauri recorder (replaced by Electron capture), personal search (spec 012 → 74 Brain), Academy (015).
8. **Voice provider in Settings.** Figma 78.32/78.33 show "Voice provider · Gemini Live" as a dropdown. WS-14 (2791) says the provider and model are never shown and platform policy picks them. This spec follows WS-14 (persona picker, "Matrix voice" label). Approve, or allow the provider name in the admin-only Discover settings (useful for DPIA disclosure)?
9. **Catalogue content.** finna has 11 automation patterns and 6 playbooks; Figma shows 42 and 11. Write the 31 patterns and 5 playbooks (who reviews?), or ship 11 and 6 and let the counts follow the data?
10. **"Require SSO for staff"** (78.32) needs SSO enforcement, which WS-11 v1 does not have. Read-only in v1, as specified?
11. **People and roles** has no Figma frame. Use the R38b list (labels that drive anonymity), or design a frame first?


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Renamed (consumed):** `client.events.subscribe({topics, cursor})` → `client.computer(slot).subscribe("discovery.events", { after })` on the host computer.
- **Needs now produced:** WS-14 host-internal `voice.sessions.openForRespondent({ briefId, maxSessionMs, locale, persona })` (2791 D1); WS-6 `draftId` on `rabbit.hatched` (A4) and server-side `rabbits.tasks.run` (C6, Wave 3); WS-4 accepts source `discovery` with kinds `discovery.capture_request|name_request|sop_review|interview_invite` (WS-12 implements the `InboxSource`); the Team sidebar slot is WS-11 `TeamSidebarGroupSlot`.
- **Not produced in v1:** WS-9's routed-browser navigation hook for "Browser only" capture (open question 28 recommends deferring it).
- **Moved to Hamed:** Risks 1, 3, 4, 5, 6, 8, 9, 10, 11 and the parity exceptions (open questions 3, 9, 22, 35, 51).

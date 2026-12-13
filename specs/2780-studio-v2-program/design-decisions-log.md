# Queued for the next Figma pass (send when design pass 3 finishes)
- Voice settings modeled on Orca (Hamed screenshot /home/hamed/.local/state/herdr-core/default/files/t14m/herdr-paste-1796660613512898000.png):
  - dictation toggle, shortcut, Auto / Hold / Toggle mode
  - speech models on this computer or in the cloud, with quality, size and Download
  - language, microphone input and test, stop after silence
  - a mic button in every composer and terminal, with live transcription
- Use Orca's full settings nav from that screenshot as a checklist: Agents, MCP servers, AI provider accounts (optional), Orchestration, Computer Use, Voice, Account, General, Workspace cleanup, Integrations, Mobile, Bots, Automations, Artifacts (beta), Share skills (beta), Shared links, Agent session search, Git & source control, Task sources, Terminal, Quick commands, Browser, Mobile emulator. Also the status bar usage segments ("Used 9% 6d 20h · 0% Fable").
- Rule: Matrix must be a superset of Orca, t3code and Herdr.
- Matrix agent overlay (Clippy-like), redesigned. Current design: /home/hamed/.local/state/herdr-core/default/files/t14m/herdr-paste-1796660783251386000.png (rabbit avatar, "Hey Hamed", quick starts, composer, "Matrix AI · Change").
  - Reachable from Studio, Desktop and Canvas.
  - Minimizes to just the rabbit icon, which can be dragged anywhere and snaps to edges. Show these states: expanded, minimized rabbit, dragging, and rabbit with an attention badge when the agent needs you.
  - Expanded overlay restyled with Studio foundations. It keeps the quick starts and composer, adds context chips (current project, tab, computer), and a "Open as chat tab" control.
  - Replace the plain agent icon in the top bar with the Matrix rabbit mark, with states for idle, working (subtle animation) and needs-you.
- Decisions (Hamed, 2026-12-07, round 2): Rex material on macOS Electron only, Orca flat everywhere else; usage limit hit → switch account with the same model automatically and notify, ask only when no account is left; teleport opens observe-only and Take control pauses the agent until handed back; Team is its OWN rail item (people + AI employees + tickets from Linear/GitHub/GitLab/Jira); master chats pinned at top of the sidebar; warm/cold tab dots are not shown to users.
  -> Team rail item + Team page belong to designer 1 (it owns the rail component); send after pass 3.
- ALL COMPUTERS AT ONCE, Herdr model (Hamed, 2026-12-07). The "Switch computer" popover (/home/hamed/.local/state/herdr-core/default/files/t14m/herdr-paste-1796661198896233000.png) goes away as a mode.
  - The sidebar shows every computer at once (Main computer, This Mac, build-server, kiki-staging, …), with projects, terminals and agents live under each.
  - Tabs from different computers mix, each with a computer chip.
  - Launching a terminal, agent or chat asks for the target computer, defaulting to the last-used computer or the project's computer.
  - A computer, space or project can open in its own scoped tab or window.
  - The status bar shows health across all computers and opens Manage computers.
  - Update 3f Machines, the sidebar component, the status bar, 3a first run (already grouped by computer) and the 6.x decision frames.
  -> designer 1 (owns the sidebar and 3f).
- Computers run and manage terminals on other computers, Herdr machines model (Hamed, 2026-12-07). Example: a cloud agent on Main computer opens, reads or drives a terminal on This Mac or build-server. Show this in the launch picker and the orchestration views.
- Mobile version of the whole page: LATER (not now).
- After the journey board (section 10) lands, its "Gaps" list becomes the next design to-do for designers 1 and 2.
- (after consolidation) Terminal themes in full, Orca/Ghostty level (Hamed, 2026-12-07):
  - Settings → Terminal with a theme gallery (light and dark looks, built-in and plugin themes, live preview), font family and size, ligatures, line height, cursor style and blink, padding, palette editor, and "follow app theme" vs pinned theme.
  - Import from Ghostty, iTerm2 and other apps.
  - Per-terminal theme override from the pane menu.
  - Bell, scrollback and option-as-meta settings.
- (after consolidation) Browser, SUPERSEDED by the routed-browser entry below. Original two modes:
  - Computer browser: a remote browser running on the Matrix computer, streamed to the client (VNC/WebRTC). The agent and the user share it, with observe-only / Take control.
  - Local browser: an Electron webview on this Mac.
  - Mode switch in the browser tab, the URL bar, devtools, design mode / annotate, "open on…" (which computer), and download handling.
  - Show which mode is active on each browser tab, plus states and errors (stream lost, login wall).
- (after consolidation) Views and themes are API-based and extensible (Hamed, 2026-12-07). The view picker lists Studio, Canvas, Desktop and installed view plugins (for example a Windows XP or Windows 11 desktop, or an "Agents-first" view).
  - Settings → Appearance: theme gallery including full skins (XP, Win11, Agents, Rex material) and live preview.
  - Settings → Views & plugins: installed views and themes, install from gallery or URL, permissions and API scopes, update, disable.
  - A "build your own view" entry that starts a chat with the Matrix agent.
  - Show the same session rendered in Studio vs an XP-skin view, to prove the API-based shell.
  -> wait for the research report and spec 2773 before designing.
- (after consolidation) ONE Browser app, with a routing computer per tab (Hamed, 2026-12-07):
  - Routed tabs (default): real HTML rendered locally, with network traffic going out through the chosen computer, so sites see that computer's IP and its localhost, internal network and files are reachable.
  - Each computer has its own browser profile (cookies and logins). Tabs show a "via <computer>" chip, and "open on…" switches the computer.
  - Agents open and drive tabs as their computer; the user watches the same tab live.
  - Streamed mode (VNC/WebRTC) is the fallback when the browser must live on the computer (Mac offline, long agent sessions, logins pinned to the computer).
  - States: route lost (never falls back silently), computer offline, login wall.
  - Screens: tab strip mixing computers, the open-on picker, an agent-driven tab with "Observe / Take control", a file:// view of the computer, a localhost dev server on build-server, and the per-computer profile manager.
  -> Spec 2773 is approved (trusted tier for verified publishers). In Views & plugins, show the install dialog for both tiers: sandboxed with permission grants, and trusted with the 'full access' warning.
- (after consolidation) Control Matrix from MCP and the API, from local agents (Hamed, 2026-12-07). Builds on spec 120 (Remote Computer MCP), spec 2691 (Matrix Core MCP) and spec 2773 (one SDK, also exposed as MCP and OpenAPI).
  - Settings → "Connect your agent": copyable config for Claude Code, Codex, Cursor and OpenCode (`matrix mcp`), scoped tokens (read-only, terminals, chats, admin), per-computer scopes, expiry.
  - A log of actions taken by external agents, revocable per token.
  - One frame showing Claude Code on the Mac driving Matrix: it lists computers, opens a terminal on build-server, starts an agent and reads results.
- (after consolidation) New journey J10 "Serve customers as an FDE" (forward-deployed engineer). Also add J10 to the journey board.
  - The org switcher includes customer orgs. Joining a customer org as an FDE starts from an invite, has its own role, and appears as "Hamed (FDE, finna.ai)" in their member list.
  - A bulk provisioning wizard sets up 3–100 Matrix computers for the customer from a template (apps, agents, skills, integrations, policies), with region and plan, and a cost preview.
  - Customer fleet view: health, rollouts, versions, usage per computer and per person.
  - Per-customer billing: who pays (FDE account or customer).
  - Handover: transfer ownership and leave the org.
  - Everything works from the main account, without logging out.
- (after consolidation) Refine 5.3b "Race agents" (Hamed, 2026-12-07):
  - One message or task sent to 2–4 coding agents or models at once (for example Claude Opus, Codex, OpenCode with GLM, Gemini), each in its own worktree, possibly on different computers.
  - Shown side by side in up to 4 panes, live.
  - Comparison bar per pane: time, cost, tokens, tests passed, files changed, diff size.
  - "Compare diffs" view across agents.
  - "Pick winner": keep its branch and close the others, with an option to merge the best parts.
  - Save the race as a benchmark for later.
  - Launch it from the composer ("Run on 3 agents…") and from the Agents page.
- (after consolidation) Antigravity (agy) is a first-class coding agent everywhere (Hamed, 2026-12-07). Install stays offered but not pre-selected, per ENG-731. It appears in:
  - every agent and harness picker, the race panes, and orchestration coverage chips
  - the Terminal + menu (one-click install), Agents & providers (Sign in with Google), and the Chat model picker
  - the AI usage harness rows
  - Use its real logo. Orca and t3code both support it, so it's part of parity.
  - Built in the ENG-731 stack: #4042, #4043, #4047, #4048, #4052, #4054, #4058.
- (after consolidation) Voice mode in the spirit of the film "Her" (Hamed, 2026-12-07). A continuous spoken conversation with the OS, through the mini rabbit.
  - Always-on talk mode, with a push-to-talk or hands-free toggle and a user-definable global shortcut.
  - Works anywhere in Matrix: Studio, Desktop, Canvas, inside apps. Later system-wide on Mac, Windows and Linux through the desktop app (mark as "later").
  - The rabbit shows listening, thinking and speaking states with a subtle waveform or orb. Replies are spoken (TTS voice picker) with live captions, and you can interrupt.
  - The agent acts across files, chats, projects, computers, agents and integrations, and confirms before risky actions.
  - Plain dictation (speech to text into any focused field) on the same or a separate shortcut.
  - Settings → Voice gains a voice/persona picker, a wake shortcut, a hands-free toggle, on-device or cloud models, and privacy (audio kept on device when using local models).
  - Screens:
    - rabbit listening over Studio
    - mid-conversation captions over Desktop
    - the agent taking an action while talking ("I opened a terminal on build-server…")
    - dictation into a terminal and into an app field
    - Mac menu-bar or global-overlay concept (later)

## Pass 7: research gaps (Factory/Droid, the Antigravity strategy session, automation discovery), Hamed 2026-12-07
- Factory runs (the "verified software factory"), made first-class:
  - a queue fed by Linear, GitHub, Jira and Slack
  - dispatch to isolated cloud workers or idle connected machines
  - multi-harness run (build plus cross-review)
  - verification gate: tests, live preview, visual evidence, review score
  - a merge card for one-tap approve
  - Long multi-step "missions" with phases, budgets and checkpoints.
- Triggers: assign a ticket to an agent from Linear, Jira or GitHub; @matrix in Slack; email-in; schedules. Each run links back to its source.
- Autonomy levels (low / medium / high) per agent or project. Policy layers org → project → folder → user (models, tools, safety, telemetry), with an "effective policy" view.
- Zero-secret credentials:
  - a visible vault where agents use integrations through a proxy and never see raw tokens
  - secret detection in agent output and commits
  - per-agent access audit
- "Connect your machines" free path (matrix join): Mac, Mac mini, Hetzner, AWS, exe.dev boxes, and SSH targets. Uses the J1 onboarding plus the Machines screens.
- Non-technical mode: a workspace for ops, finance, sales and support people.
  - No terminals or diffs. Plain-language tasks, automations and results.
  - Approvals in Slack, email or phone. Uses the same agents underneath.
- NEW journey J11 "Discover & automate the business" (non-technical plus FDE):
  1. Connect systems: ERP, CRM, ticketing, accounting, email, docs and drives, through connectors and MCP.
  2. Process mining from event logs: variants, bottlenecks, rework loops.
  3. An AI voice interviewer runs 10–15 minute interviews with each employee, scheduled and consented, and captures exceptions and unwritten rules. Surveys too.
  4. Document and SOP analysis.
  5. Synthesis into an Opportunity map (value × feasibility, hours saved, risk). Contradictions between sources are held open as "disputed" until confirmed.
  6. "Build agent" from an opportunity, with human approval points defined at this step.
  7. Pilot run.
  8. ROI tracking.
- Org analytics and ROI: hours saved, tasks done by agents, PRs merged, cost per task, adoption per team and person, AI spend vs value.
- Mobile cockpit approvals (later): merge cards and needs-you items on the phone.

## Pass 8 boards: internal tools, WhatsApp, Slack (Hamed, 2026-12-07)
Research notes: Claude Tag docs (claude.com/docs/claude-tag/*), Devin Slack, Glean, Lindy, Dust, Instinct. Matrix specs: 540 Slack company brain (merged, off in prod), 546 WhatsApp Cloud agent (merged), 2701 shared messaging bridge (ENG-535 open), 2689 collaborative app sharing, 2694, 551, 2691 email invitations, 2730 software factory personas.

A. Internal tools board (all 4 gaps chosen):
  - app roles and groups, row- and field-level permissions, guest access, an admin "who can see what" view
  - draft/published releases so members run a published version, rollback, approval steps inside apps
  - org-owned apps and data that survive the creator leaving, and an org app catalog/gallery
  - direct database/ERP/API connectors (Postgres, MySQL, SAP, NetSuite, Salesforce, REST) with a per-action audit log
  - Journey: build by chat → share → set roles → publish release → members use it → audit.

B. WhatsApp board, Instinct-like conversation with the mini rabbit:
  - onboarding by phone number (link code)
  - text and voice notes both ways
  - the rabbit messages first: reminders, "done", "needs you"
  - actions with approval links: email, bookings, forms; purchases need explicit approval
  - Shown as phone mockups next to the Matrix-side view of the same conversation.
  - Notes: spec 546 is text-only today. The ENG-535 bridge is a different feature (reading and replying to your own chats).

C. Slack board, routing decisions (Hamed):
  1. DM to Matrix runs on the employee's own computer, as them (spec 540).
  2. @Matrix in a channel bound to a project: the company bot runs on the project's computer, one thread = one shared Chat, and membership is rechecked on every message (spec 540).
  3. @Matrix in an UNBOUND channel: runs on the ORG AGENT COMPUTER with an org service identity, PUBLIC reply in the thread. This is the Claude Tag model: admins grant tools per channel; a requester can opt in to use their own access for one request, approved in the thread.
  4. "@Matrix +<employee>": routes to that AI employee's VM.
  - Every route: unlinked users get one "connect" DM and their message is replayed afterwards; Slack Connect guests are denied; a progress checklist is edited in place; approval buttons only the requester can click; the thread links to the live session in Studio (teleport); spend is attributed per requester with caps.
  - Admin setup screens: install, link the workspace, bind channels to projects, set per-channel grants, view spend.
  - Compliance callout: Slack forbids storing Real-time Search/MCP results, which conflicts with spec 540's Company Brain capture. Flag it on the board.

## Pass 9: Orca changelog + Grok Bot findings (ICP: individual developers and power users)
P0:
1. Developer bot template gallery in the Agents page builder, grouped by job: coding, planning, releases, support, ops/personal. Starter set of 18:
   - PR Reviewer · CI Failure Triage · Bug → Repro → Fix PR · Issue/Linear Triage · Dependency Updates · Release Notes
   - Daily Standup (you + your agents) · Unreviewed Agent Work · Agent Looper · Docs Upkeep · Deploy Watch · Security Audit
   - Error-Spike Investigator (Sentry/PostHog) · Preview Smoke Tester · Usage & Cost Watchdog · Repo Briefing · Replies You Owe · Stack Research Digest
   - Template schedules start off. Picking a template continues in the conversational builder, which does one small real piece of the job first.
2. Every bot shows "Runs on your Matrix computer · 24/7" (laptop closed), with live view and take-over (SSO/CAPTCHA) in a Studio pane.
3. Activity inbox: one place for everything that needs you, across agents, bots and computers, with suggested replies. Shown in Studio and the Desktop notification host; mobile later.
4. Event triggers plus schedules (GitHub, Linear, Slack, Gmail, webhook with key rotation, cron/RRULE) on each bot, with Test, run history and next run.
5. A bot hands coding to workers in worktrees and gets a PR back; workers are listed under the bot.
P1:
6. Share a template by link (matrix link; the copy leaves out the computer, logins and history; public or team) and import from a link or from other bot apps.
7. "Save as skill" and "Teach a task": record up to 10 minutes of browser work and turn it into a skill.
8. Nightly memory upkeep with a diff and Undo. "Look around": a read-only pass that lists suggestions.
9. Account pool: auto-switch, reset buttons, auto-continue after a limit reset (extends 5.5/5.6).
10. Chat: fork from any reply, rewind, Plan mode, /btw side chats, reply-to, and turning a live terminal session into a chat.
11. Approval rules (ask first / allow), "Who can ask" allowlist, browser password-manager extensions, annotation in the browser.
P2:
12. Community plugin catalog, video-background themes, custom app icon.
13. Bot mascots/avatars (rabbit family), voice memos from bots.
14. Primary bot plus a builder bot ("bot that builds bots").
15. Bot groups across machines, multi-repo projects, Git Graph and blame.
Sources: Orca releases v1.4.220–295 and docs/site/content/docs/bots; docs.grok.com/grok-bot/*; Lindy, ChatGPT and Manus template docs.
  -> Hamed: build ALL P0 and P1 items from pass 9 (P2 noted only).

## Pass 10: Desktop UX notes and the Files app (Hamed, 2026-12-07)
- New apps the agent creates get a desktop icon automatically, with a subtle "new" badge and an "Added to your desktop" toast that offers Undo.
- Right-click on an app icon (desktop, dock or launcher): Open, Open in new window, Full screen, Install to Mac (native app), Share, Rename, Change icon, Get info, Move to folder, Remove from desktop, Uninstall from Matrix (confirm, and say whether data is kept).
- Right-click on the desktop: New folder, New app (opens the agent), Tidy up, Sort by (name, kind, date), Icon size, Change background (wallpaper picker), Show/hide desktop icons, Open in Files, Paste, Get info / Display settings.
- Desktop folders: create, rename, drag apps in and out, a stack/fan preview, open as a grid window, and shortcuts/aliases to any Files folder or project on the desktop and dock. The same folders exist in Studio as sidebar favorites.
- Files app, redesigned (inspired by macOS Finder and Linux Nautilus/Dolphin), with all its user stories:
  - sidebar with Favorites, Recent, Projects, Computers (each computer's files, live), Org drive, Shared with me, Tags, Trash
  - views: icons, list, columns, gallery; path bar; tabs; split pane; preview pane / Quick Look (space); Get info
  - search across all computers (name and content), smart folders / saved searches
  - drag and drop between computers (copy/move across machines), upload/download, progress and conflict dialogs
  - right-click: open with (apps, editor, VS Code, terminal here), compress/extract, duplicate, rename (batch rename), tag/color, share link, version history / restore, move to Trash, copy path
  - "Ask agent about this folder/file" and "Open terminal here" on any computer
  - file previews: images, PDFs, markdown rendered, code with syntax, video and audio, CSV as a table
  - empty, loading, offline-computer and permission-denied states
  - Studio right-panel explorer and the Desktop Files window share the same components.
- Browser app gets its own section, like the Files app (Hamed): collect the routed-browser frames (20.x) there and add the full standalone Browser app:
  - its own window and frame on Desktop: tab strip mixing computers, "via <computer>" chips, URL bar, open-on picker, devtools panel, design mode/annotate, downloads, history, bookmarks/favorites, per-computer profiles, extensions (password managers)
  - agent-driven tabs with Observe / Take control
  - streamed-fallback state and errors (route lost, computer offline, login wall)
  - The same components in the Studio browser tab, the right panel and Desktop.

## Pass 11: Vesence parity (Hamed: "make sure our landing/app has all features/functionalities")
Vesence offers the following. Matrix screens must cover each:
- everything in one place in the cloud (files, email, calendar, browser, Office)
- "it sees what you see": point at any email, clause, cell or element and ask about it, from a global "Ask about this" on hover/select in any app
- dozens of agents at once, each on its own desktop (teleport into an agent's desktop)
- never clocks out (laptop closed → continue on phone)
- agents start prompting you (assign responsibilities, not prompts → bots and AI employees, needs-you)
- Research: agentic retrieval across files and connected knowledge
- Projects: shared files, people and context
- Editor for documents, spreadsheets and presentations (Matrix office suite apps)
- Agents app store
- Compare: redline diff between document versions
- Office add-ins (Word, Excel, PowerPoint, Outlook) → Matrix in Office later
- Mail and Calendar apps
Add any missing screens (likely: Mail, Calendar, Docs/Sheets/Slides editor with an agent, Compare/redline, "Ask about this" overlay, Research view, Office add-in concept (later)).

## Pass 12: "CLI map" frame(s) in a section near "Decisions"/"App map" (Hamed: "the whole desktop/web calls the gateway API, so the CLI should be able to do everything too")
Map each `matrix` CLI command (aliases matrixos, mos; v0.3.23) to the frames and functionality it connects to, and show the parity gap: a frame/feature with no CLI command is marked "CLI: missing", with a proposed command.
Current commands (from `matrix --help`; subcommands in scratchpad/cli-subcommands.txt):
- login, logout, setup (create/watch computer), whoami, status, doctor, update, completion
- profile ls|show|use|set · instance info|restart|logs
- sync [path|status|pause|resume] · upload · download · peers
- shell/sh ls|new|connect|rm|get|read|send|keys|interrupt|wait|run|templates|label|report|wait-children · run (-it) · port forward · forward
- agent auth · chats discover|import · routines list|show|request|propose|pause|resume|archive
- collaboration inbox|shared|accept|decline|open|discuss|requests|ask|cancel|retry|approve|terminal|project|terminal-watch|terminal-stop|resource-inspect|resource-reauthorize
- mcp serve|login|logout|bridge · core sync · preview start|update|list|destroy
Proposed missing commands, one per gap. Fill them in from the frames, e.g.:
- `matrix computers ls|add|rm|open` (all-computers)
- `matrix chat new|send|ls|open|fork --on <computer>`
- `matrix agents ls|race|stop|logs` (swarm, race)
- `matrix bots ls|new --template|run|logs|share`
- `matrix apps ls|open|install-mac|uninstall|share|publish`
- `matrix files ls|cp|mv across computers` · `matrix browser open --via <computer>`
- `matrix usage` · `matrix tokens` (API/MCP scopes) · `matrix views install|ls` · `matrix theme set`
- `matrix team ls|assign` · `matrix fleet provision` (FDE) · `matrix voice` (later)
Design: a table-like frame (command → journey → frames → status: shipped / partial / missing), plus 2 terminal mockups showing the CLI doing the same thing as a Studio screen (e.g. race 3 agents; open a computer browser tab).
- Slack data decision (Hamed, 2026-12-07): store ONLY what users post to Matrix, that is messages addressed to @Matrix plus Matrix's own replies, delivered by events. Other Slack context is fetched live per request through search/MCP and never persisted. The Brain stores Matrix-generated summaries only after a user action. This keeps Matrix Marketplace-safe. Update the Slack board's compliance callout from "open" to this decision. Spec 540 needs an amendment.

## Rabbits: personal agents (Hamed, 2026-12-07). Replaces "Bots" everywhere.
- Name: "Rabbits". Every personal agent / AI employee is a rabbit you name and dress up. The Matrix assistant stays "the rabbit" (yours by default).
- Copy: "Your rabbits", "New rabbit", "Rabbit profile". Remove "Bot" from all user-facing copy: rail, templates ("Rabbit templates"), the Slack/WhatsApp boards, website. Internal code names may stay.
- Own rail item "Rabbits", with its own icon (a rabbit silhouette, not the generic agent icon).
  - Gallery of your rabbits: avatar, name, role line, status (working / idle / needs you), which computer it lives on, today's cost.
  - Org section: org-shared rabbits next to Team.
- Rabbit profile page:
  - Identity: name, avatar (generated or uploaded, with ears/outfit customisation), personality/voice (soul), pronouns.
  - Skills, tools/MCP connectors, integrations (own email/Slack/calendar handles), its own computer (VM).
  - Schedules/triggers, memory, budget and model, permissions, an activity log, and "Teleport to its computer".
- Create flow by chatting, Grok-style: "What should your rabbit do?" → it proposes a name, avatar, skills and tools as live cards that fill in → you edit → "Hatch".
  - Also offer: start from a template (the 18 developer templates, plus non-technical ones).
- States: empty (onboarding: hero rabbit + "Make your first rabbit"), hatching, working, needs you, paused, error/offline computer.
- Where rabbits show up:
  - Team rail (AI employees next to people).
  - Agents sessions (the owner rabbit avatar on each session).
  - Slack and WhatsApp ("@rabbit-name").
  - The race view.
  - Desktop (a rabbit can sit as a desktop icon).

## Rabbits, life-sim metaphor (Hamed, 2026-12-07)
Goal: create, configure and manage autonomous agents with a familiar life-sim mental model, without prompt engineering, orchestration or model config.
IP rule: borrow the mechanics only. No Sims names, no plumbob/diamond marker, no Simlish, no copied UI art. Everything is drawn in Matrix's own style, with rabbits.

Mapping, with the UI for each:
- Create a Sim → "Hatch a rabbit": a chat-led creator with a live preview of the rabbit; the avatar has ears, colour and outfit.
- Personality traits → trait chips plus 3–4 sliders that map to behaviour: Careful↔Bold, Concise↔Thorough, Asks first↔Just does it, Formal↔Casual.
- Skills → skill bars (Code review, Frontend, Research, Writing, Ops…). Each bar is backed by real skills/tools.
- Skill progression → a bar fills only from measured results: tests passed, PRs merged, reviews accepted, eval scores. Show "+1 level: 12 PRs merged without fixes". Never fake XP.
- Aspirations → long-term goals ("Keep CI green", "Ship the landing page") with progress.
- Career → role and domain ("Frontend engineer", "Support", "Recruiter"), set from templates.
- Inventory → a grid of its tools, MCP connectors, accounts, files and its own computer.
- Memories → a memory timeline with pin, forget and edit.
- Relationships → a small graph: works with, hands off to, reviews, reports to. Lines between rabbits and people.
- Household → "Warren": a team of rabbits that collaborate, with a shared board and a shared memory.
- Daily routine → a day timeline of scheduled jobs (09:00 triage inbox, 13:00 check CI, nightly deps).
- Needs → need meters: Information, Permissions, Budget, Access. When one empties, the rabbit raises "Needs you" with a one-click fix. This is the inbox signal.
- Life events → a milestones feed: shipped, merged, first week, promoted.
- Autonomy → a 4-step slider: Ask before everything / Ask before risky / Act and report / Full autonomy, with per-action overrides.
- World → a map of your computers as places, with rabbits shown where they work, live. Could be a Canvas-view mode.

Frames to add on the Rabbits section:
- The rabbit profile, as a life-sim-style panel (traits, skills, needs, aspirations).
- Hatch flow (3 steps).
- Warren view.
- Daily routine.
- Relationships graph.
- World map.
- The "Needs you" moment.
- A simple mode for non-technical users, where traits and needs replace the model/tool settings and an "Advanced" disclosure shows the real config.

## Decisions (Hamed, 2026-12-07)
- SLACK DATA: Matrix stores only the messages a user explicitly sends to Matrix (a DM to the rabbit, an @mention, or a thread it's in). It never stores Slack search results, channel history read for context, or other fetched messages: those are used transiently for the run and then dropped. Replace the open compliance callout on board 62 with this decision. Spec 540 needs an amendment.
- RABBITS, character-based creation: invert the usual agent builder.
  - Traditional: Model → Prompt → Tools → Workflow → Agent.
  - Matrix: Purpose → Personality → Skills → Environment → Rabbit.
  - The Hatch flow has exactly these 4 steps:
    1. Purpose: what it's for, aspirations, career.
    2. Personality: traits sliders, voice, avatar.
    3. Skills: skill bars plus inventory of tools/connectors.
    4. Environment: which computer, warren, routine, autonomy, budget.
  - The technical config (model, prompt, tools, workflow) still exists underneath. Show it only behind "Advanced".
  - Add a small comparison diagram frame "Traditional vs character-based" in the Rabbits section and on the website Rabbits section.

## Decisions (Hamed, 2026-12-07, after the feasibility analysis)
- WhatsApp rabbit: EU/EEA numbers first, behind a kill-switch flag (Meta is appealing the EU Commission interim order of 2026-06-09). The Telegram rabbit is the fallback everywhere. Board 61 shows a region note.
- v1 scope: only the trusted third-party in-process plugin tier (and its store) is deferred. J11 discovery, FDE fleets, the Office suite and Mail/Calendar all STAY in scope.
- Routed browser: Electron-only, recorded as a platform limitation. Web Desktop and Web Canvas use the streamed remote browser (observe / take control).

## Brain: personal second brain + company brain + "Her" onboarding (Hamed, 2026-12-07). Separate designer.
- Personal brain, Obsidian-class:
  - A markdown vault (it is the user's files), with backlinks, a graph view, daily notes, tags, templates, and quick capture from anywhere (⌘⇧Space, voice, share sheet, Telegram/WhatsApp).
  - Everything is indexed and askable: notes, chats, terminals, mail, calendar, connected tools. "Ask your brain", with cited sources.
- Company brain:
  - Connects automatically to all the org's tools (Slack, Drive, Notion, Linear, GitHub, CRM…).
  - Permission-aware: each person sees only what they can already access.
  - Everyone can chat with it (app, Slack @, Teams) or use its MCP endpoint from their own agents.
  - Shows sources, freshness and owners; admins see a connectors/health page.
  - Respect the Slack decision: store only messages sent to Matrix.
- "Her" onboarding to the personal brain: a voice-first conversation.
  1. Matrix introduces itself and asks what your life and work look like.
  2. You connect the tools you want (Gmail, Calendar, Contacts, Notion, Slack, GitHub, bank/subscription emails…), with a clear "what I'll read" consent card for each.
  3. Matrix analyses them and presents "Here's what I learned about your life": people, recurring events, subscriptions, chores, projects.
  4. It suggests apps, routines and rabbits; you accept or decline each one.
  5. It hatches the first rabbit and sets the first routine.
  - Include privacy states: processing on your computer, forget a source, pause.
- Default personal apps (designed as real apps with an icon in the current style):
  - Subscriptions: detected from mail; renewals, cost per month, cancel reminders.
  - Personal CRM: people, last contacted, notes, "reach out" nudges.
  - Events, and Birthdays & dates.
  - Chores: household rota and recurring tasks.
  - Todo list.
  - Each one is fed by the brain and routines.

## Mascot direction (Hamed, 2026-12-07). CORRECTION: "posh" was a typo for PLUSH. Use the B plush family with varied colours, eyes, ears and simple accessories; no fancy or posh styling.: send to the mascot designer when its v1 finishes
- Hamed likes B (the rabbit family) and A (the hero poses). Keep the 3D plush material.
- Make them POSH rabbits: dapper and a bit fancy. Bow ties, a monocle, a tiny top hat or bowler, pearls, a cardigan or waistcoat, round glasses, a silk scarf, a beret, a pocket square.
- Expand B so the rabbits differ in more than colour:
  - Eyes: pill, round button, sleepy/closed arcs, monocle, round glasses, sunglasses, wink.
  - Ears: both up, both floppy (lop), one up and one down, short, extra long, a folded tip.
  - Accessories: the posh set above, plus role props (headphones, laptop, clipboard).
  - Colours: the bright felt family palette, plus a few refined tones (cream, sage, dusty pink, navy).
- Build it as a mix-and-match system: component properties Colour × Eyes × Ears × Accessory, which the Hatch "Personality / look" step uses. Show a grid of 12–16 distinct posh rabbits made from the system, and a new group shot.
- Keep A as "the rabbit" (Matrix's own), and give it a signature posh touch (a small bow tie in coral), so the hero character is recognisable.

## Final consistency pass (after the Brain follow-up lands)
- 38.6 "Ask about this" still uses the old mail layout. Rebuild it on M.1/M.3.
- Swap the `Studio/Rabbit avatar` and website avatar instances for `Mascot/Rabbit flat`/`Mascot/Rabbit 3D`. Also swap the hero world's "Rabbits (swap…)" groups.
- Check unique section numbering: 74 Brain, 75 Rabbits, 76 Mascot.
- Check every rail variant includes Apps, Rabbits and Brain in the same order.
- Run a whole-page overlap check across all sections.

## Agents spawning panes, tabs, spaces and computers, Herdr-style (Hamed, 2026-12-07). Next design pass.
Hamed wants Herdr's model in Matrix: an agent (or you) can open a new pane or tab right here, a new space, or a terminal on another computer. Design it smooth and well thought through:
- Spawn targets: split right/below in the current tab, a new tab, a new space (workspace), or another computer, chosen from a compact picker. It works from the UI, from ⌘K, and when an agent does it via the API/MCP/CLI (`matrix run`, `hc run`-like).
- Parent/child: every spawned pane knows its parent. The parent sees child cards inline: status, name and labels. Blocking events notify the parent: "site-redesign is blocked (permission) · Open", "exited 0", "needs you".
- Options: name, labels, working dir, outlive the parent or end with it, keep/recover, background vs focus, and which computer.
- Permission/trust prompts from a child surface in the parent and in the inbox. Approve right there or jump to the pane.
- Talking to a child: you can message any child pane directly (focus it and type), or from the parent with "send to…". Agents can read each other's output (herdr.md-style shared notes).
- Layout: auto-placement that doesn't steal focus, a "pin to side" option, and tidy-up for finished children (collapse into a "3 finished" chip). The space overview shows the tree.
- Frames: the spawn picker, a parent with child cards, a blocked-permission notice in the parent, the cross-computer spawn, the space tree view, and the CLI/MCP equivalents in the CLI map.

## Agent browser use: chat agents, Rabbits, the rabbit, swarms, mobile (Hamed, 2026-12-08)
Spec: `specs/2787-desktop-files-browser/browser-use.md`. Figma: section 84 · Browser use (3272:204870) and 82 · Mobile · M16 Browser runs (3287:213315).
- BU-D1 Ask on risky steps. The broker classifies each action server-side. Browsing runs freely; sign-in, submit, purchase, send/post, download, upload, delete, permission changes and anything unclassified ask. "Ask before every action" stays as a stricter mode.
- BU-D2 One Agents profile per computer. Agent runs use separate windows of it in parallel, capped per computer (Starter 2, Builder 4), with a visible queue (interactive first).
- BU-D3 Rabbits share the Agents profile of their home computer. An Employee rabbit with its own computer gets that computer's profile and sign-ins. An optional per-rabbit site list narrows where it goes.
- BU-D4 Scheduled routines may pre-approve risky steps: routine at that revision + exact site + step kind (+ amount cap for Pay). Human-only, revocable, voided on edit. Sign-in, 2FA and CAPTCHA are never pre-approvable. This amends open question 10 for routines only.
- Reconciliation: where another note in this log says "one profile per actor", BU-D2/BU-D3 are the meaning: one profile per computer, one window per run.
- Follow-up answers (Hamed): purchases still ask once in Chat Full access; "Any site" is the default for every rabbit, Employee rabbits included; hide the legacy headless browser tool now and remove it once the broker covers PDF and console output; risk-rule labels in the shipped locales are accepted for v1 (anything unclear asks).

## Swarm mission control and the agent block model (Hamed, 2026-12-08)
Specs: `specs/2782-agents-orchestration/mission-control.md` and `block-model.md`. Figma: 85 · Swarm mission control (3313:213851) and 82 · Mobile · M17 Mission control (3325:219382).
- MC-D1 Standing permission rules for an agent or a project, from an approval card: server-classified command kinds with an optional argv prefix (no regex); one list; revocable, audited, and expiring after 30 days unused. This amends open question 10 for structured terminal-agent approvals.
- MC-D1a Hard denies (push to protected branches, merge, force-push, deploy/publish, kill by pattern, secrets, spending) are never rules. The card offers Approve once and Deny only.
- MC-D2 Move to another harness: manual, plus automatic when WS-15's pool policy is Hand off. It keeps the worktree, brief, status, children and rules (lineage). The old session stops last and stays resumable for 7 days.
- MC-D3 The program board is Agents › Board (tabs Running · Board · Rabbits · Activity). A program is a space; rows are goals.
- MC-D4 Finished child results reach the parent at its next idle turn. Failures and needs-you go at once; an orphaned result goes to Needs you.
- MC-D5 GitHub data comes from a fixed read-only `gh api graphql` on the repo's computer. The gateway never reads the token.
- Block model (Hamed): every agent is a page of typed blocks rendered by one recursive view, with breadcrumbs; @-mentions, live embeds and backlinks are shared with Brain. Blocks are projected from `agent_events`. WS-4 builds it in v1 (stack `ws4-blocks`, K1–K3) after the Codex review fixes.
- Reconciled with J2/J3/J4/80: 85 reuses the 13.2 worker tree, the 80.3 child cards (`Studio/Terminal card`, new `finished-unread` variant) and the 34.4 inbox row (`Agents/Inbox row`; `M/Inbox row` gained 4 kinds). It adds only the Board, finished-not-picked-up, result routing, the fleet strip and Move, standing rules, machine load and the block model.
- Capacity and job computers (Hamed, from Yuhan's feedback; spec `capacity-and-job-computers.md`):
  - Jobs are placed on computers with headroom (20% memory kept free); otherwise they queue with an ETA, or Matrix suggests capacity priced against the budget. Spending always needs an approval card.
  - Memory pressure is caught early (PSI, swap growth, macOS pressure level), and new placements stop automatically.
  - CJ-D1: cleanup is **suggested, one tap**, and only for provably idle, disposable items. Active, unsaved, uncommitted and pinned work is never touched.
  - Temporary job computers carry a size, a budget cap and auto-shutdown, and are archived and verified before they are destroyed. The retention contract is shown before creation.
  - CJ-D2: archives are **kept 90 days, then you're asked**. Resume elsewhere restarts the agents from the archive.

## Team sidebar must include Discovery (Hamed, 2026-12-07)
- Discover & automate (78) lives under the Team rail. The Team sidebar variant needs a "Discovery" group: programmes, interviews, questionnaires, capture sessions, process maps, SOPs, opportunities. Swap the local Discover/Sidebar in 78 (frame 3180:146308) for it.

## Promote to 03 Components in the final pass
- From 78: Discover/Stat, Discover/Evidence chip, Discover/Browser bar, icon/bookmark, icon/bookmark-filled (local frame 3180:146304). Retire the local Discover/Sidebar 3180:146308.
- From 79: any local components the App Store designer reports.

## Section 81 · Launch & growth (Figma 3208:183512, 2026-12-07)
- Free plan copy is updated everywhere: your own machines, always free, plus a free cloud computer that sleeps after 6 h idle, with starter credit. Starter $20 is always on.
- Frames 81.1–81.16: waitlist and capacity, start an agent, activation, the asleep → upgrade prompt, credit caps, abuse block, chat import, share page, referral, Gmail, and Telegram check-in.
- Design assumptions for Hamed to confirm:
  - NO trial of any kind (Hamed, 2026-12-07): free plan or paid plan only;
  - referral: a friend gets $5 credit (confirmed);
  - waitlist: 48 h claim window (confirmed).

## Machine capacity (Hamed, 2026-12-08)
- Builder ($100, 32 GB) and Max ($200, 64 GB) run as VMs on Matrix bare metal.
- When metal is full, Builder goes to a waitlist in every region (no Hetzner overflow).
- When metal is full, Max overflows to 32 GB (CX53 in the EU, CCX33 in the US) with a note: "Running on 32 GB until a 64 GB machine frees up". It moves to metal automatically, and the user confirms before any restart.

## Rabbits and AI employees merged (Hamed, 2026-12-08)
- There is one concept: Rabbits. An "AI employee" is a rabbit that has been given its own computer, a work identity (email/Slack) and a role. It shows in Team with an "Employee" badge.
- One record, one Hatch flow, one profile. No separate "AI employee" create flow or copy, except the badge.

- 2026-12-08 (Hamed): Brain Ask is default-on, like a first-party app. It uses the owner's selected app-AI route with no extra grant, and the owner can revoke it in AI settings.

- 2026-12-08 (Hamed), browser use (spec: specs/2787-desktop-files-browser/browser-use.md): the broker classifies steps and asks on risky ones (sign-in, submit, purchase, send, download, upload, delete, permission changes, anything unclassified); chat agents share one Agents profile per computer and Rabbits use that same profile, so runs on one profile queue visibly while different profiles run in parallel up to a RAM cap per computer; scheduled routines may pre-approve specific risky steps when created (an exception to the v1 no-always-allow rule); Full access still asks once for purchases; no default site list for any Rabbit; the legacy headless browser tool is hidden, then removed; risk labels in shipped locales with a structural fallback.

- 2026-12-08 (Hamed), WS-11: a membership created from a revoked invite is quarantined (no Matrix access). It is removed in Clerk only when provably ours; otherwise it becomes an admin Needs review item. Exception to "Clerk is the source of truth".

- 2026-12-08 (Hamed), Electron approvals: keep the WS-4 fail-closed fix; platform auth marks device-flow tokens issued to the trusted desktop client (matrix-os-desktop / matrix-os-macos, never the CLI) and WS-4 accepts that claim. Built by WS-15 (platform) + WS-4.

- 2026-12-08 (Hamed), WS-11: keep the Clerk-invitation design and keep fixing Codex rounds (round-4 fixes delegated, then round 5) rather than replacing Clerk invites with Matrix-owned invites.
- 2026-12-08 (Hamed), WS-11 update: Clerk stays the single source of truth for memberships and invitations, used properly (Clerk invitation create/revoke APIs, idempotent webhook mirroring, no Matrix-side deletes on inference). This replaces the earlier quarantine exception; a revoke-race member stays a member and admins see 'Joined after their invite was revoked' with Remove via Clerk.

- 2026-12-08 (Hamed), agents: adopt a Notion-style block model (every agent is a page with one recursive view; typed result blocks; @-mentions and live embeds across agents; backlinks), projected from agent_events into agent_blocks + agent_refs. Design + spec now, built by WS-4 in v1.

- 2026-12-08 (Hamed): new Studio v2 users land in Studio (flags on and no saved view preference); saved choices are kept; flags off never shows Studio. Updates the Desktop-default rule for Studio v2.

- 2026-12-08 (Hamed), Academy (Matrix Education; spec `specs/2796-education`, Figma section 86, mobile M18, Website section 08): one name, "Matrix Academy". Personal Academy is free in every plan; Academy for teams, workshops and education plans are "Contact us". The skill profile comes from full agent history uploaded to the owner's Matrix computer and analyzed there by AI Insights, and levels never come from tokens. Exercises run in a throwaway worktree of the user's project, and the user's own rabbit tutors. Certificates are private, with an opt-in, revocable verify link. The org view is aggregate (groups of 5+); contribution is on by default with opt-out; per-person progress exists only for assigned tracks; team leads see their own team. Workshop seats come from a temporary pool or the participants' own computers, chosen per workshop. The leaderboard uses Advent points and never tokens. Proposed as WS-18. The bridge spec rename moves to 2797.

- 2026-12-08 (Hamed), Compute onboarding & coding-agent migration (spec `specs/2798-compute-and-import/spec.md`, Figma section 87 `3381:230835`, mobile M19 `3383:236649`): (CI-D1) Adding any machine installs a Lightweight Compute Node by default (`matrix-node` + `herdr-core` + 15 s CJ-1 capacity reporter in user space, no root/Postgres, 512 MB+ RAM for old laptops/Pi/WSL/Mac/servers), with Full Matrix Host (`--full`) and Browser Use (`--browser`) as opt-ins. (CI-D2) Compute nodes are unlimited and always free (rate-limited only), reached over SSH or Tailscale/Headscale (Rex model); 2707's 3-host cap applies only to `--full` Cloudflare-tunneled primary gateways. (CI-D3) Running Herdr/tmux/zellij panes are adopted non-destructively via same-UID attach-in-place with a one-click Move to Matrix engine (WS-1 A5). (CI-D4) Secrets are stripped and never copied in clear across machines or Postgres, with optional encrypted same-desktop OS-Keychain → Matrix Vault handoff; local CLI logins stay working in place. (CI-D5) Transcripts from all 12 sources stream directly to `~/history/<source>/` on the owner's Matrix computer (never R2), run local `ai-insights` for the Welcome Report and Matrix Academy seed, and materialize recent 30 days (or selected projects) as Studio chats with older sessions searchable and one-click openable. (CI-D6) `matrix-node` is a single static Rust binary (like `herdr-core`: pairing, capacity/memory-pressure reporting, health, signed self-updates) shipped for macOS `arm64`/`x86_64`, Linux `x86_64`/`arm64`/`armv7` (Pi), and WSL; gateway, kernel, platform, and shell stay TypeScript; `matrix-sync-agent` is a later Rust candidate; Laravel Rust is out of scope for core. Owned across WS-1, WS-2, WS-3, WS-15, WS-16, WS-17 + `site-docs`.

- 2026-12-08 (Hamed): the lightweight compute node (matrix-node) is a single static Rust binary like herdr-core; gateway, kernel and shell stay TypeScript; Laravel Rust not used for core (possible Store app template later).

- 2026-12-08 (Hamed): less text on every screen: titles 1-4 words, one short supporting line at most, details behind (i) tooltips / hover / progressive disclosure; a copy-pass pane may edit text layers in existing Figma frames (no structural edits).

- 2026-12-08 (Hamed): admin-merge everything waiting on him, bypassing only the approval gate and never with failing checks: docs stack #4071-#4078 now; ENG-635 bottom-up as CI turns green; #4055 after its tests are fixed.

- 2026-12-08 (orchestrator, parity rule): Rabbit Hatch "Works" hours and "Reports to" (mobile M6.10) are added to desktop Hatch as well.

- 2026-12-08 (Hamed): Starter ($20, 4 GB) includes background and scheduled tasks (limited by its computer size), not Builder-only.

- 2026-12-08 (Hamed): Working status is blue (distinct from Needs you amber) across Figma and code.

- 2026-12-08 (Hamed): computers are identified by an icon/emoji + accent color (auto-assigned, editable); tabs show the mark instead of the name chip; hover card shows computer status and later agent status.

- 2026-12-08 (Hamed): matrix-node CJ-7: swap >= 80% is critical only together with low available memory; swap alone is a warning.

- 2026-12-09 (Hamed): rail More opens a "customize the rail" picker (pin/unpin items); Settings keeps the Figma 720 px column; dev AI uses Matrix AI from preview secrets ($20/day cap).

- 2026-12-09 (Hamed): Brain Forget keeps owner-edited learned blocks as the owner's own note (provenance dropped); untouched learned blocks are deleted. Google purge obligations still apply to Google-derived content.

- 2026-12-09 (Hamed): no more merges to main until he has tested the combined dev build and says go; then merge as a native stack. #3948 stays merged.

- 2026-12-09 (Hamed): a cloud agent swarm builds all unbuilt sections (84, 85, 86, 87, Mail): skeleton first, then one agent per section for backend + wiring, delivered as draft PRs off hamed/studio-v2-dev; the local swarm keeps core Studio and 89/90/91.

- 2026-12-09 11:10 CET · Hamed: Office Slides (38.5) and add-ins (38.10) stay deferred (v1.1 / later). They are excluded from the Figma 100/100 target. WS-10 builds 38.7 Research only.

- 2026-12-09 11:25 CET · Hamed: Discover hidden-name interviews, option B. For launch, hidden-name answers appear only as aggregate evidence: themes, counts, and quotes too short to identify anyone. No individual hidden-name transcripts. Named transcripts are unchanged. This replaces spec R10–R12 individual hidden-name transcripts for launch.

- 2026-12-09 11:30 CET · Hamed: pause J11 (Discover & automate the business) for now (pause, not drop: it returns later). It is out of the current push. Priority: a UI skeleton matching Figma for every other screen, as soon as possible. Build UI first with fixture or stub data, and wire the backend after. The B decision for hidden-name interviews stands for whenever J11 returns.
- 2026-12-09 11:30 CET · Orchestrator: WS-12 parks J11 (commit and push WIP, status recorded) and takes Simple mode (section 52, 31.x; moved from the cloud swarm) plus the 88 Info tip shared primitive (taken off WS-3's queue).

- 2026-12-09 11:50 CET · Hamed: matrix-node downloads a pinned, checksum-verified Tailscale binary into its own state dir when none is installed, and runs it in user-space mode (no root, no system service), the same way it handles herdr-core.

- 2026-12-09 12:00 CET · Hamed: the default private network for matrix-node is a **Matrix-hosted Headscale**. At enrollment, the platform issues a single-use, short-TTL pre-auth key, so users don't need a Tailscale account. "Use my own Tailscale" (system tailscaled or the user's account) and SSH stay as options. Hamed: "alerting user anyway". Before matrix-node downloads Tailscale or joins Matrix's network, it tells the user plainly what will be installed and what it connects to, and the user confirms (CLI prompt or enrollment screen; `--yes` for scripted installs). Running the Headscale server costs money, so it needs Hamed's direct go before anything is provisioned. Spec and code can proceed now.

- 2026-12-09 12:30 CET · WS-6 (implementation note, not a Hamed decision): the Rabbits gallery header has a ⋯ "Rabbit views" menu (Daily routine, Relationships, World) beside Templates and New rabbit. R.1 shows only Templates and New rabbit, and R.7/R.8/R.9 have no entry point in Figma. Figma should add that menu to R.1 or draw another entry point; until then the code follows this note (UI review t1rq nit 2).

- 2026-12-09 12:20 CET · Hamed: Factory (26.1 `3134:74458`, 26.2 `3134:75045`) and Triggers (27.1 `3134:76762`, 27.2 `3134:77251`) are now **in** the 100/100 target. WS-11 builds the UI skeleton to match Figma with fixture data; the backend comes later. This overrides the Q28/Q13 deferral for the UI only. 28.2 Effective policy stays post-launch and out of the target.

- 2026-12-09 13:30 CET · Hamed (WS-6, R.10): keep the runtime change (`0325a1fe5c`) so Grant and continue truly stops asking. An explicit saved Allow on push_code, post_github_comment or send_message on a rabbit skips the per-call approval for that rabbit's private runs; the deny/pause effect guard still runs. It needs a human security review before merge, flagged in the PR body. One-click standing grants cover pushes and PRs only: messages to outside people stay Grant once.

- 2026-12-09 14:10 CET · Hamed, product direction:
  - **Free with your own compute.** Matrix is free to use; people run on their own (often unused) compute through matrix-node, as much as they want.
  - **One host computer.** One of a user's computers can be the host, similar to how herdr-core manages its host.
  - **Updates never stop running agents.** This holds for the gateway/host bundle, matrix-node self-update, herdr-core handover and Electron updates.
  - **Matrix servers later.** People can buy them later, possibly through cloud partners (Scaleway, Hetzner, DigitalOcean, Vultr…), each choosing their provider.
  - **Priorities:** the simplest possible onboarding; value from unused compute; swarms of agents; easy collaboration with colleagues, friends and partners; everything reachable from mobile.

- 2026-12-09 14:50 CET · Hamed: This Mac (and any of the user's own machines) becomes a full Matrix computer through matrix-node. Chat, Settings › Agents & providers, and agent runs work there with the user's locally installed and signed-in harnesses (Pi, OpenCode, Claude, Codex), not only terminals. This needs a local Chat/harness runtime on the node. Owners: matrix-node (the node runtime), WS-15 (provider settings V3 per computer), WS-5 (Chat routing to the node). Fits the free-on-your-own-compute direction.

- 2026-12-09 14:55 CET · Hamed: support every harness and model t3code supports: Codex, Claude, OpenCode, Pi, Cursor, Antigravity, Kiro, Fx and Muse, plus ACP agents generally, with live model discovery. On the user's own machines, matrix-node runs the same gateway (t3code's single-server-everywhere model). See requests/this-mac-full-computer.md.

- 2026-12-09 15:10 CET · Hamed: accounts and usage.
  - **Safe per-provider logins.** Claude via a shared `setup-token` (never refresh tokens). Codex via a device-code sign-in on each computer. Gemini via a single refresher that hands out access tokens. Existing logins are adopted in place, and the risky copy is stopped.
  - **Opt-in auto-switch** at limits, which never swaps a running session.
  - **Live usage per account**, CodexBar-style.
  - Details and owners: requests/accounts-and-usage-research.md.

- 2026-12-09 15:40 CET · Hamed: AI employee mailbox. Build both, **delegated first**:
  1. **Now:** connect an existing Google Workspace or Microsoft 365 mailbox or alias to an employee, through the existing integrations.
  2. **Next:** Matrix-issued addresses on a Matrix mail domain. This needs a mail provider, DNS/DKIM and spend, so ask Hamed before creating any account.

- 2026-12-09 16:25 CET · Hamed: three decisions for This Mac as a full Matrix computer (matrix-node 2798 §3.4.1):
  1. **Database:** PGlite. It counts as Postgres under the constitution, with the Kysely dialect.
  2. **Home folder:** harnesses run with the user's real HOME, so existing ~/.claude, ~/.codex and ~/.gemini logins work.
  3. **Reach:** the Mac's gateway is reachable from the owner's other devices from day one, over the private network (Headscale/Tailscale pairing), not just loopback. Secure it accordingly: auth on every route, no LAN exposure without pairing.

  Also, the Linux host side of matrix-node (signed host request/grant, host slot in the heartbeat) gets built now, node side only. matrix-node does not touch install-server.sh.

- **2026-12-09 WS-6 R.10 focused card (3157:106538), `dfd75e6d34`.** Built as drawn, with two choices:
  1. **Caption:** the card says "Also waiting in its chat", not "Also in your inbox, Slack and phone". No producer sends Needs you items to an inbox, Slack or a phone yet. A test keeps that promise out until one does.
  2. **Dismiss:** the frame has no close control. Escape or a click beside the card sets it aside for the profile, which keeps the same answers in its Needs you list.

- 2026-12-09 17:20 CET · Hamed approved the phase plan (status/phase-plan.md).
  - **Phase 1, Agent workstation:** everyone focuses here now.
    - Phase 1 includes source control and Tests/CI.
    - Phase 2 holds PR review (3h.2/3h.5), Desktop & Canvas, and the Notion-like pages.
    - Phase 3 holds paid computers: billing, job computers and paid provisioning.
  - **Missing designs:** a Claude design agent adds them to Figma, add-only, for Hamed's review.
  - **Account switching:** 5.6 and 34.11 are revised to match the opt-in auto-switch decision.

- 2026-12-09 18:00 CET · Hamed approved the orchestration layer (requests/orchestration-layer-design.md).
  - **Phase 1 core:**
    - the `matrix agents` verbs (spawn, send, read, wait, events, ask, report, heavy, move) as one registry API for the CLI, REST and MCP;
    - the no-LLM conductor (events → notify, wake, nudge or spawn; it replaces the swarm watcher scripts);
    - hooks for Claude Code, Codex, agy and OpenCode;
    - an AGENTS.md section and a Matrix skill;
    - the built-in Matrix orchestrator as an agent session: Pi + Matrix AI by default or any model, request → goal → plan approval.
  - **Phase 2:** PR/CI watches, automatic Move, and the orchestrator in Chat.
  - **Phase 3:** overlay suggestions.
  - **Its own lane:** the orchestrator gets a separate reserved lane on Matrix AI (a cheap model with a tight budget), so it never queues behind its workers.

## 2026-12-09 23:10 CET · Hamed: finish the fresh Electron app (apps/studio-next)
After trying both on his Mac: the fresh app has too many placeholders and the current app isn't good enough (chat, terminals, look and feel, speed, many parts unbuilt). Decision: finish the fresh app (workflow wf_753dccc3-c69: terminals, chat, computers+settings, agents+swarm+schedules, placeholder pages, Electron main port, speed+polish; then Mac verify + fix). The swarm panes keep building backend and Web. Sidebar feedback (New chat from "+", collapsible groups, projects, Board/Tasks reachable) applies to both apps.

## 2026-12-10 11:1x CET · Hamed: OS-shipped icons are template-managed if unchanged
Updates may replace an OS icon in `system/icons/` only when the home copy still matches a version Matrix shipped (a per-name manifest of shipped hashes); user-replaced and user-uploaded icons are never touched. Same model as the seven bundled wallpapers. Owner: fid-shell.

## 2026-12-10 11:1x CET · Hamed: small main PR for Linear/GitHub assigned-issues actions (ENG-768)
Freeze lifted for that one PR only (actions + tests). Hamed merges; the platform deploy follows with his approval.

## 2026-12-10 12:3x CET · Hamed: Herdr import
Offer all Herdr sessions the owner has; each adopted session shows as a "Herdr" space on its computer, keeping Herdr's spaces/tabs; adopt a whole space in one click with exceptions; un-adopt never kills. Owner: herdr-parity. Proposal: studio-v2-swarm/requests/herdr-import.md.

## 2026-12-10 12:3x CET · Hamed: new Figma designs in Light only
Dark versions are derived later. Applies to figma-designer and every new Figma addition; built UI keeps supporting Dark.

## 2026-12-10 13:0x CET · Hamed: Cmd+Shift+N = New agent session
Supersedes Decision 41. New folder moves to Cmd+Alt+N. Matches Figma L7.1 (3184:125248).

## 2026-12-10 13:4x CET · Hamed: sidebar = option A (Herdr-like spaces), default Group by = Space
Figma section 95 on the Studio page (95.1 node 3566:282258, 95.1b 3566:282657). Computer › space › the space's agents; agents hold subagents and terminals; a split terminal is one row with its panes under it; repo-bound spaces fill themselves; status chips in search; an "Idle 3d+" group with bulk close; Group by switcher (Space default, Computer, Project, Folder). Adopted Herdr sessions appear as Herdr spaces.

## 2026-12-10 13:5x CET · Hamed: sidebar A details + composable UI
- Keep option A (spaces + Group by), and projects must stay visible too.
- Scoped tabs: open a space, computer, project or folder in its own tab (row ⋯ menu or an open-in-tab icon); that tab filters terminals, chats and agents to the scope; scoped tabs can be pinned.
- Clicking a computer header collapses it (never filters).
- Rows keep live agent/process icons (zsh, claude, codex…).
- Composable UI like Herdr: an agent-readable matrix.md / matrix/agents.md describes the UI config, so a user can ask an agent "make spaces stars", "add favourites", "pin this space" and it changes the sidebar safely. Research how Herdr installs and uses its agent instructions and config first.

## 2026-12-10 14:0x CET · Hamed: composable UI, broader than the sidebar
Approve the Herdr-style mechanism (requests/composable-ui.md) with a schema that covers the sidebar, rail, tabs and status bar from the start: ~/system/ui/*.json (schema-checked, live reload, last-good + .error sidecar, 50-step undo), `matrix ui get/set/patch/undo/reset`, ~/matrix.md regenerated on start + ~/matrix.local.md for the owner's notes, a matrix-ui skill, owner-only, size caps, reset escape. Owner: herdr-parity (store, schema, CLI, docs); fid-shell (sidebar), WS-3 (rail, tabs, status bar) consume it.

## 2026-12-10 14:3x CET · Hamed: sidebar model = 97.2 lenses, plus status inside each group
Adopt 97.2 (lenses: Space default, Project, Computer, Status; Pinned / Live / Idle zones; every group header opens its page). Add a secondary grouping by status inside each space, project or computer group: subheaders Needs you, Running, Idle, Done (in that order), so the roll-up badge can go. It acts as a "Then by: Status" secondary Group by, on by default. Rows move between subheaders as soon as an agent's state changes.

## 2026-12-10 14:5x CET · Hamed: no sign-up required; progressive from your own computer
The app must work with no account and no user: it starts on the computer it runs on (This Mac / this machine) with local terminals, chats and agents. Adding more computers, Matrix cloud computers, teams, sync and sharing are progressive steps that ask for sign-in only at that moment. Builds on "Matrix is free on your own compute" (matrix-node, one host computer, PGlite on the Mac).

## 2026-12-10 15:0x CET · Hamed: every folder has a UI view; inline project creation
- Clicking a block (project, space, folder, or a terminal's folder) opens its page: the chats, agents and terminals in that block, plus files for folders/projects.
- A project is a folder with more in it (git, board, docs, people, tools).
- No modal for new projects: create inline, like a new folder in Finder or the sidebar (editable row), on the current computer and folder; "Make it a project" later adds git/board.
- From the terminal: create a folder (mkdir/cd) and it shows up; the terminal's current folder (shell integration) puts it under that folder in the sidebar and its header offers "Open folder view"; `matrix open .` opens the folder view from any terminal; `matrix project init` turns a folder into a project.

## 2026-12-10 14:3x CET · Hamed: adopt the UX research refinements (research/ux-organization-synthesis.md)
1. Status subheaders: Needs you · Review (open PR) · Working · Idle · Done; Failed folds into Needs you (red mark).
2. A cross-computer Home / Inbox (needs-you queue) plus a "next item needing you" shortcut.
3. Done settles automatically on visit, PR merge or 7 idle days (reversible, separate from Archive); the sidebar shows the last 7 days by default, older history paged.
4. Snooze presets plus "until the agent replies".
Composable UI: no ~/system/ui file mirror for launch (agents use `matrix ui`, ~/matrix.md says so); the owner-verified gateway route for a file mirror comes later.

## 2026-12-10 14:4x CET · Hamed: a project is a folder with metadata (no separate "make it a project")
There is no explicit project creation step. Any folder is a project as soon as it has something to remember (chats, agents, a board, docs, people, a git repo); the metadata attaches to the folder. The UI shows folders; folders with metadata simply show more tabs. "Make it a project" is removed.

## 2026-12-10 15:1x CET · Hamed: spec 2800 local-first defaults approved; This Mac Files root = real home
D1 PGlite · D2 Electron main supervises until matrix-node is enrolled · D3 browser "Open in browser" via one-time token in phase 2 · D4 no analytics/events until sign-in, local flag defaults · D5 private Unix socket / named pipe · D6 RunAsNode fuse on for v1 (revisit when matrix-node bundles Node). Files on This Mac shows the user's real home (~), excluding ~/.ssh, keychains, the Matrix data folder (MATRIX_HOME) and the node's config/state.

## 2026-12-10 15:2x CET · Hamed: "This computer", not "This Mac"
The local computer is called "This computer" everywhere (UI copy, Figma, specs, code identifiers going forward). It works on macOS, Windows and Linux; the OS may show as a secondary detail (icon or subtitle), never as the name.

## 2026-12-10 15:3x CET · Hamed: Figma rename everywhere
Approved renaming "This Mac" to "This computer" in place across the whole Figma file, including original designer frames and the 13 main components (text only; styles kept; nothing deleted). One-time exception to the add-only rule.

## 2026-12-10 15:3x CET · Hamed: computer names are easy to rename
"This computer" is only the default name. Any computer, including this one, can be renamed inline (double-click or F2 on its row or header, or Rename in its menu) and from its Settings page; the name is stored with the computer identity (icon and colour) and syncs once signed in; with no account it is saved locally. "This computer" may remain as a quiet subtitle/badge so the local one is still recognisable.

## 2026-12-10 16:2x CET · Hamed: default computer names
Smart default + suggestions. A new computer uses its own device name when meaningful ("MacBook Pro", "Frankfurt cloud"); when that's generic (e.g. "ubuntu-4gb", "localhost") or duplicates an existing name, it gets a friendly name from the owner's theme. At add time (and in Rename) show suggestion chips: a Places row (Home, Work, Studio, Office, Bedroom, Cloud…) and a theme row. Themes: Plants & flowers (Juniper, Fern, Lotus, Sage…), Places & landscapes (Fjord, Dune, Harbor, Summit…), Sky & space (Nova, Comet, Orion, Aurora…); the owner picks the theme in Settings › Computers. Names stay unique per owner (no two computers share a name; suggestions skip taken ones).

## 2026-12-10 18:2x CET · Hamed: team sharing in Studio, design now, build in Phase 1
Share… on folders/projects, chats and terminals (people or a team; viewer or editor), a Team / Shared with me section in the sidebar, live presence and who-typed-what in shared terminals and chats, take control back, stop sharing. Wire Studio (Web + Electron) to the existing spec 121 collaboration API (scopes, invitations, members, roles); team terminals per spec 2710 (ENG-570).

## 2026-12-10 19:4x CET · Hamed: team sharing spec 2789 §19 approvals
1. Standalone chat sharing (to people or the team) is approved as a narrow exception to spec 124; project chats inherit the project's access.
2. Any folder can be shared with no extra step: Share… registers the folder silently (like first use) and shares that folder root; a subfolder can be shared as its own folder. No "Create project from folder" step.
3. Mobile (Web Mobile + Native) can accept or decline invitations, then views read-only.
Spec 2789 §19 is approved with these answers; implementation may start once section 100 frame ids are in the spec.

## 2026-12-10 21:5x CET · Hamed: matrix-node update behaviour
Drain now, survive later: ship drain-and-restart first (60 s drain, unfinished runs marked interrupted with recovery); the live gateway hand-off across node restarts/updates (Chats keep running, per the Dec 9 "updates never stop agents" direction) is the next step after the first version runs against a real gateway.

## 2026-12-10 22:3x CET · Hamed: Claude Agent SDK binary installs on demand
The local gateway bundle does not ship the Claude Agent SDK Linux binary (~326 MB unpacked per arch); the Claude harness installs on first use with progress, like the other harnesses. Keeps the bundle under the 200 MB compressed cap.

## 2026-12-11 ~12:00 CET · Hamed: Herdr-style sidebar by default; fix terminal scrolling
Hamed is lost in the current sidebar. Decisions:
1. Default sidebar = Herdr-style tree: workspace/space → tab → panes and sub-agents indented; each row = agent icon (detected from the terminal's foreground program, e.g. Claude/Codex/OpenCode, or shell) + the tab's real name (user/Herdr tab name > agent session title > folder name; never the shell prompt title like user@host:~) + a right-aligned status dot (needs-you = attention mark). Compact rows (Herdr density). Computer shown once on its group, not on every row. Status is NOT a subheader grouping by default (dot + Inbox count only); lenses stay available in Group by.
2. Terminal scrolling like Herdr on Web + Electron: WebGL renderer (fallback canvas/DOM), tuned scroll sensitivity and smooth scrolling, correct mouse-wheel handling in alternate-screen apps (Claude Code, vim, less); measured side by side with Herdr.
Root causes: status-as-structure flattened the tree (Idle 109); names came from OSC titles; no foreground-process/agent detection for terminals (95.14 gap); no nesting; oversized rows; Electron xterm ran the DOM renderer.

## 2026-12-11 ~12:10 CET · Hamed: Herdr-style terminal inside Studio; Herdr's agent icons
- Studio's terminal tab reuses the Electron Terminal window's Herdr-style pane tree (splits, pane headers, focus, sizing, spaces) on Electron AND Web: one terminal experience everywhere. The Matrix-style single pane (PaneGrid + Matrix header) is retired from Studio. (Context: 92d9521d83 made New terminal open a Studio pane instead of the Terminal window, which Hamed experienced as a regression.)
- Use exactly the same agent icons as Herdr (Claude, Codex, Antigravity, OpenCode, Pi, shell) everywhere agents appear (sidebar rows, tabs, pane headers, chooser).

## 2026-12-11 ~13:00 CET · Hamed: sidebar + terminal UX fixes
Visible lens tabs (Space/Project/Computer/Status), no status subheaders inside groups (attention order + dot; >7d idle in a collapsed Older footer); real names (tab name > agent topic > folder; never bare "Terminal"); Herdr model: clicking a terminal shows it in the main terminal area, tabs only when explicitly opened; ⌘W closes the pane but keeps the terminal running, ⌘⌥W ends it (confirm if a program runs); tab × without layout shift; row menu Close terminal vs Archive + bulk close; Herdr-style terminal + WebGL is the top priority. Full brief: studio-v2-swarm/requests/hamed-sidebar-terminal-ux-2026-12-11.md

## 2026-12-11 13:15 CET · Hamed: remote scroll + tabs
Remote (ci/ssh) terminal scrolling must feel like local; tabs show one icon (agent mark/kind glyph) + title + status dot, no computer emoji/colour avatars (computer stays in the pane header).

## 2026-12-11 13:40 CET · Hamed: stabilisation pass before design fine-tuning
Feature freeze except the daily core path; idle agents re-tasked to core-path bugs; a gating core-path smoke (QA Web + QA Electron + passive check on Hamed's Mac) blocks merges when red; the pass ends after two consecutive green days with no new P0/P1. Brief: studio-v2-swarm/requests/stabilisation-pass-2026-12-11.md

## 2026-12-11 14:45 CET · Hamed: core path includes real spaces, real row data, one keyboard model, inline create
See studio-v2-swarm/requests/stabilisation-pass-2026-12-11.md steps 9–12.

## 2026-12-11 ~16:30 CET · Hamed: v1 = sidebar, terminal, chat, project, space; spaces like Herdr
V1 focuses only on sidebar, terminal, chat, project and space; goal: Hamed builds Matrix in Matrix (leaving Herdr). Spaces are user-created named groups like Herdr workspaces, spanning computers; projects (folders) can auto-create their space; default sidebar = spaces (Pinned, Live, Unsorted); computers are a lens. New Figma section 101 · V1 core replaces section 98 for v1 (journeys: leave Herdr/dogfood day; start terminal/agent/chat; add a computer; projects and spaces). Brief: studio-v2-swarm/handoff/figma-v1-core-journeys.md

## 2026-12-11 ~16:50 CET · Hamed: two-pane sidebar (supersedes the 16:30 sidebar shape and the 13:00 ⌘W rule)
Top pane: computers → spaces (and projects), Herdr-style, height-resizable against the bottom pane. Bottom pane: the agents, chats and terminals of the selection (computer/space/project, or all), each with agent icon, real title, its space/project, status dot, sub-agents indented. ⌘T new terminal, ⌘N new chat; opening a terminal/chat also creates a tab in the top tab bar; closing a terminal tab (⌘W or ×) ends the terminal fully, unless it has split panes (then ⌘W closes the focused pane). Explore first as a clickable web prototype, then Figma 101 from the agreed version.

## 2026-12-11 ~17:30 CET · Hamed: Figma source of truth + archive; active pane + ⌘W
- New Figma page "V1 · Source of truth": only the Phase 1 frames and the user journey, rebuilt from the approved clickable prototype (https://claude.ai/artifact/Ln4Z3USnxcTCks3wi4knm4). Every old frame that conflicts is MOVED (not deleted) to a page "Archive (superseded)" with a note why. One-time exception to add-only for the move.
- Focused pane clearly highlighted (Herdr-like accent border; unfocused panes dimmed). ⌘W closes the focused pane only; closing the last pane ends the terminal (confirm if a program runs).

## 2026-12-11 ~17:50 CET · Hamed approved the v1 sidebar prototype ("this does make sense overall")
Prototype: https://claude.ai/artifact/Ln4Z3USnxcTCks3wi4knm4 (copy: studio-v2-swarm/handoff/v1-sidebar-prototype.html). Additions since 16:50: hover actions on every computer/space/project (open in new tab, pin); Pinned section; space/project/computer pages as tabs; tinted computer icons (laptop/server/cloud) with online dot; clicking a computer, a space with projects, or a section header toggles collapse (no need to hit the triangle); focused pane highlighted; ⌘W closes the focused pane only.

## 2026-12-11 ~18:00 CET · Hamed: v1 scope, malleable, cross-computer projects
- V1 polish focus: computers (add etc.), terminals, spaces, projects, chats (+ sidebar/tabs/keyboard). Everything else (AI models, harnesses, apps/creation, settings, Brain, Schedules, Files, Browser…) must keep working as before, without redesign. A Figma "V1 · Scope" page records in/as-before/out.
- Everything malleable like Herdr: sidebar sections, styles and layout are composable (owner UI config + `matrix ui`, editable by agents).
- New terminal/chat computer = follow context: focused pane's computer, else the selected computer/space item; a selected multi-computer project uses its home computer (per project; first = where opened); the new tab shows a computer chip to switch; ⌥⌘T/⌥⌘N open the chooser.
- A project lives on several computers as checkouts per computer (clone/worktree), shown on the project page (path, branch, ahead/behind, status) with "Clone here".
- Journey: install → first launch (no sign-in) → adopt Herdr → open project → add a second computer → clone there → run agents across computers.
Brief: studio-v2-swarm/handoff/figma-v1-scope-and-onboarding.md

## 2026-12-11 ~18:15 CET · Hamed: three placement/close details
1. New terminal/chat with no single space in the selection joins the focused pane's space, else Unsorted (no prompt; drag into a space later).
2. The computer chip on a new terminal/chat is switchable until something runs (no command run / no message sent); then it is a label and "Open on another computer" starts a new one.
3. × on a terminal tab with split panes ends the whole tab (one confirm listing running programs); ⌘W still closes only the focused pane.

## 2026-12-11 ~18:25 CET · Hamed: 95 and 96 are the basis of V1, not superseded
Hamed: the approved two-pane sidebar is essentially section 95 option A (95.16 spaces pane + its list) with additions; 96 (project view) stays. Move sections 95 and 96 back from Archive to the Studio page, label 95 option A (95.11–95.16) and 96 as "basis of V1"; inside them mark only the specific frames that conflict as superseded (status subheader/chip frames, "Idle 3d+" group, 95.1 three-options exploration, 95.2/95.3 tree-sidebar variants), each with the decision that replaced it. The V1 page builds on 95/96 frames (reuse components, extend with: computers→spaces→linked projects in the top pane, hover open-in-tab/pin, Pinned section, click-to-collapse, Herdr agent icons, per-computer checkouts on the project page).

## 2026-12-11 ~18:40 CET · Hamed: onboarding includes harness downloads, provider logins and imports
First-run onboarding covers installing missing coding agents (per computer, visible progress), provider logins (detect existing logins like ~/.claude/~/.codex with one consent; Matrix AI; free starter route), and importing history from Claude Code, Codex, Pi, OpenCode plus adopting live Herdr/tmux sessions. See handoff/figma-v1-scope-and-onboarding.md §4.

## 2026-12-11 ~20:40 CET · Hamed: V1 sidebar round 2 (Herdr parity)
Bottom pane = Agents only (agent sessions + chats; plain terminals stay tabs, ⌘W closes them); spaces under computers in the top pane (Herdr workspaces, expandable to their tabs, rolling up the most urgent state); adopt every Herdr space/tab with real names; Projects always shows + and a teaching empty state; polish pass per emil-ui-polish. Brief: studio-v2-swarm/requests/hamed-v1-sidebar-round2-2026-12-11.md

## 2026-12-11 ~22:00 CET · Hamed: adopt four T3 Code patterns for computers and projects
After the T3 Code research (studio-v2-swarm/research/t3code-machines.md, t3code-projects.md), Hamed chose all four:
1. Computers map in Settings: Map/List of This computer → computers (→ linked computers). Each way in (SSH, Tailscale, Matrix relay) is drawn as its own line, In use or Standby, with status shown by text and line style as well as colour. Search, zoom and fit; icon (laptop/server/cloud) and default name detected automatically, user can override.
2. SSH add from ~/.ssh/config: Add computer suggests hosts from ~/.ssh/config and known_hosts (⌘1–9). Matrix installs itself on the remote (uname → checksummed archive → lock → port → pairing), the password is held in memory only, and progress is shown step by step (T3 has only "Adding…"; we do better).
3. Add project to another computer: one dialog, source computer/path → git clone + gitignored .env files (pre-checked) → target computer/folder (editable). Opens on the target at once with clone progress in place (stages, Stalled, Cancel/Retry/Remove). The same project is recognised across computers by its git remote canonical key; checkouts per computer.
4. Move live work between computers: carries uncommitted changes and unpushed commits (git bundle + working-tree snapshot, size cap). The old copy becomes read-only with "Open on {computer}". If the target lacks the project, the button becomes "Add project and move".

## 2026-12-11 ~23:00 CET · Hamed: Open folder is an in-app browser on any computer
"Open folder…" must not use the OS-native picker. It opens an in-app folder browser inside Matrix. Step 1: choose the computer (This computer, hmp, ci, Main computer…; defaults to the selected or focused computer). Step 2: browse that computer's folders (lazy listing; breadcrumb; path field accepting a pasted or typed path, with ~ allowed; Git repos marked; hidden folders toggle; recent folders; offline/SSH auth/permission states). Then "Open as project" (or "Create folder" inline). The result is a checkout on that computer. Same pattern as T3 Code's "Local folder" step, which browses the selected machine's filesystem over RPC. The same component serves the folder field in Add project to another computer and Clone.

## 2026-12-13 CET · Hamed: UX polish pass order approved
The V1 fine-tuning pass runs in this order: sidebar rhythm → selected/hover/focus states → collapse and resize → tabs → keyboard → terminal panes → chat → motion clean-up → folder browser, project page, Settings › Computers and onboarding. Rules: keyboard actions never wait on motion (instant collapse, instant ⌘K, no animation on ⌘W), and every looping animation respects reduced motion. Briefs: studio-v2-swarm/requests/ux-polish-*.md, routed through the orchestrator (t3zm).
- 2026-12-13 (Hamed): the UX polish chat implements the polish itself (no hand-off to Codex panes); Hamed decides how it lands.

## 2026-12-13 CET · Hamed: ⌘W closes like the tab ×, ⌘⇧W ends
⌘W behaves like the tab's ×: the tab or pane view closes and the agent or terminal keeps running. ⌘⇧W fully ends it (confirm while a program runs). Supersedes the 2026-12-11 rule that ⌘W on the last pane ends the terminal. The chat inspector's "New terminal" moves to its + tab only.

## 2026-12-13 CET · Hamed: Rabbits hold every agent identity; tabs restore; small V1 rules
- Rabbits are the one home for agent identities: Chat agents appear in the Rabbits gallery and new ones are created only as rabbits (conversational in Chat, or Hatch). The Agents tab stays the live view of running work (sessions, swarms, Board, Activity) and links each run to its rabbit. Research: studio-v2-swarm/research/rabbits-vs-agents-2026-12-13.md
- Studio restores open terminal and agent tabs after an app restart, re-attaching to the still-running terminals.
- The space chip above a terminal opens its space. Working is the Status spinner everywhere; every status names itself on hover.
- ⌥1–9 switch computers (⌥0 all), like ⌘1–9 for tabs; spaces get number keys later.

## 2026-12-13 CET · Hamed: Library sidebar with place tabs (port of his navigation prototype)
- Sidebar: Library. Rail, All sessions, foldable Computers / Projects / Spaces, then the current place's session tabs.
- Full model from the prototype (~/.codex/visualizations/2026/12/13/01a270c6-…/studio): place tabs across the top (computer, project or Space; preview tab kept on use), session tabs in the sidebar.
- Keys (rebindable, swap on clash): top tabs ⌘1–9 and ⌘W, left tabs ⌥1–9 and ⌥W, computers ⌘⌃1–9, Spaces ⌃1–9, views ⌘⌥1–4, directories ⌥C/⌥P/⌥S then 1–9, ⌘0 overview, ⌥0 all computers, ⌘[ ⌘] back/forward. Holding a modifier shows numbers on its tabs.
- Tab right-click: Pin/Unpin, Move left/right, Add to Space, Edit Space/project, Open in new window, Close. Pinned tabs stay first.
- Closing the sidebar moves only its left edge (main area clip), Hamed 2026-12-13.

## 2026-12-13 late CET · Hamed: ship Studio to everyone tomorrow
- Audience: every user tomorrow (2026-12-14), Studio as a new mode next to everything the current app has. Hamed accepted the open risks named in status/ship-readiness-2026-12-14.md.
- Route: main carry. Lift the main-merge pause; land main's CI fixes first, then Studio as reviewed stacks (PR, Greptile 5/5, size limits). Each merge and release still needs Hamed's approval.
- matrix-node: Hamed creates the release signing key and Apple codesign/notarization this week; then the release workflow, manifest and installer --join/--pair go up for review.
- t2xf (matrix-node) resumes for fixes only: restack the 18 layers into two stacks of at most 10, address review findings, open PRs for layers 7-18. No new features.
- Clarified the same evening: Studio ships as an opt-in view only. Desktop and Canvas stay the defaults; people see Studio only if they switch to it on purpose (View picker / ⌃⌘3).
- matrix-node distribution (same evening): ship matrix-node inside the desktop app, the way herdr-core already ships (desktop/electron-builder.yml extraResources, fetched before packaging), so on macOS it is signed and notarized with the app's existing Developer ID and updates with the app's OTA channels. Linux: the same binary in the AppImage plus a standalone install (script/tarball, checksum-verified) for servers like the VPS. Mac and Linux first; Windows later. The node runs from a versioned copy in the Matrix data folder, never straight from the app bundle, so an app update hands over without stopping agents.
- Main carry size rule (same evening): Hamed approved a recorded PR-size exception for the Studio main carry so it can land by Dec 14 as a few large carry PRs, one per area. Each still needs current-head CI and Greptile 5/5, and Hamed approves every merge. The CI PR Size job has no exception path today: add a reviewed, Hamed-approved exception label (with expiry) or Hamed merges those PRs himself; agents never use admin bypass.
- Review gate (2026-12-13 ~23:30 CET): Greptile is out of credits (PR #4289). For the Dec 14 ship only, a separate Codex reviewer that authored none of the PR replaces Greptile 5/5: zero unresolved findings, current-head CI green and Hamed's merge approval. Applies to the ENG-790 main CI fixes and the ENG-756 Studio main carry PRs. Dated exception, expires 2026-12-15; Greptile 5/5 returns when credits are restored.

## 2026-12-14 CET · Hamed: canary from rc today, stable through main
- Today: a Desktop canary and a canary host bundle built from origin/hamed/studio-v2-rc (manual workflow_dispatch on the canary channel; dev would be overwritten by every main push). Anyone can install the canary to use Studio, which stays opt-in.
- Stable: only from main, through the main carry (size-exception PRs, Dec 14 independent Codex review, CI green, Hamed approves each merge).
- Every publish (desktop canary, host bundle canary, PostHog flag scope) is presented with its exact SHA and inputs for Hamed's explicit approval first.
- Rebuild approach (Dec 14): a new Studio shell built cleanly from Hamed's prototype (layout, Library sidebar, place tabs, keys, navigation), hosting the existing engines (terminals, chat harnesses, providers, files, settings, computers). The old shell is deleted once the new one matches it; no long side-by-side period (lesson from studio-next). Hamed's local agent owns it on hamed/studio-v2-nav-port.
- Canary source (Dec 14): build today's canary from hamed/studio-v2-nav-port (it contains the rc) once its typechecks, tests and the smoke pass, instead of the rc.
- Library build (Dec 14): Hamed stopped his local agent. The UX polish chat orchestrates four Codex lanes (shell t43w, keys t43x, pages t43y, sessions t43z) that port the prototype (source of truth: studio-v2-swarm/prototype-library/src; visual check: Figma section 3779:281121, Build 08 captures) button for button into packages/ui/src/studio/library/, reusing the engines. Shared UX comes from one component (one place editor for Spaces/Projects/computers, one overview layout, one tab primitive). Integration branch: origin/hamed/studio-v2-library (started at nav-port 2ee87f1cb1); lanes push hamed/library-<lane>; the orchestrator merges. The canary builds from hamed/studio-v2-library once green.
- UX rules for every Library surface (Dec 14): no modals (creation, editing and settings open beside their trigger, as in the prototype); every popover, menu and flyout uses origin-aware motion from its trigger (scale 0.97 + opacity, ~150 ms ease-out; keyboard-opened high-frequency surfaces don't animate; reduced motion keeps fades); Rabbits are the agents (agent identities such as Grok bot and Dot use the Rabbit UI); build only from the new Library components and Studio tokens. Every lane is reviewed against Figma and the Build 08 captures for an exact match before merging.
- Orchestration (Dec 14): Hamed retired the Codex orchestrator (t3zm); the UX polish chat (t3zk) orchestrates the ship directly.
- V1 scope (Dec 14): ship the new Library UX ASAP and make it work perfectly. The Agents page (Running/Board/Activity) leaves the Studio rail and the designs for now; its code stays, unmounted. Rabbits stay.

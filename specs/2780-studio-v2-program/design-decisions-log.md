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

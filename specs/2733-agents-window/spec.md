# Feature Specification: Agents Window

**Status**: Approved decisions recorded 2026-12-04 (see Owner Decisions). Spec review (Greptile) pending.
**Created**: 2026-12-04
**Tracking**: [ENG-711](https://linear.app/matrix-os/issue/ENG-711/move-agents-out-of-chat-into-its-own-window)
**Builds on**: Yuhan's Agents/Bots native stack [#3615](https://github.com/HamedMP/matrix-os/stack/3615) (ENG-85, ENG-209): layers #3614, #3616, #3617, #3701, #3866
**Precedent**: [651 Electron Desktop Terminal window](../651-desktop-terminal-window/spec.md), Web `__terminal__` built-in
**Input**: "Move the Agents section out of Chat into its own window, like the Terminal window, so it feels like a standalone agent app (similar to Grok Bot)."

## Goal

Agents gets its own app. The user opens **Agents** from the launcher, sees their
agents on the left, and talks to one agent at a time on the right. Library,
recipes (new agent) and schedules live in the same window. Chat stops hosting
the Agents surface and keeps one link that opens or focuses the Agents window.

The change is presentation and wiring. Agent data, direct-chat bindings,
schedules and Slack delivery stay where Yuhan's stack puts them. This spec adds
no gateway route, no table and no new credential on Web. The only possible
server change is a read-only classification for setup Chats (FR-016).

## Verified Current State (main @ 88ecd76ef5)

- **Shared UI** (`packages/ui/src/chat-agents/`):
  - `ChatAgentsRailSection.tsx` renders the Schedules row, the Agents heading,
    the "New agent" button and one row per agent inside Chat's sidebar.
    Opening an agent calls `client.bots.ensureDirectChat(agentId)` and hands the
    returned `chatId` to the host's `onOpenBotChat`.
  - `ChatAgentsNavigation.tsx` is a React context (`ChatAgentsWorkspace`) that
    holds which Agents view is open (`library`, `recipes`, `schedules`) and a
    generation fence. It is created inside Chat and assumes Chat's main pane.
  - `ChatAgentsContent.tsx` hides Chat's pane and shows `ChatAgentsPanel`
    (library, recipes, editor) or `ScheduleCenter` in its place.
  - `bots/BotChatPanel.tsx`, `use-direct-bot-chat.ts` and friends decorate a
    normal Chat session when that session is bound to a bot.
- **An agent's 1:1 conversation is a canonical Chat session.** The gateway
  binds one chat to the agent (`GET/POST /api/chat-agents/:agentId/direct-chat`,
  `GET /api/chats/:chatId/bot`). Chat's rail already hides those chats from the
  ordinary list (`excludedBotChats` in `shell/src/components/ChatApp.tsx:551`)
  and shows them only under Agents.
- **Web** (`shell/src/components/ChatApp.tsx`, 1 070 lines): the Agents rail is
  mounted at line 731, and the whole transcript/composer is wrapped in
  `ChatAgentsContent` (lines 792-1067). Bot-specific state (`useDirectBotBinding`,
  `useBotExecution`, `BotComposerControls`) is mixed into the same component.
  The shell has one canonical chat state (`useCanonicalChatState` in
  `ShellHome.tsx:154`) with one active chat; its event subscription already
  filters by `chatId`.
- **Electron Desktop**: the Work tab mounts the same rail
  (`desktop/src/renderer/src/features/work/WorkRail.tsx:661`) and content
  (`WorkTab.tsx:878`). Tab kinds live in `desktop/src/renderer/src/stores/tabs.ts`.
- **Native Mobile already has a standalone Agents tab**:
  `apps/mobile/app/(drawer)/(tabs)/agents/` with a list (`index.tsx`), a 1:1
  agent screen (`[agentId].tsx`), `new.tsx` and `schedules.tsx`. This is the
  shape this spec brings to the other surfaces.
- **Web Mobile** renders `ChatApp` (`shell/src/components/mobile/MobileShell.tsx:688`),
  so it gets Agents inside Chat like Web Desktop does.
- **Gateway**: `packages/gateway/src/chat/agent-routes.ts` (list, create, patch,
  recipe catalog, mentions, context) and `packages/gateway/src/bots/routes.ts`
  (instantiate, direct-chat, bot tasks, interactions, authority, grants), all
  behind the owner principal with `bodyLimit` (40 KiB for agent routes, 64 KiB
  for bot routes) and Zod.

## What Yuhan's Stack Changes

Stack [#3615](https://github.com/HamedMP/matrix-os/stack/3615) is a native
stack number, not a PR. The relevant layers are #3482 → #3614 → #3616 → #3617 →
#3701 → #3866, all open (#3701 and #3866 are drafts). This spec reads them and
changes none of them.

| Layer | What it adds | Effect on this spec |
| --- | --- | --- |
| #3614 | `bot.creation.propose` / `bot.settings.propose` broker capabilities, `botCreation` on chat turns, setup Run activities, `GET /api/chat-agents/bot-recipes/:recipeId/:version/setup-context` | None directly; the window uses these through #3616's UI |
| #3616 | Full-page agent editor; new agents are set up in `AgentSetupChat` (Discuss → Resources → Review); saved agents get a settings form with **Open Chat** and **Archive**; settings proposals with explicit **Save** inside the agent's private Chat | The setup Chat and the editor move into the Agents window (J3). "Open Chat" becomes "select this agent's conversation" |
| #3617 | Up to 3 owner-selected private Chats as sources for one agent turn (`bot-selected-chat.ts`); Slack pause/resume tests; `BotChatPanel` proposals wired into `ChatApp.tsx` and `CanonicalChatWorkspace.tsx` | Those wires move with the conversation view (FR-005) |
| #3701, #3866 | Slack Dev callback isolation, channel → agent routing, PR review rules; spec text in `specs/540-slack-company-brain/` | Routing is server-side and unchanged. Spec 540 and its Figma name the UI "Agents → Details → Apps" and "full-page setup Chat"; both must be updated to the window (see Risks) |

Facts from the stack that constrain this spec:

- **Agent definitions** are files under `~/agents/custom/chat-bots/<owner-scope>/`
  (`chat/agent-store.ts`). Bot state (`bot_chat_bindings`, `bot_agent_sessions`,
  `bot_tasks`, `bot_interactions`, `bot_grants`, `bot_resource_grants`, ...) is in
  the owner's Postgres.
- **The 1:1 conversation must stay a canonical Chat**: one `chats` row linked by
  `bot_chat_bindings kind='direct'` (at most one active per agent). Slack routing,
  resource grants and selected-chat sources all require it to be personal,
  active, non-project and non-shared. The window may render it; it must never
  move it to a project, share it, or copy it.
- **Agent setup is also a canonical Chat** (`creation-conversation.ts` creates
  a chat titled "Agent setup" and sends `botCreation` turns). No navigation
  filter hides it from ordinary Chat history today (D7).
- **Setup polls** chat detail every 1 s for up to 10 minutes instead of using
  the event stream (`useCreationConversation.ts`).
- **Coupling to Chat**: `ChatAgentsWorkspace` is mounted in `ChatApp.tsx`,
  `WorkTab.tsx` and `WorkSurfaceRuntime.tsx`; `ChatAgentsContent` closes Agents
  whenever Chat's `scopeKey` changes; `WorkRail.tsx` closes it on every Chat
  navigation; `BotChatPanel` opens the Library through the shared context to
  edit an agent; `client.setupChat` is built from the Chat client's `create`,
  `detail` and `admitTurn`. All of this is replaced by Agents-app navigation
  (FR-003) and the cross-window open function (Integration Wiring).

## Naming (settled by this spec, pending owner approval as D5)

| Term | Means | User-facing name | Where |
| --- | --- | --- | --- |
| **Agent** | An owner's named, configured assistant: role, instructions, model selection, skills, integrations, schedules, an optional Slack/messaging binding, and one 1:1 conversation. Code type `ChatAgent`; gateway module `bots/`. | "Agent" | Agents window, Chat link, Native Mobile Agents tab |
| **Harness** | The executable runtime that runs a turn (Claude, Codex, Hermes, Pi, OpenCode, OpenClaw). | "Harness" | Settings > Agents & providers |
| **Coding agent** | A CLI the user runs in Terminal (`claude`, `codex`, ...) from the Terminal `+` menu (`/api/agents`). | "Coding agent" | Terminal only |
| **Schedule** | A recurring or one-time run of an agent (`routine` in code). | "Schedule" | Agents window |
| **Recipe** | A template for creating an agent. | "Template" in headings, "Recipe" kept in code | Agents window, New agent |

Rules:

- User copy never says "bot". Existing strings such as "Could not open this
  bot's Chat" change to "Could not open this agent". Code names (`bots/`,
  `BotChatPanel`) stay; renaming code is out of scope.
- The Terminal `+` menu label becomes "Coding agents" so the word "Agents" in
  the launcher means one thing.
- Settings keeps the documented "Agents & providers" title (see AGENTS.md).
  Its subtitle names harnesses and providers, and it links to the Agents window
  for "your agents".

## Affected Surfaces

| Surface | In scope | What changes |
| --- | --- | --- |
| Web Desktop | Yes | New `__agents__` built-in window. Chat keeps a link. |
| Web Canvas | Yes | Same `__agents__` built-in, rendered in `CanvasWindow.tsx`. |
| Electron Desktop | Yes, two phases | Phase 1: an Agents tab in the main window. Phase 2: a separate Agents window, gated on a security review (D3). |
| Web Mobile | Yes (D4) | An Agents destination in the mobile launcher with the Native Mobile structure. Chat link opens it. |
| Native Mobile | Parity only | Already standalone. Only copy and naming alignment (no "bot", template wording), and a Chat link if one is missing. |

## User Journeys

### J1: Open Agents (P1)

1. From the launcher, dock, command palette (`Agents`), or the Agents link in
   Chat, the user opens Agents.
2. If an Agents window exists, it is focused and restored if minimized. There is
   at most one Agents window per presentation, like Chat.
3. The window shows the agent list on the left. The right pane shows the last
   selected agent's conversation, or the empty state if there is none.
4. Empty state (no agents): icon, "Your agents", one sentence on what an agent
   does, and one action: "New agent".

### J2: Talk to one agent (P1)

1. The user selects an agent. The window calls `ensureDirectChat(agentId)` and
   shows that conversation: transcript, composer, model and permission
   controls, pending approvals, current task status and details panel.
2. Sending, streaming, approvals, attachments and stop work the same as the
   agent conversation in Chat today. The conversation is the same canonical
   chat session, so history is identical in every client.
3. Switching agents in the same client keeps each agent's unsent draft
   (FR-008).

### J3: Create an agent (P1)

1. "New agent" opens the Templates view in the window (today's `recipes`
   view).
2. Choosing a template, or "Start from scratch", opens #3616's setup flow
   (`AgentSetupChat`: Discuss → Resources → Review) full-page inside the
   Agents window. Nothing is saved until the user chooses Create, as #3616
   defines.
3. On Create the new agent is selected and its conversation opens.
4. Leaving the window mid-setup keeps the setup Chat; reopening "New agent"
   offers to continue it (D7).

### J4: Schedules (P1)

1. "Schedules" in the window rail opens `ScheduleCenter` in the right pane.
2. "New schedule" opens the agent picker in the window, then the selected
   agent's conversation, as today.
3. A schedule's run history opens where it opens today: in the owning agent's
   conversation (Agents window) when the run's chat is agent-bound, and in Chat
   when the link is an ordinary source Chat. A schedule with no owning agent
   keeps today's behavior.

### J5: Manage agents (P2)

1. "Manage" in the rail header opens the Library view: edit, archive,
   authority/grants, model recovery, managed-custom recovery.
2. Archiving the selected agent returns the window to the list.

### J6: Chat link and deep links (P1)

1. Chat's sidebar replaces the Agents section with one **Agents** row: icon,
   agent count, and an attention dot when any agent has a pending approval.
   Clicking it opens or focuses the Agents window.
2. Anything that opens an agent conversation (notification, @mention "open",
   routine approval, Slack link, Daily Brief) opens the Agents window on that
   agent instead of Chat. Chat never renders an agent-bound conversation (D2).
3. @mentioning an agent inside an ordinary Chat conversation is unchanged; that
   stays a Chat feature.

## Functional Requirements

- **FR-001** `__agents__` is a built-in app path in `shell/src/lib/builtin-apps.ts`
  with title "Agents", aliases `agents` and `apps/agents/index.html`, and its
  own default and minimum size. `Desktop.tsx` and `canvas/CanvasWindow.tsx` both
  route it; it must never fall through to `AppViewer`.
- **FR-002** The window renders one shared `AgentsApp` component from
  `packages/ui` (rail, conversation pane, Templates, Schedules, Library). Web
  and Electron supply only chrome, the authenticated `ChatAgentClient`, and
  navigation callbacks. Business and presentation logic is not duplicated per
  surface.
- **FR-003** `ChatAgentsNavigation` becomes Agents-app navigation: owned by
  `AgentsApp`, not by Chat. Chat no longer mounts `ChatAgentsWorkspace` or
  `ChatAgentsContent`.
- **FR-004** The agent conversation uses a per-chat conversation controller
  (load detail, subscribe to that `chatId`'s events, submit, stop, approvals)
  extracted from today's canonical chat state. The Agents window holds its own
  controller instance for the selected agent's chat. It does not change Chat's
  active chat, and Chat does not change it.
- **FR-005** The conversation view (transcript, composer, bot controls,
  approvals, details) is extracted from `ChatApp.tsx` into a component both Chat
  and Agents can mount. This is also the required extraction for a 1 000+ line
  file before adding behavior. Bot-specific branches leave Chat once D2 lands.
- **FR-006** At most one Agents window per presentation; open is focus-or-open
  and single-flight, like Chat.
- **FR-007** Agents window state that survives reloads and presentation
  switches: selected agent ID and active view (`conversation`, `templates`,
  `schedules`, `library`). It is stored with the window's layout record, the
  same way Terminal stores `terminalLayoutId`. On restore, an unknown,
  malformed or archived agent ID falls back to the list without an error.
- **FR-008** Unsent drafts are kept per `chatId` in memory, as today. They
  survive switching agents and moving between Chat and Agents in the same
  client, and Web Desktop ↔ Web Canvas in the same page (one React tree). They
  do not follow the user between Web and Electron or across reloads; today's
  composer stores are memory-only in both clients, and this spec does not add
  a persisted draft store.
- **FR-009** The Chat sidebar Agents row (J6) uses the existing
  `useBotRailStatuses` data. It is shown only when agents are enabled for the
  current authority.
- **FR-010** Host entry points that today call `onOpenBotChat(chatId)` go
  through one `openChatTarget(chatId)` router. `onOpenBotChat` also opens
  ordinary source Chats (for example from `ScheduleCenter`), so the router
  never assumes an agent: it resolves the binding through
  `GET /api/chats/:chatId/bot`. An agent-bound chat opens
  `openAgents({ agentId, chatId })`; any other chat opens in Chat as today. A
  lookup failure shows a fixed "Could not open this conversation" error and
  opens nothing. Call sites that already know the agent ID call `openAgents`
  directly.
- **FR-011** If Chat is asked to show an agent-bound chat (stale link, restored
  window, search result), it shows a one-line notice "This conversation is in
  Agents" with an Open button, never the transcript and composer. This keeps
  one place where approvals and agent controls run.
- **FR-012** Rollout is behind a PostHog feature flag `agents-window`, read on
  Web and Electron with `useFeatureFlag` from `packages/ui/src/feature-flags.ts`
  (AGENTS.md: runtime switches use PostHog through the shared helpers). It
  fails closed: before the flag loads, if PostHog is unavailable, and while it
  is off, today's in-Chat Agents surface is shown, the `__agents__` launcher
  entry is hidden, and a restored `__agents__` window shows a one-line "Agents
  is not available yet" notice with an Open Chat button. While on, Chat shows
  only the link (J6). Both paths read the same data, so turning it off loses
  nothing. The flag carries no PII. It is removed after rollout (slice 7).
- **FR-013** Electron Desktop phase 1 adds tab kind `agents` that renders the
  same `AgentsApp` in the main window with the main window's existing session,
  bearer and IPC. It adds no IPC channel and no preload change.
- **FR-014** Electron Desktop phase 2 (only after D3 approval and a security
  review) moves Agents into a second `BrowserWindow` following spec 651 FR-001
  to FR-004: same trusted renderer bundle selected by `?window=agents`, preload
  role argument with an Agents-only channel allowlist, sender-checked IPC,
  dedicated `persist:agents-window` partition, `contextIsolation`, `sandbox`,
  no `nodeIntegration`, deny-all `window.open`. Its credential is one
  selected-computer token held by a main-process broker (FR-018).
- **FR-015** Web Mobile shows an Agents destination in the mobile launcher that
  mirrors Native Mobile: list, then a full-screen agent conversation with a back
  button, Templates and Schedules as pushed screens.
- **FR-016** Agent setup Chats (#3616) are shown and resumed only in the Agents
  window and are hidden from Chat's ordinary list, the same way agent-bound
  chats are (D7). This needs a navigation classification for setup chats; if
  the stack does not add one, slice 3 adds it as a read-only field on the
  existing navigation response, not a new route.
- **FR-017** The agent editor (#3616 settings form) and settings proposals
  inside the conversation open the Library/editor view in the same window
  through Agents-app navigation, never through Chat.
- **FR-018** (phase 2) The Agents-window credential broker holds at most one
  token, for the main window's selected `(handle, runtimeSlot)`. It mints
  through the existing `POST /api/auth/runtime-selection`, never persists it,
  drops it on sign-out, computer switch or `authGeneration` change, and never
  exposes it to a renderer. Header injection in the Agents partition fails
  closed for any origin other than that computer's gateway.

## Bot Conversations and Chat History

- The 1:1 conversation is one canonical chat per agent, stored in the owner's
  Postgres like every chat. There is no second history store and no copy.
- Chat's main list continues to exclude agent-bound chats (it already does).
  Chat search may still find them; the result opens Agents through the FR-010
  router.
- Agent conversations count toward the same retention, export and archive rules
  as other chats. Archiving an agent does not delete its chat; its history stays
  readable through export and the agent's Library entry.
- A schedule's runs appear where they appear today (`routine-transcript`):
  in the owning agent's conversation when the run's chat is agent-bound, in an
  ordinary Chat otherwise. Slack-originated turns (#3617, #3866, #3701) appear
  there too, tagged by origin, as the stack defines.
- Messages that @mention an agent inside an ordinary chat stay in that ordinary
  chat.

## Presentation Switching

| State | Where it lives | Survives Desktop ↔ Canvas ↔ Electron |
| --- | --- | --- |
| Agents window open/closed, focus, minimized | Existing layout persistence | Web Desktop and Electron Desktop share database-backed logical placement; Web Canvas keeps its own geometry |
| Selected agent, active view | Window layout record (FR-007) | Yes |
| Unsent draft per agent chat | In-memory composer state keyed by `chatId` (FR-008) | Web Desktop ↔ Web Canvas in one page only; not across Web ↔ Electron or reloads |
| Rail collapsed | Local per-presentation preference | Per presentation, like Chat's rail |
| Conversation, approvals, schedules, agent config | Gateway (Postgres) | Always, it is server state |

Electron phase 1 tab restore uses the existing tab persistence. Phase 2 window
bounds are stored locally in Electron, like the Terminal window.

## Security Architecture

### Auth matrix

No new gateway route. The window calls only existing routes:

| Boundary | Caller | Auth | Notes |
| --- | --- | --- | --- |
| `GET/POST/PATCH /api/chat-agents*` (existing) | Agents window renderer | Owner request principal | Unchanged `bodyLimit` (40 KiB / 64 KiB), Zod |
| `GET/POST /api/chat-agents/:agentId/direct-chat` (existing) | Agents window | Owner principal | Idempotent ensure |
| `GET /api/chats/:chatId/bot`, `/bot-tasks`, `/interactions*` (existing) | Agents window, deep-link router | Owner principal | Router uses the bot lookup for chat-only links |
| Chat detail, submit, stop, events (existing canonical chat routes and WS) | Agents conversation controller | Owner principal; WS query token per the existing allowlist | Same routes Chat uses; no new WS path |
| Routine, authority, grants routes (existing) | Schedules and Library views | Owner principal | Unchanged |
| Electron phase 2 IPC (new): `agents-window:open` | Main window only | Sender frame + URL check, Zod | Opens or focuses the window |
| Electron phase 2 IPC (new): Agents-window allowlist | Agents window main frame only | Sender frame + URL check, Zod per channel | Main-window-only channels reject it |
| Electron phase 2 broker mint via `POST /api/auth/runtime-selection` (existing) | Electron main | Parent session bearer | Existing `bodyLimit` and rate limits |

Collaboration principals (org members viewing a shared chat) get the same
answers they get today. The Agents window is owner-only; a collaboration view
never mounts it.

### Input validation

- Window state from layout persistence (`agentId`, `view`) is untrusted on
  restore: `agentId` parsed with `ChatAgentIdSchema`, `view` with a Zod enum.
  Failure means "show the list".
- Deep-link payloads (`{ agentId?, chatId? }`) are parsed with
  `ChatAgentIdSchema` and `CanonicalChatIdSchema` before any request.
- Electron phase 2 IPC payloads use bounded strict Zod schemas. The window
  receives no URL, token or path from main.

### Errors and credentials

- User-facing errors are fixed copy ("Could not open this agent. Try again.",
  "Agents are unavailable right now."). Logs carry error names only, as the
  existing `[chat-agents]` warnings do.
- Web adds no credential. Electron phase 1 adds none. Electron phase 2 adds one
  in-memory selected-computer token (FR-018).
- Phase 2 is blocked until a security review signs off on the channel
  allowlist, the partition injection and the sender checks (D3).

## Integration Wiring

- **Web startup**: `ShellHome` creates the `ChatAgentClient` today for Chat.
  It passes the same client (and `isCurrentAuthority`) to the Agents window
  through the existing window props path, not through `globalThis` or a second
  client. The Agents window creates its own conversation controller (FR-004)
  lazily when an agent is selected.
- **Routing**: `builtin-apps.ts` registers `__agents__`; `Desktop.tsx` adds
  `focusOrOpen("Agents", "__agents__")` for launcher, dock and palette;
  `DesktopWindow.tsx` and `CanvasWindow.tsx` render `AgentsApp`.
- **Open requests**: one `openAgents({ agentId?, chatId?, view? })` function
  per shell, and one `openChatTarget(chatId)` router (FR-010) injected where
  `onOpenBotChat` is called today (ChatApp, WorkRail, ScheduleCenter,
  notifications, mention controls, Daily Brief navigation). On Web every window
  is in one React tree, so this is a shell-level callback. In Electron phase 1
  it switches to or opens the `agents` tab. In Electron phase 2 it becomes the
  main-window-only IPC `agents-window:open` with a Zod-validated
  `{ agentId?, chatId?, view? }` payload.
- **Clients**: the Agents window gets the same `ChatAgentClient`, including
  `setupChat` built from the canonical Chat client (#3616), so setup and the
  1:1 conversation use the same Chat routes.
- **Cross-package**: `AgentsApp` and the extracted conversation component live
  in `packages/ui`; contracts stay in `@matrix-os/contracts`. No gateway or
  kernel change.
- **Electron phase 1**: add `agents` to `TabKind`, an app entry in
  `desktop-apps.ts`, an icon, and a tab body that renders `AgentsApp` with the
  Work tab's client.
- **Electron phase 2**: mirror `desktop/src/main/terminal-window/*`
  (controller, window, gateway-auth, credential broker) as
  `desktop/src/main/agents-window/*`, plus `desktop/src/shared/agents-window.ts`
  for the channel allowlist. Startup registers the IPC with its sender guard,
  then creates the broker, then installs partition header injection.
- **Native Mobile**: no structural change.

## Failure Modes

| Failure | Behavior |
| --- | --- |
| Agents disabled for this authority (`enabled() === false`) | Launcher entry hidden; a restored window shows "Agents are not available on this computer" and no requests. |
| Agent list fails to load | Rail shows a retry row; an open conversation keeps working. |
| `ensureDirectChat` fails or times out | Fixed error in the right pane with Retry. No partial selection is saved. |
| Setup Chat abandoned mid-flow | Nothing saved (stack rule). The setup Chat stays and is offered as "Continue setup" (D7). |
| Selected agent archived elsewhere | List refresh drops it; the pane shows "This agent was archived" with Back to list. |
| Gateway WS disconnects | Existing reconnect and replay for the conversation controller; composer disabled until reconnected. |
| Computer switch or sign-out (authority change) | Every pending action is fenced by `isCurrentAuthority` and the navigation generation, as today; the window resets to the new computer's list. |
| Same agent chat open in Agents and requested in Chat | Chat shows the FR-011 notice; one live controller per chat per window. |
| Two open requests at once (link + launcher) | Single-flight open; the last request's agent wins. |
| Flag turned off, or not yet loaded, with the window open | The window shows the FR-012 notice; Chat shows the in-Chat Agents surface again. No data change. |
| Electron phase 2: window renderer crashes or reloads | Main keeps the broker token; the window reloads its list. Main window unaffected. |
| Electron phase 2: token mint 429/5xx | Jittered backoff 1 s to 30 s; window shows a retry state. |
| Shutdown | Conversation subscriptions closed; no timers left; Electron phase 2 drops the token. |

Timeouts: every request goes through the existing clients, which use
`AbortSignal.timeout` (10 s API default). The Electron phase 2 broker uses 10 s
for the mint, as in spec 651.

## Resource Management

- One live conversation controller per Agents window (the selected agent).
  Switching agents disposes the previous one.
- Rail statuses use the existing `useBotRailStatuses` polling, only while the
  window is visible and the rail expanded. Chat's link row polls only while
  Chat is visible.
- Setup keeps #3616's 1 s detail poll for at most 10 minutes, and only while
  the setup view is visible. Moving it to the event stream is a follow-up, not
  part of this spec.
- Transcript buffers reuse Chat's existing caps. No new in-memory Map or Set
  without a cap; the per-agent draft store reuses the composer draft store's
  existing bound.
- No files written. No new third-party data flow: Slack delivery is Yuhan's
  stack and unchanged here.
- Electron phase 2: one window, one token, single-flight creation.

## Delivery Slices (one native stack of 6 PRs, plus the site docs PR)

1. **Extract** (no UI change): per-chat conversation controller from
   `useCanonicalChatState`; conversation component out of `ChatApp.tsx`;
   `AgentsApp` shell in `packages/ui` owning navigation. Tests prove Chat
   behavior is unchanged.
2. **Web `__agents__`** behind `agentsWindow`: Web Desktop and Web Canvas
   routing, launcher, dock, palette, restore, setup and editor in the window
   (FR-001 to FR-008, FR-017).
3. **Chat link and deep-link router** (FR-009 to FR-011), setup Chat
   classification (FR-016), copy and naming changes (D5).
4. **Electron Desktop phase 1** tab (FR-013).
5. **Web Mobile destination** (FR-015) and Native Mobile copy alignment.
6. **Public docs**: a separate PR in `FinnaAI/matrix-os-site` under
   `content/docs/` covering the Agents window, where agents moved from Chat,
   the Chat Agents link, Electron's Agents tab and the Web Mobile destination
   (constitution: documentation-driven development). It lands with slice 7.
7. **Default on**, then a follow-up PR removes the flag and the in-Chat Agents
   code path.

Electron phase 2 is a separate stack after a security review and a spec
amendment.

Per D6 the team takes over Yuhan's #3615 stack and ships it first; this
stack starts from where it lands.

## Integration Test Checkpoint

| Journey | Start | Action | Observable outcome | Lane |
| --- | --- | --- | --- | --- |
| J1 | No Agents window | Open from launcher twice | One window, focused | shell unit + Playwright (Web Desktop, Web Canvas) |
| J2 | Agent exists | Select, send, approve | Turn persisted in the agent's canonical chat; same history in Native Mobile | gateway integration + Playwright |
| J3 | No agents | New agent from template | Agent created and selected; conversation open | Playwright |
| J6 | Chat open, agent pending approval | Click Chat's Agents row | Agents window focused on that agent with the approval | Playwright |
| FR-011 | Chat restored on an agent-bound chat | Reload | Notice shown, no composer; Open goes to Agents | shell unit |
| FR-007 | Window open on agent A | Switch Desktop → Canvas → Desktop | Same agent and view | shell unit + Playwright |
| Authority | Agents open | Switch computer mid-request | No action lands on the new computer | shared unit (existing fences) |
| Electron P1 | Work tab open | Open Agents tab, select agent | Same conversation as Web | desktop renderer tests + built app |

Each slice records red/green proof per `docs/dev/testing-effectiveness.md`.
Live evidence follows the Live visual evidence gate for every surface touched.

## Surface Matrix (target)

| Surface | UI | Behavior | State/recovery | Automated tests | Real evidence |
| --- | --- | --- | --- | --- | --- |
| Web Canvas | pass | pass | pass | pass | pass |
| Web Desktop | pass | pass | pass | pass | pass |
| Electron Desktop | pass (P1 tab) | pass | pass | pass | pass |
| Web Mobile | pass (D4) | pass | pass | pass | pass |
| Native Mobile | copy only | N/A: already standalone | N/A: unchanged | pass (copy) | pass |

## Risks

- **ChatApp extraction is the big cost.** Bot state is woven through
  `ChatApp.tsx`. Slice 1 must land without behavior change, and it is the
  riskiest PR. Mitigation: extraction only, existing tests as the guard.
- **Two live chats in one shell.** Chat and Agents each hold a controller.
  Events already carry `chatId`, but run state, queued turns and approvals must
  be per controller, not global. Slice 1 adds a test with two controllers on one
  socket.
- **Stack spec and design drift.** `specs/540-slack-company-brain/spec.md` (in
  #3866) and its Figma place setup at "Agents → Details → Apps" and a
  "full-page setup Chat". Slice 2 updates spec 540's UI references and asks
  design for the window frame; the setup flow itself is unchanged.
- **Stack churn.** Yuhan's stack is still open and touches the same files.
  Per D6 the team takes it over and lands it first, so this stack is not
  rebased over moving layers.
- **Discoverability.** Users who know Agents inside Chat lose it there. The Chat
  link row and deep-link routing cover this.

## Owner Decisions (2026-12-04, Hamed)

- **D1 Window layout**: approved. Rail = agent list with "New agent",
  "Schedules" and "Manage" entries; right pane = the selected agent's
  conversation.
- **D2 Agent chats in Chat**: approved. Chat never renders an agent-bound
  conversation; it shows the FR-011 notice and sends the user to Agents.
- **D3 Electron Desktop**: approved. Phase 1 is an Agents tab in the main
  window. Phase 2 (separate window) comes later, after a security review and a
  spec amendment.
- **D4 Web Mobile**: approved. Included, mirroring Native Mobile (FR-015).
- **D5 Naming**: approved as in the Naming table: "Agent" for the window,
  "Coding agents" in Terminal, no "bot" in user copy, Settings title unchanged.
- **D6 Order with Yuhan's stack**: the team takes over stack #3615 and ships
  it, then this spec's stack. Delivery Slices still apply; they start from
  wherever the taken-over stack lands.
- **D7 Setup Chats**: approved. Hidden from Chat's list and resumed from the
  Agents window (FR-016).

## Not In Scope

- Changes to agent data, schedules, Slack delivery or routing (Yuhan's stack).
- Renaming code identifiers (`bots/`, `ChatAgent`, `routine`).
- Multi-computer agents or agents on "This Computer" in Electron.
- Group conversations with several agents.
- Settings > Agents & providers changes beyond a subtitle and link.

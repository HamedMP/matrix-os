# 2770: Studio view and Desktop UI polish

- Ticket: [ENG-732](https://linear.app/matrix-os/issue/ENG-732/bring-electron-desktop-uiux-up-to-the-t3code-and-orca-bar)
- Follow-on journey: [ENG-733](https://linear.app/matrix-os/issue/ENG-733/desktop-first-run-without-an-account-bring-your-own-server-or-get-one) (account-free first run, separate spec)
- Status: draft, 2026-12-07
- References: t3code (`pingdotgg/t3code`) and Orca (`stablyai/orca`), cloned next to this repo for study only. Study their patterns; copy no code, names, or assets.

## Why

Engineers compare Matrix Desktop with t3code and Orca. Both feel fast, dense, and calm. Matrix Desktop feels like a desktop inside a window: wallpaper, large icons, floating windows with their own traffic lights, and low-density lists. That is the right shape for general users, but it slows engineers down and looks less polished.

The goal is a Matrix that engineers prefer to t3code and Orca, without losing what only Matrix has: an always-on cloud computer, apps, Chat, and many machines.

## Goals

1. Fix the visible polish gaps in every OS view first (Phase 0).
2. Add **Studio**, a third OS view next to Desktop and Canvas, built for engineering work (Phase 1).
3. Make Studio the natural home for the account-free first run in ENG-733 (Phase 2, separate spec).

## Non-goals

- Replacing or removing Desktop or Canvas. Desktop stays the default for existing users.
- Redesigning Chat screens (ENG-572) or the Files app (ENG-573). Studio hosts those surfaces as they are.
- New agent features. Studio presents existing projects, terminals, chats and agent status.
- Account-free connection and SSH install (ENG-733).

## Anti-goals (failure even if it works)

- A second app or session model. Studio must show the same projects, chats, and terminal tabs as Desktop and Canvas, and switching views must lose nothing (spec 119, decisions 3 to 5).
- An Electron-only feature. Web Canvas, Web Desktop, and Electron Desktop all get Studio from shared components.
- Slower than today. No new loading spinners on the main path; no layout shift.
- A copy of t3code or Orca. Same quality bar, Matrix's own look.

## Constraints

- OS view contract: `packages/contracts/src/os-view.ts` (`OS_VIEW_MODES`), `/api/os-view-state`, and helpers that assume two modes.
- Surface parity rules in AGENTS.md (UX Guide, OS View Gotchas). Electron Desktop is the visual reference.
- Tokens come from `@matrix-os/brand`. `desktop/src/renderer/src/design/tokens.css` is hand-maintained today; new tokens go to brand first.
- Use shared `packages/ui` and shadcn controls; no parallel custom controls.
- TDD, files under 500 lines, PR size limits (≤50 files, ≤3000 additions), native GitHub stack.

## Approaches considered

1. **Third OS view (chosen).** Add `studio` to the OS view contract. A new Studio layout mounts the existing surface panes (Electron `TabContent`, Web built-in surfaces). The Terminal window's sidebar and tab bar move into `packages/ui` and are shared. Costs a contract change and both renderers, but follows the parity rules and keeps one app model.
2. **Upgrade Desktop's tabs mode.** Desktop already has `workspaceView: "tabs"` and `maximizeToTab`. Cheapest, but it stays a sub-mode of Desktop with Desktop chrome, and per-view memory gets muddy.
3. **Grow the standalone Terminal window.** Fastest Orca-like result and it already works signed out, but it is Electron-only and creates a second app shell.

Hamed chose approach 1 on 2026-12-07, reusing approach 3's components.

## Phase 0: polish in all views

Found in the 2026-12-07 audit (captures in the PR, not in the repo):

| # | Gap | Fix |
| - | --- | --- |
| P1 | Command palette mixes heading styles (`ACTIONS` vs `Recent projects`) and indents. | One section-header style and one indent. |
| P2 | Palette search field draws a focus ring inside its own border. | Field without inner ring inside the palette; focus shown by the caret. |
| P3 | Settings buttons (`Usage history`, `Buy credit`, `+`, refresh) look disabled when enabled. | Use the shared button variants; disabled state only when disabled. |
| P4 | Mismatched icons (terminal icon for "Disconnect Claude"). | Icon per action kind from one map. |
| P5 | Chat sidebar rows ~30px at 15px; Terminal list rows ~58px with generated names and no status. | Density tokens: 28 to 32px rows, 13px UI text, status lane on terminal rows. |
| P6 | A window can end up under the top bar or off-screen. | Clamp window bounds to the visible work area on open, restore, and display change. |
| P7 | Update dialog and "Pick up where we left off" both interrupt at launch. | One launch notice at a time through the shared notification host. |
| P8 | Surfaces separated by grey fills and heavy borders. | Hairline borders (7 to 8% foreground) and one elevation scale from brand tokens. |

Each fix ships in all affected views. The dev loop on the Mac (Electron against the real account) is used to review each one live before commit.

## Phase 1: Studio

### Layout

```
┌──┬──────────────┬──────────────────────────────────────┐
│▣ │ Search    ⌘K │ [chat] [term: fix-ci] [files] [+]    │
│◎ │ matrix-os    │                                      │
│☰ │  ● fix-ci    │        active tab content            │
│⚙ │  ◐ ux-pass   │   (Chat, Terminal, Files, Browser,   │
│  │ kiki         │    Settings, apps)                   │
│  │  ○ main      │                                      │
├──┴──────────────┴──────────────────────────────────────┤
│ Main computer ● · 3 agents working · ports 2 · ⌘J      │
└────────────────────────────────────────────────────────┘
```

- **Window chrome:** one native window. Traffic lights sit in the sidebar header row. No inner traffic lights, no wallpaper, no desktop icons, no dock.
- **Rail (≈40px):** Studio, Agents, Apps launcher, Settings, view switcher. Agents opens the Agents window from spec 2733 as a tab; until that stack lands, the item is hidden.
- **Sidebar (default 260px, 220 to 480, collapsible):** search, then projects. Under each project: its terminal tabs and chats, one row each, with a status lane (working, waiting for you, failed, idle). Terminal rows get status from the Herdr status events; chat rows from the existing chat stream state (streaming, waiting for approval), or no status. Chats without a project go in a "Chats" group at the end.
- **Machines: all at once (Hamed, 2026-12-07, Herdr model).** There is no global "switch computer" mode.
  - The sidebar lists every computer the user has, live at the same time, with projects, terminals and agents under each. Tabs from different computers coexist, each with a computer chip.
  - Launching a terminal, agent or chat picks a target computer, defaulting to the last-used computer or the project's computer.
  - A computer, space or project can open in its own scoped tab or window.
  - The status bar shows health across computers and opens Manage computers.
  - Phase 1 covers Matrix computers. This Mac and SSH machines join in Phase 2 (ENG-733).
  - Architecture: the renderer holds one API and event connection per computer (`ApiClient.forRuntime`) instead of one active runtime. Per-computer stores are keyed by runtime slot and capped. Errors from one computer never block the others.
- **Tabs:** pill tabs. Any surface can open as a tab; tabs can split side by side. Opening a row in the sidebar focuses its tab if it is open.
- **Status bar (24px):** active computer and connection state, agents working, ports, update notice, palette hint.

### Behavior

- Switching between Desktop, Canvas, and Studio keeps every open chat, terminal, and app (spec 119).
- Mapping: one Studio tab is one surface instance. Non-terminal surfaces map one Desktop window ↔ one Studio tab. A terminal Studio tab is one terminal tab (`TerminalRef { workspaceId, tabId }`); on Desktop and Canvas, the terminal tabs of one project workspace appear together in that project's Terminal window. Studio splits become separate windows on Desktop; minimized Desktop windows become background tabs.
- Studio remembers its own sidebar width, collapsed state, and tab order, locally per renderer (Electron local store, Web localStorage), like the view mode itself.
- New accounts open in Desktop during Phase 1. Studio becomes the first screen with the Phase 2 journey.
- Keyboard: ⌘K palette, ⌘1..9 tabs, ⌘W close tab, ⌘B sidebar, ⌘T new terminal, ⌘N new chat. Uses the existing customizable shortcuts (ENG-533).
- Empty state: one line and two buttons (New chat, New terminal), plus Add project.

### Visual rules

- Monochrome surfaces; color only for state and the primary action.
- 13px UI text, 12px secondary, 11px captions; mono for paths and terminal names.
- Rows 28 to 32px; one control radius; hairline borders; one shadow for floating layers.
- Panels open instantly (no slide animation); dialogs fade in 150ms; respect reduced motion.

### Integration

- Contract: the server-side `/api/os-view-state` schema and `OS_VIEW_MODES` stay unchanged in Phase 1, so no gateway release and no version skew. A client-side view list (`["desktop","canvas","studio"]`) drives the local mode stores and the view switcher; binary helpers (`otherOsViewMode`) are replaced with explicit choices where the switcher uses them. Unknown stored values still normalize to desktop.
- Studio keeps no server geometry in Phase 1. Shared state that must survive a switch (open chats, terminal refs, app paths) already lives in existing stores and endpoints.
- Electron: `native-desktop-mode` store and `NativeDesktopShell` branch on studio; tabs mount through `TabContent`.
- Web: `desktop-mode` store and `Desktop.tsx` branch on studio; built-in paths (`__terminal__`, `__file-browser__`, `__chat__`, `__preview-window__`) render inside Studio tabs, never through `AppViewer`.
- Shared: sidebar, tab strip, status bar, and row components in `packages/ui`, extracted from the Terminal window (`TerminalStatusSidebar`, `TerminalTabBar`).
- The standalone Electron Terminal window retires into Studio once Studio shows this Mac and SSH machines (Phase 2). Until then it keeps working; the extraction does not need to keep its pane trees or sidebar preferences beyond that point.

### Security, failure and resources

- No new or changed endpoint. Local Studio preferences are validated with a bounded Zod schema on load (sidebar width range, at most 50 tab entries, ids validated) and reset to defaults when invalid.
- Status events reuse the existing `/ws/terminal/events` subscription; Studio adds no second socket.
- If the gateway is unreachable, Studio shows the last known sidebar marked stale and a reconnect control in the status bar; it does not clear tabs.
- Tab list and recent rows are capped; closed-tab history keeps at most 20 entries.

## Design decisions (Hamed, 2026-12-07)

Designs: Figma "Desktop app" file, page "🧪 Studio · Orca core". The style rule is Orca for the core layout, t3code for Chat and Herdr for terminals, with Matrix branding throughout.

- **Agents and Bots** become one "Agents" rail item and page, with tabs Running · Bots · Activity.
- **Full pages** (Settings, Schedules and automations, Activity, Agents) take the full width and replace the sidebar and tabs, with "Back to app", as in Orca.
- **The signed-out first-run sidebar is grouped by computer:** This Mac, then SSH servers, then Matrix computers, each with its projects underneath.
- **Terminals follow the app theme:** light in light mode, dark in dark mode. The user can pin a terminal theme in Settings → Appearance.
- **Dark mode** uses the light version of the Matrix mark.
- **Desktop and Canvas** are redesigned with the same foundations and components as Studio, so all three views read as one product.
- **Material:** the Rex-style material (vibrancy sidebar, inset workspace card, faint glow) applies only on macOS Electron. Every other platform uses flat Orca styling.
- **Usage limit hit:** switch automatically to the next account with the same model, and notify the user. Ask only when no account is left.
- **Teleport** opens observe-only. "Take control" pauses the agent until the user hands control back.
- **Team** has its own rail item: people and AI employees, with tickets from Linear, GitHub, GitLab and Jira.
- **Master chats** (global, per computer, per project) are pinned at the top of the sidebar.
- **Warm/cold tab state** is internal and not shown to users.
- **One Browser app, routed per computer (Hamed, 2026-12-07).**
  - Each tab picks the computer it browses from. The page renders locally as real HTML, and its network traffic goes through that computer, so the site sees that computer's IP. The tab can reach the computer's localhost and private network, and a file view opens the computer's files.
  - Each computer has its own browser profile.
  - Agents open and drive tabs as their computer, and the user can watch live.
  - A streamed (VNC/WebRTC) browser running on the computer is the fallback when the browser must keep running there.
  - Precedent: t3code's loopback tunnel through `/api/preview/tunnel`.
  - Security: the tunnel is owner-only, authenticated by a short-lived ticket, never offered to collaborators, and never falls back silently to the local network when a route fails.

## Phase 2 (separate spec, ENG-733)

Studio is the first screen after install. Before any sign-in it shows this Mac and SSH machines (the Terminal window already works signed out). Signing in adds Matrix computers, Matrix AI, and mobile.

## Acceptance checks

- Phase 0: each P-row fixed in Web Canvas, Web Desktop, and Electron Desktop, with before/after captures.
- Studio opens from the view switcher and the launcher in Web and Electron, and is remembered per renderer.
- Switching Desktop → Studio → Canvas → Studio keeps the same open chats, terminals, and apps.
- A terminal agent that starts working shows the working status in the Studio sidebar within 2 seconds.
- Keyboard-only: open palette, new terminal, switch tabs, close tab, toggle sidebar.
- No layout shift when status updates; sidebar list stays smooth with 200 rows.

## Left to the builder

- Exact component split between `packages/ui` and each renderer.
- Stack layering (suggested: contract and state, shared components, Electron Studio, Web Studio, Phase 0 fixes in parallel).
- Icon choices within the existing icon set.

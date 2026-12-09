# 2781: Studio shell, all computers at once, `packages/ui` design system, account-free first run

- Ticket: [ENG-759](https://linear.app/matrix-os/issue/ENG-759) (parent ENG-756). Folds in ENG-732 (spec 2770), ENG-733, ENG-736.
- Status: draft, 2026-12-07. Builds on approved spec [2770](../2770-desktop-studio/spec.md); program [2780](../2780-studio-v2-program/spec.md); bar [quality-bar.md](../2780-studio-v2-program/quality-bar.md).
- Flags: `studio_v2` (program) AND `studio_v2_shell` (this workstream). `studio_v2_first_run` additionally gates the signed-out boot path because it changes the Electron sign-in gate; it is the first-run kill switch.
- Design: Figma `USFVlYYFZ3WKJBAzFZSceC`, page "Studio · Orca core" (`3026:2`): sections 02 Foundations `3027:3`, 03 Components `3027:4` (library frame `3030:3`), J1 `3102:57120`, J2 `3102:57160`, J4 `3102:57261`, J9 `3102:57404`, J· Matrix agent `3102:57438`, 50 `3102:57457`, 53 `3102:57488`, 54 `3102:57603`, 55 `3102:57634`, 77 `3177:121479`. Studio variable collection (73 variables, Light/Dark). Frame list re-read with `get_metadata` on 2026-12-07.

## 1. Goal and users

Studio is the third OS view (Desktop, Canvas, Studio). It shows every computer the user has, live at the same time: This Mac, SSH servers and Matrix computers, each with its projects, terminals and chats. A new Electron user reaches a working terminal on This Mac or their own SSH server with no account.

Users: individual developers running agents across several machines, and signed-in users who want a dense, keyboard-first view. Every other workstream builds on the tokens, primitives and registries shipped here.

Out of scope: chat surfaces (WS-5), terminal engine and pane internals (WS-1), Agents/Team/Rabbits/Brain/Store page content (WS-4, 11, 6, 7, 8), Files and Browser content (WS-9), Settings host and sign-up pages (WS-15), the Matrix agent overlay itself (WS-14), mobile (WS-17).

## 2. Scope by Figma frame

Every frame below maps to a requirement. Frames marked "consumed" are owned elsewhere; this workstream provides only the slot named.

| Frame (id) | Requirement |
|---|---|
| 02 Foundations `3055:16774`: Color Light `3055:16777`, Color Dark `3055:17015`, Type `3055:17253`, Spacing `3055:17331`, Radii `3055:17416`, Elevation `3055:17440`, Motion `3055:17456`, Iconography `3055:17479`, Layout `3055:17502` | R1, R2, R3 |
| 03 primitives: Icons `3030:6`, Status `3030:9`, Pill `3030:34`, Kbd `3030:59`, Button `3030:65`, Icon button `3030:129`, Input `3030:163`, Sidebar search `3030:179`, Switch `3030:199`, Select `3030:209`, Page tab `3030:217`, Agent mark `3030:227`, Menu item `3032:237`, Menu `3032:269`, Toast `3032:319`, Dialog `3032:415`, Empty state `3032:443`, Palette row `3032:473` | R4 |
| 03 shell: Rail button `3031:26`, Rail `3059:17188`, Agents glyph `3179:177808`, Titlebar `3031:69`, Titlebar signed out `3107:57202`, Section header `3031:101`, Project row `3031:122`, Session row `3031:150`, Sidebar item `3179:121530`, Tab `3031:481`, Tab bar `3097:51103` (component `3097:51101`), Status bar item `3031:635` (component `3031:671`), Machine chip `3031:674` (component `3031:700`), Right panel `3097:51487` (host only) | R5, R7–R13, R41 |
| 03 Status bar `3088:39507` (component set `3097:50947`): healthy `3088:39504`, reconnecting `3097:50804`, offline `3097:50849`, signed out `3097:50900` | R11 |
| 03 Sidebar board `3088:39763` (component set `3097:50985`), 12 variants: all computers `3088:39760`, signed out `3097:50984`, apps `3145:90339`, rabbits `3154:115364`, brain `3166:122880`, team `3189:150918`, computer · Main `3194:178074`, computer · build-server `3194:178395`, computer · kiki-staging (offline) `3194:178719`, one computer `3194:179087`, many computers `3194:179399`, no computers `3194:179800` | R8, R9 (apps/rabbits/brain/team: pane slot only, R12) |
| 3b.1 Studio home `3035:1000`; 4.1 Dark `3064:22782` | R7–R11, R2 |
| 3b.13 Nothing open `3038:3943`; 3a.9 Setup checklist `3096:51410` | R27, R38 |
| 3b.16 Choose a computer `3090:46021` | R20 |
| 3b.17 Computer in its own tab `3090:46188` | R21 |
| 3f.1 Computers popover `3046:8521`; 3f.3 Reconnecting `3046:9545`; 3f.4 Computer offline `3046:9966` | R18, R19, R11 |
| 3f.2 Computers `3046:9018`; 3g.8 Settings · Computers `3049:12637`; 17.10 Add computer `3086:35717`; L10.4 Right-click a computer `3186:143863` | R22, R23 |
| 3b.9/3b.10/3b.11 Palette `3037:3696`, `3038:3303`, `3038:3492`; 4.7 Dark palette `3064:24619`; 3b.12 Shortcuts `3038:3642` | R28, R29 |
| 3b.8 Apps `3037:3129`; 9.1 `3075:25419`; 9.2 `3075:25981`; 9.3 `3075:26497` | R25 |
| 8.4 View switcher `3064:19635`; 8.7 Switch keeps state `3064:27136`; 6.1 Third OS view `3068:22006` | R14, R26 |
| 6.4 Direct link vs relay `3069:22906`; 6.8 Owned machines `3071:23985` | R17 (route chip; route data from WS-1) |
| 6.11 Material `3073:24697` | R3 |
| 18.7 Top bar rabbit states `3084:32753` | R30 (button; overlay is WS-14) |
| L10.6 Right-click a sidebar item `3186:145240` | R12 |
| 3a.1 Welcome `3040:5965`; 4.6 Dark welcome `3064:24559`; 6.6 No account `3070:23514` | R31, R32 |
| 3a.2–3a.5 SSH add, checks, errors `3040:6070`, `3040:6171`, `3040:6276`, `3040:6361` | R33, R34 |
| 3a.6 First terminal signed out `3041:6024`; L3.1 First agent `3183:122875` | R32, R35 |
| 3a.7 Sign in later `3041:6490`; 3a.8 Waiting for browser `3062:17936`; L2.5 CLI device approval `3182:121248` | R36 |
| L2.1–L2.4 Sign up, verify, sign in, reset `3182:120976`, `3182:121037`, `3182:121111`, `3182:121179` | consumed (WS-15); R36 entry and return only |
| 30.1/30.2 Connect your machines `3135:79191`, `3135:79721` | R37 (consumes spec 2707 enrollment) |
| 5.1 Master chats `3060:17209`; 17.3 Ports `3084:33702`; 11.2 Usage popover `3077:27160`; 18.8 Usage segment `3086:37078` | consumed; R8 pinned slot, R11 status segments (data: WS-5, WS-1, WS-15) |
| L10.3 Right-click a project `3186:143195` | R12 (project row menu; 2783 assigns L10.3/L10.4/L10.6 here) |
| L7.1 New… menu `3184:125248` | R39 (2787 assigns L7.1 here; L7.2/L7.3 are WS-9) |
| L5.1–L5.4 New project: repo, template/scratch, clone progress, first session and board `3184:122504`, `3184:123223`, `3184:123857`, `3184:124525` | R40 (2792 assigns L5.x here; the L5.4 first-task suggestion and board are consumed from WS-4) |
| 14.1 Project tab · Overview `3080:29128`; 14.2 Project tab · Board `3080:29843` | R21 (project tab host and Overview; Board content is the existing project-tasks board, spec 2699; 2782 lists 14.x as not WS-4's) |
| 3b.6 Files · right panel `3037:2100`; 3b.14 Right panel · Search `3062:16715`; 3b.15 Right panel · Browser preview `3062:17329` | R41 (host, ⌘J, width; Files/Search/Browser tab content consumed from WS-9, Q9) |
| 17.4 New workspace · worktree `3084:33877` | R8 (workspace rows under a project); the create dialog owner is Q10 (2782 maps it to "WS-1 / WS-3") |
| 3e.1–3e.5 Schedules `3045:7290`, `3045:7727`, `3045:8318`, `3045:8842`, `3045:9368`; 3g.9 Settings · Schedules `3049:13350` | R7 rail item and R13 full-page host only; page content owner is Q4 (2784 FR-39 proposes WS-6) |
| 3g.11 Settings · Shortcuts `3049:14827` | R29 (page content from the WS-3 shortcut registry, mounted through WS-15 `registerSettingsPage`) |
| 8.5 Launcher `3074:26423` (WS-9 D-16); L4.4 Computer ready `3183:123970` (WS-15 LC-8; its Studio door lands on 3b.13); 3b.2 Chat · new `3036:826` (WS-5); 18.4/18.5 Matrix agent `3081:32840`, `3084:32551` (WS-14) | consumed: R14 launcher entry, R27 landing, R20 New chat target, R30 titlebar slot |
| 6.10 Personal computers vs team worker pools `3072:24590` | R17 scope: the Studio computers list shows only the owner's personal computers; team worker pools render in WS-11's Team page, never in this sidebar |
| 00 Cover `3027:2`, 01 Journey board `3090:48087`, 7.1 Full app map `3074:25698` | reference only (rail and journey order for R7); no requirement |

Not in scope, owned elsewhere: Terminal card `3031:319` (WS-4); Settings nav/row/item `3097:52021`, `3032:521`, `3032:495` (WS-15); Template card `3032:562`, Rabbit avatar `3153:138049` (WS-6); Model trigger/menu, Composer, Messages, Tool call, Diff card, Approval, Error banner `3034:*` and provider logos `3074:25364` (WS-5); Terminal pane header `3034:803` (WS-1); App icons `3074:25306`, Store `3203:6881` (WS-8); Talk rabbit `3126:72399` (WS-14); Desktop folder `3180:146082` (WS-9); Discover `3203:6664` (WS-12). Dark frames 4.3 `3064:23613` (WS-4), 4.5 `3064:24150` (WS-15), 8.8 `3064:25104` and 8.9 `3064:25235` (WS-9) use R2 tokens but are not yet listed in those specs (flagged to the coordinator).

## 3. Requirements

Design system
- **R1** Studio tokens are generated from the Figma Studio collection into `packages/brand/src/studio/` (TS + CSS custom properties, Light and Dark). A test fails when the checked-in export and the generated files differ. No hex values appear in `packages/ui/src/studio/**`.
- **R2** Tokens apply only under `[data-studio-v2]` on the document root, set when both flags are on. Removing the attribute restores today's look (rollback = flag flip). Dark follows the system appearance from the first frame (4.6).
- **R3** Material: the vibrancy sidebar and inset glow apply only on macOS Electron (6.11); every other platform uses the flat tokens.
- **R4** Each 03 primitive exists once in `packages/ui/src/studio/` with every Figma variant as a prop value. Existing `Button.tsx`, `Input.tsx`, `Select.tsx`, `Dialog.tsx` and `Tooltip.tsx` gain Studio variants instead of parallel copies. Icons come from one action-kind map (fixes P4).
- **R5** Shell components are presentational (data by props) and shared verbatim by Web and Electron.

Shell layout
- **R6** Studio layout: titlebar 36, rail 40, sidebar 260 (220–480, collapsible, ⌘B), main card inset 6/radius 10 with tab strip, optional right panel 300 (R41), status bar 24.
- **R7** The default rail order is Studio, Agents, Team, Rabbits, Brain, Schedules, Apps, More, then Settings at the bottom. Items whose owning flag is off are hidden, never shown disabled. The Agents dot is shown only when the inbox count from WS-4 is > 0.
  - **Customize the rail (D66, Figma section 91 `3453:239309`).** More opens a 272 px picker with "Pinned" and "Not pinned" groups. Each row has a grip, the icon, the name and a switch. The footer says "Drag to reorder" and has Reset. Studio stays pinned first and Settings pinned last; both show a lock and cannot be hidden or moved.
  - The signed-in owner's order and hidden items are account state, shared by Web and Electron and kept across computer switches (section 5). Signed out, the rail uses the defaults.
  - A toggle or reorder applies at once. A failed write reverts it and says so. On a revision conflict the host rereads, reapplies the one change and retries once.
- **R8** The Studio sidebar is two panes. Top: "Computers N" with an "All computers" row then one row per computer (dot, name, meta: "7 running", "local", "ssh", "retry 3", "3d ago"). Bottom: the tree for the selection ("All computers · grouped by computer", or one computer): computer → project → workspace (a worktree, 17.4; omitted when a project has only its main checkout) → session rows with one status lane; then Chats. A pinned slot above Chats renders master chats supplied by WS-5. The divider between panes is draggable and remembered.
- **R9** Sidebar variants match Figma: one computer (no "All computers" row), many computers (top pane scrolls after 6 rows, drag to reorder), no computers (card: Connect a computer / Use This Mac), signed out (This Mac and SSH only, plus the "Add a Matrix computer" card).
- **R10** Tabs: 28 px pills; one tab per surface instance; each tab shows a machine chip; badges none/dirty/working/needs-you/done; ⌘1–9, ⌘W, ⌘⇧T reopen; split side by side. Opening a row focuses its existing tab.
- **R11** Status bar left: fleet health ("4 computers · 1 reconnecting", "Main computer offline", "2 computers · Not signed in"), branch. Right: segments registered by other workstreams (working, need you, ports, usage) and the ⌘K hint. The health segment opens the Computers popover.
- **R12** Registries with single-line additive mounts: rail items, sidebar panes (apps, rabbits, brain, team), tab surfaces, right-panel tabs, status segments, palette commands, sidebar row menus. Every sidebar row menu follows L10.6 order (open, place, share, edit, then destructive below a line) and opens on right-click, ⇧F10 and the hover ⋯. WS-3 owns the project menu (L10.3) and computer menu (L10.4): "Remove from Matrix" never deletes the folder on the computer and its confirm says so; Archive hides the project and stops its idle terminals, with 5 s Undo (archive/restore calls are the WS-5-listed `projects.listArchived|restore|deleteForever`, Q11).
- **R13** Full pages (Settings, Schedules, Agents, Activity) replace sidebar and tabs with "Back to app" and restore the previous tab on return.
- **R14** The view switcher lists Desktop, Canvas, Studio in all three views; ⌃⌘1–3 switch directly. Studio is reachable from the launcher in Web Canvas and Web Desktop.

Computers
- **R15** One computers store per renderer holds This Mac (Electron), SSH machines (Electron) and Matrix computers (signed in), keyed by `StudioComputerId` (`local`, `ssh:<name>`, `computer:<slot>`, the ids already used by `use-terminal-status.ts`).
- **R16** Each Matrix computer gets its own client from `@matrix-os/client` `client.computer(slot)` (spec 2773 S1). A slow or failing computer never delays rendering of others; its rows show the last known state marked stale with a timestamp.
- **R17** Each computer row and chip shows connection (connected, reconnecting, offline, signed-out), kind (local, ssh, matrix, owned) and, when WS-1 reports it, route (direct, tunnel, relay).
- **R18** Grace windows. Matrix computers take their state from WS-2's per-client `connection` signal (spec 2773 S4: `reconnecting` only after 800 ms without a heartbeat, `offline` at 5 s); WS-3 does not reimplement those timers. Today's events client pings only every 20 s and calls a socket stale after 50 s (`packages/ui/src/terminal-agents/events-client.ts:4-7`), so it cannot meet the budget and is not the source. This Mac and SSH machines map `LocalMachine.state` (`connecting`, `connected`, `needs_login`, `unreachable`) onto the same states with the same 800 ms / 5 s grace. In every case "offline" keeps retrying in the background ("retry 3 of 5", backoff 1, 2, 4, 8, 16 s). After 5 failed retries, retrying stops until the user presses Reconnect or the window regains focus. Any success returns the computer to "connected" with no toast.
- **R19** Offline is local to its computer: its rows dim and show "Offline", its panes keep last output under the offline card (Reconnect, Open on This Mac), other computers keep working (3f.4). Gateway unreachable shows one banner, keeps tabs, no overlay spinner (3f.3).
- **R20** ⌘T, New agent and New chat open the target picker: every computer with live state, default = project's computer, else last used; offline computers listed but disabled; ⌘1–5 pick.
- **R21** A computer, project or space opens as a scoped tab showing health, ports and what runs there, including workers dispatched from other computers (3b.17). A project tab (14.1) has sub-tabs Overview, Board, Chats, Terminals, Files: Overview shows running agents, open PRs, tasks and spend, recent activity, people and task sources, each card loaded independently with its own empty and "couldn't load · Retry" state; Board mounts the existing project-tasks board (14.2); Chats, Terminals and Files filter the WS-5, WS-1 and WS-9 surfaces to the project. Opening a scoped tab in its own window (3b.17 note) is not in v1 (Q12).
- **R22** The list refreshes on popover open, window focus, and every 30 s while visible (ENG-736). Refresh never flashes loading over shown data.
- **R23** Computers page (3f.2/3g.8) and the add-computer flow (17.10) list every kind with version and connection; Remove requires typing the name and says what keeps running there.
- **R24** Signing in or out changes only Matrix computers. Local and SSH tabs stay attached; today's global `resetAttachManager()` on session change is scoped per computer.

Tabs and state
- **R25** Apps open as tabs (3b.8, 9.1–9.3). Built-in paths (`__terminal__`, `__file-browser__`, `__chat__`, `__preview-window__`) render through the tab surface registry, never `AppViewer`.
- **R26** Switching Desktop ↔ Canvas ↔ Studio keeps every open chat, terminal and app. Studio tabs on the default computer map one-to-one onto that computer's `/api/os-view-state` `apps` (open ↔ tab, minimized ↔ background tab). Tabs on other computers persist locally only.
- **R27** Nothing open (3b.13): one line, New chat (primary), New terminal, Add project; never a spinner; the sidebar stays populated.
- **R28** One palette for navigation and actions with one section style and no inner focus ring; rows show project and computer context; no-results state offers "Search all terminal output" (3b.11).
- **R29** `?` outside inputs opens the grouped, searchable shortcut sheet linked to Shortcuts settings (ENG-533). The Shortcuts settings page (3g.11) is generated from the same command registry (one source for palette, sheet and settings) and registered with WS-15 `registerSettingsPage({ id: "shortcuts", … })`; a test fails when a registered command with a shortcut is missing from either view.
- **R30** The titlebar hosts the Matrix rabbit button with idle, working and needs-you states (Forest on light, Sentinel on dark). Click calls WS-14 `openMatrixAgent({ context })`; until WS-14 lands the button is hidden.

Account-free first run (Electron)
- **R31** With `studio_v2_first_run` on and no session, Electron boots to Welcome (3a.1): Use this Mac (Fastest), Add an SSH server, Get a Matrix computer. Only the third asks for an account.
- **R32** Use this Mac lands in signed-out Studio (3a.6) with This Mac grouped first, a quiet sign-in card, and "Not signed in" in the status bar (6.6 says "no account" rather than hiding it). On Windows and Linux the local computer is labelled "This Computer" (existing `localMachine()`, `use-terminal-status.ts:24-26`).
- **R33** SSH add (3a.2) pre-fills from `~/.ssh/config` host aliases, uses ssh-agent, and offers Tailscale peers (existing `AddMachineDialog`, `desktop/src/main/local-terminals/tailscale.ts`). Checks (3a.3) each say what they proved: reachable, authenticated, host key, core installed in user space, service up. Host keys stay with OpenSSH `known_hosts` (no `StrictHostKeyChecking=no` anywhere, as today in `hc-machines.ts`): the first-use fingerprint is fetched with `ssh-keyscan` (5 s timeout), shown as SHA256, and written only after the user confirms; a changed key is a hard stop with "This server's identity changed", never auto-accepted.
- **R34** SSH errors (3a.4, 3a.5) keep what worked, name what failed in plain words, offer fixes in place, and copy redacted diagnostics. "Save and finish later" adds the server as offline.
- **R35** The first terminal offers the agents it finds; installing one runs in a visible tab; Dismiss keeps a plain shell (L3.1).
- **R36** Sign in later (3a.7/3a.8) uses the existing device flow (`auth:start-device-flow`, `auth:poll`, `ipc-contract.ts:186-196`) with the code shown; Cancel returns to signed-out Studio with nothing lost. The wait has an owner and a deadline: when the device code expires the screen shows "Code expired · Try again", never an endless spinner. Sign-up screens (L2.1–L2.4) are WS-15's; this workstream only opens them through `openSignUp({ returnTo })` (a same-origin path from WS-15's allowlist, never a full URL) and handles the return.
- **R37** "Connect your machines" (30.1/30.2) shows the `matrix join` command and the joined machine as an owned computer from spec 2707; no cloud computer required.
- **R38** The setup checklist (3a.9) lives on the empty Studio until done; each item is ticked only by an observed fact (a computer connected, a project opened), never by a click on the item.

Create
- **R39** One New… menu (L7.1) opens from the sidebar + and ⌘K "New". It lists every creation flow from the command registry and only opens the owning flow: chat 3b.2 (WS-5), terminal 3b.16 (R20), agent session 5.3 (WS-4), project L5.1 (R40), rabbit R.3 (WS-6), app L7.2 and folder L7.3 (WS-9), doc H.1 and sheet H.2 (WS-10), schedule 3e.3 (Q4). An item whose owner flag is off is hidden.
- **R40** New project (L5.1–L5.3) asks for a source (GitHub repo, template, or empty folder), a name and a computer (the `ComputerPicker`, defaulting to the computer with a GitHub login). It calls the existing `POST /api/projects` / `POST /api/projects/clone` on that computer (`packages/gateway/src/workspace-routes.ts:421,448`), which already apply `bodyLimit`, owner scope and idempotency by `clientRequestId`. The project tab opens at once and shows clone progress and the raw log (L5.3); closing Matrix does not stop the clone; failure keeps the log and offers Retry or "Pick another computer". Repository URLs stay GitHub-only (`CloneProjectSchema`, `workspace-routes.ts:96-99`) although the L5.1 note says "any git URL" (Q13). Templates other than Empty are Q13. The first-task suggestion and board on L5.4 are WS-4's; R40 only lands on the project tab.

Right panel
- **R41** The right panel is a sibling of the tabs, not a window (3b.6). Its tabs are registered (`registerRightPanelTab`): Files, Changes, Search, Browser preview. ⌘J toggles it; its width (240–560) and last tab are remembered per renderer. Opening or closing it never shifts the tab content's layout (overlay until the resize settles). Tab content comes from its owner (WS-9 Files, Search and Browser preview; Changes per Q9); a throwing tab is caught by its own error boundary.

## 4. Quality-bar rules applied

- **Perceived latency:** row click, tab and view switch paint from memory within one frame; refresh follows paint. Skeletons only after 150 ms and never over data already shown. A 120 ms hover on a session row (the WS-1 P1 threshold, spec 2772) prefetches its tab and asks WS-1's warm-attach manager for one more attachment (WS-1 caps 4 per client); hover or keyboard focus on a computer row prefetches its summary.
- **Optimistic UI:** reorder computers, rename, pin and close tab apply instantly; a rejected local write keeps the visible state and logs. No silent revert. Server-backed actions (project archive, remove computer, os-view-state tab sync) show the new state at once, reconcile with the server's revision, and clear local state only after the server confirms; on failure the row returns with a fixed-copy toast and Retry, the user's other edits untouched.
- **Coyote time:** 800 ms / 5 s connection grace (R18); 5 s undo on tab close, project archive and computer remove; 300 ms menu overshoot; tab drops accepted 8 px outside the edge.
- **Hitstop:** none on routine shell actions (tab, view, computer switch, menus). One impact moment: the first working terminal of first run (L3.1) gets a 70 ms settle then one accent pulse on that tab; skipped under reduced motion and never delays input.
- **Graceful degradation:** offline computer = dimmed rows + Reconnect; no session = signed-out Studio; a failed summary keeps rows with "couldn't refresh · 14:02"; a throwing sidebar pane is caught by its own error boundary.
- **Progressive disclosure:** a computer row shows name, dot, one meta word; version, route and region live in the popover and Computers page.
- **Information scent:** running counts on every computer row, a computer chip on every tab, project and computer in palette rows; nothing running reads "idle", never a bare name.
- **Liveness:** every dot carries `observedAt`; older than 60 s renders stale (hollow dot, "last seen 14:02"). Every reconnect attempt has a 5 s timeout and one owner, the computers store. Every other wait has a deadline and an owner: SSH checks 10 s each and 60 s overall (first-run store), device-flow wait until the code's expiry (R36), project clone 30 min (clone job, R40), flag resolution 4 s (`FEATURE_FLAG_TIMEOUT_MS`, `packages/ui/src/feature-flags.ts:4`).
- **Linearizability:** sidebar, tabs, status bar and popover read one store per computer fed by one ordered stream; a summary with an older `revision` never overwrites a newer one.
- **Deadlock freedom:** the shell holds no locks; per-computer loaders are independent; no network call inside a main-process write.
- **Vacuously true:** no "All computers healthy" with zero computers (show the no-computers state); no "All set" checklist with zero observed facts; perf tests fail when they measured zero samples.

## 5. Data model and contracts

**Server tables: one, for the rail (D66).** Studio stores no server geometry (2770 decision). Layout, tab, computer and first-run preferences stay per renderer. Rail order and visibility are the one account-scoped exception:
- **`studio_rail_preferences`** in platform Postgres (Kysely migration): one row per owner, keyed by the Clerk user the platform resolves from the authenticated request, never by a renderer-supplied owner or selected runtime. Columns: `owner_id` (primary key), `version` (1), `order` and `hidden` (text arrays, ≤ 32 ids each, id pattern `^[a-z0-9][a-z0-9._-]{0,63}$`), `revision` (int ≥ 0), `updated_at`. The row is part of account export and deletion.
- **Contract** `StudioRailPrefsV1Schema` in `packages/contracts/src/studio/`: `{ version: 1, order, hidden, revision }`. Unknown ids are ignored on read. Studio and Settings are dropped from `hidden` and from `order` on read and write, because the hosts place them first and last.
- **Operations** (root SDK, platform routing by WS-2): `client.studio.rail.get()` → `POST /api/v1/studio.rail.get` returns the preferences; a missing row returns the defaults at revision 0. `client.studio.rail.set({ order, hidden, baseRevision })` → `POST /api/v1/studio.rail.set` returns the committed preferences or `conflict`. The writer enforces the revision in the statement: `INSERT … ON CONFLICT DO NOTHING` when `baseRevision` is 0, otherwise `UPDATE … WHERE revision = :baseRevision`. Two first writes yield one success and one conflict. Both routes take `bodyLimit` and a Zod body, and return generic errors only.
- **Event** `client.subscribe("studio.rail.events", options)` → `GET /api/v1/stream/studio.rail.events`: after commit, an owner-scoped invalidation carrying the new revision, delivered across platform instances through A4/S5 with bounded replay and resync. The stream cursor is separate from the preference revision.
- **Host lifecycle:** read when the stream goes live, then refetch on invalidation or resync. A computer switch keeps the account's preferences and cursor. An account switch closes the old stream and discards its cache and in-flight results. A per-device copy is used only for first paint.
- **Derivation:** one shared `railLayout(registry, prefs, isFlagOn)` in `packages/ui/src/studio/`: registry default order, then the owner's order, hidden removed, Studio and Settings forced first and last, flag-off items excluded.
- **Ownership:** WS-3 owns the schema, migration, single writer, post-commit event, derivation, picker and both hosts. WS-2 owns platform call and stream dispatch, root SDK routing, authenticated transports, the domain index and generated OpenAPI.

**Contracts** (new subpath `@matrix-os/contracts/studio`, files in `packages/contracts/src/studio/`):
- `StudioComputerIdSchema`: `"local"`, `"ssh:" + LOCAL_MACHINE_NAME_PATTERN` (`/^[a-z0-9][a-z0-9._-]{0,31}$/`), or `"computer:" + MatrixComputerRuntimeSlotSchema` (`packages/contracts/src/primitives.ts:11`, ≤32 chars).
- `StudioComputerSchema`: `{ id, kind: "local"|"ssh"|"matrix", matrixKind?: MatrixComputerKind, label (≤64), connection: "connected"|"reconnecting"|"offline"|"signed-out"|"unavailable", retry?: {attempt 1–5}, route?: "direct"|"tunnel"|"relay"|"gateway", observedAt, lastSeenAt? }`.
- `StudioComputerSummarySchema`: `{ revision: int, generatedAt, terminals: {total, working, needsYou, failed} (each 0–10000), chats: {working, needsYou}, ports: 0–256, version: MatrixComputerVersionLabel }`.
- `StudioTabRefSchema`: discriminated union by `kind` (`terminal` with `TerminalRef`, `chat` with chat id, `app` with path, `computer` with id, `project`, `builtin` with one of the four built-in paths) plus `computerId`.
- Local preference schemas: `StudioLayoutPrefsV1` (sidebar width 220–480, collapsed, pane split 0.2–0.8, right panel), `StudioTabsPrefsV1` (≤50 tabs, ≤20 closed), `StudioComputersPrefsV1` (order ≤85 ids, lastUsed, hidden), `FirstRunStateV1` (`completed`, `choice`, checklist facts).
- `CLIENT_VIEW_MODES = ["desktop","canvas","studio"]`, `normalizeClientViewMode`. The server `OS_VIEW_MODES` stays unchanged until WS-2's view registry (spec 2773 string ids) replaces both.

**Gateway operation** (owned here): `studio.computerSummary`, one additive entry in the App OS registry (`APP_OS_OPERATIONS` in `packages/contracts/src/app-os/operations.ts`; not on `main` yet, it arrives with the open ENG-635 stack #3948, which WS-2 lands in wave 0) plus its `PUBLIC_API_BINDINGS` line (`grantableTo: ["token"]`, scope `computers.read`), served by WS-2's generic adapter at `POST /api/v1/studio.computerSummary`. The handler lives in `packages/gateway/src/studio/` and derives counts from existing terminal workspace state and the terminal events registry; no new table and no in-memory cache. It is constructed once in `server.ts` as `createStudioSummaryHandler({ terminalWorkspaces, terminalEvents })` and registered in the App OS dispatcher's handler table (one line each).

**Gateway project clone job** (owned here, R40 L5.3): today `POST /api/projects/clone` awaits the whole clone and reports no progress. New operations `studio.projectClone.start` (input: the existing `CloneProjectSchema` fields; idempotent by `clientRequestId`; returns `{ jobId }`), `studio.projectClone.get` (`{ state: queued|running|succeeded|failed|interrupted, percent 0–100, step, logTail ≤ 16 KiB, project? }`) and the subscribe stream `studio.projectClone.events` (cursor-resumed over WS-2's `/ws/app-os`). Owner session only: the binding has `grantableTo: []`, so apps, views and API tokens are refused; no new scope is added to WS-2's list. The job calls the existing `projectManager.createProject` with one additive optional `onProgress(line)` that passes `--progress` output from the existing git spawn (`packages/gateway/src/project-manager.ts`). Limits in section 9.

**Archive** (R12 L10.3): consumed, not owned; Q11 settles whether WS-5's listed `projects.listArchived|restore|deleteForever` are WS-3's or WS-9's to build.

**Platform change** (additive, `packages/platform/src/computer-routes.ts`): `/api/auth/computers` items gain optional `lastSeenAt` (minute precision) for owned machines. Expand-migrate-contract matters here because `MatrixComputerSchema` is `.strict()` (`packages/contracts/src/index.ts:368-378`) and both `runtime-computers.ts` and `use-terminal-machines.ts` treat a parse failure as "invalid computer list": a new field would blank the computer list on every older Electron build. Order: (1) expand: new clients parse with a tolerant schema and send `X-Matrix-Client-Capabilities: computer-list-v2`; the platform emits `lastSeenAt` only to requests carrying it, so old clients never see the field; (2) migrate: Studio reads it; (3) contract: once no supported client lacks the capability (two stable releases), the strict schema gains the optional field and the header check is removed.

**Electron local state:** new `STATE_KEYS` `studioShell`, `studioTabs`, `studioComputers`, `firstRun` with strict schemas in `desktop/src/main/persistence/local-store.ts`. `desktopShell.mode` stays `["desktop","canvas"]` (`local-store.ts:50-52`); Studio is `studioShell.active`. A downgraded build therefore ignores Studio instead of failing on `mode: "studio"`. Web uses `localStorage` keys `matrix.studio.*.v1` with the same schemas; the shell `desktop-mode` store's `normalizeOsViewMode` would otherwise drop `studio`.

**SDK** (consumed from WS-2, names as in spec 2773 S1): `createMatrixClient({ platformUrl, auth, fetch?, WebSocket? })` (Electron passes its runtime-bound `ApiClient` fetch as `fetch`), `client.computers.list()`, `client.computer(slot)` with `.studio.computerSummary()`, `.terminal.tabs.list()`, `.subscribe(...)` resuming from the server cursor, and `.connection`; `client.capabilities`. Chat operations come from WS-5 (`chats.*`).

**Events** (PostHog, no PII, ids hashed): `studio_view_opened`, `studio_tab_switched` (with `ms`), `studio_computer_state_changed`, `studio_target_picked`, `studio_first_run_choice`, `studio_first_terminal_opened`, `studio_signed_in_from_studio`, `studio_project_created` (source kind, ms), `studio_prefs_dropped` (count only). Error tracking: each pane error boundary and each fixed-copy failure kind reports a PostHog exception with the kind, never the message.

**SLO dashboard** ("Studio shell", built with `bun run observability:posthog-alerts` conventions): p95 `studio_tab_switched.ms`, computer state flaps per hour (connected → reconnecting → connected within 5 s should be zero visible), first-run completion rate by choice, pane error-boundary rate. A regression past the budgets in section 10 opens a zero-bug-policy bug.

## 6. Security architecture

| Surface | Caller | Auth | Validation |
|---|---|---|---|
| `studio.computerSummary` (gateway, `POST /api/v1/…`) | computer owner, or a token with `computers.read` | request-principal helper via WS-2's adapter; collaborators, apps and views denied (403, generic body) | empty input schema (`z.strictObject({})`), `bodyLimit` from the adapter; response schema-checked in tests |
| `GET /api/auth/computers` (platform, existing) | signed-in account | Clerk session / desktop bearer (existing) | existing limit 20 |
| IPC `state:get/set` new keys | main window renderer | existing sender policy | strict Zod, 64 KiB cap (`ipc-contract.ts`) |
| `studio.projectClone.start`, `.get`, `.events` (gateway) | computer owner (interactive session) | request-principal helper via WS-2's adapter and `/ws/app-os`; tokens, apps, views, collaborators 403 | existing `CloneProjectSchema` (GitHub `https://` URLs only, slug regex, `clientRequestId`); `jobId` `^clj_[A-Za-z0-9_-]{16,40}$` and owner-checked; adapter `bodyLimit`; stream frames schema-validated |
| `X-Matrix-Client-Capabilities` on `GET /api/auth/computers` (platform) | Electron main, Web shell | existing auth | parsed as ≤ 8 comma-separated tokens of `^[a-z0-9-]{1,32}$`; unknown tokens ignored; header > 256 bytes ignored entirely |
| IPC `first-run:ssh-check` (new) | main window renderer only | existing sender policy | strict Zod: `name` matches `LOCAL_MACHINE_NAME_PATTERN`, destination ≤ 255 chars with no leading `-` and no whitespace or control characters, port 1–65535, `confirmFingerprint?` SHA256 string; one check in flight per machine |
| IPC `auth:*`, local-terminal and machine channels (existing) | main window | existing | existing schemas |
| Web per-computer calls | signed-in session | same-origin platform routing `/vm/<handle>?runtime=` (no new CORS) | slot from inventory only |

- A per-computer client is created only from an inventory entry; a slot from a URL, tab file or palette input is checked against the current inventory first.
- Responses are tagged with `(computerId, authGeneration, loaderGeneration)`; a stale tag is dropped, so one computer's response can never write into another's state or survive a sign-out.
- SSH: private keys never leave the device; ssh-agent by default; host keys per R33; diagnostics are redacted of key material, tokens, IPs of other hosts and home paths. Every ssh invocation passes the destination after `--` (as `ssh-command.ts:26,55` does today) so a host string can never become an option. `~/.ssh/config` is read asynchronously in the main process (256 KiB cap, `Include` followed to depth 2, 1 MiB total); only `Host`, `HostName`, `User` and `Port` values leave the main process, never `IdentityFile` contents. Tailscale peers come from the existing `tailscale.ts` with its timeout.
- Credential handling: the device-flow token and platform session stay in the Electron main process (existing `auth-service.ts`); the renderer sees only signed-in state. No credential is written to `studioShell`, `studioTabs`, `studioComputers` or `firstRun` state, to `localStorage`, or to PostHog. Per-computer clients get auth from WS-2's `auth` provider, never from tab or URL data. In Electron that provider is today's Terminal window credential broker (`desktop/src/main/terminal-window/credential-broker.ts`): computer-scoped tokens minted lazily in the main process, held in memory only, never sent to a renderer. The platform allows 30 credential requests a minute per owner, shared with main-window computer switches, and the broker spends at most 12 a minute, so with more than 12 Matrix computers the store mints for visible and recently used computers first and shows the rest from prefs, marked stale, until their turn.
- Config injection: flags come from WS-2's flag API (PostHog with the 4 s timeout); the platform URL from the existing Electron runtime config and the Web origin. No new env vars.
- Third-party data flow: PostHog receives the section 5 events with hashed ids only, and only when the existing analytics consent allows; signed-out analytics are Q8. Tailscale peer names and SSH hosts never leave the device.
- Error policy: UI copy comes from fixed maps keyed by failure kind (the pattern in `TerminalWindowApp.tsx`); server messages are never rendered; the summary route returns `{ error: "unavailable" }` on failure and logs the cause.
- Browser WebSocket auth for `/ws/terminal/events` on non-default computers uses the existing query-token allowlist; WS-2 confirms the path.
- Realtime frames: the socket pool reuses the existing events client parser (`MAX_FRAME_CHARS` 16 MiB and `reduceTerminalEvents`, `packages/ui/src/terminal-agents/events-client.ts:10`); every frame is schema-validated before it reaches the store, and an invalid frame is dropped and counted, never rendered.
- Mandatory patterns with nothing to apply, stated so reviewers can check: WS-3 adds no Postgres tables or writes (no transaction, `ON CONFLICT` or revision rules apply), no server-side fetch of a user-supplied URL (the clone runs `git` against the GitHub-only URL already validated by `CloneProjectSchema`), and no sync file I/O (all main-process reads use `fs/promises`; `local-store.ts` already writes atomically with tmp + rename, lines 141-169).

## 7. Integration wiring

- **Startup (Electron):** `App.tsx` resolves session and flags. Signed in → `MissionControl` → Studio when `studioShell.active`. Signed out and `studio_v2_first_run` on → `FirstRunGate` (Welcome or signed-out Studio). Flags unresolved after 4 s (`FEATURE_FLAG_TIMEOUT_MS`) → today's `SignIn`.
- **Startup (Web):** `ShellHome.tsx:239` renders `WebStudio` instead of `Desktop` when Studio is active; `Desktop.tsx` (1405 lines) is not edited. Electron branches in `MissionControl.tsx:158`, not inside `NativeDesktopShell.tsx`.
- **Computers store boot:** paint from persisted prefs (names, order) → `client.computers.list()` → summaries in parallel (at most 6 in flight) → event sockets for up to 10 computers.
- **Startup (gateway):** `server.ts` constructs `createStudioSummaryHandler({ terminalWorkspaces, terminalEvents })` and `createProjectCloneJobs({ projectManager, now })` after the terminal runtime and project manager exist, registers both in the App OS dispatcher, and adds `cloneJobs.close()` to the shutdown path before the project manager closes (section 9).
- **Produces** (canonical names; other specs that used an alias are listed so the coordinator can align them):

| Interface | Consumers | Aliases used elsewhere |
|---|---|---|
| Registries `registerRailItem`, `registerSidebarPane`, `registerTabSurface`, `registerRightPanelTab`, `registerStatusSegment`, `registerStudioCommand`, `registerSidebarRowMenu`, `registerPaneMenuItem`, `registerShellBanner`, `registerFirstRunStep`, `registerComputersColumn` | WS-1 (pane menu, palette, first-run, banner, Settings → Computers Link column), WS-4/5/6/7/8/11/12 | `registerCommand` (2785), `registerStudioSurface` (2786) |
| `studio.openTab({ surface, ref, computerId, placement?: "tab"\|"split_right"\|"split_below", focus? })` | WS-4 SPN-4, WS-5, WS-8 | — |
| Store `createStudioComputersStore`, `useStudioComputers()`, `clientFor(computerId)`, `defaultTargetFor(project)`, `pickTarget()`, `ComputerDirectory.primaryComputerId()` | WS-1, WS-4, WS-6, WS-8, WS-9, WS-11, WS-17 | `forComputer(slot)` (2785), `useComputers()` (2786) |
| `useActiveContext()` (project, tab, computer) and the titlebar slot `topBar.agentSlot` | WS-14 | — |
| A computer-health `InboxSource` (offline > 5 min, retries exhausted) | WS-4 INB-2 | — |
| Primitives incl. `Menu` (also exported as `ContextMenu`), `Toast` with an Undo action, `Dialog`, `VirtualList`, `EmptyState`, `ViewSwitcher`, `ComputerPicker` | all UI workstreams; WS-9 D-15 mounts `ViewSwitcher` | — |
| `@matrix-os/contracts/studio` schemas incl. `StudioComputerIdSchema`; tokens `@matrix-os/brand/studio`; operations `studio.computerSummary`, `studio.projectClone.*` | WS-1, WS-4, WS-9, WS-17 | — |

- **Consumes:** WS-2 SDK methods above and its view import boundary (`scripts/review/check-view-imports.mjs`, `check:patterns` §10; WS-2 deliverable, not on `main` yet), with Studio paths in the strict set; WS-1 `TerminalView` (spec 2772 "Produces") taking a per-tab `computerId` and client instead of reading the single global `useConnection` runtime (today `use-computer-terminals.ts:97-104` rebinds that global store on every computer switch), the warm-attach manager, a per-computer attachment reset (`resetAttachManager` is global today, `features/terminal/terminal-runtime.ts:59`, a WS-1-owned file), route kind, local engine and SSH machine IPC; WS-4 `agents.inbox.counts` and the Agents page; WS-5 `ChatTabSurface`, chat row status and master chats; WS-6/7/8/11 sidebar panes; WS-9 Files, Search and Browser right-panel tabs and `desktop.favorites()` (D-8); WS-14 `openMatrixAgent` and `matrixAgent.state`; WS-15 `registerSettingsPage` and `openSignUp({ returnTo })`; spec 2707 owned machines.
- **Shared files, additive only:** `packages/{contracts,ui,brand}/package.json` exports; `packages/contracts/src/index.ts` (remove the `otherOsViewMode` re-export, line 1450); `desktop/src/shared/ipc-contract.ts` `STATE_KEYS` and `first-run:ssh-check`; `local-store.ts` schemas; `desktop/src/main/ipc/handlers.ts` (one channel); `desktop/src/main/auth/auth-service.ts` (capability header in `listRuntimeComputers`, line 513); `App.tsx`, `MissionControl.tsx`, `ShellHome.tsx` mounts; `desktop/src/renderer/src/stores/runtime-transition.ts` (per-computer reset call, line 39); `packages/gateway/src/server.ts` (two constructions, two registrations, one shutdown call); `packages/gateway/src/project-manager.ts` (optional `onProgress`); `computer-routes.ts` one field; `.github/workflows/ci.yml` (`Studio Perf` job in "CI Results" `needs`).

## 8. Failure modes

- **Timeouts:** inventory 10 s, summary 5 s, socket open 5 s, all with `AbortSignal.timeout`. A timeout marks only that computer.
- **Concurrency:** per-computer generation counters; rapid computer or tab switches cancel stale loads through `AbortController`; prefs writes debounce at 250 ms and flush on `beforeunload` and window hide.
- **Crash recovery:** tabs restore as cold tabs (attached on focus); invalid or unknown entries are dropped and counted in a PostHog event; a tab whose computer is gone shows "This computer was removed" with Close.
- **Offline/reconnect:** R18/R19; on reconnect the store resumes from the last cursor when WS-2 events support it, otherwise refetches summary and list once (no loop).
- **Auth change:** sign-out removes Matrix computers and their tabs (closed-tab history keeps them for restore after sign-in); local and SSH survive (R24).
- **Flag off mid-session:** Studio unmounts to Desktop; local prefs remain for re-enable.
- **Older host bundle:** the summary operation is unknown → the store derives counts from `.terminal.tabs.list()` and the status stream; no error shown. The clone-job operations are unknown → New project falls back to the blocking `POST /api/projects/clone` with an indeterminate step list ("Cloning…", no percent), still never a bare spinner.
- **SSH first run:** each check has a 10 s timeout and the run 60 s; a timeout names the check that did not answer and keeps the ones that passed (R34); closing the dialog aborts the run and kills its child processes; two checks for one machine never run at once.
- **Device flow:** expiry, denial and network loss each map to fixed copy with Try again; the poll stops on unmount and on Cancel.
- **Project clone:** failure keeps the log and offers Retry or Pick another computer; Retry reuses the `clientRequestId` so the existing idempotency returns the same project instead of a duplicate; a gateway restart mid-clone leaves no job record, so the next `get` answers `interrupted` and the tab offers Retry.
- **Error propagation:** every catch logs the error name (never the message to UI) and sets a fixed-copy failure kind; no `catch {}`; a pane, right-panel tab or registered segment that throws is isolated by its own error boundary and reported once.

## 9. Resource management

- Computers: ≤ 1 local + 64 SSH (`LOCAL_MACHINES_MAX`) + 20 Matrix (`MatrixComputerListSchema` max; WS-2's `computers.list` pages up to 50, and Studio reads one page of 20 until the platform cap is raised).
- Live event sockets: ≤ 10, LRU by last interaction; the rest poll the summary every 30 s while the window is visible, and stop when hidden.
- Clients: one per Matrix computer, evicted on inventory removal and sign-out.
- Tabs ≤ 50 open, ≤ 20 closed history, undo buffer 1 entry for 5 s.
- Sidebar: virtualized; the model caps at 10,000 rows and shows "Showing 10,000 · refine search".
- Prefetch: ≤ 2 in flight, cancelled on pointer leave.
- Per-computer Maps in the store (clients, generations, summaries, retry state, last cursor) are keyed by `StudioComputerId`, capped at 85 (1 + 64 + 20) and evicted together when a computer leaves the inventory or on sign-out; one eviction function clears every Map and timer for that id.
- Registries: each capped at 200 entries; duplicate ids throw at registration (tested).
- Clone jobs (gateway): ≤ 2 running per owner, ≤ 8 queued (beyond that a generic 429 "busy"), ≤ 32 records total; log ring 256 KiB per job; finished records kept 1 h then swept by a timer that is cleared on shutdown; `close()` sends SIGTERM to running clones with a 10 s grace and marks them `interrupted`; clone timeout 30 min.
- SSH first run: diagnostics bundle ≤ 64 KiB; ssh config reads capped as in section 6; at most one check run per machine.
- Timers and sockets are cleared on unmount, computer removal, sign-out and window close; the main process drains on `before-quit`.

## 10. Performance budgets (CI)

| Budget | Measurement | Job |
|---|---|---|
| Tab, view and computer switch < 100 ms warm (p95) | Playwright: `performance.mark` on input, double `requestAnimationFrame` after `studio:painted`; 20 runs, fixture with 5 computers | `tests/perf/studio/switch.perf.test.ts`, Web Chromium + Electron |
| Input-to-paint < 50 ms (p95) | Event Timing API `PerformanceObserver({ type: "event", durationThreshold: 16 })` on row clicks, tab keys, palette typing | `input.perf.test.ts` |
| Electron cold start to interactive Studio < 1.5 s | main entry `process.hrtime` → renderer `studio:interactive` mark via IPC; median of 5 on the Linux CI runner (macOS weekly) | `cold-start.perf.test.ts` |
| 60 fps sidebar with 10k rows | scripted scroll 3 s; p95 frame delta ≤ 16.7 ms, zero long tasks > 50 ms | `sidebar-scroll.perf.test.ts` |
| No layout shift | `layout-shift` observer sum = 0 during status updates, reconnect banner, toasts | asserted in every perf test |
| Bounded collections | unit tests drive caps past their limits | `tests/studio/caps.test.ts` |

Each perf test asserts it measured at least one sample (no vacuous pass). All rows run in one new CI job, `Studio Perf` (Web on Chromium, Electron under xvfb on the Linux runner), added to the "CI Results" `needs` so a regression fails the PR; the job fails on zero collected tests or any skip. Fixtures are deterministic (5 fake computers served by a real gateway test app per computer), so the budgets measure the renderer, not the network.

## 11. Surface matrix

| Surface | UI | Behavior | State/recovery | Automated tests | Real evidence |
|---|---|---|---|---|---|
| Web Canvas | pass (switcher, launcher entry, tokens) | pass | pass | pass | pass |
| Web Desktop | pass (Web Studio) | pass | pass | pass | pass |
| Electron Desktop | pass (Studio, first run, material on macOS) | pass | pass | pass | pass |
| Web Mobile | N/A | N/A | N/A | N/A | N/A |
| Native Mobile | N/A | N/A | N/A | N/A | N/A |

Recorded parity exceptions: (1) Studio is a desktop-class view; Web Mobile and Native Mobile use WS-17's launcher, which consumes the same pure computers model from `@matrix-os/ui/studio/model` (fleet health, session tree, default target), so state semantics and copy match even though layout does not. (2) The account-free first run, This Mac and SSH machines are Electron-only (they need a local process); Web keeps its platform sign-in. (3) Material is macOS Electron only (decision 6.11). (4) Web Canvas does not render Studio chrome; it gets the view switcher, the launcher entry, the tokens and the shared tab state (R26). Each needs reviewer approval in the PR.

Everything else ships on Web Desktop and Electron Desktop with identical states and actions from the same `packages/ui/studio` components: the two hosts supply chrome, IPC and storage only (R5). Real evidence per layer: Web Desktop and Web Canvas from a preview VPS, Electron Desktop from the Mac (`/mac-verify`), each captured separately.

## 12. Acceptance: journey e2e tests

| Test (`tests/e2e/studio/`) | Frames | Surfaces |
|---|---|---|
| `first-run-this-mac` | 3a.1 → 3a.6 → L3.1, 4.6 | Electron |
| `first-run-ssh` (sshd fixture container) | 3a.2, 3a.3, 3a.4, 3a.5 | Electron |
| `sign-in-later-keeps-local` | 3a.7, 3a.8, L2.5 | Electron |
| `home-all-computers` | 3b.1, sidebar all/one/many/no | Web, Electron |
| `launch-target-picker` | 3b.16 | Web, Electron |
| `computer-offline-reconnect` | 3f.3, 3f.4, status bar states | Web, Electron |
| `computers-popover-and-tab` | 3f.1, 3b.17, L10.4 | Web, Electron |
| `view-switch-keeps-state` | 8.4, 8.7, 6.1 | Web Desktop, Web Canvas, Electron |
| `keyboard-only` | 3b.9–3b.12, ⌘1–9, ⌘W, ⌘B, ⌘T | Web, Electron |
| `empty-and-checklist` | 3b.13, 3a.9 | Web, Electron |
| `apps-as-tabs` | 3b.8, 9.1–9.3 | Web, Electron |
| `dark-mode` | 4.1, 4.6, 4.7 | Web, Electron |
| `computers-settings` | 3f.2, 3g.8, 17.10 | Web, Electron |
| `rabbit-button-states` (after WS-14) | 18.7 | Web, Electron |
| `new-project` (GitHub fixture repo served locally to the clone job through a git `insteadOf` rewrite) | L7.1, L5.1–L5.3 | Web, Electron |
| `project-tab-and-menu` | 14.1, 14.2, L10.3 | Web, Electron |
| `right-panel` | 3b.6, 3b.14, 3b.15 (with WS-9 stubs until WS-9 lands) | Web, Electron |

"Web" means Web Desktop; Web Canvas runs only `view-switch-keeps-state`. Each Electron row runs in the Playwright Electron lane on the Linux runner; macOS-only behavior (material, `This Mac` label) is checked in the weekly macOS lane and in `/mac-verify` evidence.

Journey acceptance matrix (testing-effectiveness format, core journeys):

| Actor and start | Action | Observable completion | Failure/recovery | Authority/data boundary | Surface and lane |
|---|---|---|---|---|---|
| New Electron user, fresh profile, no account | Welcome → Use this Mac | A command typed in the first terminal runs and its output persists after an app restart | Flags unresolved at 4 s → today's SignIn; local engine missing → WS-1's install card | No platform call before sign-in except flag fetch (Q8) | Electron; `first-run-this-mac`, PR lane |
| Same user | Add SSH server (sshd container) | Server listed as connected; its first terminal runs `uname` | Wrong key → 3a.4 keeps reachability; unreachable → 3a.5; Save and finish later → offline row | Private key never leaves the device; diagnostics redacted (asserted on the bundle) | Electron; `first-run-ssh`, PR lane |
| Signed-out user with a running local terminal | Sign in later (stubbed device flow) | Matrix computers appear; the local terminal's process is the same PID and still attached | Cancel → signed-out Studio unchanged; code expiry → Try again | Token stays in main process; renderer state holds none (asserted) | Electron; `sign-in-later-keeps-local`, PR lane |
| Signed-in owner with 5 computers | Open Studio | Every computer row shows counts; one stalled computer shows stale only on its rows | Kill one fixture gateway → only its rows go offline ≤ 5 s; Reconnect recovers | One computer's response never lands in another's state (generation tags) | Web Desktop + Electron; `home-all-computers`, `computer-offline-reconnect`, PR lane |
| Owner with Studio open | Switch Desktop → Studio → Canvas → Studio | The same chats, terminals and apps are open; os-view-state on the server matches the tabs | Reload mid-switch restores tabs as cold tabs | Tabs on non-default computers persist locally only | Web Desktop, Web Canvas, Electron; `view-switch-keeps-state`, PR lane |
| Owner with Web on computer A and Electron on computer B | Customize the rail on Web: hide Brain, move Apps above Team | Electron shows the same rail at the same revision without a reload; selecting a preview computer keeps it | Write fails → the change reverts with a message; two first writes at revision 0 → one success, one conflict; Studio and Settings cannot be hidden or moved | Owner comes from the platform session, not the request; a second account sees only its own rail after an account switch | Web Desktop + Electron; `customize-rail`, PR lane |
| Owner | New project from GitHub on Main computer | Project tab shows progress, then the project exists on that computer and in its sidebar | Fail mid-clone → log kept, Retry returns the same project (idempotent) | Clone ops refused for tokens/apps/views (route test) | Web Desktop + Electron; `new-project`, PR lane |

Plus a Figma comparison per UI PR: screenshot at 1440×900 against the named node, checked by an agent and then a human.

## 13. Dead code removed

| Item | Evidence | When |
|---|---|---|
| `otherOsViewMode` (`packages/contracts/src/os-view.ts:429`, re-exported at `packages/contracts/src/index.ts:1450`) | binary helper; 2 call sites (`desktop/.../embeds/AppLauncher.tsx:179`, `shell/src/lib/web-desktop-app-launch.ts:97`) plus its test (`tests/contracts/os-view.test.ts:147-148`, replaced by explicit switcher tests) | Stack A L4 |
| `RuntimeComputerMenu.tsx` (204 lines) and `tests/desktop/runtime-computer-menu.test.tsx` | replaced by the 3f.1 popover; one mount in `DesktopModeControls.tsx:49`. Six other suites `vi.mock` its path (`desktop-agent-inbox`, `desktop-mode-controls`, `desktop-support-widget`, `native-desktop-artwork`, `native-desktop-shell`, `provider-auth-cold-launch`) and must mock the popover instead in the same PR | Stack B L5 |
| `use-terminal-machines.ts` duplicate inventory (67 lines) | its own header says it avoids the connection store; it fetches through `runtime:list-computers` and treats a parse failure as "invalid computer list" (lines 32-34); replaced by the computers store | Stack C L5 (with the Terminal window) |
| Global attach resets on session and computer change | `resetAttachManager()` at `use-computer-terminals.ts:61,63,101` and via `reconcileDesktopRuntimeChange` in `stores/runtime-transition.ts:39` (called from `stores/connection.ts`); replaced by WS-1's per-computer reset (R24) | Stack C L3 |
| Spike files on `hamed/desktop-ux` (`stores/studio-spike.ts`, `features/studio/*`, Orca-derived CSS) | throwaway per its header; never merged | not merged |
| Standalone Terminal window shell (`features/terminal-window/TerminalWindowApp.tsx` 474, `TerminalWindowSidebar.tsx` 378, `TerminalTabBar.tsx` 112, `TerminalWindowDialogs.tsx` 109, `use-terminal-window.ts` 511, `use-terminal-machines.ts` 67: about 1,650 lines) and its main-process window code (`desktop/src/main/terminal-window/controller.ts`, `window.ts`) | 2770: retires into Studio once This Mac and SSH show there. Reused, not deleted: `AddMachineDialog`, `TerminalPaneTree`, `SpacesFilterBar`/`spaces-filter.ts`, `use-local-terminals`, `use-ssh-machines`, `use-terminal-status`, `use-terminal-previews` move under `features/studio/terminals/`; `desktop/src/main/terminal-window/credential-broker.ts` and `gateway-auth.ts` are kept and become Studio's per-computer auth (section 6) | Stack C L5 |
| `useConnection.selectRuntime` and `useRuntimeComputers.select` | single active computer; still used by Desktop/Canvas | candidate; delete when WS-9 moves Desktop to the store |
| Getting started pill and popover (`packages/ui/src/getting-started-*.ts(x)`, two `GettingStartedPopover.tsx`) | overlaps 3a.9 | candidate; Hamed decides (Q3) |

## 14. Risks and open questions for Hamed

Risks: the WS-2 client is on the critical path (Stack B waits for `client.computer(slot)`), and it in turn waits on the open ENG-635 stack (#3948 registry, #3950/#3952 adapter); ten live sockets per renderer must be proven in the five-computer spike (RSS +150 MB budget); the shell touches every surface's look, so the token scope attribute is the rollback; multi-computer tabs need WS-1's `TerminalView` to take a per-tab computer instead of the global `useConnection` runtime, without which B4 cannot ship; the platform credential budget (30 a minute, shared) limits how fast more than 12 Matrix computers come live in Electron.

Questions:
1. The spike ports Orca CSS under an MIT notice, but 2770 says "copy no code". Recommendation: rebuild clean from the Figma Studio variables and drop the notice.
2. The SSH install path: code installs to `~/.local/bin` (`AddMachineDialog.tsx:18`); Figma 3a.3 says `~/.matrix`. Recommendation: keep the code's path and update Figma.
3. Retire the Getting started pill and app (ENG-412) in Studio in favour of the 3a.9 checklist?
4. Which workstream owns the Schedules rail page (3e.x): WS-6 routines or WS-4?
5. When `studio_v2` is on, should new signed-in accounts open in Studio (6.1 says Desktop until first run ships)?
6. Web's first screen: account-free 3a.1 is Electron-only, and 81.4 (free cloud computer) is WS-16. Confirm Web keeps sign-in, then 81.4.
7. Is a cap of 10 live computer sockets acceptable (the rest refresh every 30 s)?
8. Should signed-out Electron load PostHog flags and send anonymous events before any account exists?
9. Right panel tabs: WS-9 builds Files and Browser preview, but no spec claims the Search (3b.14) and Changes tabs, and 3b.6/3b.14/3b.15 appear in no other spec. Recommendation: WS-9 owns Files, Search and Browser preview; Changes goes with source control (3h.1, also unclaimed) to WS-4.
10. 17.4 New workspace · worktree: WS-4 lists it as "WS-1 / WS-3" and neither spec builds the dialog. Recommendation: WS-1 owns the dialog (it owns worktrees and terminals); WS-3 only shows workspace rows (R8).
11. Project archive (L10.3, L11.x): WS-5 expects `projects.listArchived`, `restore` and `deleteForever` from "WS-3/WS-9". Recommendation: WS-3 builds them in B6 next to R40 project creation, since both wrap `projectManager`.
12. 3b.17 says a computer, space or project can open "in its own window". Recommendation: tab only in v1; a second Electron window brings back the multi-window state the Terminal window retirement removes.
13. New project scope: L5.1 says "paste any git URL" and L5.2 shows five stack templates, but the gateway accepts only `https://github.com/...` URLs and has no templates. Recommendation: GitHub-only and Empty plus Internal tool (a Matrix app) in v1; other hosts need SSRF-safe validation and the templates need owners and maintenance.
14. Ownership of L5.x and L7.1 came from other specs (2792 assigns L5.x to WS-3; 2787 assigns L7.1). Confirm WS-3 takes them (added here as R39, R40 and layer B6, which adds about 1,900 lines and a gateway clone job).


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Added to Produces:** `registerCreateAction({ id, label, icon, run })` for the New… menu (A2 registry, B6 menu; WS-6 "New rabbit" and WS-8 use it); `studio.openComputer(computerId)` (B3; WS-6 Teleport, WS-11); `projects.listArchived|restore|deleteForever` in B6 (Q11 answered); L5.x and L7.1 in B6 (Q14 answered); the shared perf harness `tests/perf/harness/**` in A2 (WS-5 and WS-9 use it; 2787 Q8 answered).
- **Primary computer:** `primaryComputerId()` = the oldest `computer:<slot>`, else the first enrolled owned machine, changeable in Settings → Computers.
- **Renamed (consumed):** WS-4 `inbox.counts` → `agents.inbox.counts`. By inversion WS-4 registers the rail badge and status segment, WS-14 mounts into `topBar.agentSlot` and exposes `matrixAgent.state` (added to 2791 A1), WS-5/WS-9/WS-15 register their surfaces, so WS-3 never imports those packages.
- **Coordinator answers:** Q9 right panel: WS-9 owns Files, Search and Browser preview; "Changes" and source control 3h.1 have no builder (open question 32 recommends WS-4). Q10: the 17.4 New workspace dialog is a WS-3 `registerCreateAction` entry calling the existing project-manager worktree operation, in a follow-on layer after B6. Q4 Schedules: WS-6 C5, pending Hamed's product answer. Q7 (10 live sockets, the rest poll every 30 s) accepted.
- **Moved to Hamed:** Q1, Q2, Q3, Q5, Q6, Q8, Q12, Q13, C5.

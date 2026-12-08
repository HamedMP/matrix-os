# 2781 plan: Studio shell (WS-3, ENG-759)

Spec: [spec.md](./spec.md). Three native stacks, 16 layers (A: 5, B: 6, C: 5; the program maximum is 6 per stack). Every layer ships behind `studio_v2` + `studio_v2_shell` (first-run layers also `studio_v2_first_run`), works on its own, names its Figma frames, writes failing tests first, and runs `bun run typecheck`, `bun run check:patterns`, `bun run test`, react-doctor on `shell`, `desktop` and `packages/ui`, and `bun run build:shell:production` when `shell/` changes. Each layer stays within 50 files and 3,000 additions (estimates below exclude `pnpm-lock.yaml`).

All three stacks share ENG-759 and link the program stack board. Worktree: `../matrix-os-ws3-studio-shell` from `origin/main`.

Program rules that gate every layer (quality-bar sections 4 and 6):
- **Zero-bug policy:** while WS-3 has an open high bug from the dev build, no new feature layer starts; high bugs are fixed within 2 days, low within 7, or closed won't-fix with a reason. The quality week after each wave takes only bugs, perf and polish.
- **Tests first, real boundaries** (`docs/dev/testing-effectiveness.md`): each test names the user outcome and the fault it detects; gateway tests run through WS-2's real `/api/v1` adapter on a real Hono app with the real principal middleware, not a bare handler; store tests feed responses produced by the real handler and parsed by the real `@matrix-os/contracts/studio` schema (producer → consumer), never hand-written DTOs; e2e journeys drive the real Electron or Web build against real gateway test apps. Each layer's PR records one red→green run of its key test.
- **Perf in CI:** A3 adds the `Studio Perf` job to `.github/workflows/ci.yml` and to "CI Results" `needs`; later layers add rows to it. It fails on zero samples, zero collected tests or skips.
- **Observability:** each layer adds its PostHog events and error-boundary reports; B1 creates the "Studio shell" SLO dashboard (spec section 5).
- **Renderer boundary:** Studio paths are in WS-2's strict view-import set. Studio code never imports `ApiClient` or calls `fetch`; before B1 it reads data only through existing stores and the panes mounted by the tab registry.

## Ownership

**Owned exclusively by WS-3**
- `packages/brand/src/studio/**`, `packages/brand/scripts/sync-studio-tokens.mjs`
- `packages/contracts/src/studio/**` (subpath `@matrix-os/contracts/studio`)
- `packages/ui/src/studio/**` (subpaths `@matrix-os/ui/studio`, `@matrix-os/ui/studio/model`, `@matrix-os/ui/studio.css`), including the registries in `packages/ui/src/studio/registry/`
- `packages/gateway/src/studio/**`
- `desktop/src/renderer/src/features/studio/**`, `desktop/src/renderer/src/features/first-run/**`, `desktop/src/renderer/src/stores/studio/**`, `desktop/src/main/first-run/**`, `desktop/src/main/studio/**` (the credential broker moves here in C5)
- `desktop/src/renderer/src/features/terminal-window/**` and `desktop/src/main/terminal-window/**` until C5 retires or moves them (WS-1 owns `features/terminal/**`, not these)
- `shell/src/components/studio/**`, `shell/src/stores/studio/**`
- `tests/studio/**`, `tests/e2e/studio/**`, `tests/perf/studio/**`, and desktop tests named `tests/desktop/studio-*` and `tests/desktop/first-run-*` (WS-1 owns `tests/desktop/terminal*`, so no WS-3 test uses that prefix)
- Deletions: `desktop/src/renderer/src/features/runtime/RuntimeComputerMenu.tsx` and `tests/desktop/runtime-computer-menu.test.tsx`; the Terminal window shell files in C5.

**Shared files, additive edits only** (one mount, one key, one variant, or one export line)
- `packages/{brand,contracts,ui}/package.json` (exports; `@tanstack/react-virtual` added to `packages/ui`, older than the 7-day `minimumReleaseAge`)
- `packages/ui/src/{Button,Input,Select,Dialog,Tooltip}.tsx` (Studio variants)
- `packages/contracts/src/app-os/operations.ts` and `packages/contracts/src/public-api/bindings.ts` (one `studio.computerSummary` entry each, via the WS-2 contract PR)
- `packages/gateway/src/server.ts` (construct and register `studio.computerSummary` and the clone jobs; one shutdown call)
- `packages/gateway/src/project-manager.ts` (optional `onProgress` on `createProject`, B6)
- `packages/contracts/src/index.ts` (remove the `otherOsViewMode` re-export, line 1450)
- `.github/workflows/ci.yml` (`Studio Perf` job and its `needs` entry)
- `packages/platform/src/computer-routes.ts` (capability-gated `lastSeenAt`)
- `packages/contracts/src/os-view.ts` (remove `otherOsViewMode` only)
- `desktop/src/shared/ipc-contract.ts` (`STATE_KEYS`, `first-run:ssh-check`), `desktop/src/main/persistence/local-store.ts` (schemas), `desktop/src/main/ipc/handlers.ts` (one channel), `desktop/src/main/auth/auth-service.ts` (capability header in `listRuntimeComputers`)
- `desktop/src/renderer/src/App.tsx`, `features/mission-control/MissionControl.tsx`, `stores/native-desktop-mode.ts`, `design/tokens.css`, `features/desktop-shell/DesktopModeControls.tsx`, `stores/runtime-transition.ts` (call WS-1's per-computer reset instead of the global one), `features/embeds/AppLauncher.tsx`. `features/terminal/terminal-runtime.ts` is WS-1's file: WS-3 does not edit it and consumes the per-computer reset from WS-1 instead.
- Six desktop suites that `vi.mock` `RuntimeComputerMenu` (`desktop-agent-inbox`, `desktop-mode-controls`, `desktop-support-widget`, `native-desktop-artwork`, `native-desktop-shell`, `provider-auth-cold-launch`): mock target changes to the popover in B5, nothing else.
- `shell/src/components/ShellHome.tsx`, `shell/src/stores/desktop-mode.ts`, `shell/src/lib/web-desktop-app-launch.ts`

**Cross-workstream contract lines** go through the WS-2 coordinator contract PR: the `studio.computerSummary` and `studio.projectClone.*` operation and binding lines, and `StudioComputerIdSchema` re-exported for WS-1, WS-4, WS-9 and WS-17.

**Interfaces WS-3 needs from others, with the layer that blocks on each** (spec section 7 lists the full produce/consume table):

| From | Interface | Needed by | Fallback until it lands |
|---|---|---|---|
| WS-2 | ENG-635 registry on `main` (#3948), `/api/v1` adapter, `createMatrixClient`, `client.computers.list()`, `client.computer(slot)` with `.connection` and cursor `.subscribe` | B1, B2 | none for B1 (critical path); B2 refetches once on reconnect |
| WS-1 | `TerminalView` with a per-tab computer (not the global `useConnection` runtime), warm-attach manager, per-computer attachment reset | A3 (single computer), B4, C3 | A3 mounts today's `TabContent` terminal pane for the current computer only |
| WS-5 | `ChatTabSurface`, chat row status, master-chat data | A3, B4 | today's chat pane through the registry |
| WS-4 | `agents.inbox.counts` (WS-4 registers the rail badge and the status segment through the WS-3 registries) | A2 rail dot | dot hidden |
| WS-9 | right-panel tabs (Files, Search, Browser), `desktop.favorites()` | A5 | panel shows the registered tabs only; empty panel shows the empty state |
| WS-14 | `openMatrixAgent`, `matrixAgent.state` | A5 | button hidden |
| WS-15 | `registerSettingsPage`, `openSignUp({ returnTo })` | A5 (Shortcuts page), B5, C3 | Computers page as a full page; sign-up opens the platform URL in the browser |
| spec 2707 | owned-machine enrollment (ENG-524 stack) | C4 | 30.2 hidden |

Every row is also listed in the consumer spec's "Produces"; mismatched names found in review (`forComputer`, `registerCommand`, `useComputers`, `registerStudioSurface`, `TerminalTabSurface`, `terminals.prewarm`) are resolved to the names in spec section 7.

## Stack A: `ws3-studio-foundations` (Wave 0 → 1)

### A1 feat(ui): Studio tokens and primitives (Wave 0)
- **Files:** `packages/brand/src/studio/{studio-tokens.figma.json,tokens.ts,tokens.css,material.ts,index.ts}`; `packages/brand/scripts/sync-studio-tokens.mjs`; `packages/contracts/src/studio/{index.ts,view-list.ts,flags.ts,prefs.ts}`; `packages/ui/src/studio/{index.ts,studio.css,icon-map.ts,use-studio-flags.ts}`; `packages/ui/src/studio/primitives/{Status,Pill,Kbd,MachineChip,StatusItem,AgentMark,SidebarSearch,PageTab,Switch,IconButton}.tsx`; variants in `packages/ui/src/{Button,Input,Select,Dialog,Tooltip}.tsx`; `desktop/src/renderer/src/features/studio/StudioGallery.tsx`; `shell/src/components/studio/StudioGallery.tsx` (flag-gated dev route for Figma comparison); the three `package.json` exports. About 32 files, 2,300 additions.
- **Failing tests first:** `tests/studio/tokens-sync.test.ts` (generated TS and CSS equal the Figma export; Light and Dark both have all 73 variables); `tests/studio/no-raw-colors.test.ts` (no hex or `rgb(` in `packages/ui/src/studio/**`); `tests/studio/primitives.test.tsx` (every Figma variant renders with an accessible name; reduced motion makes the working spinner a static ring); `tests/contracts/studio-prefs.test.ts` (`normalizeClientViewMode("studio")` is `studio`, unknown is `desktop`; width 219/481 rejected; 51 tabs rejected); `tests/studio/flags.test.ts` (off when either flag is off or PostHog times out at 4 s).
- **Acceptance:** with flags on, the gallery matches 02/03 frames side by side on Web and Electron; with flags off nothing renders differently anywhere.
- **Frames:** `3055:16777`, `3055:17015`, `3055:17253`, `3055:17331`, `3055:17416`, `3055:17440`, `3055:17456`, `3055:17479`, `3055:17502`; `3030:6`, `3030:9`, `3030:34`, `3030:59`, `3030:65`, `3030:129`, `3030:163`, `3030:179`, `3030:199`, `3030:209`, `3030:217`, `3030:227`, `3031:674`, `3031:635`.
- **Depends on:** nothing.

### A2 feat(ui): Studio shell components and registries (Wave 0)
- **Wave note:** the program spec names only WS-3 L1 (A1) in wave 0. A2 joins wave 0 because WS-4, WS-5, WS-6 and WS-15 register rail items, panes, commands and settings pages from the first day of wave 1. It has no cross-workstream dependency. The coordinator updates the program wave list to say "WS-3 A1–A2".
- **Files:** `packages/ui/src/studio/shell/{ShellLayout,Rail,RailButton,Titlebar,SectionHeader,ProjectRow,SessionRow,SidebarItem,SidebarTree,TabBar,Tab,StatusBar,RightPanelHost,EmptyState,PaletteRow,Menu,MenuItem,ToastCard,StudioDialog,AgentsGlyph}.tsx`; `packages/ui/src/studio/registry/{create-registry.ts,rail-items.ts,sidebar-panes.ts,tab-surfaces.ts,right-panel-tabs.ts,status-segments.ts,commands.ts,row-menus.ts,pane-menu.ts,shell-banners.ts,first-run-steps.ts,computers-columns.ts}`; `packages/ui/src/studio/primitives/VirtualList.tsx`; `packages/ui/src/studio/model/{session-tree.ts,fleet-health.ts,tabs-model.ts}`. `Menu` is also exported as `ContextMenu`; `ToastCard` takes an optional Undo action. About 41 files, 2,950 additions; if the PR passes 3,000, `model/*` moves to A3.
- **Failing tests first:** `tests/studio/sidebar-tree.test.tsx` (10,000 rows render ≤ 60 DOM rows; keyboard up/down/left/right; cap message at 10,001); `tests/studio/session-tree-model.test.ts` (grouping computer → project → session; "idle" for zero running; pinned slot above Chats); `tests/studio/registry.test.ts` (duplicate id throws; 201st entry throws; rail order fixed; hidden when owner flag off); `tests/studio/row-menu-order.test.tsx` (open, place, share, edit, separator, destructive; ⇧F10 opens); `tests/studio/tabs-model.test.ts` (≤50 open, ≤20 closed, reopen order, focus existing tab).
- **Acceptance:** gallery shows Rail, Sidebar (12 variants with fixture data), Tab bar, Status bar (4 states), Titlebar and signed-out Titlebar matching Figma.
- **Frames:** `3031:26`, `3059:17188`, `3179:177808`, `3031:69`, `3107:57202`, `3031:101`, `3031:122`, `3031:150`, `3179:121530`, `3031:481`, `3097:51103`, `3088:39507` (variants `3088:39504`, `3097:50804`, `3097:50849`, `3097:50900`), `3088:39763`/`3097:50985` (all 12 variant ids in spec section 2), `3097:51487`, `3032:237`, `3032:269`, `3032:319`, `3032:415`, `3032:443`, `3032:473`, `3186:145240`.
- **Depends on:** A1.

### A3 feat(desktop): Studio view on Electron for the current computer (Wave 1)
- **Files:** `desktop/src/renderer/src/features/studio/{StudioRoot,StudioShellHost,TabSurfaces,StudioPalette,ShortcutSheet,FullPageHost,ViewSwitcher}.tsx`, `features/studio/os-view-mapping.ts`; `desktop/src/renderer/src/stores/studio/{studio-shell,studio-tabs,studio-layout}.ts`; edits to `MissionControl.tsx`, `native-desktop-mode.ts`, `ipc-contract.ts` (`studioShell`, `studioTabs`), `local-store.ts`, `design/tokens.css`, `App.tsx` (sets `data-studio-v2`); `studio.openTab` and `useActiveContext()` in `packages/ui/src/studio/tabs/`; the `Studio Perf` job in `.github/workflows/ci.yml`. About 33 files, 2,550 additions.
- **Failing tests first:** `tests/desktop/studio-local-store.test.ts` (`desktopShell.mode` still rejects `studio`; `studioShell` round-trips; invalid value resets to defaults); `tests/desktop/studio-os-view-mapping.test.ts` (open app ↔ tab, minimized ↔ background tab, both directions); `tests/desktop/studio-root.test.tsx` (built-in paths render through the tab registry, never `AppViewer`); `tests/e2e/studio/view-switch-keeps-state.e2e.test.ts` (Electron); `tests/e2e/studio/keyboard-only.e2e.test.ts`; `tests/perf/studio/switch.perf.test.ts` (tab and view switch p95 < 100 ms, ≥ 1 sample); `tests/studio/open-tab.test.ts` (`studio.openTab` with `placement: "split_right"` and `focus: false` adds a split without stealing focus; an existing ref focuses its tab).
- **Acceptance:** Desktop → Studio → Canvas → Studio keeps chats, terminals and apps; ⌘K, ⌘1–9, ⌘W, ⌘B, ⌘T, `?` work keyboard-only; empty state shows no spinner.
- **Frames:** `3035:1000` (one computer), `3038:3943`, `3037:3696`, `3038:3303`, `3038:3492`, `3038:3642`, `3064:22782`, `3064:24619`, `3064:19635`, `3064:27136`, `3068:22006`.
- **Depends on:** A2; WS-1 `TerminalView` and WS-5 `ChatTabSurface` (until they land, A3 mounts today's `TabContent` panes through the registry, current computer only).

### A4 feat(shell): Web Studio and the Web Canvas launcher entry (Wave 1)
- **Files:** `shell/src/components/studio/{WebStudio,WebTabSurfaces,WebStudioPalette,WebViewSwitcher}.tsx`; `shell/src/stores/studio/{studio-shell,studio-tabs,studio-layout}.ts`; edits to `ShellHome.tsx`, `shell/src/stores/desktop-mode.ts`, `shell/src/lib/web-desktop-app-launch.ts`, `desktop/src/renderer/src/features/embeds/AppLauncher.tsx`, `packages/contracts/src/os-view.ts` (delete `otherOsViewMode`), `packages/contracts/src/index.ts` (drop its re-export), `tests/contracts/os-view.test.ts` (lines 147-148 replaced). About 23 files, 1,800 additions.
- **Failing tests first:** `tests/shell/web-studio.test.tsx` (`Desktop.tsx` is not mounted when Studio is active; `__terminal__` and friends render in tabs); `tests/shell/desktop-mode-studio.test.ts` (persisted `studio` survives reload; old snapshot without the key opens Desktop); `tests/contracts/os-view.test.ts` (explicit switcher choices replace the binary helper); Web legs of the A3 e2e and perf tests.
- **Acceptance:** Studio opens from the view switcher in Web Desktop and from the launcher in Web Canvas; production shell build passes.
- **Frames:** same as A3 on Web; `3064:19635` in Web Canvas.
- **Depends on:** A3.

### A5 feat(studio): apps as tabs, right panel, rabbit button slot, Shortcuts settings (Wave 1)
- **Files:** `packages/ui/src/studio/shell/{AppsLauncherGrid,MatrixAgentButton,RightPanel,ShortcutsSettingsPage}.tsx`, `packages/ui/src/studio/shell/top-bar-slots.ts` (`topBar.agentSlot`); `desktop/src/renderer/src/features/studio/AppsTab.tsx`; `shell/src/components/studio/WebAppsTab.tsx`; right-panel wiring (⌘J, width 240–560 and last tab in layout prefs) in both hosts; `tests/e2e/studio/{apps-as-tabs,dark-mode,right-panel}.e2e.test.ts`; `tests/perf/studio/input.perf.test.ts`. About 22 files, 1,800 additions.
- **Failing tests first:** `tests/studio/matrix-agent-button.test.tsx` (hidden with no WS-14 registration; idle, working and needs-you states; Forest on light and Sentinel on dark); `tests/studio/apps-tab.test.tsx` (app full screen restores to its tab); `tests/studio/right-panel.test.tsx` (⌘J toggles; width clamps to 240/560 and survives reload; a throwing tab is caught by its boundary while the others render); `tests/studio/shortcuts-settings.test.tsx` (every registered command with a shortcut appears in the sheet and the settings page; none appears in only one); input-to-paint p95 < 50 ms.
- **Acceptance:** apps launch as tabs and full screen; the right panel opens and closes without layout shift (CLS 0).
- **Frames:** `3037:3129`, `3075:25419`, `3075:25981`, `3075:26497`, `3084:32753`, `3097:51487`, `3064:22782`, `3037:2100`, `3062:16715`, `3062:17329`, `3049:14827`.
- **Depends on:** A4; WS-14 `openMatrixAgent` and `matrixAgent.state` (button stays hidden until then); WS-9 right-panel tabs (stub tabs in tests until then); WS-15 `registerSettingsPage` (Shortcuts page registers when present).

## Stack B: `ws3-studio-computers` (Wave 1 → 2, critical path)

Starts when WS-2 A2 ships `client.computers.list()` and `client.computer(slot)`, which needs the ENG-635 registry (#3948) and adapter (#3950, #3952) on `main`.

### B1 feat(studio): computers store and two-pane sidebar
- **Files:** `packages/contracts/src/studio/{computers.ts,inventory.ts}`; `packages/gateway/src/studio/{computer-summary.ts,computer-summary-operation.ts}` registered as `studio.computerSummary`; `packages/ui/src/studio/computers/{create-computers-store.ts,computers-model.ts,ComputersPane.tsx,AllComputersTree.tsx,NoComputersCard.tsx}`; `desktop/src/renderer/src/stores/studio/computers.ts`; `shell/src/stores/studio/computers.ts`; sidebar wiring in both hosts. About 28 files, 2,600 additions.
- **Failing tests first:** `tests/gateway/studio-computer-summary.test.ts`, through WS-2's real `/api/v1` adapter mounted on a real Hono app with the production principal middleware (owner 200; token with `computers.read` 200; token without it, collaborator, app and view 403; no session 401; counts match a fixture of working, needs-you and failed tabs; failure returns `{ error: "unavailable" }` with no internal detail); `tests/contracts/studio-computers.test.ts` (tolerant inventory parse accepts an unknown `lastSeenAt`; the strict schema still rejects it; ids reject `computer:../x`); `tests/studio/computers-store.test.ts`, fed by responses the real summary handler produced and the real contract schema parsed (a computer whose summary never resolves does not delay others; removing a computer clears every per-computer Map and timer; the 86th id is rejected; responses with an old generation or auth generation are dropped; older `revision` never overwrites newer; at most 6 summaries in flight); `tests/e2e/studio/home-all-computers.e2e.test.ts` (all, one, many, no computers); `tests/perf/studio/sidebar-scroll.perf.test.ts`. Also creates the "Studio shell" PostHog SLO dashboard.
- **Acceptance:** with 5 fixture computers, the sidebar paints names from prefs immediately and counts within 1 s; a computer stalled for 30 s affects only its own rows.
- **Frames:** `3035:1000`, `3097:50985` variants all computers `3088:39760`, one computer `3194:179087`, many computers `3194:179399`, no computers `3194:179800`, computer · Main `3194:178074`, computer · build-server `3194:178395`.
- **Depends on:** A3, A4; WS-2 client (`client.computers.list`, `client.computer(slot)`) and its generic `/api/v1/<operation>` adapter.

### B2 feat(studio): live health, reconnecting and offline per computer
- **Files:** `packages/ui/src/studio/computers/{connection-machine.ts,use-computer-events.ts,socket-pool.ts,OfflineCard.tsx,ReconnectBanner.tsx,FleetHealthSegment.tsx}` (`connection-machine` adds retry counting and the stop-after-5 policy on top of WS-2's `connection`, and the same grace for This Mac and SSH states); tab machine chips; host bindings. About 18 files, 1,700 additions.
- **Failing tests first:** `tests/studio/connection-machine.test.ts` with fake timers (local and SSH: no change at 799 ms, reconnecting at 800 ms, offline at 5 s; Matrix computers follow a stubbed WS-2 `connection`; backoff 1, 2, 4, 8, 16 s; stops after 5; focus restarts; success returns to connected); `tests/studio/socket-pool.test.ts` (11th computer polls the summary every 30 s; LRU swap on interaction; hidden window stops polling; all sockets close on sign-out); `tests/studio/fleet-health.test.ts` (zero computers never reads healthy); `tests/e2e/studio/computer-offline-reconnect.e2e.test.ts` (CLS 0 while the banner appears).
- **Acceptance:** killing one fixture gateway turns only its rows offline within 5 s, its panes keep output under the offline card, and Reconnect recovers it.
- **Frames:** `3046:9545`, `3046:9966`, `3097:50947` (healthy, reconnecting, offline), `3031:700`, `3069:22906` (route chip, once WS-1 reports routes), sidebar variant computer · kiki-staging (offline) `3194:178719`; status bar variants `3088:39504`, `3097:50804`, `3097:50849`.
- **Depends on:** B1; WS-1 route kind (optional); WS-2 `client.computer(slot).connection` and cursor-resumed `.subscribe` (fallback: one refetch on reconnect).

### B3 feat(studio): computers popover, computer and project tabs
- **Files:** `packages/ui/src/studio/computers/{ComputersPopover,ComputerTab}.tsx`, `computers/computer-row-menu.ts`; `packages/ui/src/studio/projects/{ProjectTab,ProjectOverview,project-row-menu}.tsx` (Board sub-tab mounts the existing project-tasks board; Chats, Terminals and Files mount the WS-5, WS-1 and WS-9 surfaces filtered to the project); refresh-on-open and focus bindings in both hosts. About 22 files, 2,100 additions.
- **Failing tests first:** `tests/studio/computers-popover.test.tsx` (opening the popover refreshes the list without a loading flash, the ENG-736 regression: a computer added while the app was open appears on next open); `tests/studio/computer-row-menu.test.tsx` (machine actions below the separator; Remove requires the typed name and says what keeps running); `tests/studio/project-tab.test.tsx` (each Overview card loads on its own; one failing card shows "couldn't load · Retry" while the others render; an empty project reads "No agents running", never a bare zero); `tests/studio/project-row-menu.test.tsx` (L10.3 order; "Remove from Matrix" confirm says the folder stays; Archive hides the row with a 5 s Undo and restores it on Undo; archive actions hidden until Q11 is settled); `tests/e2e/studio/{computers-popover-and-tab,project-tab-and-menu}.e2e.test.ts`.
- **Acceptance:** status bar health opens the popover; "Open in tab" shows health, ports and everything running there; a project opens as a tab with its five sub-tabs.
- **Frames:** `3046:8521`, `3090:46188`, `3186:143863`, `3080:29128`, `3080:29843`, `3186:143195`.
- **Depends on:** B2.

### B4 feat(studio): launch target picker and cross-computer tabs
- **Files:** `packages/ui/src/studio/computers/{ComputerPicker.tsx,default-target.ts,prefetch.ts}`; computer id on tabs in `tabs-model.ts`; terminal and chat surfaces call `clientFor(id)` in both hosts. About 16 files, 1,500 additions.
- **Failing tests first:** `tests/studio/default-target.test.ts` (project's computer, else last used, else the first connected; offline disabled); `tests/studio/prefetch.test.ts` (≤ 2 in flight; cancelled on pointer leave; asks WS-1's warm-attach manager after a 120 ms hover, not at 119 ms); `tests/studio/tabs-cross-computer.test.ts` (tabs from two computers coexist; removing a computer turns its tabs into "This computer was removed"); `tests/e2e/studio/launch-target-picker.e2e.test.ts`; computer-switch leg of `switch.perf.test.ts`.
- **Acceptance:** ⌘T on a project opens the picker with its computer preselected; tabs from This Mac and Main computer sit side by side with chips.
- **Frames:** `3090:46021`, `3035:1000` tab chips.
- **Depends on:** B3; WS-1 `TerminalView` with a per-tab computer and the warm-attach manager (hard dependency: without it two computers' terminals cannot coexist, because today's view reads the global `useConnection` runtime); WS-5 `ChatTabSurface`.

### B5 feat(studio): Computers page, last seen, retire the old computer menu
- **Files:** `packages/ui/src/studio/computers/{ComputersPage,AddComputerChooser}.tsx`; capability-gated `lastSeenAt` in `packages/platform/src/computer-routes.ts`; capability header in both hosts; `DesktopModeControls.tsx` mounts the popover; the capability header in `desktop/src/main/auth/auth-service.ts` `listRuntimeComputers` and in the Web host's computer fetch; delete `features/runtime/RuntimeComputerMenu.tsx` and `tests/desktop/runtime-computer-menu.test.tsx`; repoint the `vi.mock` in the six suites listed under Ownership. About 21 files, 1,050 additions, 420 deletions.
- **Failing tests first:** `tests/platform/computer-routes-last-seen.test.ts` (real route output parsed by today's strict `MatrixComputerListSchema`: no header → parses; header → `lastSeenAt` present at minute precision and the tolerant schema parses it; a 300-byte or malformed header is ignored); `tests/studio/computers-page.test.tsx` (every kind with version and connection; offline keeps history); `tests/e2e/studio/computers-settings.e2e.test.ts`.
- **Acceptance:** the Computers page renders inside WS-15's Settings host and as 3f.2; "Add computer" offers SSH, WSL, Matrix and remote.
- **Frames:** `3046:9018`, `3049:12637`, `3086:35717`, `3071:23985`.
- **Depends on:** B4; WS-15 Settings host `registerSettingsPage`.
- **Follow-up (Wave 3, standalone PR):** after two stable releases with the capability, add optional `lastSeenAt` to the strict `MatrixComputerSchema` and drop the header check.

### B6 feat(studio): New… menu and new project with clone progress (Wave 2)
- **Files:** `packages/ui/src/studio/create/{NewMenu,NewProjectDialog,CloneProgress}.tsx`; `packages/gateway/src/studio/{project-clone-jobs.ts,project-clone-operations.ts}`; `packages/contracts/src/studio/project-clone.ts`; optional `onProgress` in `packages/gateway/src/project-manager.ts`; construction, registration and shutdown lines in `server.ts`; host bindings. About 22 files, 1,900 additions.
- **Failing tests first:** `tests/gateway/studio-project-clone.test.ts` through the real `/api/v1` adapter and a real `projectManager` cloning a test repository served through a loopback SSH fixture with a test-only source mapping and production SSH-only protocol rules (owner 200; token, app, view and collaborator 403; same `clientRequestId` twice → one project and one job; a third concurrent clone queues; the ninth queued → 429 with a generic body; `close()` marks a running job `interrupted` and kills the child; a finished job is swept after 1 h with fake timers; log ring never exceeds 256 KiB); `tests/studio/new-menu.test.tsx` (items come from the command registry; an item whose owner flag is off is hidden; each item calls only its owner's flow); `tests/studio/new-project-dialog.test.tsx` (non-GitHub URL rejected inline; computer defaults to the one with a GitHub login; older host bundle falls back to the blocking route with a step list); `tests/e2e/studio/new-project.e2e.test.ts`.
- **Acceptance:** + and ⌘K "New" list every creation flow; a GitHub repo clones on the chosen computer with live progress, survives closing the renderer, and lands on its project tab.
- **Frames:** `3184:125248`, `3184:122504`, `3184:123223`, `3184:123857`, `3184:124525` (landing only; the suggested first task is WS-4).
- **Depends on:** B4 (`ComputerPicker`); WS-2 contract PR for the `studio.projectClone.*` lines; Q13 and Q14 answered.

## Stack C: `ws3-studio-first-run` (Electron; Wave 1 → 3)

### C1 feat(desktop): Welcome and signed-out Studio on This Mac (Wave 1)
- **Files:** `desktop/src/renderer/src/features/first-run/{FirstRunGate,Welcome,SignedOutCard}.tsx`, `first-run/first-run-store.ts`; `packages/ui/src/studio/computers/local-computer-source.ts`; `App.tsx` gate; `firstRun` in `ipc-contract.ts` and `local-store.ts`. About 16 files, 1,500 additions.
- **Failing tests first:** `tests/desktop/first-run-gate.test.tsx` (flags off → `SignIn`; on + signed out + not completed → Welcome; completed → signed-out Studio; flags unresolved at 4 s → `SignIn`; signed in → Studio); `tests/e2e/studio/first-run-this-mac.e2e.test.ts`; `tests/perf/studio/cold-start.perf.test.ts` (< 1.5 s median of 5).
- **Acceptance:** a fresh profile reaches a working This Mac terminal with no account; the status bar says "Not signed in".
- **Frames:** `3040:5965`, `3064:24559`, `3041:6024`, `3070:23514`, `3107:57202`, sidebar variant signed out `3097:50984`, status bar signed out `3097:50900`.
- **Depends on:** A3, B1; WS-1 local engine (existing local-terminal IPC).

### C2 feat(desktop): add an SSH server with checks and errors (Wave 1)
- **Files:** `desktop/src/renderer/src/features/first-run/{AddSshServer,SshChecks,SshErrors}.tsx`; `desktop/src/main/first-run/{ssh-checks.ts,ssh-diagnostics.ts,ssh-config-hosts.ts,host-key.ts}` (calls WS-1's existing `machine-core.ts`, `machine-ssh-store.ts`, `ssh-command.ts`); one additive IPC channel `first-run:ssh-check` in `ipc-contract.ts`. About 16 files, 1,800 additions.
- **Failing tests first:** `tests/desktop/first-run-ssh-checks.test.ts` (each check maps to proved/failed; each times out at 10 s and the run at 60 s with fake timers, keeping passed checks; a destination starting with `-` or containing whitespace is rejected by the IPC schema and never reaches `ssh`; argv always has `--` before the destination; host key fingerprint shown on first use and written to `known_hosts` only after confirm; a changed key is a hard stop; a second check for the same machine is refused while one runs; "Save and finish later" stores the machine as offline); `tests/desktop/first-run-ssh-config.test.ts` (aliases parsed; `Include` followed to depth 2; a 300 KiB file is truncated at 256 KiB; `IdentityFile` values never leave the main process); `tests/desktop/first-run-ssh-diagnostics.test.ts` (output contains no private-key blocks, tokens, other hosts' IPs or home paths, and stays ≤ 64 KiB); `tests/e2e/studio/first-run-ssh.e2e.test.ts` (sshd fixture container: success, wrong key, unreachable).
- **Acceptance:** an SSH server is added from Welcome or 17.10 and opens in Studio with its first terminal.
- **Frames:** `3040:6070`, `3040:6171`, `3040:6276`, `3040:6361`, `3086:35717` (SSH branch).
- **Depends on:** C1; WS-1 machine install (existing `onInstall`).

### C3 feat(desktop): sign in later without losing local work (Wave 1)
- **Files:** `desktop/src/renderer/src/features/first-run/{SignInLater,WaitingForBrowser}.tsx`; callers switch to WS-1's per-computer attachment reset: `features/terminal-window/use-computer-terminals.ts` (lines 61, 63, 101) and `stores/runtime-transition.ts` (line 39, reached from `stores/connection.ts` on identity change), so local and SSH attachments survive sign-in and sign-out. `features/terminal/terminal-runtime.ts` itself is WS-1's change. About 10 files, 900 additions.
- **Failing tests first:** `tests/desktop/studio-sign-in-keeps-local.test.ts` (with the real attach manager: a This Mac tab keeps the same attachment across sign-in and sign-out; Matrix computers appear without remounting local tabs); `tests/desktop/first-run-waiting-for-browser.test.tsx` (code shown, reopen and copy link, Cancel returns to signed-out Studio and stops polling; code expiry shows "Code expired · Try again"); `tests/e2e/studio/sign-in-later-keeps-local.e2e.test.ts` with a stubbed device flow.
- **Acceptance:** signing in from Studio adds Matrix computers and keeps every local terminal attached.
- **Frames:** `3041:6490`, `3062:17936`, `3182:121248`; entry and return for `3182:120976`, `3182:121037`, `3182:121111`, `3182:121179`.
- **Depends on:** C1, B1; WS-1 per-computer attachment reset; WS-15 `openSignUp({ returnTo })`.

### C4 feat(studio): first agent, setup checklist, connect your machines (Wave 2)
- **Files:** `desktop/src/renderer/src/features/first-run/{FirstAgentOffer,ConnectMachines}.tsx`; `packages/ui/src/studio/shell/SetupChecklist.tsx`, `packages/ui/src/studio/model/checklist-facts.ts`; checklist mount on the empty state in both hosts. About 12 files, 1,100 additions.
- **Failing tests first:** `tests/studio/checklist-facts.test.ts` (an item ticks only from an observed fact; zero facts never shows "All set"); `tests/desktop/first-run-agent-offer.test.tsx` (only detected agents listed; install runs in a visible tab; Dismiss keeps a plain shell); `tests/e2e/studio/empty-and-checklist.e2e.test.ts`.
- **Acceptance:** the first terminal offers agents; a machine joined with `matrix join` appears as an owned computer.
- **Frames:** `3183:122875`, `3096:51410`, `3038:3943`, `3135:79191`, `3135:79721`.
- **Depends on:** C3; WS-1 agent install tab; spec 2707 owned-machine enrollment (ENG-524 stack #3544, #3560–#3564).

### C5 refactor(desktop): retire the standalone Terminal window into Studio (Wave 3)
- **Files:** delete `desktop/src/renderer/src/features/terminal-window/{TerminalWindowApp.tsx,TerminalWindowSidebar.tsx,TerminalTabBar.tsx,TerminalWindowDialogs.tsx,use-terminal-window.ts,use-terminal-machines.ts}` (about 1,650 lines) and `desktop/src/main/terminal-window/{controller.ts,window.ts}`, plus their tests; move the reused modules (spec section 13) under `features/studio/terminals/` and `credential-broker.ts`, `gateway-auth.ts` under `desktop/src/main/studio/`; the Terminal window menu item opens Studio focused on This Mac. Deleting suites under `tests/desktop/terminal*` needs WS-1's ack in the PR (WS-1 owns that prefix), with the testing-effectiveness deletion record (which retained test covers each removed assertion). About 30 files, 400 additions, 2,300 deletions.
- **Failing tests first:** `tests/desktop/studio-terminal-window-retired.test.ts` (the "Terminal window" command focuses Studio on This Mac; no second BrowserWindow is created); every journey e2e still passes.
- **Acceptance:** every capability of the Terminal window (machines, spaces filter, pane tree, previews) is reachable in Studio.
- **Depends on:** C4; WS-1 pane tree in `@matrix-os/ui/terminal-pane-tree` (exists); Hamed's approval.

## Waves and order

| Wave | Layers |
|---|---|
| 0 | A1, A2 |
| 1 | A3, A4, A5, B1–B5, C1–C3 |
| 2 | C4, B6 |
| 3 | C5, `lastSeenAt` contract follow-up |

Critical path: ENG-635 #3948/#3950/#3952 → WS-2 L2 client → B1 → B2 → B4 (also waits on WS-1 `TerminalView` per-tab computer) → WS-4 inbox. A3/A4 do not wait for WS-2: Studio code makes no API calls of its own there; it mounts today's panes and reads today's stores for the current computer, and B1 introduces `@matrix-os/client`.

Program consistency: stacks stay at ≤ 6 layers (A 5, B 6, C 5). Wave 1 holds the core WS-3 work as the program spec says; B6 and C4 sit in wave 2 and C5 in wave 3 because they depend on wave-2 workstreams (WS-4 first task, spec 2707 enrollment) or on Hamed's approval. A2 in wave 0 is the one deviation, explained in A2.

## Evidence per layer

Figma frame comparison at 1440×900 for each listed node (agent check, then human), recorded in the PR with the node ids; live captures on a preview VPS (Web Desktop, Web Canvas) and Electron on the Mac (`/mac-verify`); macOS material only on the Mac capture. Web Mobile and Native Mobile are N/A with the recorded parity exception.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering a Studio tour (rail, computers sidebar, tabs, ⌘K and shortcuts), the account-free first run on Electron, and the retired standalone Terminal window. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-3 builder (ENG-759), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_shell` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-759 and from that last layer's PR body.

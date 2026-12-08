# 2787 plan: Desktop, Canvas, Files and Browser (WS-9)

Ticket: ENG-765 (shared by all three stacks, per the repo stack rule) · Spec: `./spec.md` · Flags: `studio_v2` + `studio_v2_ws9`; kill switches `ws9_routed_browser_kill`, `ws9_file_transfer_kill` · Worktree: `../matrix-os-ws9-desktop-files-browser`

## Rules every layer follows

- **Thin vertical slice:** contract → gateway → SDK (`@matrix-os/client` module) → UI (`packages/ui`, mounted in Web and Electron) → tests. Each slice works end to end behind the flag.
  - Exception: a layer with no gateway change says so.
- **Order inside a layer:**
  1. Failing tests first, with red evidence recorded in the PR.
  2. Implement.
  3. Run `bun run typecheck`, `bun run check:patterns`, `bun run test`, `npx react-doctor@latest shell` / `desktop` / `packages/ui`, and `bun run build:shell:production` (shell layers).
  4. Compare against the Figma frames side by side.
  5. Collect live evidence: a preview VPS for Web Desktop and Web Canvas, and the Mac for Electron Desktop.
  6. Get Greptile 5/5.
  7. Hamed approves. Agents never merge.
- **Tests follow `docs/dev/testing-effectiveness.md`.** Gateway tests use the real Hono app and the real Postgres harness that existing `os-view-state` tests use; every revision, cap or uniqueness test races two independent Postgres connections. UI tests render the real `packages/ui` component with the real SDK module against an in-process gateway. Fixtures validate frames with the real consumer schema. No local replicas, no source-string or spy-only assertions. Each PR records red evidence for the fault it names.
- **Size.** Each PR stays at or under 50 files (deleted files count) and 3,000 additions (estimates below). Stacks use `gh stack` (native), at most 6 layers. Every PR body links ENG-765 and the stack.
- **Design fidelity.** Every UI PR names its Figma node ids (listed per layer below) and attaches a side-by-side capture per surface, checked by an agent, then by a human.
- **Keyboard and ⌘K.** Every action a layer adds is registered through WS-3 `registerStudioCommand` in the same layer (D-23).
- **Observability.** Each layer adds its PostHog events and error codes from the spec's Observability section; the SLO dashboard grows with the layers.
- **Zero-bug policy.** While WS-9 has an open high bug from the dev build, no new WS-9 feature layer is opened for review; the fix goes first (2 days high, 7 days low).
- **Flags.** Server routes gate with WS-2 `featureGate` (`503 unavailable` when off); renderers gate with `client.flags.get`.
- **Prerequisites before any WS-9 layer:**
  - #4039 (ENG-724) merges;
  - Hamed decides the ENG-573 stack question (spec open question 1);
  - WS-2 L1–L2 (client skeleton, OpenAPI, lint, `featureGate`) and WS-3 L1 (`packages/ui` primitives and tokens) are merged.
  - WS-9 is Wave 2 (program spec). Wave 1 WS-3 (computers store, right-panel host) and WS-5 (`chats.create`) are in by then; WS-8 and WS-14 land in parallel, and WS-11 is Wave 3. A layer whose consumer interface is missing ships with that item hidden, never stubbed.

## Ownership

**Owned exclusively by WS-9** (other workstreams don't edit these):

- **contracts:**
  - `packages/contracts/src/desktop-extras.ts`, `desktop-events.ts`, `files-api.ts`, `file-jobs.ts`, `routed-browser.ts`, `browser-library.ts` (new);
  - `packages/contracts/src/os-view.ts`: the desktop-icon, tidy, document and patch exports (`OsViewDesktopIconSchema`, `tidy*OsViewDesktopIcons`, `OsViewDocumentSchema`, `OsViewStatePatchSchema`, `rebaseOsViewStatePatch`). `OS_VIEW_MODES` at `:3` and the `otherOsViewMode` re-export belong to WS-3. Ownership is by export name, not line number.
- **client:** `packages/client/src/desktop/**`, `files/**`, `browser/**`
- **gateway:**
  - `packages/gateway/src/os-view-state/**`
  - `packages/gateway/src/server/file-routes.ts`
  - `packages/gateway/src/file-*.ts`, `files-tree.ts`, `file-search.ts`, `trash.ts`, `git-versioning.ts`
  - new: `packages/gateway/src/files/**`, `file-jobs/**`, `file-transfer/**`, `browser-route/**`, `browser-library/**`, `apps-created/**`
  - `packages/gateway/src/server/ws9-routes.ts` (new)
  - `packages/gateway/src/browser-lab/**` and `shared-browser/**`, only the event mapping in C4
- **platform:** `packages/platform/src/computer-gateway-origin.ts` (new)
- **ui:** `packages/ui/src/desktop/**` (new), `packages/ui/src/files/**`, `packages/ui/src/browser/**`, `packages/ui/src/browser-app/**` (new)
- **Electron:**
  - `desktop/src/renderer/src/features/desktop-shell/**`, `features/files/**`, `features/browser/**`
  - `desktop/src/main/browser-router/**` (new)
  - `desktop/src/main/files/local-files-provider.ts`, `transfer-relay.ts` (new)
  - `desktop/src/main/embeds/browser-*.ts`
  - `desktop/src/shared/ws9-ipc-contract.ts` (new)
  - `desktop/src/main/ws9-main.ts` (new)
  - `desktop/src/preload/browser-annotate.ts` (new)
- **shell:**
  - `shell/src/components/desktop/**`, `file-browser/**`, `canvas/**`, `preview-window/**`, `launchpad/**`
  - `shell/src/components/browser-app/**` (new)
  - `shell/src/components/RemoteBrowserView.tsx`, `BrowserLabView.tsx`
- **tests:**
  - `tests/{contracts,gateway,ui,desktop,shell,platform}/ws9-*`
  - `tests/e2e/ws9/**`, `tests/perf/ws9/**`
  - `spikes/ws9-*` (throwaway branch only)

**Shared files, touched only additively** (single-line mounts or exports):

| File | What WS-9 adds |
|---|---|
| `packages/contracts/src/index.ts` and `packages/contracts/package.json` | one export line per module |
| `packages/client/src/index.ts` and `package.json` (WS-2) | three namespace lines |
| `packages/ui/src/index.ts` and `packages/ui/package.json` | `./desktop`, `./files`, `./browser-app` subpaths |
| `packages/gateway/src/server.ts` | one `registerWs9Routes(...)` line, because the file is already 1,970 lines |
| `packages/platform/src/main.ts` | one mount line |
| `desktop/src/main/index.ts` | one `registerWs9Main(...)` line |
| `desktop/src/shared/ipc-contract.ts` | one spread of `WS9_IPC` |
| `shell/src/components/Desktop.tsx` (1,405 lines) and `canvas/CanvasWindow.tsx` | one resolver line each, via `desktop/ws9-builtins.tsx`; no behavior is added to `Desktop.tsx` |
| `shell/src/components/AppViewer.tsx` | removes the `__browser__` branch (`:170-173`, `__cloud-desktop__` stays) and turns `:177` into the `browser-lab` redirect |
| `packages/gateway/src/server/app-management-routes.ts` | none: WS-8 owns uninstall and retention (spec 2786 R-MY-4) |
| `packages/gateway/src/app-runtime/manifest-schema.ts` | none directly: `availability: { flag }` lands through the WS-2 contract PR; WS-9 only reads it in the launcher |
| `packages/client/src/errors.ts` (WS-2) | WS-9's codes, through the WS-2 contract PR |
| WS-15's settings section registry | one `registerSettingsPage` line for `BrowserSettingsSection` |
| WS-3's registries | one `registerRightPanelTab` line each for Files, Search and Browser preview; `registerStudioCommand` lines per layer |

## Spikes (run during program Wave 1, before WS-9's Wave 2 layers; throwaway branch, nothing merged)

**S-RB (program spike 1): the routed proxy fails closed.**

- Setup:
  - an Electron partition with `setProxy socks5 + <-loopback>`;
  - a main-process SOCKS5 server;
  - a WS carrying the traffic to a preview VPS egress.
- Pass when:
  - an IP check shows the VPS IP;
  - the VPS's `localhost:3000` loads;
  - a WebRTC leak test shows no Mac IP;
  - killing the WS gives an error page and zero direct requests (a canary on the Mac's LAN);
  - added latency is ≤ RTT + 50 ms;
  - a plain `curl --socks5` / `curl -x` from another local process to the listener is refused (pick the HTTP CONNECT + `login` credential design or the peer-check design from spec "Routed egress");
  - a rebinding hostname that resolves to `169.254.169.254` on the second lookup is still denied (DNS pinning).

**S-T1: ticket-authenticated pull between gateways through `app.matrix-os.com/vm/<handle>`.**

- Pass when a 1 GB file resumes with `Range` after a kill.
- If it fails, B5 ships relay-only and the spec records it.

---

## Stack A `ws9-desktop` (Wave 2)

### A1 `feat(desktop): shared app and desktop context menus`

- **Frames:** 35.2 `3149:102950` (without Uninstall/Share), 35.3 `3149:103170`.
- **Files:**
  - `packages/contracts/src/desktop-extras.ts` (preferences + iconMeta only)
  - `packages/gateway/src/os-view-state/{repository,routes}.ts` (`desktop_extras` column, `include=desktopExtras`, patch)
  - `packages/client/src/desktop/index.ts`
  - `packages/ui/src/desktop/{AppContextMenu,DesktopBackgroundMenu,desktop-menu-model,GetInfoDialog,index}.ts(x)`
  - `desktop/.../desktop-shell/{DesktopIconGrid,DesktopBackgroundMenu,DesktopTaskbar,DesktopLaunchpad,use-desktop-icon-actions}.tsx`
  - `shell/src/components/desktop/{WebDesktopSurface,DockIcon,use-web-desktop-tidy,DesktopDockControls}.tsx`
  - tests

  About 30 files, 1,900 additions.
- **Failing tests first:**
  - `tests/gateway/ws9-os-view-desktop-extras.test.ts`:
    - GET without `include` parses with the v1 strict `OsViewStateResponseSchema` (old-client compatibility);
    - two connections PATCH extras at the same base revision: exactly one wins, the other gets 409;
    - a `desktop_extras` write bumps the shared revision;
    - with `studio_v2_ws9` off, `include=desktopExtras` and `patch.desktopExtras` answer `503 unavailable`, and the v1 document path still works.
  - `tests/ui/ws9-desktop-menu-model.test.ts`:
    - Install to Mac appears only with `capabilities.installToMac`;
    - Uninstall and Share are hidden without their interfaces;
    - the item order matches Figma.
  - `tests/desktop/ws9-desktop-icon-menu.test.tsx` and `tests/shell/ws9-web-desktop-menu.test.tsx`: right-click → Rename → the app's name is changed on the in-process gateway and the icon label updates; Sort by Kind → icons reorder after one persisted patch; Undo restores the persisted positions; ⇧F10 opens the menu with focus on the first item.
  - e2e: `desktop-app-menu`, `desktop-background-menu`. Perf: `menu-latency.perf`.
- **Acceptance:**
  - Both menus are identical on Web Desktop, Web Canvas and Electron Desktop.
  - The old hand-rolled menus are deleted (`DesktopIconGrid.tsx:129-148`, `WebDesktopSurface.tsx:227-251`, `DockIcon.tsx:85-138`).
  - Menus paint in under 50 ms.
- **Depends on:** WS-2 `client.computer(slot)`, `featureGate` and `client.flags.get`; WS-3 `clientFor(computerId)`, `ComputerDirectory.primaryComputerId()` (the `desktop` client always targets the primary computer) and the `packages/ui` `Menu`/`ContextMenu` and `Dialog` primitives.

### A2 `feat(desktop): folders, stack preview and shortcuts`

- **Frames:** 35.4 `3149:103363`, L7.3 `3184:126741` (inline-name new folder), `Desktop/Folder` `3180:146083` (all 26 variants), `Desktop/Folder popover` `3180:146116`.
- **Files:**
  - `desktop-extras.ts` (folders, aliases)
  - `os-view-state/repository.ts`: folder membership wins over `desktop.icons`; dedupe on read
  - `packages/client/src/desktop/{folders,favorites,dock}.ts` (`dock.pin|unpin` over `pinnedApps`, D-22)
  - `packages/ui/src/desktop/{DesktopFolderTile,DesktopFolderPopover,DesktopAliasTile,folder-drag}.tsx`
  - Electron `DesktopIconGrid.tsx`, `DesktopTaskbar.tsx`
  - Web `WebDesktopSurface.tsx`, `DesktopDockControls.tsx`
  - tests

  About 24 files, 2,000 additions.
- **Failing tests first:**
  - Gateway: cap of 64 folders / 64 items; an alias path with `..` → 400; an app present in both a folder and `icons` renders once.
  - UI:
    - a drop 10 px outside the tile still enters the folder (coyote);
    - 5 apps render a 3×3 grid;
    - rename is optimistic, and a 409 keeps the local name with "Keep mine / Use theirs";
    - an alias to a missing path says "Not found on <computer>";
    - an empty folder renders the empty variant, not a 2×2 grid;
    - Esc on a new, unnamed folder removes it (D-20).
  - `desktop.favorites()` returns the same records the Desktop renders (the contract WS-3 consumes).
  - e2e: `desktop-folders-aliases`.
- **Acceptance:** drag in/out, the popover grid, and dock aliases match on both clients; WS-3 can read favorites.
- **Depends on:** WS-3 computers store and `StudioComputerIdSchema` (alias computer chip). Produces `desktop.favorites()` for WS-3.

### A3 `feat(desktop): new app icons with badge and Undo`

- **Frames:** 35.1 `3149:102858`, L7.2 `3184:125891` (the landing), L6.8 `3185:131478` (D-18 nothing-open hint), and the D-10 "New app" item. Produces `desktop.icons.placeNew({path, badge, undoMs})` for WS-8 and WS-7, and the Web Canvas launcher badge (D-9).
- **Files:**
  - `packages/contracts/src/desktop-events.ts` (`apps.created`)
  - `packages/gateway/src/apps-created/watcher.ts`
  - `os-view-state/agent-tools.ts`: placement plus `iconMeta.badge`
  - `server/ws9-routes.ts`, plus the one-line `server.ts` mount
  - `packages/client/src/desktop/events.ts`
  - `packages/ui/src/desktop/AddedToDesktopToast.tsx`
  - Web: the `ShellNotificationStack` hookup in `desktop/useDesktopBootstrap.ts`
  - Electron: `desktop-shell/NativeDesktopShell.tsx`
  - tests

  About 18 files, 1,200 additions.
- **Failing tests first:**
  - Writing `apps/demo/matrix.json` into a temp home emits exactly one `apps.created` and one placement with `badge:"new"`.
  - Undo within 5 s removes the icon, and the app stays.
  - The first open clears the badge.
  - Two concurrent creations never collide in a slot (revision retry).
  - The watcher drains on shutdown.
  - A gateway restart inside the 5 s window neither duplicates the icon nor loses it.
  - On Web Canvas, the new app's launcher tile carries the badge.
  - New app opens WS-14's overlay when present, else a Chat through `chats.create({intent: "build-app"})`.
  - e2e: `desktop-new-app-undo`, `desktop-nothing-open`.
- **Acceptance:** the toast appears through the shared notification host on Web and the Electron equivalent; New app opens the agent.
- **Depends on:** WS-14 `openMatrixAgent({ prefill })` or WS-5 `chats.create` (the New app item is hidden only when both are missing); WS-2 event stream.

### A4 `feat(desktop): uninstall, share, launcher Org apps tab and teleport view`

- **Frames:** 35.2 `3149:102950` (Uninstall/Share), 8.5 `3074:26423`, A.3 `3145:92895`; also D-19, the view-only Desktop for WS-11 teleport, and D-16 manifest `availability.flag` gating.
- **Files:**
  - `packages/ui/src/desktop/{LauncherTabs,ViewOnlyDesktop}.tsx`
  - `shell/src/components/launchpad/**`
  - `desktop/.../desktop-shell/DesktopLaunchpad.tsx`
  - `desktop-menu-model.ts`
  - tests

  About 18 files, 1,200 additions. No gateway change: this layer consumes WS-8 and WS-11, and reads `availability.flag` from the manifest list.
- **Failing tests first:**
  - The Uninstall dialog shows WS-8's data-retention copy (open question 10 settles whether it says 30 days).
  - An app whose `availability.flag` is off for the owner is not listed in the launcher.
  - Uninstall from the icon menu opens WS-8's `UninstallDialog`, and the icon stays until `store.installed.uninstall` confirms; WS-8's 5 s Undo puts it back.
  - A failed uninstall keeps the icon (no state cleared before the server confirms).
  - The registration slot stays hidden without WS-11. A registered locked Org app opens its request flow.
  - Launcher keyboard focus shows the raised tile.
  - The view-only Desktop rejects drag and menus, and renders another computer through `clientFor`.
  - e2e: `launcher`.
- **Depends on:** WS-8 `store.installed.uninstall` and `UninstallDialog`; WS-2's manifest `availability` field.
- **Wave:** late Wave 2. A4 ships the launcher and teleport host mounts. WS-11 registers its content in its later layers. Share and Org apps stay hidden until those producers are present.

### A5 `feat(desktop): Studio-foundation Desktop chrome, windows and full screen`

- **Frames:** 8.1 `3063:18753`, 8.2 `3063:18884`, 8.3 `3063:19229`, 9.4 `3075:26555`, 9.5 `3075:26726`, 8.8 Dark `3064:25104` (D-21).
- **Files:**
  - `packages/ui/src/desktop/{DesktopWindowChrome,ComputerChip,use-fullscreen}.tsx`
  - Electron `desktop-shell/{OSWindow,SurfaceChrome,DesktopBackground,DesktopSurfaceFrame}.tsx`
  - Web `desktop/{DesktopWindow,TrafficLights,WebDesktopHeader,WebDesktopSurface}.tsx`
  - tests

  About 20 files, 1,500 additions. No gateway change (UI-only, still a full slice of user value).
- **Failing tests first:**
  - The focused window has the strong-border token; the others recede.
  - Full screen hides the top bar and dock, the hairline reveals the dock, and Esc exits.
  - Photo wallpaper → label shadow on; calm → off.
  - Dark theme switches every Desktop surface to the dark tokens with no hard-coded colour (computed styles resolve to `@matrix-os/brand/studio` variables).
  - Reduced motion skips transitions.
  - e2e: `desktop-home`, `desktop-fullscreen`, `desktop-dark`.
- **Depends on:** WS-3 tokens (`@matrix-os/brand` Studio foundations).

### A6 `feat(canvas): project groups and view switching that keeps state`

- **Frames:** 8.4 `3064:19635`, 8.6 `3064:20248`, 8.7 `3064:27136`, 8.9 Dark Canvas `3064:25235`; C-2.
- **Files:**
  - `shell/src/components/canvas/{CanvasGroup,CanvasToolbar,CanvasMinimap,CanvasRenderer}.tsx`
  - `shell/src/stores/canvas-groups.ts` (shared additive: the store is WS-9's area)
  - Electron `desktop-shell/{DesktopWorkspacePlane,DesktopHeaderTabs}.tsx`
  - `packages/ui/src/desktop/CanvasBackgroundMenu.tsx`
  - the top-bar mount of WS-3's `ViewSwitcher`
  - tests

  About 20 files, 1,400 additions.
- **Failing tests first:**
  - Each group label shows project, computer and live status.
  - Arrange groups is undoable.
  - Desktop → Studio → Desktop keeps the same chat id, terminal ref, scroll position and agent status.
  - ⌃⌘1–3 switch views.
  - Canvas on dark draws dots at `border-strong` and dashed group outlines (8.9).
  - e2e: `view-switch-keeps-state`, `canvas-groups`, the Web Canvas half of `desktop-dark`.
- **Depends on:** WS-3 `ViewSwitcher` and its tab model; WS-2 view registry.

---

## Stack B `ws9-files` (Wave 2)

### B1 `feat(files): multi-computer Files explorer`

- **Frames:** 36.1 `3151:102837` (list + sidebar + path bar), 36.8 `3151:105317`.
- **Files:**
  - `packages/contracts/src/files-api.ts`
  - `packages/gateway/src/server/file-routes.ts`:
    - Zod replaces the `parseJson<T>` casts at `:211-268`;
    - async `fs/promises` replaces the sync I/O at `:313-375` and `:427-438`;
    - a 64 KiB `bodyLimit` replaces the shared 10 MiB `fileBodyLimit` on JSON mutations (`:73`; `PUT /files/*` keeps 10 MiB);
    - `cursor`/`limit` on list.
  - `packages/client/src/files/{index,list}.ts`
  - `desktop/src/main/files/local-files-provider.ts`, `desktop/src/shared/ws9-ipc-contract.ts`, `desktop/src/main/ws9-main.ts`, the one line in `desktop/src/main/index.ts`
  - `packages/ui/src/files/{FilesExplorer,FilesSidebar,FilesPathBar,FilesListView,files-store,selection-model,entry-drag,file-presentation,FilesStates}.tsx`: `selection-model`, `entry-drag` and `file-presentation` are ported from #3655/#3656
  - mounts behind the flag: Electron `features/files/FilesWorkspace.tsx`, Web `file-browser/FileBrowser.tsx`
  - tests

  About 40 files, 2,800 additions: the tightest layer. If the count goes over 50 files or 3,000 additions, the This Mac provider (`local-files-provider.ts`, its IPC and tests; about 6 files, 500 additions) moves to B2 with its tests, and This Mac stays hidden in B1.
- **Failing tests first:**
  - Gateway:
    - `POST /api/files/rename` with `{from: 1}` → 400 (today it is cast), and nothing on disk changes;
    - a 100 KiB JSON body to `POST /api/files/mkdir` → 413;
    - while a large `GET /files/<big file>` streams, a concurrent `GET /api/files/stat` on the same gateway still answers within its budget (the user-visible fault sync I/O causes). The sync calls themselves are caught by `check:patterns` §5, not by a spy;
    - list pages 500 at a time with a cursor, and a tampered cursor → 400.
  - Electron: `local-files:list` for `~/.ssh` → `no_access`; paths outside home → `no_access`.
  - UI:
    - the sidebar lists each computer from WS-3 with live dots;
    - an offline computer shows cached rows, dimmed;
    - an SSH-only computer shows F-14;
    - the skeleton never appears before 150 ms;
    - 10k rows stay virtualized (≤ 60 rendered).
  - e2e: `files-browse`, `files-states`. Perf: `folder-switch.perf`, `list-10k.perf`, gateway `list-1k.bench`.
- **Acceptance:** one component on all three surfaces, and switching computers never re-binds the global `runtimeSlot`.
- **Depends on:** WS-2 `client.computer(slot)`; WS-3 `clientFor(computerId)`, `useStudioComputers()`, `VirtualList`, `EmptyState`.

### B2 `feat(files): column, icon and gallery views, Quick Look, previews and versions`

- **Frames:** 36.2 `3151:103150`, 36.3 `3151:103505`, 36.7 `3151:105013`.
- **Files:**
  - `packages/gateway/src/files/versions-routes.ts` (wires `createFileHistory` from `git-versioning.ts:171`: list, read, restore)
  - `files-api.ts` (version schemas)
  - `packages/client/src/files/versions.ts` (`files.versions.list|read|restore`, the names WS-10 consumes)
  - `packages/ui/src/files/{ColumnView,IconView,GalleryView,QuickLook,CsvTable,GetInfoPanel,view-preferences}.tsx`
  - `packages/ui/src/files/FilePreviewContent.tsx` (extended for CSV, audio, video)
  - tests

  About 26 files, 2,200 additions.
- **Failing tests first:**
  - History restore with a non-hex commit → 400.
  - Restore creates a new commit (undoable).
  - A non-git home returns an explicit "No versions yet", never an empty "versions" success.
  - A CSV over 5,000 rows shows "Showing first 5,000".
  - Space opens and closes Quick Look; the arrow keys move it.
  - The view preference LRU caps at 500.
  - e2e: `files-quicklook-previews`. Perf: `quicklook.perf`.

### B3 `feat(files): right-click menu, tags, recents, compress, batch rename`

- **Frames:** 36.6 `3151:104551`; the F-12 preview actions; F-17 (`files.trash.list({ext})`, `files.moved`).
- **Files:**
  - `packages/gateway/src/files/{tags-repository,recents-repository,files-ws9-routes,moved-events}.ts`
  - `packages/gateway/src/file-jobs/{repository,runner,archive,extract,batch-rename}.ts`
  - `packages/contracts/src/file-jobs.ts`
  - `server/ws9-routes.ts`
  - `packages/client/src/files/{tags,recents,jobs}.ts`
  - `packages/ui/src/files/{FileContextMenu,BatchRenameDialog,TagsMenu,OpenWithMenu}.tsx`
  - tests

  About 34 files, 2,700 additions.
- **Failing tests first:**
  - Extract:
    - a zip containing `../evil` is rejected;
    - a zip with a symlink entry is rejected;
    - 101:1 expansion is rejected.
  - Batch rename: a crash after 3 of 5 renames rolls back the 3 on boot (journal).
  - Tags follow a rename in the same handler.
  - Recents trim to 200 inside one transaction; two connections inserting concurrently never leave 201 rows.
  - A fifth concurrent job start for one owner is refused (the advisory-lock cap), from two connections at once.
  - A rename emits exactly one `files.moved {from, to}` after the filesystem change commits, and none when it fails.
  - `files.trash.list({ext: "docx"})` returns only `.docx` entries.
  - Trash undo works within 5 s.
  - Open with VS Code is offered only for Electron This Mac.
  - e2e: `files-menu`.
- **Depends on:**
  - WS-1 `terminals.run({ computerId, cwd, focus })`;
  - WS-5 `chats.create({ context })`;
  - the WS-11 share flow (`ShareLinkSource`; Wave 3, so Share link… stays hidden until then).

  Each item is hidden when its interface is absent.

### B4 `feat(files): search every computer and smart folders`

- **Frames:** 36.4 `3151:103846`.
- **Files:**
  - `packages/gateway/src/files/saved-searches-repository.ts` + routes
  - `packages/client/src/files/search-all.ts` (fan-out, 3 s per computer, `AbortSignal.any`)
  - `packages/ui/src/files/{SearchAllResults,SmartFolderRow}.tsx`
  - tests

  About 16 files, 1,300 additions.
- **Failing tests first:**
  - With 3 fixture gateways, one hangs: results from the other two arrive, and the hung one says "timed out".
  - 0 online computers → "No computers could be searched".
  - A saved search is revision-checked (409 on a stale write).
  - Org drive results carry their source.
  - e2e: `files-search-smart-folders`. Perf: `search-first-result.perf`.

### B5 `feat(files): copy and move between computers`

- **Frames:** 36.5 `3151:104182`.
- **Files:**
  - `packages/contracts/src/file-jobs.ts` (transfer)
  - `packages/gateway/src/file-transfer/{exports-repository,source-routes,import-runner,temp-sweeper,conflicts}.ts`
  - `packages/platform/src/computer-gateway-origin.ts`, plus the one mount line
  - `desktop/src/main/files/transfer-relay.ts`
  - `packages/client/src/files/transfer.ts`
  - `packages/ui/src/files/{TransferPanel,ConflictDialog}.tsx`
  - tests

  About 32 files, 2,800 additions.
- **Failing tests first:**
  - The ticket:
    - is refused after 15 min without a read, after 24 h in total, after `3 × entries + 32` reads, and from the wrong destination;
    - lets a job of 1,000 entries (well over 32) finish in one ticket, including one `Range` resume per entry for a tenth of them;
    - when exhausted, pauses the job, and Retry mints a new ticket that copies only the unconfirmed entries;
    - is compared in constant time;
    - is never accepted in a query string.
  - The source origin comes from the platform; a client-supplied origin is ignored; a platform answer outside the allowed origin pattern, or a source that redirects, fails the job with `no_access`.
  - Killing the destination mid-entry resumes with `Range`, and the final hash matches.
  - A move deletes the source only after every entry is confirmed; a partial failure leaves the source intact.
  - A conflict with "Apply to all" resolves N entries.
  - A conflict waiting more than 30 min → an item from the `files-jobs` `InboxSource`; after 24 h → expired, and the temp dir is removed.
  - The temp sweeper skips symlinks.
  - A job with no progress write for 60 s is marked `stalled`, resumed once, then failed.
  - The kill switch (`MATRIX_WS9_FILE_TRANSFER=off` or the flag) returns `503 unavailable`, and a running job pauses instead of corrupting the destination.
  - e2e: `files-transfer-conflict`.
  - In the real move path, edit an already-copied source and add a new child before cleanup. Confirm the destination copy exists, the newer source bytes and new child survive, and the move reports the source conflict.
- **Depends on:** S-T1 outcome; the WS-4 `InboxSource` interface; the WS-3 computer kind from `StudioComputerIdSchema` (choosing relay vs direct).

### B6 `feat(files): Studio right-panel Files and Search tabs, and legacy Files removal`

- **Frames:** 3b.6 `3037:2100` (F-15), 3b.14 `3062:16715` (F-16), 36.8 `3151:105317` (the panel uses the same rows).
- **Files:**
  - `packages/ui/src/files/{index,FilesPanelTab,ProjectSearchPanel}.tsx` (`FilesExplorer variant="panel"` with git M/A markers; the Search tab)
  - `packages/gateway/src/files/text-search.ts` (`rg` with `--`, size limits, 3 s deadline, 2,000-match cap) behind the existing search route
  - two `registerRightPanelTab` lines in each host
  - deletes the legacy Electron and Web files listed in spec "Dead code removed", after an importer scan
  - the `desktop-files-redesign` flag code, if merged
  - test migration notes
- **Failing tests first / proof:**
  - The panel variant shows the same rows and menus as the window for the same folder (rendered rows and menu items compared, through the real model).
  - Search: a regex `(a+)+$` against a 1 MB line returns within the deadline; a pattern starting with `--` is searched literally, not run as a flag; Enter on a match opens the file at that line through `studio.openTab`; 2,001 matches show "Showing first 2,000".
  - Each deleted file has a coverage-equivalence record: an old test, mapped to the new test that covers the same fault.
  - e2e: `studio-right-panel-files-search`. Perf: `panel-search.perf`.
- **Acceptance:** about 45 files including deletions, about 1,400 counted additions. There is exactly one Files implementation.
- **Depends on:** WS-3 `registerRightPanelTab` and `studio.openTab` (WS-3 A5, Wave 1).

---

## Stack C `ws9-browser` (C1–C4 Wave 2; C5–C6 Wave 3)

### C1 `feat(browser): one Browser app, streamed on Web and Electron`

- **Frames:** 37.3 `3158:149308`, 20.5 `3114:63068`, L6.5 `3185:129585` (new tab), and 20.2 `3114:61084` (picker with the explicit Streamed option). Adds `registerBuiltinSurface` for WS-7 `__brain__`, WS-6 `__rabbits-world__` and WS-12 windows.
- **Files:**
  - `packages/contracts/src/routed-browser.ts` (tab schema)
  - `packages/client/src/browser/{index,tabs,stream}.ts` (`tabs.open`, `stream.open`)
  - `packages/ui/src/browser-app/{BrowserApp,BrowserTabStrip,ViaChip,UrlBar,OpenOnPicker,StreamedTab,index}.tsx` (reuses `packages/ui/src/browser/BrowserSurface.tsx`)
  - `shell/src/components/desktop/ws9-builtins.tsx`, plus one line each in `Desktop.tsx` and `CanvasWindow.tsx`, and the `AppViewer.tsx` redirect
  - deletes `shell/src/components/BrowserLabView.tsx`
  - Electron `features/browser/{BrowserTab,SidebarBrowser}.tsx` moved onto `BrowserApp`
  - `desktop/src/main/browser-router/tab-store.ts` (replaces the `localStorage` keys)
  - deletes `features/browser/help-navigation.ts`
  - tests

  About 30 files, 2,300 additions.
- **Failing tests first:**
  - `__browser__` and `apps/browser/index.html` no longer reach `AppViewer` in either renderer (today they do, through `remoteBrowserSurfaceForPath`); `__cloud-desktop__` still opens `RemoteBrowserView`.
  - Web lists only streamed tabs, and only for computers with a browser runtime; others show "Streamed browser isn't available on <computer>".
  - Electron tab store is capped at 50 and validated by Zod; an existing `matrix.desktop.browser.session.v1` session migrates once and the key is removed.
  - The `browser-lab` slug opens the Browser app.
  - A surface registered through `registerBuiltinSurface` renders in both `Desktop.tsx` and `CanvasWindow.tsx`.
  - e2e: `browser-streamed-web`, `browser-new-tab`.
- **Depends on:** WS-3 `useStudioComputers()`.

### C2 `feat(browser): routed tabs per computer that fail closed`

- **Frames:** 20.1 `3114:60446`, 20.6 `3114:63688`, and 20.2 `3114:61084` (routed).
- **Files:**
  - `packages/gateway/src/browser-route/{tickets,egress-policy,route-server,routes}.ts`
  - `server/ws9-routes.ts`
  - `routed-browser.ts` (frames)
  - `desktop/src/main/browser-router/{router,partitions,socks-server,route-client}.ts`
  - `ws9-ipc-contract.ts`
  - `packages/ui/src/browser-app/RouteStates.tsx`
  - `packages/client/src/browser/route.ts`
  - tests

  About 30 files, 2,700 additions.
- **Failing tests first:**
  - Egress policy:
    - `169.254.169.254`, `[fd00:ec2::254]`, port 25 and the gateway's own port → denied;
    - `10.0.0.5:3000` and `127.0.0.1:5173` → allowed.
  - The ticket is single use, expires in 60 s, and is refused in the URL; a socket that sends no ticket within 5 s is closed.
  - An org member's or api-token principal's ticket request → 401/403.
  - A malformed or 65 KiB frame closes the socket with a generic error.
  - A hostname that resolves to `169.254.169.254` on its second lookup is still denied (pinned address).
  - Another local process connecting to the Mac listener without the partition's credential is refused.
  - Partition proxy config contains `<-loopback>` and no `DIRECT`.
  - Killing the WS mid-load → state `route_lost`, and the canary sees 0 direct requests.
  - WebRTC policy is `disable_non_proxied_udp`; UDP ASSOCIATE is refused.
  - This Mac keeps `persist:browser` (cookies survive the upgrade).
  - Status waits 800 ms before "Reconnecting".
  - Caps are enforced (256/session, 50 new/s).
  - The registry drains on shutdown: each socket gets a `close` frame, and the tab shows "Route lost", never a direct load.
  - The kill switch (`MATRIX_WS9_ROUTED_BROWSER=off` or the flag) answers `503 unavailable`; open routed tabs go to "Route lost".
  - e2e: `browser-routed`, `browser-fail-closed`. Perf: `routed-overhead.perf`, the Electron cold-start check.
- **Depends on:** S-RB pass (including the listener design); WS-2 scope `browser.route`, `capabilities.routedBrowser`.

### C3 `feat(browser): file:// on the routing computer, a via-aware devtools panel and the right-panel preview`

- **Frames:** 20.4 `3114:62433`, 37.1 `3149:103489`, 3b.15 `3062:17329` (B-14).
- **Files:**
  - `desktop/src/main/browser-router/{file-protocol,network-log}.ts`
  - `packages/ui/src/browser-app/{NetworkPanel,FileDirectoryView,BrowserPreviewPanelTab}.tsx`
  - `packages/client/src/browser/network.ts`
  - one `registerRightPanelTab` line in each host
  - tests

  About 18 files, 1,500 additions. No gateway change: it uses B1's files API, read-only, and C1/C2 tabs.
- **Failing tests first:**
  - `file:///etc/shadow` on the routing computer → no_access (the gateway's `resolveWithinHome`).
  - `file://` never reads the Mac's disk for a remote-routed tab.
  - The network log ring caps at 500 and every entry shows "via <computer>".
  - Open full DevTools opens a detached Chromium devtools window.
  - Opening a port from the 17.3 status segment shows it in the right-panel preview, routed on Electron and streamed on Web; ⌘↵ promotes it to a full tab with the same URL and computer.
  - e2e: `browser-file-view`, `studio-right-panel-browser-preview`.
- **Depends on:** B1 (Stack B) for `files`; WS-3 `registerRightPanelTab` and the 17.3 ports segment.

### C4 `feat(browser): agent tabs with Observe and Take control`

- **Frames:** 20.3 `3114:61836`, 5.8 `3065:21158` (teleport into the agent's browser, observe-only by default).
- **Files:**
  - `packages/gateway/src/browser-route/agent-tabs.ts` (maps `SharedBrowserState` to the `browser.tab` event)
  - `browser-lab/routes.ts` (one emit hook)
  - `packages/client/src/browser/control.ts`
  - `packages/ui/src/browser-app/{AgentTabBanner,TakeControlButton}.tsx`
  - tests

  About 14 files, 1,000 additions.
- **Failing tests first:**
  - Take control → broker phase `paused`/`human`, and the agent's next action is rejected.
  - Hand back → `resuming`.
  - Two surfaces watching the same tab see one ordered phase sequence (linearizability).
  - Stale revisions are ignored.
  - e2e: `browser-agent-control` (Web and Electron).
- **Depends on:** none new; it uses the existing broker. Produces the take-over pane WS-6 FR-18 opens through `browser.stream.open`.

### C5 `feat(browser): library, profiles and Settings → Browser` (Wave 3)

- **Frames:** 37.2 `3149:103693`, 20.7 `3114:64281`.
- **Files:**
  - `packages/contracts/src/browser-library.ts`
  - `packages/gateway/src/browser-library/{repository,routes}.ts`
  - `desktop/src/main/browser-router/{history-recorder,downloads,profiles}.ts`
  - `packages/client/src/browser/library.ts`
  - `packages/ui/src/browser-app/{LibraryPanel,BrowserSettingsSection}.tsx`
  - the WS-15 registry line
  - tests

  About 28 files, 2,400 additions.
- **Failing tests first:**
  - History upsert caps at 10k, and the 90-day TTL sweep runs.
  - A download records its computer and path.
  - "Clear data" asks for confirmation and clears only that partition.
  - Profile settings are revision-checked.
  - Download location "routing computer" uploads through B1 `files` and shows the progress panel.
  - e2e: `browser-library`, `browser-settings-profiles`.
- **Depends on:** WS-15 `registerSettingsPage` (the `SettingsSectionRegistry`).

### C6 `feat(browser): password-manager extensions, annotate and design mode` (Wave 3)

- **Frames:** 34.14 `3148:95570`, 17.7 `3086:34680` (design mode), 5.8 `3065:21158` (design mode on a streamed tab).
- **Files:**
  - `desktop/src/main/browser-router/extensions.ts`
  - `desktop/src/preload/browser-annotate.ts`
  - `packages/gateway/src/browser-route/design-pick.ts` (element pick on a streamed tab through the broker's existing `cdp-dom.ts`)
  - `packages/ui/src/browser-app/{ExtensionsMenu,AnnotatePopover,DesignModeOverlay}.tsx`
  - `packages/client/src/browser/annotate.ts`
  - tests

  About 20 files, 1,700 additions.
- **Failing tests first:**
  - Extension install needs an owner-session confirmation dialog (no WS-4 policy API exists; 2780 interfaces.md).
  - An extension loads only into its computer's partition.
  - The annotation payload carries the URL, selector (≤ 1 KB) and a cropped image (≤ 1 MB), validated by Zod.
  - The annotate preload runs in an isolated world, with no page access to IPC.
  - Design mode shows the hovered element's tag and size, and the sent payload carries computed styles; on a Web streamed tab the pick comes from the broker's CDP DOM snapshot.
  - The popover says the note and screenshot go to the chosen agent's model provider before Send.
  - e2e: `browser-extensions-annotate` (Electron; annotate also on Web Desktop streamed).
- **Depends on:**
  - owner-session confirmation (no WS-4 policy API);
  - WS-5 `chats.create` / `chat.send` (attachment kind `browser-annotation`, added through the WS-2 contract PR);
  - Hamed's answer on which password managers (open question 4).

## Merge order and dependencies at a glance

1. Spikes (during program Wave 1): S-RB and S-T1, with results recorded in the spec.
2. Wave 2 (program wave for WS-9):
   - Stack A: A1 → A2 → A3 → A5 → A6 merge in Wave 2. A4 follows A6 and the WS-8 install interfaces in late Wave 2. WS-11 registers into A4 in Wave 3.
   - Stack B: B1 → B2 → B3 → B4 → B5 → B6.
   - Stack C: C1 → C2 → C3 → C4.
   - The stacks are independent of each other except that C3 and C5 consume B1's `files` client, so C3 waits for B1 to merge.
3. Wave 3: C5 and C6 on top of Stack C (6 layers total); a standalone PR (ENG-765) for the `desktop_extras` → `document.schemaVersion 2` contract step once the minimum Electron version reads `desktopExtras`; and the WS-2 CLI (`matrix files`, `matrix browser open --via`) on top of WS-9's SDK.
4. After each wave: quality week, then a recorded walkthrough of every `tests/e2e/ws9` journey on Web Desktop, Web Canvas and Electron Desktop.
5. Merges go through `gh stack merge` after Greptile 5/5 and Hamed's approval; agents never merge.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering Desktop and Canvas, Files (folders, versions, Trash, transfers between computers), and the routed and streamed Browser. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-9 builder (ENG-765), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_ws9` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-765 and from that last layer's PR body.

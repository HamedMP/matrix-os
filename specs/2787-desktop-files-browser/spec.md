# 2787: Desktop, Canvas, Files and Browser (Studio v2 WS-9)

Status: Draft · Owner: Hamed · Ticket: ENG-765 (parent ENG-756; folds in ENG-573, ENG-724, ENG-353, ENG-661, ENG-491/492) · Flags: `studio_v2` + `studio_v2_ws9` (server: WS-2 `featureGate`; client: WS-2 `client.flags.get`) · Program: `specs/2780-studio-v2-program` · Figma `USFVlYYFZ3WKJBAzFZSceC`, sections 50, 70, 71, the 03 Components `Desktop/Folder` board (3180:146082), the two Desktop/Canvas dark frames in section 54, and the right-panel and design-mode frames in J5 that WS-3 (spec 2781 R41) assigns to WS-9

## Goal and users

People who run agents across several computers need the calm views (Web Desktop, Web Canvas, Electron Desktop) to be as capable as Studio:

- a Desktop with folders, full right-click menus and tidy;
- one Files app that sees every computer;
- one Browser app whose tabs go out through a chosen computer.

Individual owners come first. Org members see the same UI; org permissions come from WS-11.

**Done when:** every journey in "Acceptance" (sections 50/70/71, the dark, lifecycle and right-panel frames) passes on Web Desktop and Electron Desktop (Web Canvas where marked), the routed browser fails closed, and every perf budget holds in the `WS9 Perf` job.

## Current code (origin/main; where the gap reports disagree, this table wins)

| Fact | Evidence |
|---|---|
| The icon schema is `{path,iconKey,x,y}`, and both it and the document are `.strict()`: old clients reject unknown keys. | `packages/contracts/src/os-view.ts:459-464`, `:477-489` |
| Tidy, tidy-shown and undo-tidy already exist. | `os-view.ts:320-382` |
| Patches are revision-checked in the `UPDATE` and broadcast `os-view:changed`. Tables come from repository bootstrap. | `gateway/src/os-view-state/repository.ts:151-187` (bootstrap), `:316-320` (`WHERE revision = baseRevision`); `gateway/src/server.ts:1785` |
| `os_view_states` lives in each computer's own gateway database, keyed by owner, so today every computer has its own Desktop document. | `repository.ts:151`; `os-view-state/routes.ts:66,88` |
| The Electron icon menu is hand-rolled `role="menu"` with only "Remove". The Web icon menu is also hand-rolled, with "Tidy up" and "Remove". The Web dock already has a shadcn menu (Unpin/Regenerate/Rename/Quit), so gaps-claude's "only Remove" is true for Electron only. | `DesktopIconGrid.tsx:129-148`; `WebDesktopSurface.tsx:177`, `:227-251`; `DockIcon.tsx:85-138` |
| `packages/ui` has no generic context menu, toast or virtual list. `ChatContextMenu` imports Radix directly. WS-3 produces `Menu`/`ContextMenu`, `Toast` with Undo, `Dialog` and `VirtualList` (spec 2781 Produces). | `packages/ui/src/chat/ChatContextMenu.tsx:5-6` |
| Files is bound to one `runtimeSlot`. | `desktop/.../files/FilesWorkspace.tsx:53`; `stores/connection.ts:38` |
| Some file routes use `parseJson<T>` casts with no Zod, and every JSON mutation shares a 10 MiB `bodyLimit`. `GET/PUT /files/*` use sync `existsSync/statSync/readFileSync` inside handlers, which breaks a repo rule. | `gateway/src/server/file-routes.ts:73`, `:211-268`, `:313-375`, `:427-438` |
| `createFileHistory` exists and is exported, but nothing calls it. | `gateway/src/git-versioning.ts:171`; `gateway/src/index.ts:43` |
| `DELETE /api/apps/:slug` deletes at once, through a sync helper. Figma 35.2 promises 30-day retention. WS-8 owns this route. | `app-management-routes.ts:68-79` |
| The Electron browser is one `persist:browser` partition with direct network, and tabs live in `localStorage` (max 8). | `embeds/embed-manager.ts:142-143`; `features/browser/BrowserTab.tsx:8-10` |
| `__browser__` and `__cloud-desktop__` already exist as built-ins. On Web they reach `AppViewer`, which sends them to `RemoteBrowserView`; the `browser-lab` slug goes to `BrowserLabView`. | `contracts/src/remote-browser.ts:5-8`; `shell/.../AppViewer.tsx:170-177`; `shell/src/lib/builtin-apps.ts:12-13`; `desktop/src/shared/browser-products.ts:2-3` |
| The streamed browser (KasmVNC Chrome) exists: owner pause/takeover/resume/stop, with broker phases. | `gateway/src/browser-lab/routes.ts:15,184`; `contracts/src/shared-browser.ts:67-74` |
| Tunnels today are loopback-only forward plus :443 public egress. There is no routed egress. | `gateway/src/forward-ws.ts:13-24`; `shared-browser/public-egress.ts:6` |
| `useFeatureFlag` is ON when there is no PostHog source, so a server gate is mandatory. WS-2 makes `featureGate` the only server reader and `client.flags.get` the only client reader (spec 2773 F1-F2). | `packages/ui/src/feature-flags.ts:39-60` |
| The ENG-573 stack (#3654–#3656) builds Files on an Electron-only `design/ds`, against the packages/ui and three-surface rules. #4039 (ENG-724) is at 5/5 and lands before WS-9. | GitHub |

## Scope by Figma frame

| Frame (node) | Req | Frame (node) | Req |
|---|---|---|---|
| 8.1 Desktop calm (3063:18753) | D-12 | 36.1 List + preview (3151:102837) | F-1–F-3, F-12 |
| 8.2 Desktop photo (3063:18884) | D-12 | 36.2 Column + Quick Look (3151:103150) | F-4, F-5 |
| 8.3 Windows (3063:19229) | D-13 | 36.3 Icon view + Get info (3151:103505) | F-4, F-6 |
| 8.4 View switcher (3064:19635) | D-15 | 36.4 Search + smart folders (3151:103846) | F-7, F-8 |
| 8.5 Launcher (3074:26423) | D-16 | 36.5 Copy between computers (3151:104182) | F-9, F-10 |
| 8.6 Canvas groups (3064:20248) | C-1, C-2 | 36.6 Right-click menu (3151:104551) | F-11 |
| 9.4 Window full-screen control (3075:26555) | D-14 | 36.7 Previews (3151:105013) | F-5 |
| 9.5 App full screen (3075:26726) | D-14 | 36.8 States (3151:105317) | F-13, F-14 |
| 8.7 Switch keeps state (3064:27136) | D-15 | 37.1 Window + devtools (3149:103489) | B-1, B-8 |
| A.3 Launcher Org apps (3145:92895) | D-17 | 37.2 Library (3149:103693) | B-10 |
| 35.1 New app + Undo (3149:102858) | D-9, D-10 | 20.1 Routed tabs (3114:60446) | B-2, B-3 |
| 35.2 App icon menu (3149:102950) | D-1, D-2, D-11 | 20.2 Open on… (3114:61084) | B-4 |
| 35.3 Desktop menu (3149:103170) | D-3, D-4 | 20.3 Agent tab (3114:61836) | B-9 |
| 35.4 Folders + shortcuts (3149:103363) | D-5–D-8 | 20.4 file:// (3114:62433) | B-7 |
| `Desktop/Folder` (3180:146083) | D-5 | 20.5 Streamed (3114:63068) | B-5 |
| `Desktop/Folder popover` (3180:146116) | D-6 | 20.6 Route lost/offline/login (3114:63688) | B-6 |
| L6.8 Desktop · nothing open (3185:131478) | D-18 | L6.5 Browser · new tab (3185:129585) | B-1 |
| L7.3 New folder · inline name (3184:126741) | D-20, F-11 | L7.2 New app (3184:125891), only the landing with badge + Undo | D-9 |
| 8.8 Dark · Desktop home (3064:25104) | D-21 | 34.14 Extensions + annotate (3148:95570) | B-12, B-13 |
| 8.9 Dark · Canvas (3064:25235) | D-21, C-1 | 20.7 Settings → Browser (3114:64281) | B-11 |
| 3b.6 Files · right panel (3037:2100) | F-15 | 37.3 Web streamed (3158:149308) | B-5, PE-1 |
| 3b.14 Right panel · Search (3062:16715) | F-16 | 3b.15 Right panel · Browser preview (3062:17329) | B-14 |
| | | 17.7 Browser · design mode (3086:34680) | B-13 |
| | | 5.8 Teleport · cloud browser with design mode (3065:21158) | B-9, B-13 |

**Count.** Section 50 has 14 screens, 70 has 8 and 71 has 11: 33 section screens. The `Desktop/Folder` board (3180:146082) holds the folder component set (3180:146083: Count empty/1/2/4/9+ × State default/drag-over/selected × light/dark) and `Desktop/Folder popover` (3180:146116). Section 77 assigns L6.5, L6.8, L7.3 and part of L7.2 to WS-9. Section 54 holds 8.8 and 8.9, which spec 2781 flagged as WS-9 frames not listed anywhere. J5 holds 3b.6, 3b.14 and 3b.15, whose content spec 2781 R41 assigns to WS-9, plus the unowned 17.7 and 5.8, which are Browser screens. In total: 44 frames and 2 components, all mapped (checked against `get_metadata` of page 3026:2 on 2026-12-07). L7.1 (the New… menu) belongs to WS-3; it opens D-10 and D-20. 79.9 (3190:156836) belongs to WS-8 and calls D-9.

**Frames no spec owns yet (flagged to the coordinator, not in WS-9 v1; open question 9):**

| Frame (node) | What it shows | Proposed owner |
|---|---|---|
| 5.11 Canvas · clusters with @mentions (3067:21608) | chats, terminals and previews clustered on Canvas, @mentions drawn as connectors | WS-9 v1.1 Canvas, with the WS-5 mention model |
| 14.4 Live project map on Canvas (3095:47998) | a project as linked nodes coloured by status | WS-9 v1.1 Canvas, on WS-4 data |
| 5.9 Teleport · Linux Electron stream (3066:21124) | streaming a non-browser app from a Linux worker | WS-11 teleport |
| 5.10 Teleport · connected Mac and iOS preview (3066:21511) | remote screenshots and live preview from the owner's own hardware | WS-11 teleport |
| 5.13 Annotate a teleported app (3095:51927) | annotate with screenshot + accessibility tree | WS-11, reusing B-13's `AnnotatePopover` |

## Requirements

### Desktop (D) and Canvas (C)

- **D-1** One shared `AppContextMenu` (`packages/ui/src/desktop`) for desktop icons, the dock and the launcher on all three surfaces. Items in Figma order:
  - Open
  - Open in new window ⌘⇧N
  - Full screen ⌘⇧F
  - Install to Mac (Electron only)
  - Share…
  - Rename
  - Change icon…
  - Get info ⌘I
  - Move to folder ›
  - Remove from desktop
  - Uninstall from Matrix…
- **D-2** Uninstall opens WS-8's `UninstallDialog` and calls `store.installed.uninstall`. WS-8 owns the behavior (spec 2786 R-MY-4): the app moves to Trash with a 5 s Undo, and the user chooses whether to keep or delete its data. If WS-8 hasn't shipped it, the item is hidden. The icon stays until the server confirms. Figma 35.2's dialog says "Its data is kept for 30 days unless you delete it now"; R-MY-4 has no 30-day expiry, so the copy WS-9 tests is WS-8's (open question 10). Share… opens WS-11's share flow (L9.1).
- **D-3** Desktop menu:
  - New folder ⌘⇧N
  - New app
  - Tidy up
  - Sort by › (Name / Kind / Date added / Date opened)
  - Icon size › (S/M/L)
  - Change background…
  - Hide/Show desktop icons
  - Open in Files
  - Paste ⌘V (disabled when the clipboard is empty)
  - Display settings
- **D-4** Sort, icon size and visibility persist per owner and are shared by Web Desktop and Electron Desktop. Sort writes logical positions in one patch; Undo restores them.
- **D-5** Folders: create, rename, and drag apps in and out (drag-over state).
  - The tile is 52 px with a 12 px radius, glass fill with an inner border, and the same label style as app icons.
  - It shows 2×2 mini icons for up to 4 apps and 3×3 for 5 or more, with no count line.
  - It implements every variant of 3180:146083: empty, 1, 2, 4 and 9+ apps; default, drag-over and selected; light and dark. An empty folder shows the empty tile and never looks like it holds apps.
- **D-6** A folder opens as a grid popover. The title is editable, with the hint "Drag apps in or out · click outside or press Esc to close".
- **D-7** Aliases point to a Files folder or project on any computer.
  - The tile shows ↗ and "<name> · <computer>".
  - They can be placed on the desktop or in the dock.
  - A missing target says "Not found on <computer>".
- **D-8** `desktop.favorites()` exposes folders and aliases to WS-3's Studio sidebar. There is one record set.
- **D-9** An app the agent creates gets an icon automatically, a "New" badge (cleared on first open), and the toast "Added to your desktop" with a 5 s Undo. Undo removes only the placement; the app stays. Web Canvas has no icon grid, so there the badge shows on the app's launcher tile (WS-8 R-IN-12 relies on this).
- **D-10** New app opens the agent with a "Build me an app" prompt (WS-14 `openMatrixAgent({ prefill })`). Without WS-14 it opens a Chat window through WS-5 `chats.create({intent: "build-app"})`; the item is hidden only when neither exists.
- **D-11** Get info shows kind, computer and path, size, the added and opened dates, and sharing.
- **D-12** The Desktop is restyled on Studio foundations: 36 px top bar, Geist 13, hairlines, a calm chrome-color wallpaper with a faint glow, and monochrome tiles. The photo wallpaper stays; labels get a shadow only on photos.
- **D-13** Windows have one set of traffic lights and a 36 px header with icon, title and computer chip. The focused window has the strong border; the others recede. Contents are the same components Studio uses.
- **D-14** Full screen comes from the header control or the green light. It hides the top bar and dock; a hairline at the bottom reveals the dock, and Esc exits.
- **D-15** WS-3's `ViewSwitcher` mounts in the top bar; ⌃⌘1–3 switch views. Switching never closes a chat, terminal or app. Windows map one-to-one to Studio tabs (spec 119).
- **D-16** Launcher: wide search, All apps / Mine, a hint line, a frosted grid, and focus shown as a raised tile. The launcher honours a manifest `availability: { flag }` (requested by WS-10, spec 2788 §7; added to the manifest schema through the WS-2 contract PR): an app whose flag is off for the owner is not listed.
- **D-17** The launcher mounts WS-11's `OrgAppsLauncherTab`. Locked apps are dimmed and open WS-11's access-request flow.
- **D-18** Nothing open (L6.8): one dismissible centred hint. It never returns after the first window opens; the dismissal is stored in `desktopExtras.preferences`.
- **D-19** A view-only Desktop of another computer, for WS-11 teleport (R-07). It renders through `clientFor(computerId)`, menus and drag are disabled, and it has a banner slot that WS-11 fills.
- **D-20** New folder (L7.3) adds the tile already in rename. Enter saves; Esc removes the empty folder. Files uses the same pattern.
- **D-21** Dark mode (8.8, 8.9): Desktop keeps the wallpaper-led layout with the light mark and dark tokens; Canvas draws dots at `border-strong`, dashed group outlines and windows on raised surfaces. Tokens come from `@matrix-os/brand/studio` only.
- **D-22** Dock pins: `desktop.dock.pin(path)` / `unpin(path)` over the existing `document.pinnedApps`, so WS-8's "Pin to dock" and the D-1 menu share one writer.
- **D-23** Keyboard-first: every Desktop, Canvas, Files and Browser action in this spec is registered once through WS-3 `registerStudioCommand` (⌘K) with its shortcut, and menus are reachable with ⇧F10 and the context-menu key. Focus order and rings follow the frames.
- **C-1** Canvas groups windows by project. Each group label carries the computer chip and live status. There is a dotted board, tools at the bottom, and zoom plus minimap at the bottom right.
- **C-2** The Canvas menu has New app, Arrange groups, Change background and Open in Files. The app menu is D-1.

### Files (F)

- **F-1** One `FilesExplorer` (`packages/ui/src/files`), used by Web Desktop and Web Canvas `__file-browser__`, Electron Files, and WS-3's Studio right panel.
  - Sidebar: Favorites, Recent, Computers (live dots), Shared (Org drive, Shared with me), Tags, Trash.
  - Folder tabs.
  - A path bar whose first crumb is the computer.
  - A view switcher and a preview-pane toggle.
- **F-2** All I/O goes through WS-3 `clientFor(computerId)`, which sits on WS-2 `client.computer(slot)`, so `.files` is per computer. Computer ids use WS-3's `StudioComputerIdSchema` (`local`, `ssh:<name>`, `computer:<slot>`). This Mac (`local`) uses an Electron-main local provider (PE-2).
- **F-3** List view: virtualized (10k rows at 60 fps), with Name/Kind/Size/Modified, multi-select and keyboard navigation.
- **F-4** Column, icon and gallery views. The view is remembered per folder (500 folders, LRU).
- **F-5** Quick Look (Space) and the preview pane cover images, PDF, markdown, code, video, audio, and CSV as a table (5,000 rows and 64 columns, with "Showing first N"). This extends `packages/ui/src/files/FilePreviewContent.tsx` instead of forking it.
- **F-6** Get info shows kind, location, size, dates, tags, sharing (WS-11) and versions (git). Restoring a version creates a new version, so a restore is undoable. The SDK names are `files.versions.list|read|restore`, which WS-10 (spec 2788) consumes for Compare.
- **F-7** Search all computers and the Org drive (36.4), by name or content. Results stream in per computer with a snippet and source. Each computer shows a status: searched / timed out / offline / no access.
- **F-8** A saved search becomes a smart folder in Favorites and re-runs live.
- **F-9** Dragging between computers copies; ⌥-drag moves. A progress panel shows the route, %, bytes, ETA and Cancel.
- **F-10** The conflict dialog offers Skip / Keep both / Replace and "Apply to all N", and says which copy is newer.
- **F-11** Right-click menu:
  - Open with › (apps, Matrix editor, VS Code [Electron, This Mac], Matrix Code [cloud], Terminal here)
  - Ask agent
  - Compress / Extract
  - Duplicate
  - Rename (batch rename when several items are selected)
  - Tags ›
  - Share link…
  - Version history
  - Copy path
  - Move to Trash, with a 5 s undo
- **F-12** The preview pane has "Ask agent" (WS-5 `chats.create({ context })`) and "Open terminal here" (WS-1 `terminals.run({ computerId, cwd, focus: true })`).
- **F-13** States:
  - empty: icon, headline, CTA;
  - loading: skeleton only after 150 ms;
  - offline computer: cached rows dimmed, Reconnect / Wake;
  - no access: names the computer.
- **F-14** A computer with no file service (SSH-only, before WS-1's `herdr.files`) says "Files aren't available on this computer yet". It never shows an empty listing.
- **F-15** Studio right panel, Files tab (3b.6): `FilesExplorer variant="panel"` registered through WS-3 `registerRightPanelTab`. It uses the same rows, previews and menus (36.8 note) and shows git M/A markers for modified and added files of the active project.
- **F-16** Studio right panel, Search tab (3b.14): project-wide text search with case, whole-word and regex toggles, results grouped by file with highlighted matches. Enter opens the file at the line through WS-3 `studio.openTab`. The search runs on the project's computer with a linear-time engine (ripgrep), a 3 s deadline and at most 2,000 matches ("Showing first 2,000").
- **F-17** Interfaces WS-10 requested by name: `files.trash.list({ext?})`, and a `files.moved {computerId, from, to}` event emitted after every rename or move commits, so other apps can rewrite stored paths.

### Browser (B)

- **B-1** One Browser app, built in as `__browser__`, wired in `Desktop.tsx`, `CanvasWindow.tsx` and Electron. The new-tab page (L6.5) shows the computer chip and, on Web, says the tab is streamed. It has:
  - a tab strip mixing computers, with "via <computer>" chips;
  - a URL bar;
  - buttons for annotate, extensions, downloads, library and devtools.
- **B-2** On Electron, routed tabs (the default) render locally. All traffic and DNS go through the routing computer, so its localhost and internal network are reachable.
- **B-3** Each computer has its own profile in partition `persist:computer-<computerId>`. This Mac keeps the existing `persist:browser` partition, so no user data moves.
- **B-4** The open-on picker opens from the chip. It shows each computer's status; offline computers are disabled with a reason. "Streamed" is an explicit option. The default is the last-used computer, else the project's computer.
- **B-5** A streamed tab is labeled "Streamed" and shows the computer's KasmVNC Chrome. Web Desktop and Web Canvas are streamed only (PE-1).
- **B-6** Route lost, computer offline and login wall are distinct states:
  - **Route lost:** "Matrix never sends this tab through another network on its own", with Retry and Open via This Mac.
  - **Computer offline:** Wake computer, Open via….
  - **Login wall:** names the profile, with Sign in here and Manage profile.

  There is never a silent fallback to direct.
- **B-7** `file://` resolves read-only on the routing computer through its Files API.
- **B-8** The devtools Network panel has a "via" column and the footer "Network runs through <computer>". "Open full DevTools" opens Chromium DevTools.
- **B-9** Agents drive tabs in their own computer's Chrome (the shared-browser broker). Those tabs show an "Agent" badge. You can Observe, or Take control, which pauses the agent until you hand it back. Teleport into the agent's browser (5.8) is the same view: observe-only by default. `browser.stream.open({computerId, url?})` opens it from other workstreams (WS-6 FR-18 take-over pane).
- **B-10** The library has bookmarks (per profile), history, and downloads that name the computer and path they were saved to.
- **B-11** Settings → Browser: profiles per computer (clear data, sign-ins), routing default, streamed tabs, agent access, and download location. WS-15 mounts the section.
- **B-12** Password-manager extensions are installed per profile and gated by an owner-session confirmation (no WS-4 policy API in v1; 2780 interfaces.md).
- **B-13** Annotate and design mode (34.14, 17.7, 5.8): hover to pick an element and see its tag and size, describe the change, and send it to an agent or a new chat with the URL, selector, computed styles and a cropped screenshot (WS-5 `chats.create` / `chat.send`, R19). On a streamed tab the pick happens through the broker's CDP DOM snapshot instead of a preload.
- **B-14** Studio right panel, Browser preview tab (3b.15), registered through `registerRightPanelTab`: previews a dev server next to the terminal that runs it. Ports opened from WS-3's 17.3 status segment land here. ⌘↵ promotes it to a full Browser tab. Electron routes it through the port's computer; Web streams it (PE-1).
  - **Local simulator target (17.5, `3084:34013`): Electron Desktop only, an explicit platform limitation.**
    - The tab offers a "Local simulator" target only when the host injects `renderLocalSimulator?: (props: { active: boolean }) => ReactNode`.
    - Electron injects WS-15's `LocalSimulatorPreview`, which owns the macOS producer and the Linux unavailable state.
    - **Web Canvas, Web Desktop, Web Mobile and Native Mobile: N/A.** A browser cannot reach a simulator on the user's own Mac, so Web shows nothing for this target: no entry and no disabled stub.
    - The target is separate from computer route selection. Only `active` crosses into local IPC: no computer or project ids, and no URLs.
    - Contract: `studio-v2-swarm/requests/ws15-ws9-simulator-preview.md`.

## Quality-bar rules, applied

- **Perceived latency.**
  - Menus, popovers and tab switches paint in one frame.
  - Files prefetches the hovered folder after 80 ms, and the next folder tab.
  - Quick Look prefetches the focused file.
  - The picker pre-opens the route socket for the hovered computer.
  - Skeletons appear only after 150 ms.
- **Optimistic UI.**
  - Icon move, sort, folder ops, alias, rename, tag and trash apply instantly.
  - A 409 rebases the patch (`rebaseOsViewStatePatch`). If the same entry changed on the server, the user's version stays visible with "Changed on another device: Keep mine / Use theirs". It never silently reverts.
- **Coyote time.**
  - Folder drop targets accept drops 12 px outside the tile.
  - Submenus allow a 300 ms overshoot.
  - Remove, uninstall, trash and close-tab get a 5 s undo.
  - Status waits 800 ms of lost heartbeat before "Reconnecting" and 5 s before "Offline".
- **Hitstop.** No 60–80 ms settle anywhere: these are routine actions. The impact-frame rule applies only as one accent frame on the item that changed: the folder after a drop, the destination row when a cross-computer copy completes. Both are skipped under reduced motion and never block input.
- **Graceful degradation.**
  - An offline computer shows its cached rows, dimmed.
  - One computer failing never blanks the search.
  - Web streams where Electron routes.
  - When an interface from another workstream is missing, its menu item is hidden.
- **Progressive disclosure.** Common items come first. Batch rename, compress and versions sit lower. Devtools start closed.
- **Information scent.**
  - Every row and tab shows its computer, and aliases show their target computer.
  - Search results show a snippet and source.
  - A transfer shows "Main computer → build-server".
  - A label never hides an empty target: an empty folder uses the empty tile, a smart folder shows its live count (including 0), and a missing alias target says so.
- **Liveness.**
  - Each status dot carries `lastSeenAt` and greys out after 30 s ("seen 3m ago").
  - A job always ends done / failed / cancelled, or `needs_you`. A conflict waits 30 min, then appears in WS-4's inbox through a `files-jobs` `InboxSource` that WS-9 implements; after 24 h the job expires and cleans up.
  - A watchdog marks a running job `stalled` after 60 s without a progress write; the runner resumes it from its journal once, and a second stall fails it with `error_code = "stalled"`. Nothing waits forever.
  - Route sockets ping every 15 s and are dead after 45 s.
- **Deadlock freedom.**
  - Fixed lock order inside the gateway: the `os_view_states` row, then `withOwnerFileMutation` entries in sorted path order (batch rename and move take them sorted), then the `file_jobs` row. No network call happens inside any of them.
  - File jobs take `withOwnerFileMutation` per entry, never across a network call.
  - No transfer holds locks on two computers.
  - A move deletes the source only after the destination confirms.
- **Linearizability.**
  - `os_view_states` (with `desktop_extras`) has a single writer per owner, the gateway on the primary computer, with `WHERE revision = :base` in the `UPDATE`.
  - Every surface applies Desktop, Files-job, route and agent-tab changes from WS-2's ordered event stream (per-owner `seq`), so Web and Electron never show contradictory states; a `resync_required` refetches the snapshot first.
  - `file_jobs` has one writer (the gateway running the job) with revision-checked transitions.
  - Agent tab control uses the broker's revisioned `SharedBrowserState`.
- **Vacuously true (banned success).**
  - Searching zero online computers says "No computers could be searched".
  - A 0-item transfer is rejected.
  - "Copied" appears only when `bytesDone == bytesTotal` and every entry is confirmed.
  - An empty Trash says "Trash is empty".
  - Versions on a non-git home say "No versions yet", never an empty list labelled as history.
  - A batch rename or archive of 0 selected items is rejected, not reported as done.

## Data model and contracts

**Expand → migrate → contract, compatible with the previous host bundle and with Electron builds already shipped.** Because the v1 document is `.strict()`, new Desktop data never enters `document`.

| Table / column (owner Postgres, idempotent bootstrap) | On | Caps |
|---|---|---|
| `os_view_states.desktop_extras jsonb NOT NULL DEFAULT '{}'` (expand). Holds `{schemaVersion:1, folders[{folderId:"osvf_<32hex>", name≤64, items≤64, x, y}], aliases[{aliasId, target: files-folder{computerId,path} \| project{computerId,projectId}, x, y, inDock}], preferences{sortBy, iconSize, showIcons, nothingOpenHintDismissed}, iconMeta{[path]:{addedAt, openedAt?, badge?}}}` and shares the row `revision`. | primary computer (WS-3 `ComputerDirectory.primaryComputerId()`, the same single writer WS-1 uses for terminal appearance) | 64 folders, 128 aliases, 512 meta |
| `file_tags(owner_id, path, tag_name, color)`, PK `(owner_id, path, tag_name)`, `ON CONFLICT DO NOTHING` | each computer | 10k/owner |
| `file_recents(owner_id, path, opened_at)`: upsert and trim in one transaction | each | 200 |
| `file_saved_searches(owner_id, search_id, name, query jsonb, revision)` | primary | 100 |
| `file_jobs(job_id, owner_id, kind transfer\|archive\|extract\|batch_rename, state, revision, spec, progress, journal, error_code, heartbeat_at, expires_at)`. The 4-active cap is enforced inside the insert transaction under `pg_advisory_xact_lock(hashtext('file_jobs:'\|\|owner_id))`, so two concurrent starts cannot both pass a count check. | the job's computer | 4 active/owner, 500 rows, TTL 7 d |
| `file_transfer_exports(ticket_hash, owner_id, entries, dest_computer_id, reads, max_reads, expires_at, hard_expires_at)` | source | read budget `max_reads = 3 × entries + 32` (one read plus two `Range` resumes per entry, ≤ 30,032 at 10k entries); 15 min idle TTL that each read slides forward, hard cap 24 h from mint |
| `browser_bookmarks`, `browser_history` (PK `owner_id,url_hash`, 90-day TTL), `browser_downloads`, `browser_profile_settings` (revisioned) | the routing computer | 5k / 10k / 1k / 1 |

Old clients never request `desktopExtras`; previous host bundles ignore the new column. **Contract step:** a later PR folds the extras into `document.schemaVersion: 2` once the minimum supported Electron version reads `desktopExtras`. Every multi-write runs in one transaction (recents trim, tag path rewrite, job state + progress).

**Zod modules** (subpath exports; one line each in `contracts/src/index.ts`):

- `desktop-extras.ts`;
- `files-api.ts`: list/query with cursor and `limit≤500`, plus Zod schemas for all mutations, replacing the casts;
- `file-jobs.ts`: a discriminated union on `kind`, `ConflictResolutionSchema {action, applyToAll}`;
- `routed-browser.ts`: `BrowserTabSchema {tabId, computerId, mode: routed|streamed|this_mac, url≤2048, routeState: connecting|routed|route_lost|computer_offline|login_wall}` and `RouteFrameSchema` (`auth|open|data|end|close|ping`);
- `browser-library.ts`.

**HTTP (OpenAPI via WS-2):**

- **Desktop:** `GET /api/os-view-state?include=desktopExtras`; `PATCH` accepts `patch.desktopExtras`.
- **Files:**
  - Existing list/stat/search, now Zod-validated and paginated. Search gains `{mode: name|content|text, caseSensitive, wholeWord, regex}` for F-16.
  - New:
    - `/api/files/recents`
    - `/api/files/tags`
    - `/api/files/versions` (list), `/versions/:commit` (read) and `/versions/restore`
    - `/api/files/trash?ext=` (F-17; extends the existing `GET /api/files/trash`)
    - `/api/files/archive`, `/extract`, `/rename-batch`
    - `/api/files/saved-searches`
- **Transfers:**
  - `POST /api/files/transfers/exports` (source mints a ticket)
  - `GET /api/files/transfers/source/:ticketId/entries/:i` (ticket, `Range`)
  - `POST /api/files/transfers` (destination starts the job)
  - `GET|DELETE /api/files/jobs/:id`
  - `POST /api/files/jobs/:id/resolve`
- **Browser:**
  - `POST /api/browser/route-tickets`
  - `WS /ws/browser/route`
  - `/api/browser/{bookmarks,history,downloads,profile-settings}`

**SDK** (`@matrix-os/client` modules owned by WS-9):

- `desktop`: `getState`, `patch`, `favorites`, `createFolder`, `moveToFolder`, `createAlias`, `dock.pin`, `dock.unpin`.
- `files`: `list`, `stat`, `search`, `searchAll`, `recents`, `tags`, `versions.list`, `versions.read`, `versions.restore`, `trash.list`, `archive`, `extract`, `renameBatch`, `savedSearches`, `transfer`, `job`, `resolveConflict`, `cancelJob`.
- `browser`: `tabs.list`, `tabs.open({url, via})`, `stream.open({computerId, url?})`, `routeTicket`, `bookmarks`, `history`, `downloads`, `profileSettings`, `control`.
- `desktop.icons.placeNew({path, badge:"new", undoMs:5000})`, used by WS-8 and WS-7.

Each method is an operation in WS-2's registry (spec 2773 A1-A6), so REST, SDK, CLI and MCP share one Zod input, `bodyLimit`, principal check and audit. Scope names use WS-2's dot form: `desktop.read|write`, `files.read|write|transfer`, `browser.read|write|route`.

**Events** (WS-2's ordered stream: per-owner `seq`, bounded replay, `resync_required`, spec 2773 S5):

- `os-view:changed` (exists);
- `apps.created {slug, path}`, from the watcher's `file:change` on `apps/<slug>/matrix.json`;
- `files.changed {computerId, dir}`;
- `files.moved {computerId, from, to}` (F-17);
- `files.job {jobId, state, revision, progress}` (≤4/s);
- `browser.route {computerId, state}`;
- `browser.tab {computerId, tabId, phase}`.

## Security architecture

The first-party routes below use session auth through `requireRequestPrincipal`, which rejects WS-2 `api-token` principals (spec 2773 K). Tokens, the CLI and MCP reach the same handlers only through the `/api/v1/<operation>` bindings or `defineApiRoute`, where the scope in the last column is checked. No org member, app or view principal reaches any WS-9 route in v1; org access arrives with WS-11 through the same operations.

| Route | Auth (owner = `requireRequestPrincipal`) | WS-2 scope (token path) |
|---|---|---|
| `/api/os-view-state*` | owner | `desktop.read` / `desktop.write` |
| `GET /api/files/*`, `/files/*` | owner | `files.read` |
| mutating `/api/files/*` (POST, PUT, DELETE) | owner + `withOwnerFileMutation` + project admission (existing) | `files.write` |
| `POST /transfers/exports`, `/transfers`, `GET\|DELETE /jobs/:id`, `POST /jobs/:id/resolve` | owner | `files.write` + `files.transfer` |
| `GET /transfers/source/:ticketId/entries/:i` | Ticket only: `Authorization: MatrixTransfer <secret>`, stored as SHA-256, compared in constant time, bound to the destination computer, the job's read budget (`3 × entries + 32`) and a 15 min idle TTL (24 h hard cap); a ticket in the query string is refused. A job that exhausts the budget or the TTL pauses as `stalled`; its Retry mints a fresh ticket for the unconfirmed entries only | never token-reachable |
| `POST /api/browser/route-tickets` | owner only | `browser.route` (never grantable to apps or views) |
| `WS /ws/browser/route` | Opened only by Electron main, which can set headers, so it needs no query-token allowlist entry. The gateway's auth middleware exempts this one path; the 60 s single-use ticket must arrive as the first frame within 5 s or the socket closes. | never token-reachable |
| `/api/browser/*` library | owner | `browser.read` / `browser.write` |
| Electron IPC `local-files:*`, `browser-route:*`, `file-transfer-relay:*` | Zod in main; identity comes from main's `AuthService`, never the renderer | — |
| Platform `GET /internal/computers/:id/gateway-origin` | existing `UPGRADE_TOKEN` internal auth, plus a check that the computer belongs to the calling gateway's owner | — |

**Validation.**

- **Route boundary:** every path param (`jobId`, `ticketId`, entry index `i` ≤ 10k, `commit`, `searchId`) and query (`cursor`, `limit ≤ 500`, `include`, `ext`) is parsed with Zod before any service call. Job resolve uses a discriminated union on `action`; nothing is cast.
- **Paths:** gateway paths go through `resolveWithinHome` / `resolveExistingFileApiPath`.
  - Alias paths are checked for syntax only on the primary computer (≤4096, no NUL, no `..`). The target computer resolves them.
- **Extract:** rejects absolute paths, `..` and symlinks. Limits: 10k entries, 5 GB, 100:1 ratio.
- **Batch rename:** at most 500 renames, safe names only.
- **Versions:** `commit` must match `^[a-f0-9]{40}$`; `git` runs with an argument array, never a shell.
- **Text search (F-16):** the pattern is ≤ 512 chars and passed to `rg` as an argument after `--`, with `--regex-size-limit` and `--dfa-size-limit` set, so a pattern can neither inject flags nor blow up.
- **`bodyLimit`:** 64 KiB on JSON mutations (B1 replaces today's shared 10 MiB `fileBodyLimit` there), 4 KiB on tickets and on `DELETE` routes; os-view (256 KiB) and blob (10 MiB) keep their limits.
- **Route frames:** each frame is parsed with `RouteFrameSchema` after decoding, at most 64 KiB, with `open {host≤253, port 1-65535}`. DNS resolves on the routing computer.
- **This Mac provider:** roots are limited to home. `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/Library/Keychains` and `~/.config/gcloud` show the no-access state.

**Credential handling.**

- Route and transfer tickets are 32 random bytes, returned once, stored only as SHA-256, and never logged or put in a URL.
- The source gateway origin for a direct transfer comes from the platform over `PLATFORM_INTERNAL_URL` with the existing `UPGRADE_TOKEN` (env, never sent to clients).
- Per-computer browser profiles (cookies, sign-ins, extension data) stay inside their Electron partition on the Mac. They are never uploaded, synced or exported.

**Third-party data flow.**

- Annotate and design mode send the URL, selector, computed styles and a cropped screenshot to the agent the user picks, which forwards them to that agent's model provider. The popover says so before Send.
- Routed traffic leaves through the routing computer's network (the owner's VPS provider sees the destination IPs).
- Content search runs on each computer; only snippets ≤ 200 chars travel back to the searching client.

**Routed egress** is a recorded `pattern-allow ssrf` exception: reaching the owner's own private network is the product. Fixed rules:

- **Owner only.**
- **Always denied:**
  - link-local and metadata (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`);
  - multicast, `0.0.0.0/8`, port 25;
  - Matrix system ports on loopback (gateway, shell, sync-agent, herdr-core, 5432, KasmVNC), so a routed page cannot CSRF or rebind into the computer's own services.
- **No UDP:** SOCKS5 UDP ASSOCIATE is refused, and the partition sets `webrtcIPHandlingPolicy: "disable_non_proxied_udp"`.
- **Fail closed:** `setProxy({proxyRules: "socks5://127.0.0.1:<p>", proxyBypassRules: "<-loopback>"})`.
  - `<-loopback>` stops Chromium's default localhost bypass.
  - There is never a `DIRECT` rule.
- **The local listener is not an open door.** Any process on the Mac can connect to `127.0.0.1:<p>`, and Chromium's SOCKS5 client cannot authenticate. A bare SOCKS listener would hand the owner's private VPS network to every local process. So the listener must prove its peer is the partition. S-RB decides between two designs, and C2 ships only the one that passes:
  - an HTTP CONNECT proxy with a per-launch random credential, answered in main's `login` event (`authInfo.isProxy`);
  - a per-partition random port whose accepted sockets are checked against Chromium's network-service PID.
  The test: a plain local `curl --socks5` / `curl -x` to the port is refused.
- **DNS pinning:** the routing computer resolves the host once, checks every resolved address against the deny list, and connects to that checked address. It never re-resolves, so DNS rebinding cannot reach a denied range.

**Error policy.** Clients get generic codes only: `route_lost`, `computer_offline`, `no_access`, `conflict`, `unavailable`. The UI renders only the text for these codes from WS-2's table (`packages/client/src/errors.ts`; WS-9 adds its codes there through the WS-2 contract PR), and anything else becomes "Something went wrong". Clients never see foreign paths, Postgres errors, or `rg`/`git` output. Logs carry `error.name` and the code. With a flag or kill switch off, the route answers `503 unavailable` through WS-2 `featureGate` (fail closed, never 404).

## Integration wiring

- **Gateway.** `server.ts` is 1,970 lines, so it takes one line: `registerWs9Routes({...})`, defined in `gateway/src/server/ws9-routes.ts`. That module bootstraps and wires:
  - the file repositories (`bootstrap()` on startup, injected the existing owner pool);
  - `FileJobRunner` (resumes jobs from their journal on boot) and its stall watchdog (checks every 15 s);
  - `TransferTempSweeper` (on startup, then hourly);
  - `RouteTicketStore` (in memory, TTL sweep every 10 s);
  - a lazy `BrowserRouteServer` (created on the first route ticket);
  - `AppsCreatedWatcher` (on the existing home watcher).

  Each one registers `close()` in shutdown, in reverse order: stop accepting, send route sockets a `close` frame and drain them, clear timers, let running job entries reach their journal checkpoint (5 s cap), then the repositories. Only the pool owner closes the pool.
- **Electron main.** One line, `registerWs9Main(...)`: a lazy `BrowserRouter` (partitions and the SOCKS listener are created on the first routed tab), `LocalFilesProvider` and `TransferRelay`. IPC lives in `desktop/src/shared/ws9-ipc-contract.ts`, merged with one spread.
- **Shell.** `shell/src/components/desktop/ws9-builtins.tsx` resolves `__browser__` and `__file-browser__`, with one line each in `Desktop.tsx` and `CanvasWindow.tsx` (never falling through to `AppViewer`). The `browser-lab` slug redirects to `__browser__`.
- **Builtins.** `registerBuiltinSurface(path, component)` in `ws9-builtins.tsx` lets WS-7 add `__brain__`, WS-6 add `__rabbits-world__` and WS-12 add its windows without editing `Desktop.tsx` or `CanvasWindow.tsx` again. `__cloud-desktop__` keeps its current `RemoteBrowserView` route.
- **Flags.** The server reads `studio_v2`, `studio_v2_ws9` and the kill switches only through WS-2 `featureGate` (host env first: `MATRIX_WS9_ROUTED_BROWSER=off`, `MATRIX_WS9_FILE_TRANSFER=off`; then the owner snapshot, off if never fetched). Clients read the same snapshot through `client.flags.get`, never PostHog (spec 2773 F1-F2). Kill-switch flags: `ws9_routed_browser_kill`, `ws9_file_transfer_kill`. Rollback is a flag flip.
- **Consumes:**

  | WS | Interface |
  |---|---|
  | WS-2 | `createMatrixClient`, `client.computers.list()`, `client.computer(slot)`, `client.capabilities` (`routedBrowser`, `localFiles`), the operation registry with `defineApiRoute` and OpenAPI, scoped tokens, `featureGate` and `client.flags.get`, `client.computer(slot).subscribe(name, { after })` (S5), the error-code table, the view import lint |
  | WS-3 | `useStudioComputers()`, `clientFor(computerId)`, `ComputerDirectory.primaryComputerId()`, `StudioComputerIdSchema`, computer health, `ViewSwitcher`, `packages/ui` primitives (`Menu`/`ContextMenu`, `Dialog`, `Toast` with Undo, `VirtualList`, `EmptyState`), `registerRightPanelTab`, `registerStudioCommand`, `studio.openTab` |
  | WS-1 | `terminals.run({ computerId, cwd, focus })` (`cwd` added by 2780 reconciliation); `herdr.files` is not produced, so SSH-only computers use the WS-9 local provider only |
  | WS-4 | the `InboxSource` interface (WS-9 implements source `files_jobs`); no approvals policy API in v1 (2780 interfaces.md) |
  | WS-5 | `chats.create({ prompt?, cwd?, computerId?, context? })` (R19) |
  | WS-8 | `store.installed.uninstall`, `UninstallDialog` |
  | WS-11 | the share flow (`sharing.*`, `ShareLinkSource`), `OrgAppsLauncherTab`, the teleport banner |
  | WS-14 | `openMatrixAgent({ prefill })` |
  | WS-15 | `SettingsSectionRegistry` |
  | platform | `GET /internal/computers/:id/gateway-origin` (owner-checked, existing `PLATFORM_INTERNAL_URL` + `UPGRADE_TOKEN` pattern) |

- **Produces:**
  - the SDK `desktop.*`, `files.*` and `browser.*`, and the events above;
  - `AppContextMenu`, `DesktopFolderTile`, `FilesExplorer`, `FilePreview`, `BrowserView`, `AnnotatePopover`, `BrowserSettingsSection`.

- **Requested by other workstreams** (each spec's ask, and what WS-9 does with it):

  | Asked by | Interface | Disposition (layer) |
  |---|---|---|
  | WS-8 (2786) | `desktop.icons.placeNew`, Web Canvas launcher badge, dock pin for "Pin to dock" | yes: D-9 (A3), D-22 (A2) |
  | WS-8 (2786) | the app icon menu calls `store.installed.uninstall` | yes: D-2 (A4) |
  | WS-3 (2781 R41) | right-panel Files, Search and Browser preview tabs; `desktop.favorites()`; Desktop on the computers store | yes: F-15, F-16 (B6), B-14 (C3), D-8 (A2) |
  | WS-7 (2785) | per-computer file search, `__brain__` slot, Desktop placement | yes: `files.search` (B4), `registerBuiltinSurface` (C1), `placeNew` (A3) |
  | WS-7 (2785) | Electron global-shortcut registry | not WS-9 (open question 2) |
  | WS-7 (2785) | Browser visit signal for Subscriptions "Last used" | not in v1 (open question 11) |
  | WS-10 (2788) | `files.versions.list\|read`, `files.trash.list({ext})`, `files.moved`, manifest `availability.flag` | yes: F-6 (B2), F-17 (B3), D-16 (A4) |
  | WS-11 (2789) | view-only Desktop for teleport, launcher tab mount | yes: D-19, D-17 (A4) |
  | WS-6 (2784) | `ContextMenu` | WS-3 owns the primitive; WS-9 owns only `AppContextMenu` |
  | WS-6 (2784) | Canvas built-in mount, `browser.stream.open`, live take-over pane | yes: `registerBuiltinSurface` (C1), B-9 (C4) |
  | WS-6 (2784) | `browser.recordings.start\|stop\|get` for 34.9 Teach a task | not in v1 scope (open question 12) |
  | WS-4 (2782) | `browser.tabs.open` for preview ports | yes: C1 |
  | WS-4 (2782) | Canvas multi-select for broadcast (BRD-1, optional) | not in v1; WS-4 hides it |
  | WS-12 (2790) | built-in window registry | yes: `registerBuiltinSurface` (C1) |
  | WS-12 (2790) | routed-browser navigation hook for "Browser only" capture | not in v1 (open question 12) |
  | WS-2 (2773) | ops for `matrix files ls\|cp\|mv` and `matrix browser open --via`; wallpaper rendering; view-host call in `Desktop.tsx` | yes: SDK ops; D-12 renders the wallpaper WS-2 stores; WS-2's view-host line in `Desktop.tsx` is coordinated with `ws9-builtins.tsx` |
  | WS-17 (2794) | `files.{list,stat,recents}`, the `FilePreview` model | yes: B1, B2 |

## Failure modes

- **Timeouts.**

  | Call | Timeout |
  |---|---|
  | file reads | 10 s |
  | search, per computer | 3 s (partial results kept) |
  | ticket mint | 10 s |
  | source stream | 30 s idle |
  | origin lookup | 5 s |
  | route connect | 5 s |
  | route ping / dead | 15 s / 45 s |
  | git history | 5 s |
  | archive | 15 min |

- **Transfers.**
  - **direct** (default): the destination pulls from the source. The origin comes from the platform, never the client. The destination accepts only `https://app.matrix-os.com/vm/<handle>` origins (or the configured platform host), fetches with `redirect: "error"` and `AbortSignal.timeout`, and never follows a redirect to another host.
  - **relay**: Electron main streams. Used for This Mac, or when the direct preflight fails.
  - **Web without a direct path:** "Copy with the desktop app".
  - Entries go to `.matrix-transfer-<jobId>/`, are renamed atomically, and resume per entry with `Range`.
  - A move trashes the source (undoable) only after every entry is confirmed.
- **Crash recovery.** Jobs resume from their journal. Batch rename rolls back completed renames in reverse.
- **Concurrency.** An os-view 409 rebases, then shows the conflict UI. The tag path rewrite is one `UPDATE` after the filesystem succeeds; a daily `lstat` sweep drops stale tags.
- **Offline and reconnect.** Each computer's last listing is cached (capped) and marked stale. A lost route shows "Route lost" and never retries over another network. Events resume from the cursor.

## Resource management

| Resource | Cap / cleanup |
|---|---|
| Listing cache | 64 folders/computer, LRU |
| View preferences | 500, LRU |
| Prefetch | 2 in flight |
| Network log | 500 entries/tab |
| Tabs | 50/window; 12 agent tabs |
| Route streams | 256/session, 1,000/gateway, 50 new/s per owner; idle 60 s; 256 KiB write backpressure (as in `forward-ws.ts`); registries swept by `lastTouched` and drained on shutdown |
| Route tickets | in-memory `Map`, 16 live per owner and 1,000 per gateway (oldest evicted), deleted on first use, TTL 60 s swept every 10 s |
| Search fan-out | 1 active `searchAll` per client (a new query aborts the old), 6 computers in flight, 2,000 results kept |
| Electron SOCKS/CONNECT listener | one per routed partition, at most 32; closed with the partition's last tab |
| Transfers | 4 jobs/owner, 2 entries in parallel per job, 10k entries / 50 GB per job |
| Temp dirs | swept with `lstat` (symlinks skipped) after 24 h |
| Partitions | at most 32; profile data is deleted only on an explicit, confirmed "Clear data" |

## Performance budgets (CI)

Tests: `tests/perf/ws9/*.perf.e2e.test.ts` (Playwright Web and Electron) and `tests/perf/ws9/*.bench.ts` (vitest bench). Budgets: `tests/perf/ws9/budgets.json`. They run in a required `WS9 Perf` CI job, path-gated on WS-9's owned paths, on the dedicated CI runner with a fixed warm-up (the same pattern as WS-4's `Agents Perf`). The budget is a hard assertion on p95 over at least 20 runs; a job with zero collected tests, zero samples or a skip fails.

| Budget | Measure |
|---|---|
| Menu/popover input-to-paint < 50 ms | `pointerdown` → rAF after open |
| Icon drag, 100 icons, 60 fps | ≤2 long-animation frames/s |
| Warm folder switch < 100 ms | click → rows painted |
| 10k-row scroll at 60 fps | dropped frames ≤2/s |
| Gateway list of 1k entries < 150 ms | vitest bench |
| Search first result < 800 ms per computer | 3 fixture gateways |
| Quick Look ≤1 MB < 100 ms (warm) | Space → painted |
| Routed overhead ≤ RTT + 50 ms | Electron vs direct, preview-VPS fixture |
| Warm tab switch < 100 ms | click → visible |
| Right-panel Search first match < 300 ms on a 10k-file project | Enter → first result painted |
| Electron cold start: WS-9 adds ≤ 20 ms | median of 5 cold starts with `studio_v2_ws9` on vs off; the router, partitions and listener are created on the first routed tab |
| No layout shift on menus, popovers, toasts, Quick Look | CLS = 0 during each journey (`layout-shift` observer) |

## Surface matrix

| Surface | Desktop & Canvas | Files | Browser |
|---|---|---|---|
| Web Canvas | pass; icon grid, folders and aliases N/A (PE-3) | pass (This Mac only via WS-1 link, PE-2) | streamed (PE-1) |
| Web Desktop | pass | pass (PE-2) | streamed (PE-1) |
| Electron Desktop | pass (reference) | pass + This Mac local | routed + streamed |
| Web Mobile | N/A: no desktop presentation in Mobile IA (spec 119 rule 6), WS-17 | WS-17 consumes `files.*`, `FilePreview` | N/A (WS-17) |
| Native Mobile | N/A (WS-17) | WS-17 consumes `files.*` | N/A (WS-17) |

Each cell has its own evidence: a Web Desktop capture is not Electron Desktop evidence, and WS-17's mobile evidence is recorded in spec 2794, not here. The right-panel tabs (F-15, F-16, B-14) live in the Studio view, which WS-3 hosts in Electron Desktop and on Web.

**Recorded parity exceptions:**

- **PE-1.** The routed browser is Electron only: Web cannot proxy per tab. Web Desktop and Web Canvas stream the browser with Observe / Take control (Hamed, 2026-12-07; program spec decision; Figma 37.3 "Recorded platform limitation").
- **PE-2.** This Mac's local files and "VS Code" are Electron only. On Web, This Mac appears only when WS-1's desktop link reports it reachable. Rationale: a browser tab cannot read the local disk.
- **PE-3.** Web Canvas has no icon grid (it is the free-form window board), so desktop icons, folders and aliases do not render there. Canvas reaches the same apps through the launcher (with the D-9 badge), and folders and aliases still appear as Studio favorites (D-8). Rationale: matches WS-8 R-IN-12; needs reviewer approval as an N/A.

## Observability (quality bar §6)

- PostHog events, with no paths, URLs, file names or hostnames in properties: `ws9_desktop_menu_action {surface, item}`, `ws9_folder_changed {op}`, `ws9_files_view {view}`, `ws9_files_search {computers, timedOut, offline}`, `ws9_transfer_finished {state, mode: direct|relay, entries, bytesBucket}`, `ws9_browser_tab_opened {mode}`, `ws9_route_state {state}`, `ws9_agent_take_control`.
- Error tracking: every caught failure reports `error.name` and the WS-9 code, never the message.
- SLO dashboard "WS-9" (built with the `observability:posthog-alerts` pattern): route connect success ≥ 99 %, `route_lost` per routed tab-hour, transfer success ≥ 99 % excluding user cancels, search per-computer timeout rate, menu input-to-paint p95.

## Acceptance matrix (`docs/dev/testing-effectiveness.md`)

| Actor and start | Action | Observable completion | Failure / recovery | Authority / data boundary | Surface and lane |
|---|---|---|---|---|---|
| Owner, 2 computers online, Desktop open | Drag an app into a folder, reload | The folder shows the app on both Desktop clients after reload | Same folder renamed on another device mid-drag → "Keep mine / Use theirs", nothing lost | Owner row on the primary; two real Postgres connections race the patch | Web Desktop + Electron; `desktop-folders-aliases` e2e |
| Owner, `notes.md` on build-server | Drag to Main computer | File exists on Main with the same hash; source kept | Destination gateway killed mid-entry → resumes with `Range`; flag off → `503 unavailable` | Ticket bound to the destination; origin only from the platform | Web Desktop + Electron; `files-transfer-conflict` e2e on 2 preview gateways |
| Owner, 3 computers, one hung | Search "invoice" | Two computers' results stream in; the hung one says "timed out" | All offline → "No computers could be searched" | Each computer searched with the owner's own session | Web Desktop + Electron + Web Canvas; `files-search-smart-folders` e2e |
| Owner on Electron, routed tab via a VPS | Open `localhost:3000` on the VPS | The VPS dev server renders; devtools say "via <computer>" | Tunnel killed → "Route lost"; a LAN canary on the Mac sees 0 requests | Owner-only ticket; deny list incl. metadata and system ports | Electron; `browser-routed`, `browser-fail-closed` e2e |
| Owner on Web, agent driving a tab | Take control, then hand back | Agent paused, then `resuming`; both surfaces show one phase sequence | Stale revision ignored | Broker revision, owner-only control | Web Desktop + Web Canvas + Electron; `browser-agent-control` e2e |
| Agent creates `apps/demo` | — | Icon with "New" badge and toast; Undo within 5 s removes only the icon | Gateway restart inside 5 s → icon stays, no duplicate | Watcher on the owner's home only | Web Desktop + Electron (Web Canvas: launcher badge); `desktop-new-app-undo` e2e |

Fixtures are stated in each PR: preview VPS gateways for multi-computer journeys, a fixture SSH-only computer for F-14, and the Mac for Electron. Required lanes fail on zero collected tests or skips.

## Acceptance: journey e2e (`tests/e2e/ws9/`, Web Desktop + Electron; ✓C also Web Canvas)

| Test | Frames |
|---|---|
| `desktop-home` | 8.1, 8.2, 8.3 |
| `desktop-fullscreen` | 9.4, 9.5 |
| `view-switch-keeps-state` ✓C | 8.4, 8.7 |
| `canvas-groups` ✓C | 8.6 |
| `launcher` ✓C | 8.5, A.3 |
| `desktop-new-app-undo` ✓C | 35.1 |
| `desktop-app-menu` ✓C | 35.2 |
| `desktop-background-menu` | 35.3 |
| `desktop-folders-aliases` | 35.4, folder components |
| `files-browse` ✓C | 36.1, 36.3 |
| `files-quicklook-previews` | 36.2, 36.7 |
| `files-search-smart-folders` | 36.4 |
| `files-transfer-conflict` | 36.5 |
| `files-menu` | 36.6 |
| `files-states` ✓C | 36.8 |
| `browser-streamed-web` ✓C | 37.3, 20.5 |
| `browser-routed` (Electron) | 20.1, 20.2, 37.1 |
| `browser-fail-closed` (Electron) | 20.6: kills the tunnel mid-load, asserts "Route lost", and asserts a direct-only canary saw zero requests |
| `browser-file-view` (Electron) | 20.4 |
| `browser-agent-control` | 20.3 |
| `browser-library` | 37.2 |
| `browser-settings-profiles` | 20.7 |
| `browser-extensions-annotate` (Electron; annotate also on Web streamed) | 34.14, 17.7, 5.8 |
| `desktop-dark` ✓C | 8.8, 8.9 |
| `desktop-nothing-open` | L6.8 |
| `browser-new-tab` ✓C | L6.5 |
| `studio-right-panel-files-search` (Web + Electron, Studio view) | 3b.6, 3b.14 |
| `studio-right-panel-browser-preview` (Web + Electron, Studio view) | 3b.15 |

## Dead code removed

- `desktop/src/renderer/src/features/browser/help-navigation.ts`: verified zero importers.
- The hand-rolled menus at `DesktopIconGrid.tsx:129-148` and `WebDesktopSurface.tsx:227-251`, the item list at `DesktopBackgroundMenu.tsx:161-165`, and the dock menu at `DockIcon.tsx:85-138`. `AppContextMenu` replaces them.
- The `AppViewer.tsx:170-173` branch for `__browser__` (it moves to `ws9-builtins.tsx`; `__cloud-desktop__` keeps it) and the `browser-lab` branch at `:177` (becomes a redirect).
- The `BrowserTab.tsx` `localStorage` session keys (`matrix.desktop.browser.session.v1`, `.settings.v1`).
- `shell/src/components/BrowserLabView.tsx`, folded into the Browser app.
- **Candidates**, deleted after an importer scan in the cleanup layer:
  - Electron `files/{ComputerFileBrowser,browser-views,browser-entries,browser-history,browser-view-preference}`;
  - Web `file-browser/{FileBrowser,FileBrowserContent,FileBrowserSidebar,FileBrowserToolbar,ColumnView,IconView,ListView,SearchResults,StatusBar,QuickLook,PreviewPanel,FileContextMenu}`;
  - the `desktop-files-redesign` flag code, if #3656 merges.
  - The `Xp*` files stay; WS-2 (spec 2773) extracts them.
- `createFileHistory` (`git-versioning.ts:171`) is unwired today; F-6 wires it.
- Candidate (spec 2781 lists it for WS-9): `useConnection.selectRuntime` and `useRuntimeComputers.select`. They are deleted once Desktop, Canvas and Files read the computers store and nothing else imports them.

## Risks and open questions for Hamed

1. **ENG-573.** Close #3654 (Electron-only DS) and port #3655/#3656 logic (`selection-model`, `entry-drag`, `file-presentation`, `use-folder-listing`) into `packages/ui/src/files`, folding ENG-573 into ENG-765?
2. **Electron global-shortcut registry.** WS-7 (spec 2785) expects it from WS-9. Proposal: WS-14 owns it, since it already owns desktop main speech; WS-9 only consumes. Decide the owner.
3. **Agent tabs.** v1 drives tabs only on the agent's own computer. Is a remote agent driving a routed tab on the Mac (`webContents.debugger`) v1.1?
4. **Password managers.** Electron extension support is partial (MV3). Ship Bitwarden first and mark the rest unsupported?
5. **One Desktop per owner.** Desktop state moves to the primary computer (WS-3 `primaryComputerId()`, as WS-1 does for terminal appearance). Today each computer has its own `os_view_states` document, so after the switch the Desktops of non-primary computers stop showing (kept, not deleted), and a primary change copies `desktop_extras`. Confirm.
6. **Egress defaults.** Allow private ranges and non-system loopback, owner-only? This carries Hetzner abuse exposure.
7. **Platform proxy and ticket-only source routes (`/vm/<handle>`).** Unproven. Spike S-T1; the fallback is relay-only.
8. **Web Canvas parity exception PE-3** (no icon grid, folders or aliases on Canvas). Approve as a recorded N/A?
9. **Unowned frames.** 5.11 Canvas clusters and 14.4 project map (proposed WS-9 v1.1), 5.9, 5.10 and 5.13 teleport streams (proposed WS-11). Confirm owners, or cut from the launch.
10. **Uninstall copy.** Figma 35.2 says app data "is kept for 30 days unless you delete it now"; WS-8 R-MY-4 keeps it with no expiry. Which is right? WS-8 owns the fix either way.
11. **Browser visit signal for WS-7** (Subscriptions "Last used"). An opt-in history-derived signal from the routed browser has privacy weight. In v1, or never?
12. **Browser recordings and capture hooks.** WS-6 34.9 Teach a task wants `browser.recordings.*` (up to 10 min), and WS-12 wants a "Browser only" capture navigation hook. Neither is in WS-9's frames. Add them as a WS-9 Wave 3 layer (it would be a seventh Browser layer, so a second stack), or give them to WS-6/WS-12 on top of the broker?
13. **Shortcut clash.** The spec gives ⌘⇧N to both "Open in new window" (35.2) and "New folder" (35.3). Which keeps it? The other needs a new shortcut before A1 registers its ⌘K commands.


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Renamed (consumed):** WS-1 `terminals.open` → `terminals.run({ computerId, cwd, focus })` (`cwd` added to 2772 X); WS-5 `chat.startWithContext` → `chats.create({ context })`; WS-14 `overlay.open` → `openMatrixAgent({ prefill })`; `client.events.subscribe` → `client.computer(slot).subscribe`; WS-4 `approvals.policy` does not exist, so extension installs need an owner-session confirmation.
- **Coordinator answers:** Q2 the Electron global-shortcut registry is WS-14's (`registerGlobalShortcut`, B3); Q8 the perf harness is WS-3's (A2); Q5 the home computer is WS-3 `primaryComputerId()` (Hamed confirms one Desktop per owner, open question 43).
- **Waves:** A4 lands at the end of Wave 2, after WS-11 B1 (pulled into Wave 2) and WS-8 S-A6. WS-11's share item, Org apps tab and teleport banner register into A4's mount points.
- **Ownership:** WS-9 owns `Desktop.tsx` and `canvas/CanvasWindow.tsx` (others add one line or use `registerBuiltinSurface`). `XpExplorer`, `xp-icons` and `XpDesktopIcons` stay WS-2's until 2773 B3/B4 delete them.
- **Produced names confirmed for WS-10:** `files.versions.list|read`, `files.trash.list({ ext })`, `files.moved`, manifest `availability: { flag }` (the field itself lands through WS-2).

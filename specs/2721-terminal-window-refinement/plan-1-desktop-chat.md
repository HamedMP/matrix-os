# Desktop and Chat Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Desktop icons snap and can be tidied, Chat's sidebar rows line up, and a small Chat window fits all four suggestions.

**Architecture:** The grid maths goes beside the existing grid helpers in `packages/contracts/src/os-view.ts`. Electron and Web each call it from their own icon store. The two Chat fixes are in shared `packages/ui` code.

**Tech Stack:** TypeScript strict, React 19, Zustand, Vitest, Playwright for geometry.

**Spec:** `specs/2721-terminal-window-refinement/spec.md`, piece 5 · **Ticket:** ENG-654

## Global Constraints

- Work in a new worktree from `origin/main`: branch `hamed/eng-654-desktop-chat-polish`. Copy the spec folder into it.
- Grid: start 20,20; column 88; row 92 (`OS_VIEW_DESKTOP_GRID`). At most 512 icons.
- Nothing moves until an icon is dropped or Tidy up is chosen. Tidy up is one saved change.
- Copy: "Tidy up", "Icons tidied", "Undo", "Could not tidy icons. Try again."
- No co-author lines. `bun run check:patterns`, and react-doctor on `desktop` and `shell`, before the PR.
- Run tests with `pnpm exec vitest run <path>`.

## Review Focus

1. An icon dropped on an occupied slot goes to the nearest free one, and the other icon stays put (task 1).
2. More icons than fit the screen: Tidy up keeps them all, in overflow columns (task 1).
3. Undo after another icon moved meanwhile: that later move is not lost (tasks 2 and 3).
4. A click with a tiny movement does not move or save an icon (tasks 2 and 3).
5. A long or translated suggestion label wraps in a slim row instead of being cut (task 5).

### Task 1: Grid helpers

**Files:** Modify `packages/contracts/src/os-view.ts`, `packages/contracts/src/index.ts`. Test `tests/contracts/os-view-desktop-grid.test.ts` (or beside the existing os-view tests if they live elsewhere).

**Interfaces, produces:**

```ts
function snapOsViewDesktopIcon(icons: readonly OsViewDesktopIcon[], path: string, point: { x: number; y: number }, bounds: OsViewDesktopBounds): { x: number; y: number } | null;
function tidyOsViewDesktopIcons(icons: readonly OsViewDesktopIcon[], bounds: OsViewDesktopBounds): OsViewDesktopIcon[];
```

`snap` returns the nearest grid slot by distance that collides with no other icon, else null. `tidy` sorts by nearest column, then y, then x, then path, and fills slots downward, then right, with overflow columns past the right edge.

- [ ] **Step 1: Failing tests:** dropping at 25,118 gives 20,112; an occupied nearest slot gives the next nearest and leaves the other icon unchanged; a full desktop gives null; the icon's own old slot counts as free; tidying the 8 positions from the mockup gives two straight columns in the same order; 100 icons on 1280x640 all get different slots; tidying twice changes nothing.
- [ ] **Step 2:** Run it. Expected: FAIL, not exported.
- [ ] **Step 3:** Implement both as pure functions that do not change their input.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Commit `feat(contracts): snap and tidy desktop icons on the grid`.

### Task 2: Electron Desktop

**Files:** Modify `desktop/src/renderer/src/stores/desktop-icons.ts`, `features/desktop-shell/{NativeDesktopShell,DesktopIconGrid,DesktopBackgroundMenu}.tsx`. Tests: the existing desktop-icons store test, `tests/desktop/desktop-background.test.tsx`.

**Interfaces, consumes:** task 1. **Produces:** store `tidy(api: ApiClient, bounds: OsViewDesktopBounds): Promise<DesktopIconPlacement[] | null>` (the previous icons, or null if not saved) and `restore(previous: DesktopIconPlacement[], tidied: DesktopIconPlacement[], api: ApiClient): Promise<boolean>`.

- [ ] **Step 1: Failing tests:**
  - A drop saves the snapped slot once; a full desktop keeps the dropped point; a 2px movement saves nothing.
  - `tidy` sends one state patch; a failed save restores the icons and shows the error copy.
  - The desktop's right-click menu has "Tidy up", in Desktop and Canvas mode, and shows "Icons tidied" with Undo.
  - `restore` returns only icons still at their tidied position; one moved or added since stays where it is.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement through the store's existing mutation and rollback path. Use the app's toast host.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5:** Commit `feat(desktop): snap desktop icons and add Tidy up`.

### Task 3: Web Desktop

**Files:** Modify `shell/src/stores/desktop-config.ts`, `shell/src/hooks/useDesktopConfig.ts`, `shell/src/components/desktop/WebDesktopSurface.tsx`, and where `onMoveDesktopIcon` is created. Test `tests/shell/web-desktop-surface.test.tsx`.

- [ ] **Step 1: Failing tests:** the same snap, small-movement, single-save, failure and Undo cases as task 2, with "Tidy up" in an icon's right-click menu above "Remove … from Desktop". The existing 38px offset is not saved into coordinates.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement with task 1's helpers and Web's existing save path. Notices go through the shared shell notification stack.
- [ ] **Step 4:** Run it and `tests/shell/xp-desktop-icons.test.tsx`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(shell): snap desktop icons and add Tidy up`.

### Task 4: Chat sidebar rows

**Files:** Modify `packages/ui/src/chat-agents/chat-agents.css:431`. Test: extend `tests/e2e/desktop/work-rail-geometry.e2e.test.ts`.

The other rows use a 10px gap (`WorkRailHeader.tsx:22`, `WebChatRailControls.tsx:7`); `.matrix-chat-agents-heading` uses 6px.

- [ ] **Step 1:** Failing geometry test: the icons of New chat, Search, Schedules and Agents share one left edge, and so do their labels, within 0.5px.
- [ ] **Step 2:** Run that file the way CI runs it. Expected: FAIL, labels about 4px apart.
- [ ] **Step 3:** Set the gap to 10px. If the icons still differ, match their box to the other rows; change nothing else.
- [ ] **Step 4:** Run it and `tests/ui/bots/schedules-layout.test.tsx`. Expected: PASS.
- [ ] **Step 5:** Commit `fix(chat): align Schedules and Agents with the other sidebar rows`.

### Task 5: Slim suggestions

**Files:** Modify `packages/ui/src/chat/new-chat/ChatNewChatContent.tsx`. Tests: the existing starter card tests, `tests/e2e/fixtures/chat-new-chat-scroll.tsx`.

- [ ] **Step 1: Failing tests:** with `density="compact"`, each suggestion is one row with the icon beside the text, at least 40px high, and a long label wraps. `density="regular"` is unchanged. In a 520x460 Chat window, all four are visible without scrolling.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement for the compact density only.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5:** Commit `feat(chat): use slim suggestion rows in small Chat windows`.

### Task 6: Checks and PR

- [ ] **Step 1:** `bun run typecheck`, `bun run check:patterns`, `bun run test`, react-doctor on `desktop` and `shell`, `bun run build:shell:production`. Compare any failure with `main` on a fresh install.
- [ ] **Step 2:** Capture light and dark on the Mac for Electron Desktop, and Web Desktop, Web Canvas and Web Mobile for the Chat changes.
- [ ] **Step 3:** Open a draft PR with ENG-654, the spec link and the surface matrix. Live preview evidence and the Slack tech-channel post are needed before it is review-ready.

### Task 7: Public docs

**Files:** A separate PR in the private `FinnaAI/matrix-os-site` repository, under `content/docs/`. The constitution requires it for every feature.

- [ ] **Step 1:** From a fresh worktree of that repository, find the page that covers the desktop and describe: icons snap to the grid, **Tidy up** (Electron: right-click the desktop; Web: right-click an icon), and Undo. Chat's alignment and slim rows need no docs.
- [ ] **Step 2:** Run that repository's checks and open a draft PR that links ENG-654 and this PR. Its `main` deploys to production, so it merges only after this feature is released, and Hamed decides when.

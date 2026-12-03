# Herdr Pane Mirror Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show an ssh machine's Herdr spaces, tabs and panes in the Electron Terminal window, synced both ways.

**Architecture:** A pure module parses and edits the raw `herdr-app` JSON. A main-process service reads it on `doc` events, caches one validated layout per machine, and applies typed edits with the version check. The renderer converts layouts to the existing `PaneTab` and sends edits over IPC.

**Tech Stack:** TypeScript strict, Electron, React 19, Zod 4 (`zod/v4`), Vitest.

**Spec:** `specs/2720-herdr-pane-mirror/spec.md` · **Ticket:** ENG-650

## Global Constraints

- Starts after herdr-core 0.1.23 (ENG-580) is on `main`; rebase this branch first.
- Document limits: 1 MiB, 64 spaces, 256 tabs, 16 panes per tab, depth 16. Names: control characters stripped, 64 characters.
- Over a limit or unknown shape: read-only. Never truncate and write back.
- `doc.get` / `doc.set` time out after 5 s. At most 64 machines and 32 queued edits per machine. Conflicts: at most 3 attempts.
- Only the Terminal window may use the new channels. No raw JSON, core message or path reaches it.
- Copy: "Could not change the layout" and "Layout is managed in Herdr".
- Never write to a real `herdr-app` document before tasks 1-9 pass.
- No empty catch blocks. Run `bun run check:patterns` before each PR and `npx react-doctor@latest desktop` after renderer changes.
- Commits: Conventional Commits, no co-author or attribution lines.
- Run tests with `pnpm exec vitest run <path>`.

## Review Focus

1. A terminal appears twice in one tab: the tab is read-only, and panes never remount in a loop (task 1).
2. Two Herdr spaces are unnamed or share a name: both stay separate in the sidebar (task 4).
3. The machine is removed, then re-added under the same name as another host while a read or edit is in flight: the old result is dropped (tasks 2 and 6).
4. The layout arrives before its new terminal is in the facts: the pane is kept, not pruned (task 5).
5. A split's terminal starts but the edit fails: the terminal keeps running, stays listed and is selected (task 8).

## Files

| File | Responsibility |
| --- | --- |
| `desktop/src/shared/herdr-layouts.ts` (new) | Layout and edit schemas, limits |
| `desktop/src/main/local-terminals/herdr-layout-doc.ts` (new) | Pure parse and edit of the raw document |
| `desktop/src/main/local-terminals/herdr-layouts.ts` (new) | Reads, cache, edit queue |
| `desktop/src/main/local-terminals/{hc-events,host,ipc}.ts`, `desktop/src/shared/local-terminals.ts` | Wiring |
| `desktop/src/renderer/src/features/terminal-window/herdr-pane-tabs.ts` (new) | Layout to `PaneTab`, space labels, gap ratios |
| `desktop/src/renderer/src/features/terminal-window/use-herdr-layouts.ts` (new) | Layout state and edits in the window |
| `use-terminal-panes.ts`, `use-terminal-window.ts`, `TerminalPaneTree.tsx`, `TerminalWindowApp.tsx` (same folder) | Use them |

`host.ts` is 548 lines: add only construction and delegation there.

## PR 1: read-only mirror (tasks 1-5)

### Task 1: Schemas and parser

**Files:** Create `desktop/src/shared/herdr-layouts.ts`, `desktop/src/main/local-terminals/herdr-layout-doc.ts`. Test `tests/desktop/herdr-layout-doc.test.ts`.

**Interfaces, produces:**

```ts
// shared/herdr-layouts.ts (Zod schemas with the same names + "Schema")
type HerdrNode =
  | { type: "pane"; id: string; terminal: string; weight: number }        // terminal: "vps/t7"
  | { type: "row" | "column"; id: string; weight: number; children: HerdrNode[] };
type HerdrTab = { id: string; name: string; readOnly: boolean; root: HerdrNode | null; terminals: string[] };
type HerdrSpace = { id: string; name: string; tabs: HerdrTab[] };
type HerdrLayout = {
  machine: string;                                   // LocalMachineNameSchema
  state: "ready" | "none" | "unsupported" | "offline";
  version: number; spaces: HerdrSpace[];
};
// herdr-layout-doc.ts
function parseHerdrDoc(machine: string, raw: unknown): { state: "ready" | "none" | "unsupported"; spaces: HerdrSpace[] };
```

Ids: `/^(sp|t|p|s)[0-9a-f]{32}$/`. Missing `size` means weight 1. Children's weights are passed through, not normalized.

- [ ] **Step 1: Failing tests**, using a fixture copied from check 0's shape (row with a column and two panes, weights 0.5, 0.25, 0.25):
  - `null` gives `none`; `{}` and a value over 1 MiB give `unsupported` with no spaces.
  - Terminals become `vps/t1`; missing sizes become weight 1; unknown extra fields are accepted.
  - These make only that tab `readOnly` with `root: null`, and its valid terminals in `terminals`: node type `stack`, `size: { px: 100 }`, terminal `other/t1`, `content: { mod: "x" }`, the same terminal twice, 17 panes, depth 17.
  - 65 spaces or 257 tabs give `unsupported`.
  - A name with `\u001b` and 100 characters is stripped and cut to 64.
- [ ] **Step 2:** `pnpm exec vitest run tests/desktop/herdr-layout-doc.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement both files. Check size and depth before recursing.
- [ ] **Step 4:** Same command. Expected: PASS.
- [ ] **Step 5:** Commit `feat(desktop): parse Herdr layout documents`.

### Task 2: Reading service

**Files:** Create `desktop/src/main/local-terminals/herdr-layouts.ts`. Test `tests/desktop/herdr-layouts.test.ts`.

**Interfaces, consumes:** `parseHerdrDoc`, `HcConnection.call`, `listMachines`. **Produces:**

```ts
function createHerdrLayouts(options: {
  ensure(): Promise<HcConnection>;
  machines(): Promise<LocalMachine[]>;
  onChange(layout: HerdrLayout): void;
}): {
  start(): Promise<HerdrLayout[]>;   // reads every connected machine
  stop(): void;                      // clears timers; late results are ignored
  docChanged(machine: string): void;
  machinesChanged(): void;           // re-lists machines; reads new or reconnected ones
};
```

- [ ] **Step 1: Failing tests** with a fake connection and fake timers:
  - `start` calls `doc.get` with `{ name: "herdr-app", on: "vps" }` for connected machines only.
  - Ten `docChanged("vps")` during one read cause exactly one more read.
  - The same version twice announces once; a 60 s tick re-reads; after `stop` nothing is called.
  - An `unavailable` error gives `offline` with the last spaces kept; the next retry waits 5 s, doubling to 60 s.
  - A `needs_update` error gives `none`.
  - A read for `vps` that finishes after `vps` was re-added with another `coreId` announces nothing.
  - A removed machine's cache entry is dropped; `docChanged` for an unknown machine does nothing.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement. Log `describeError(error)` only.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Commit `feat(desktop): read Herdr layouts from ssh machines`.

### Task 3: Events, host and IPC

**Files:** Modify `hc-events.ts`, `host.ts`, `ipc.ts`, `shared/local-terminals.ts`, and where the host's `facts` sink is sent to the Terminal window in `desktop/src/main`. Tests: extend `tests/desktop/local-terminals-events.test.ts`, `local-terminals-ipc.test.ts`, `terminal-window-sender-policy.test.ts`.

**Interfaces, produces:**

- `LocalTerminalEventsOptions.onDoc?(event: { machine: string; name: string }): void` and `onSnapshot?(): void` (after every subscribe, which covers `missed` and reconnects).
- Host: `layouts(): Promise<HerdrLayout[]>`; sink: `layout?(layout: HerdrLayout): void`.
- IPC: `local-terminal:layouts` with request `{}` and response `{ status: "ready", layouts }` or `{ status: Unavailable }`; event `local-terminal:layouts-changed` with `{ layout }`.

- [ ] **Step 1: Failing tests:**
  - `{ type: "doc", machine: "vps", data: { name: "herdr-app", version: 2 } }` calls `onDoc` once. Today `EventSchema` drops it because it has no `terminal`.
  - A `doc` event without `machine` (this Mac's own core) does not; a malformed machine name does not.
  - The main window is refused on both new channels.
  - A core failure returns `unavailable` and no error text.
- [ ] **Step 2:** Run the three files. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. The existing unwatch and dispose paths call `stop()`; add, remove, install and connect call `machinesChanged()`.
- [ ] **Step 4:** Run the three files and `tests/desktop/local-terminals-host.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(desktop): send Herdr layouts to the Terminal window`.

### Task 4: Conversion and space labels

**Files:** Create `herdr-pane-tabs.ts`. Test `tests/desktop/herdr-pane-tabs.test.ts`.

**Interfaces, produces:**

```ts
function herdrPaneTab(tab: HerdrTab): PaneTab | null;                     // null when readOnly
function herdrSpaceLabels(spaces: readonly HerdrSpace[]): Map<string, string>;   // space id -> label
function herdrRows(rows: readonly TerminalSidebarRow[], layouts: readonly HerdrLayout[]): TerminalSidebarRow[];
function herdrTabOf(layouts: readonly HerdrLayout[], rowKey: string): { machine: string; space: HerdrSpace; tab: HerdrTab } | null;
```

Children fold right: `[A, B, C]` becomes `A | (B | C)`. Leaf id is the pane id and `terminal` is the row key (`localRowKey`). Split id is `<container id>:<gap index>`; ratio is the first child's weight over the sum of it and all later ones, not clamped, so panes are drawn at the sizes Herdr stores. Single-child containers are skipped.

- [ ] **Step 1: Failing tests:**
  - `r(c(t1,t3):0.5, t2:0.25, t4:0.25)` gives ratios 0.5 (root gap 0), 0.5 (root gap 1) and 0.5 (column).
  - 1 pane gives one leaf; 16 panes in one row keep all 16 leaves.
  - Names `["api", "api", "", ""]` give `["api", "api (2)", "Space 3", "Space 4"]`.
  - `herdrRows` sets `space` on rows in a tab of a `ready` or `offline` layout, and leaves local, computer and untabbed rows unchanged.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement as pure functions.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Commit `feat(desktop): convert Herdr tabs to pane tabs`.

### Task 5: Show them in the window

**Files:** Create `use-herdr-layouts.ts`. Modify `use-terminal-panes.ts`, `use-terminal-window.ts`, `TerminalWindowApp.tsx`. Test `tests/desktop/terminal-window-herdr-layouts.test.tsx`.

**Interfaces, produces:** `useHerdrLayouts(): { layouts: HerdrLayout[] }`, following the pushed-before-answered pattern of `useLocalTerminalFacts`. `useTerminalPanes` takes `herdr: { tabOf(key: string): PaneTab | null; editable(key: string): boolean }`.

- [ ] **Step 1: Failing tests** on the rendered window:
  - Selecting one terminal of a four-pane Herdr tab shows four panes, focused on it, and one tab in the tab bar.
  - The sidebar lists Herdr's spaces under the ssh machine; Ctrl+1…9 reaches them.
  - A machine in `none` uses its saved layouts as today; a `ready` one ignores them and leaves `matrix.terminal-window.panes.v1` unchanged.
  - A changed layout moves panes without remounting a kept terminal.
  - The focused pane disappearing from the layout selects a neighbour.
  - A pane whose terminal is not in the facts yet is kept for 5 s, then pruned from view.
  - Focus and zoom work; split, resize, move and hide are disabled on Herdr tabs in this PR.
  - `unsupported` shows "Layout is managed in Herdr" for that machine and the flat list.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement. Focus and zoom for Herdr tabs live in React state, keyed by tab id and capped at 256.
- [ ] **Step 4:** Run `pnpm exec vitest run tests/desktop/terminal-window-*.test.tsx`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(desktop): show Herdr tabs and panes in the Terminal window`. Run typecheck, patterns, unit tests and react-doctor. Check it on the Mac against a real machine (reading only), then open PR 1 with screenshots and a recording.

## PR 2: two-way edits (tasks 6-10)

### Task 6: Edits on the raw document

**Files:** Modify `herdr-layout-doc.ts`, `shared/herdr-layouts.ts`. Test `tests/desktop/herdr-layout-edit.test.ts`.

**Interfaces, produces:**

```ts
type HerdrEdit =
  | { type: "split"; tabId: string; paneId: string; side: PaneDirection; terminal: string }
  | { type: "add-tab"; spaceId: string | null; terminals: string[]; axis: "row" | "column" }  // 1-2 terminals; null: first space
  | { type: "remove-pane"; tabId: string; paneId: string }
  | { type: "resize"; tabId: string; containerId: string; gap: number; share: number }         // first neighbour's part of the two, 0.1-0.9
  | { type: "swap"; tabId: string; paneId: string; withId: string }
  | { type: "move"; tabId: string; paneId: string; targetId: string; edge: PaneDirection };
type HerdrEditRequest = { machine: string; coreId?: string; edit: HerdrEdit };
function applyHerdrEdit(machine: string, raw: unknown, edit: HerdrEdit, newId: (prefix: "t" | "p" | "s") => string):
  { ok: true; value: unknown } | { ok: false; reason: "gone" | "read-only" | "limit" };
```

Rules, as check 0 recorded them:

- Same-axis split: sibling, both get half the pane's weight. Other axis: a new `s…` container takes the pane's `size`; its children have none.
- Removing down to one child collapses a nested container, and the child takes its `size`. A root stays a `row`. Other siblings keep their weights.
- An emptied tab is removed; its space stays. `swap` exchanges blocks and leaves sizes in place. `move` is remove then split, in one edit.
- A terminal already in the document is never added a second time: `gone`.

- [ ] **Step 1: Failing tests:**
  - `r(c(t1,t3):.5, t2:.5)`, split `t2` right with `t4`, gives `r(c(t1,t3):.5, t2:.25, t4:.25)`.
  - Removing `t3` gives `r(t1:.5, t2:.25, t4:.25)`; removing a last pane removes the tab and keeps the space.
  - Resizing gap 0 of weights `1, 1, 2` with share 0.75 gives `1.5, 0.5, 2`.
  - Every edit type keeps `x_probe` fields on the document, the tab and untouched nodes, and does not mutate its input.
  - A missing node gives `gone`; a read-only tab `read-only`; a 17th pane, 257th tab or result over 1 MiB `limit`.
  - Property check: 200 seeded random edits always leave a document that `parseHerdrDoc` accepts, with each terminal at most once.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement with `structuredClone`.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Commit `feat(desktop): edit Herdr layout documents`.

### Task 7: Write queue and IPC

**Files:** Modify `herdr-layouts.ts`, `host.ts`, `ipc.ts`, `shared/local-terminals.ts`. Tests: extend `herdr-layouts.test.ts`, `local-terminals-ipc.test.ts`, `terminal-window-sender-policy.test.ts`.

**Interfaces, produces:** service and host `edit(request: HerdrEditRequest): Promise<HerdrEditResult>`, where `HerdrEditResult = { ok: true } | { ok: false; reason: "gone" | "read-only" | "limit" | "conflict" | "busy" | "unavailable" }`. Channel `local-terminal:layout-edit`.

- [ ] **Step 1: Failing tests:**
  - `doc.set` gets the version just read and `on: "vps"`.
  - One `conflict` re-reads and succeeds with both changes; three give `conflict`, then a fresh announcement.
  - `gone`, `read-only` and `limit` never call `doc.set`. `remove-pane` on a missing pane returns `ok: true`.
  - A timed-out `doc.set` is not sent again: one `doc.get` follows and the result is `unavailable`.
  - Two edits on one machine run in order; a 33rd queued gives `busy`.
  - A `coreId` that no longer matches gives `unavailable` without a write. `stop` drops queued edits.
  - The main window is refused; an unknown edit type is refused at the boundary.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. Announce the written layout as soon as `doc.set` succeeds.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5:** Commit `feat(desktop): write Herdr layout edits with version checks`.

### Task 8: Edits from the window

**Files:** Modify `use-herdr-layouts.ts`, `use-terminal-panes.ts`, `use-terminal-window.ts`, `TerminalWindowApp.tsx`. Test: extend `terminal-window-herdr-layouts.test.tsx`.

**Interfaces, consumes:** `local-terminal:layout-edit`. **Produces:** `useHerdrLayouts().edit(machine: string, edit: HerdrEdit): Promise<boolean>`; a `"layout-failed"` pane notice.

- [ ] **Step 1: Failing tests:**
  - Cmd+D starts a terminal on that machine, then sends `split`. If the edit fails, the terminal is not killed, is selected, and "Could not change the layout" shows.
  - Cmd+Shift+W sends `remove-pane` and no kill. Cmd+W confirms, kills, then sends `remove-pane`.
  - Cmd+T with a Herdr space active sends `add-tab` with that space's id. With the machine or All active it sends nothing.
  - Splitting an untabbed terminal sends one `add-tab` with both terminals, for the active Herdr space, else `null`. With no spaces, no terminal is started and the notice shows.
  - Swap and drag send `swap` and `move`. A local or Matrix computer tab sends nothing and saves as today.
  - While `offline` or `readOnly`, the split, hide and move controls are disabled.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement. The shown layout changes only when main announces it; resize previews are task 9.
- [ ] **Step 4:** Run `pnpm exec vitest run tests/desktop/terminal-window-*.test.tsx`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(desktop): edit Herdr panes from the Terminal window`.

### Task 9: Resize on release

**Files:** Modify `TerminalPaneTree.tsx`, `use-terminal-panes.ts`, `herdr-pane-tabs.ts`. Tests: extend `terminal-window-panes.test.tsx`, `herdr-pane-tabs.test.ts`.

**Interfaces, produces:** prop `onResizeEnd?(splitId: string): void`; `resizeHerdrGap(tab: HerdrTab, splitId: string, ratio: number): { tab: HerdrTab; edit: HerdrEdit } | null`, which changes only the gap's two neighbours.

- [ ] **Step 1: Failing tests:**
  - For `A|(B|C)` with equal weights, dragging gap 0 leaves C's rectangle unchanged.
  - A drag of 20 moves sends one `resize`, on release; a cancelled pointer sends none and restores the layout.
  - Three arrow keys within 300 ms send one `resize`. A failed edit restores the stored layout.
  - A local tab still saves on every move.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. The dragged gap's share of its two neighbours is clamped to 0.1-0.9; the folded ratio is not (`resizeSplit` clamps it today, so Herdr tabs need their own path). The divider's `aria-valuenow` describes that share. A layout announced during a drag is applied when it ends.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5:** Commit `feat(desktop): resize Herdr panes once per drag`.

### Task 10: Real core and hands-on check

**Files:** Create `tests/desktop/herdr-layouts.integration.ts`, following `local-terminals-machine-core-ssh.integration.ts` for finding the pinned core and how it is run.

- [ ] **Step 1:** Test with a real pinned core in a temporary `HC_SESSION` and state folder: two clients edit the same document at once, both edits are present afterwards, and a `doc` event arrives. It fails, not skips, when its lane runs without the binary, and removes its session afterwards.
- [ ] **Step 2:** Run it the way the existing integration file runs. Expected: PASS.
- [ ] **Step 3:** Ask Hamed before adding a throwaway session to Herdr on the Mac again. Then check by hand in both directions: split, resize, move, swap, hide, close, last pane, new tab. Record what Herdr writes for a resize and for a tab's last pane. If either differs from task 6, fix the rule and its test first.
- [ ] **Step 4:** Run typecheck, patterns, `bun run test` and react-doctor. Update the spec with the results, commit `test(desktop): check Herdr layout sync against a real core`, and open PR 2 on top of PR 1 with `gh stack`, with screenshots and a recording.

### Task 11: Public docs

**Files:** A separate PR in the private `FinnaAI/matrix-os-site` repository, under `content/docs/`. The constitution requires it for every feature.

- [ ] **Step 1:** From a fresh worktree of that repository, describe on the Terminal window's page: Herdr spaces, tabs and panes from ssh machines, what syncs both ways, what stays in Herdr (creating, renaming and deleting spaces; renaming and reordering tabs), and what read-only means.
- [ ] **Step 2:** Run that repository's checks and open a draft PR that links ENG-650. Its `main` deploys to production, so it merges only after the feature is released, and Hamed decides when.

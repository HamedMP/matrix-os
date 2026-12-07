# Chat File Actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Right-click file actions on Chat paths, tree rows and previews; reveal files under hidden folders in the sidebar tree; a copyable name in the Electron project delete dialog.

**Architecture:** Extend the existing shared `FilePreviewActions` menu (`packages/ui`) with the new actions and use it everywhere. Each surface supplies handlers: Electron via a `useFileTargetActions` hook plus a new `fileActions` presentation callback; web via a React context read by `ChatInlineCode` and a markdown `a` override. One pure helper in `packages/contracts` decides which hidden child to inject into a tree listing so that both trees reveal dot-folder paths.

**Tech Stack:** React 19, Radix ContextMenu, Zustand, Vitest + Testing Library, TypeScript strict.

**Spec:** `specs/2760-chat-file-actions/spec.md`

## Global Constraints

- Menu labels exactly: `Open in sidebar`, `Open in Editor`, `Open in Files`, `Copy full path`, `Copy relative path` (or `Copy path` when no full path is offered), `Copy image`, `Download`, `Move to Trash`, in that order.
- Home full path prefix: `/home/matrix/home/`. Project full path is `<project.localPath>/<path>` only when `localPath` exists and there is no `worktreeId`. Otherwise omit the item.
- `Open in Editor` is Electron Desktop only.
- Hidden-folder reveal adds only the opened file's own hidden chain. Every other dot entry stays hidden.
- TDD: each test fails before its implementation. No bare or empty catch blocks (`bun run check:patterns`).
- Run react-doctor on `desktop` and `shell` before committing React changes.

## Review Focus

1. A path with a line suffix (`src/a.ts:42`) shows a menu that acts on `src/a.ts`. Copy relative path gives `src/a.ts`. (Task 6 test)
2. Right-clicking a file path inside the transcript shows only the file menu, without `Copy chat ID`. (Task 6 test)
3. A folder path in a message offers `Open in Files` and the copy actions, but no Editor and no Download. (Task 6 test)
4. A hidden file at the tree root (`.zshrc`) is revealed as a file row, not a folder. (Task 2 test)
5. A project file with no `localPath` has no `Copy full path` item. (Task 5 test)

---

### Task 1: Copyable project name in the Electron delete dialog

**Files:**
- Modify: `desktop/src/renderer/src/features/mission-control/ProjectLifecycleDialog.tsx:77-87`
- Test: `tests/desktop/project-lifecycle-dialog.test.tsx`

- [ ] **Step 1: Write failing tests**
  - `shows the project name as a selectable chip outside the input label`: `screen.getByTestId("project-delete-name")` has text `project.name`, has class `select-all`, and is not inside a `label`.
  - `copies the project name`: stub `navigator.clipboard.writeText`. Clicking the button named `Copy project name` calls it with `project.name`, then `screen.getByRole("status")` shows `Copied`.
  - The existing test that keeps Delete disabled until the typed name matches stays green.
- [ ] **Step 2: Run** `pnpm exec vitest run tests/desktop/project-lifecycle-dialog.test.tsx`. Expected: the two new tests FAIL.
- [ ] **Step 3: Implement.** Render `Type <chip/> to confirm` as a `<p>`, with the chip as a mono `<code data-testid="project-delete-name" className="select-all ...">`. Put a ghost icon button next to it (`aria-label="Copy project name"`) that writes to the clipboard, shows `Copied` in a `role="status"` span for 2s, and logs failures with `console.warn`. Give the input its own `aria-label` (unchanged text).
- [ ] **Step 4: Run** the test file again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): copy the project name in the delete dialog (ENG-714)`

### Task 2: Hidden-ancestor reveal helper and Electron tree reveal

**Files:**
- Create: `packages/contracts/src/file-tree-reveal.ts` (export it from the package index)
- Modify: `desktop/src/renderer/src/features/panels/ExpandableFileTree.tsx` (directory load merge, `scrollIntoView`, row style)
- Test: `tests/contracts/file-tree-reveal.test.ts`, `tests/desktop/expandable-file-tree-reveal.test.tsx` (new)

**Interfaces:**
- Produces: `revealedHiddenChild(directoryPath: string, selectedPath: string | undefined, selectedIsDirectory?: boolean): { path: string; name: string; kind: "file" | "directory" } | null`. It returns the direct child of `directoryPath` on the way to `selectedPath` when that child's name starts with `.`, otherwise `null`. `directoryPath` `""` means the root.

- [ ] **Step 1: Write failing helper tests**
  - `("", ".config/stripe/credentials.json")` → `{ path: ".config", name: ".config", kind: "directory" }`
  - `(".config", ".config/stripe/credentials.json")` → `null` (`stripe` is not hidden)
  - `("", ".zshrc")` → `{ path: ".zshrc", name: ".zshrc", kind: "file" }`
  - `("apps", ".config/x")` → `null`; `("", undefined)` → `null`; `("a", "a/.git/HEAD")` → `{ path: "a/.git", name: ".git", kind: "directory" }`
- [ ] **Step 2: Write failing tree test.** Render `ExpandableFileTree` with a `loadDirectory` mock that never returns dot entries (`""` → `[apps]`, `.config` → `[.config/stripe]`, `.config/stripe` → `[.config/stripe/credentials.json]`) and `selectedPath=".config/stripe/credentials.json"`. Assert that rows `.config`, `stripe` and `credentials.json` render; the file button has `aria-current="true"`; `.config` has `data-hidden-entry="true"`; and `Element.prototype.scrollIntoView` was called with `{ block: "center" }`.
- [ ] **Step 3: Run** both files. Expected: FAIL.
- [ ] **Step 4: Implement.** In the `loadDirectory(path).then` merge, append `revealedHiddenChild(path, selectedPath, selectedDirectory)` when it is not already in `entries`, keeping directories first. Re-merge when `selectedPath` changes for directories that are already loaded. Dim rows whose last segment starts with `.` (`data-hidden-entry`, `opacity-70`). Change `scrollIntoView` to `{ block: "center" }`.
- [ ] **Step 5: Run** both files, plus `tests/desktop/inspector-files-panel.test.tsx` and `tests/desktop/work-inspector-files.test.tsx`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(desktop): reveal files under hidden folders in the Chat file tree (ENG-714)`

### Task 3: Web tree reveal

**Files:**
- Modify: `shell/src/components/chat/WebChatFileTree.tsx:53-85` (listing merge), its row rendering, and selection scroll
- Test: `tests/shell/web-chat-inspector.test.tsx`

**Interfaces:** Consumes `revealedHiddenChild` from Task 2.

- [ ] **Step 1: Write failing test** `reveals a selected file under a hidden home folder`. Mock `/api/files/list` with no dot entries. Open `~/.config/stripe/credentials.json` from a message. Assert that tree items `.config`, `stripe` and `credentials.json` exist, the file has `aria-selected="true"`, and `scrollIntoView` was called with `{ block: "center" }`.
- [ ] **Step 2: Run** `pnpm exec vitest run tests/shell/web-chat-inspector.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** Merge the synthetic child into `all` before filtering (map it to the tree's `FileEntry` shape `{ name, type }`). Dim hidden rows the same way as Task 2. Scroll the selected row into view, centred, after the listing settles.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(shell): reveal files under hidden folders in the web Chat file tree (ENG-714)`

### Task 4: Extend the shared file menu

**Files:**
- Modify: `packages/ui/src/files/FilePreviewActions.tsx`
- Test: `tests/ui/file-preview-actions.test.tsx`

**Interfaces:**
- Produces: `export type FileActionHandlers = { onOpenInSidebar?: () => void; onOpenInEditor?: () => Promise<void> | void; onOpenInFiles?: () => Promise<void> | void; onCopyFullPath?: () => Promise<void>; onCopyPath?: () => Promise<void>; onCopyImage?: () => Promise<void>; onDownload?: () => Promise<void> | void; onMoveToTrash?: () => void }`. `FilePreviewActions` props become `FileActionHandlers & { name: string; children: ReactElement; pending?: boolean; zIndex?: number }`.

- [ ] **Step 1: Write failing tests**
  - Given all handlers, the menu items appear in the Global Constraints order.
  - With `onCopyFullPath` present, the relative item reads `Copy relative path`. Without it, `Copy path`.
  - Selecting `Copy full path` calls the handler and shows `Path copied`. If `onOpenInEditor` rejects, the menu shows `Could not open Editor. Try again.`
  - Nested inside `ChatContextMenu`: right-clicking the child shows the file menu and no `Copy chat ID` item.
- [ ] **Step 2: Run** `pnpm exec vitest run tests/ui/file-preview-actions.test.tsx`. Expected: new tests FAIL.
- [ ] **Step 3: Implement.** Extend the `Action` union and the `actions` table with `sidebar`, `editor` and `fullPath`, with the error copy for each. Keep the existing `stopPropagation`.
- [ ] **Step 4: Run** the file plus `tests/ui/chat-row-menu.test.tsx`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui): add sidebar, Editor and full-path actions to the file menu (ENG-714)`

### Task 5: Electron file-target actions (tree rows and preview)

**Files:**
- Create: `desktop/src/renderer/src/features/files/file-target-actions.ts` (pure `fileTargetFullPath`), plus `use-file-target-actions.tsx`
- Modify: `desktop/src/renderer/src/features/files/use-inspector-file-actions.tsx` (delegate to the new hook), `desktop/src/renderer/src/features/panels/InspectorResourcePreview.tsx:79-90`
- Test: `tests/desktop/file-target-actions.test.ts`, `tests/desktop/inspector-files-panel.test.tsx`

**Interfaces:**
- Consumes: `FileActionHandlers` (Task 4), `InspectorFileTarget` (`features/panels/InspectorFilesPanel.tsx:19`), `openResourceInDesktopEditor(resource, isCurrent)` (`features/editor/desktop-editor-store.ts:163`), `Project.localPath` (`stores/board.ts`).
- Produces:
  - `fileTargetFullPath(target: InspectorFileTarget, projects: readonly Project[]): string | null`
  - `useFileTargetActions(): { actionsFor(target: InspectorFileTarget, kind: "file" | "directory", options?: { openInSidebar?: () => void; moveToTrash?: () => void }): FileActionHandlers; download: ReturnType<typeof useDesktopFileDownload> }`

- [ ] **Step 1: Write failing pure tests.** Home `.config/stripe/credentials.json` → `/home/matrix/home/.config/stripe/credentials.json`. A project with `localPath: "/home/matrix/home/code/app"` and path `src/a.ts` → `/home/matrix/home/code/app/src/a.ts`. A project with no `localPath` → `null`. A project with a `worktreeId` → `null`.
- [ ] **Step 2: Write failing panel test.** Right-click a file row in the inspector tree to show `Open in Editor` and `Copy full path`. Selecting `Open in Editor` calls the mocked `openResourceInDesktopEditor` with `{ kind: "home", path }`. Directory rows show no `Open in Editor`.
- [ ] **Step 3: Run** both. Expected: FAIL.
- [ ] **Step 4: Implement.** Move the open-in-Files, download and archive logic out of `use-inspector-file-actions.tsx` into `useFileTargetActions`, keyed per target, keeping the `assertCurrent` runtime/auth guard. `renderEntry` and `InspectorResourcePreview` then spread `actionsFor(...)` into `FilePreviewActions`. `onOpenInEditor` is set for files only, and throws when `openResourceInDesktopEditor` resolves `false`.
- [ ] **Step 5: Run** both files plus `tests/desktop/work-inspector-files.test.tsx`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(desktop): shared file-target actions for Chat sidebar tree and preview (ENG-714)`

### Task 6: Electron Chat message file menu

**Files:**
- Modify: `desktop/src/renderer/src/components/conversation/presentation.ts:150-172` (callback), `transcript.tsx:330-336` (bind `executionRoot`), `message.tsx:444-463,514-538` (wrap links), `features/chat/CanonicalChatWorkspace.tsx:1320-1329` (supply the callback)
- Test: `tests/desktop/chat-message-navigation.test.tsx`

**Interfaces:**
- Consumes: `useFileTargetActions` (Task 5), `resolveChatInspectorTargetForRun` (`features/work/work-files-scope.ts:36`).
- Produces: `ConversationPresentationCallbacks.fileActions?: (path: string, executionRoot?: CanonicalChatExecutionRootRef) => (FileActionHandlers & { name: string }) | null`

- [ ] **Step 1: Write failing tests** (render `MessageResponse` / transcript with a `fileActions` mock that returns handlers):
  - Right-clicking the `~/.config/stripe/credentials.json` chip shows `Open in sidebar`, `Open in Editor`, `Open in Files`, `Copy full path`, `Copy relative path` and `Download`, and no `Copy chat ID`.
  - A markdown link `[creds](~/.config/stripe/credentials.json)` gets the same menu.
  - `` `src/a.ts:42` ``: `fileActions` is called with a path that has no `:42` suffix.
  - A folder chip `` `apps/` ``: the menu has no `Open in Editor` and no `Download`.
  - Left-click still calls `openFile` (existing tests stay green).
- [ ] **Step 2: Run** `pnpm exec vitest run tests/desktop/chat-message-navigation.test.tsx`. Expected: new tests FAIL.
- [ ] **Step 3: Implement.** Route `fileActions` through the callbacks ref, like `openFile`. Wrap `ChatMessageFileLink`, the folder `code` chip and file anchors in `FilePreviewActions` when `fileActions(value)` is non-null. In `CanonicalChatWorkspace`, resolve the target with `resolveChatInspectorTargetForRun` and return `actionsFor(target, kind, { openInSidebar: () => fileNavigation.open({ chatId, target }) })`.
- [ ] **Step 4: Run** the file plus `tests/desktop/conversation.test.tsx`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): right-click file actions on Chat message paths (ENG-714)`

### Task 7: Web Chat message, tree and preview file menu

**Files:**
- Modify: `shell/src/components/ui-blocks/index.tsx:72-80` (context plus `a` override), `shell/src/components/ChatApp.tsx:377-386,651-662` (provide handlers), `shell/src/components/chat/WebChatFileTree.tsx` (rows), `shell/src/components/chat/ChatFilePanel.tsx:63-104` (header)
- Create: `shell/src/components/chat/web-chat-file-actions.ts` (pure handler factory)
- Test: `tests/shell/chat-file-actions.test.tsx` (new)

**Interfaces:**
- Consumes: `FileActionHandlers` (Task 4), `normalizeChatFileReference` (`packages/contracts/src/file-preview.ts:147`), `useFileBrowser.getState().requestView` with `navigation.openFiles()` (pattern at `chat/WebProjectAgentContext.tsx:150-155`).
- Produces:
  - `ChatFileActionsContext: React.Context<((path: string) => (FileActionHandlers & { name: string }) | null) | undefined>` exported from `ui-blocks/index.tsx`
  - `webChatFileActions(deps: { openInSidebar(path: string): boolean; openInFiles(target: FileResourceRef, isDirectory: boolean): void; download(target: FileResourceRef): Promise<void>; copy(text: string): Promise<void> }, path: string, scope: { projectId?: string; worktreeId?: string; projectLocalPath?: string }): (FileActionHandlers & { name: string }) | null`

- [ ] **Step 1: Write failing tests**
  - In the web Chat, right-clicking a message chip `~/.config/stripe/credentials.json` shows `Open in sidebar`, `Open in Files`, `Copy full path`, `Copy relative path` and `Download`, with no `Open in Editor` and no `Copy chat ID`.
  - `Copy full path` writes `/home/matrix/home/.config/stripe/credentials.json`.
  - `Open in sidebar` opens the inspector preview, the same as a left-click.
  - Right-clicking a `WebChatFileTree` file row, or the `ChatFilePanel` header, shows the same items.
- [ ] **Step 2: Run** `pnpm exec vitest run tests/shell/chat-file-actions.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** Use the factory for handler logic so components hold no business logic. `ChatInlineCode` and the `a` override read the context and wrap file links in `FilePreviewActions`. Pass handlers through context, because `MessageResponse`'s memo ignores prop changes. Leave the existing root `onClickCapture` left-click behaviour unchanged.
- [ ] **Step 4: Run** the file plus `tests/shell/web-chat-inspector.test.tsx`, `tests/shell/chat-file-panel.test.tsx` and `tests/shell/rich-content-file-image.test.tsx`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(shell): right-click file actions in the web Chat (ENG-714)`

### Task 8: Gates and live check

- [ ] **Step 1:** `bun run typecheck && bun run check:patterns && bun run test`. Expected: all pass.
- [ ] **Step 2:** `npx react-doctor@latest desktop` and `npx react-doctor@latest shell`. Fix any findings in changed files.
- [ ] **Step 3:** `bun run build:shell:production`. Expected: success.
- [ ] **Step 4:** Sync to the Mac worktree and check live in Electron Desktop: right-click a path in chat `chat_006d2780d6794b01868e631c7dfd30d4`, use each item, open `~/.config/stripe/credentials.json` and confirm the tree reveals it, and confirm the delete dialog Copy works. Check the web Chat on the tunneled shell.
- [ ] **Step 5:** Update the spec if behaviour changed, and commit.

# 2760: Chat file actions

Ticket: [ENG-714](https://linear.app/matrix-os/issue/ENG-714/improve-file-links-sidebar-preview-and-right-click-actions-in-electron)

## Goal

Files mentioned in Chat are easy to act on. Right-clicking a path offers the
usual file actions, opening a file shows where it lives in the sidebar tree,
and the project delete dialog lets people copy the name they must type.

## Affected surfaces

Electron Desktop, Web Desktop, Web Canvas (the web Chat window is shared by
both web presentations). Web Mobile shares the web Chat window and inherits
the behaviour; touch has no right-click, so the menu is not reachable there
(platform limitation, recorded here). Native Mobile: N/A, it has no file
inspector.

## Behaviour

1. **Delete project dialog (Electron Desktop).** The project name is shown as
   its own selectable chip (one click selects the whole name) with a Copy
   button. Typing the name still gates the Delete button.
2. **File menu.** One shared right-click menu, built in `packages/ui`, used on:
   file paths in Chat messages (inline-code chips and markdown file links), sidebar
   tree rows, and the sidebar preview header. Items, shown when available:
   - Open in sidebar
   - Open in Editor (Electron Desktop only; the web Chat has no Editor)
   - Open in Files
   - Copy full path (`/home/matrix/home/...` for home files; project files use
     the project's files location; omitted for worktree files)
   - Copy relative path
   - Download
   - Move to Trash (sidebar tree only, as today)

   The file menu takes precedence over the transcript menu (Copy selected text,
   Copy chat ID) when the right-click lands on a path. Inline paths with a line
   suffix (`src/a.ts:42`) become file chips and act on the file itself.

   **Web limitation:** markdown file links (`[x](path)`) in the web Chat keep
   Streamdown's default link renderer, whose link-safety confirm is on by
   default; replacing it would drop that confirm for every web link. On web the
   menu covers inline path chips, tree rows and the preview header.
3. **Reveal in the tree.** Opening a file from Chat expands every folder on its
   path and scrolls the file to the centre of the tree, selected. The gateway
   hides dot-folders from listings (`files-tree.ts`), so when the opened file
   sits under one (e.g. `.config/stripe/credentials.json`) the tree adds only
   that folder chain, styled dimmed. Other hidden folders stay hidden.

## Approaches considered

- **Hidden folders.** (a) Client adds only the hidden ancestor chain of the
  opened file (chosen: works on existing computers with no server release, no
  change to what is listed otherwise). (b) Gateway `?hidden=1` listing flag
  plus a tree toggle (needs a host-bundle release; broader exposure of dotfiles
  such as credentials in the tree). (c) A "Show hidden files" toggle (rejected
  by the requester in favour of (a)).
- **Menu placement.** (a) One shared menu component with callbacks supplied by
  each surface (chosen, matches the existing `FilePreviewActions`/`renderEntry`
  pattern). (b) Per-surface menus (rejected: duplicated logic, drift).

## Acceptance checks

- Right-clicking a file path in a Chat message opens the file menu; each item
  does what it says on Electron Desktop and the web Chat.
- Opening `~/.config/<dir>/<file>` from Chat expands `.config` and `<dir>` and
  shows the file selected and in view.
- The delete dialog name can be selected with one click and copied with the
  button; Delete stays disabled until the typed name matches.

## Risks

- Nested Radix context menus: the inner trigger must stop propagation so the
  transcript menu does not also open.
- Copy full path for project files depends on the project root being known;
  the item is omitted rather than guessed.
- Security: no new endpoints; listing a hidden directory uses the existing
  `/api/files/list` path validation and deny list.

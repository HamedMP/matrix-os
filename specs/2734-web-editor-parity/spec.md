# Dedicated Editor in the Web OS views

**Ticket** [ENG-722](https://linear.app/matrix-os/issue/ENG-722/match-the-electron-editor-in-the-web-os-views)

## User journey

- Web Desktop and Web Canvas open one dedicated Editor at `__editor__` from the launcher or a single home file's **Open in Editor** action in Files. Electron Desktop provides the reference workflow and shares the tab strip.
- Browse Matrix home, open multiple files, switch tabs, and save the selected file. Switching views, minimizing, or closing and reopening the window retains tabs and unsaved edits within the same authority.
- A dirty tab requires confirmation to close. A failed save keeps the draft. A changed server version blocks Save until the user reloads or explicitly overwrites. A computer, user, or session change clears the old workspace.
- Organization drives, Chat and project/worktree handoffs, the separate VS Code integration, and mobile Editor entry points are outside this slice.

## Authority and failure modes

| Existing endpoint | Access | Use |
| --- | --- | --- |
| `GET /api/files/list` | Owner session, selected runtime | Existing home file tree |
| `GET /api/files/blob` | Owner session, selected runtime | Read bounded UTF-8 content; check for an external edit |
| `PUT /api/files/blob` | Owner session, selected runtime | Write only the selected home path |

Both web renderers use the same in-memory workspace, scoped by the shell's user, session, and resolved gateway. The client validates exact relative paths with the shared contract. The gateway applies its existing path, authorization, body-size, and atomic rename checks. Requests time out after 10 seconds. An authority change aborts outstanding work and ignores late results. The web editor bounds tabs and file bodies, and reports generic load and save errors. The pre-save comparison detects changes already visible on the server. The existing PUT has no atomic compare-and-swap between that check and the write. Reloading the page drops unsaved in-memory edits.

## Acceptance

- Regression coverage exercises canonical launch and restore, path-scoped reads and writes, draft retention on failure, conflicts, and runtime isolation.
- Verify the launcher and Files handoff, multiple tabs, saved bytes, and unsaved-close behavior in Web Desktop and Web Canvas. Verify the equivalent journey in real Electron Desktop with the same disposable fixture.
- Ask affected web and Electron users to review the workflow, especially save and discard behavior.
- Public docs follow-up in `FinnaAI/matrix-os-site/content/docs/` can describe the Editor shortcut and Files handoff when the web fix ships.

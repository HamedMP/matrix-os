# Per-terminal sizing (spec 2772, ENG-756)

## Goal

Each herdr terminal is sized to the panes that show it, the way Herdr sizes each pane's
terminal. A split pane that is half as tall as its neighbour gets half the rows and keeps
the configured font size.

## Problem

The runtime arbitrates one grid size per workspace (`workspaceResizeProposal`): the
largest live hard proposal across every tab of the workspace, applied to every tab.
Studio split panes are tabs in the same workspace, so a half-height pane receives the
full-height pane's rows, and the client scales that oversized grid down (font floor
10px against a 13px configured font). That grid model comes from Zellij, where the tabs
of a session share one terminal size. A herdr-core terminal owns its own PTY, so the
grid can follow each terminal's viewers.

## Behaviour (flag `MATRIX_TERMINAL_TAB_SIZING=1`, runtime env, off by default)

- T1. For a herdr-engine tab, the grid size is the largest live hard proposal among the
  viewers of that tab only. Two viewers of one terminal still share the larger size, so
  a smaller viewer never shrinks another writer's grid.
- T2. A resize of one herdr tab resizes only that tab's terminal and notifies only that
  tab's viewers (`canonical-size`). Other tabs keep their size.
- T3. The size returned for a herdr tab (attach `attached`/`snapshot` frames, `Resize`
  results) is that tab's size. Before any viewer of the tab declares a size, it is the
  grid used to open the PTY. When the last viewer leaves, the attachment closes.
  A later attachment starts with the stored workspace grid until a hard viewer resizes it.
- T4. Zellij-engine tabs keep the workspace-wide arbitration: tabs of one Zellij session
  share its size. While any Zellij tab exists, that session owns the stored workspace
  grid. A Herdr resize only changes its own attachment and a Zellij resize only
  considers and notifies Zellij tabs. In a workspace containing only Herdr tabs, the
  latest accepted size remains the default for a new attachment.
- T5. With the flag off, nothing changes.

## Wire and state

No schema change: frames and results keep the `canonicalSize` field and shape. The
per-tab size lives on the runtime's in-memory attachment for that tab (bounded by the
attachment cap, dropped with the attachment). After a runtime restart a tab starts from
the workspace size until a viewer declares its own, which is the same as today.

## Failure modes

- A terminal resize failure disconnects that tab's viewers and closes the empty
  attachment, as the workspace path does; other tabs are untouched.
- Concurrent resizes stay serialized by the runtime's workspace mutation queue.

## Acceptance

- Unit: two herdr tabs with hard proposals 180x60 and 100x30 keep their own sizes; each
  terminal is resized only with its own size; each tab's viewers hear only their size.
- Unit: two viewers of one herdr tab share the larger size; a soft release drops back.
- Unit: Zellij tabs keep the shared workspace size with the flag on.
- QA: split down in Web Studio; both panes render at the configured font size.

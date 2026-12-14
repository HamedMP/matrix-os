# Live mirror

## Baseline

Read-only comparison on 2026-12-14 against 16649d13ac. The reference multiplexer's list reported 312 live
terminals, 183 with parents, 233 with a location, 172 with a name, 80 finished entries omitted, two machine
profiles and eight qualified addresses. Counts change during work. The table shows the tree, name, agent or
program, location and state. Its JSON list adds the working directory and turn. The layout document supplies
the ordered Spaces and tabs. Only the list was inspected on the working machine. Document and write tests
use an isolated server.

| Reference                                                                | Matrix at baseline                                                                                                                         | Evidence in v2                                                                                                              |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Spaces in document order, explicit name or folder, location on terminals | Empty names fall back to a folder or “Space”. Location is ignored.                                                                         | packages/client/src/computers/live.ts, spaceName                                                                            |
| Ordered tabs, named or numbered, split panes in layout order             | Tab order is preserved. Addresses are sorted alphabetically and split weights are discarded.                                               | crates/matrix-core/src/attach/world.rs, tab and apps/web/src/computers/open-live.ts, toTree                                 |
| Name, title, where, program and cwd                                      | Shell titles can hide useful names. Only agent sessions get synthetic facts, without cwd.                                                  | apps/web/src/terminal/facts.ts, withSessionAgents                                                                           |
| Children, including shells and commands in their own terminals           | Tabs page has a flat indented list. Opening an unplaced child loses the Space. Sidebar separates saved and open rows.                      | packages/client/src/computers/live.ts, terminalTree and apps/web/src/library/live.tsx, openItem                             |
| Agent icon, working, blocked, done, idle and error                       | Core maps blocked to needs-you and error to failed. Cards use two generic marks.                                                           | crates/matrix-core/src/attach/world.rs, state and apps/web/src/computers/live-tab-card.tsx                                  |
| Turn and current working directory                                       | Foreground directory wins. Live turn is discarded.                                                                                         | crates/matrix-core/src/attach/world.rs, terminal                                                                            |
| Live updates and attention                                               | Events trigger a snapshot. A quiet connection times out. Polling is every 1.5 s. A one-second notification batch can coalesce transitions. | crates/matrix-core/src/attach/watch.rs, packages/client/src/computers/desktop.ts, apps/web/src/notifications/transitions.ts |
| Connected and disconnected machines                                      | Matrix computers have separate links. Qualified terminals have no attach route. Machine profiles are discarded.                            | crates/matrix-core/src/attach/world.rs, build                                                                               |
| Finished terminals hidden by default, count reported                     | Finished entries are excluded. Stale layout leaves still render empty tabs.                                                                | crates/matrix-core/src/attach/world.rs, node                                                                                |
| Shared edits and End                                                     | Rename rejected, no live tab creation. End kills a verified live terminal. Page uses a modal and describes closing incorrectly.            | crates/matrix-core/src/attach/rpc.rs, apps/web/src/computers/end-live.tsx                                                   |

## Boundaries

A child with its own terminal address has a separate stream. An ordinary process sharing a terminal has no
separate input or replay stream in the list API. Its foreground program belongs to that pane. A peer address
must remain distinct from a local address with the same suffix. A display name alone cannot identify a computer.

## Implementation and integration

- The adapter now filters finished leaves, keeps split traversal order, normalizes status and harness IDs,
  resolves names from the document and location, and refreshes on events and a three-second fallback.
  The Tabs page shows agent marks, turn, location, cwd and collapsible terminal descendants. Selecting
  a child reuses the owning Space and focuses the exact pane.
- Tab rename uses the existing terminal rename route. The engine edits the versioned document, preserves
  unrelated fields and updates location labels on that tab and its unplaced descendants. The Space page,
  sidebar and pane route live actions through the owning computer. End requires inline confirmation and
  waits for the engine before dismissing a mounted live terminal.
- The world watcher owns live attention events. Each observed transition to needs-you is delivered immediately
  through the existing notification preferences. Identical snapshots and the terminal facts watcher stay quiet.
  The polling interval can still miss a transition that begins and ends between two snapshots.
- Space rename and new tabs use the versioned live edit operation on a remote link. ⌘T waits for the
  returned address to appear in the same Space before attaching. A timeout leaves the document intact
  so the user can check it before retrying.
- The snapshot retains machine IDs, peer states, hidden finished counts and per-terminal details.
  Peer links require a unique permanent ID and an independent Matrix connection.
- A single sidebar tree filters by place and expanded parent before publishing numbered shortcuts.
  A saved entry with no running terminal can be unlinked from just that Space. Membership in a linked
  project does not add a session to a Space.
- Native descendants with their own terminals get IDs derived from the Matrix parent session, terminal
  address and creation time. Attach, rename and End resolve the ID again against the current engine list.
  A changed address owner cannot inherit an old child ID.

# 2720 · Herdr tabs and panes from ssh machines, synced both ways

Status: approved by Hamed, 2026-12-02. Linear: [ENG-650](https://linear.app/matrix-os/issue/ENG-650).
Plan: [plan.md](plan.md).
Builds on: [2706 Terminal window like Herdr](../2706-terminal-window-herdr/spec.md).
Needs: the herdr-core 0.1.23 upgrade (ENG-580) first.

## Goal and why

In the Electron Terminal window, an ssh machine's terminals appear in the same
spaces, tabs and panes as in the Herdr app. Today a Herdr tab with several panes
shows up as separate terminals. A layout change in either app shows in the other.

## Decisions

Hamed's (2026-12-02):

1. **Remote machines only.** Herdr's terminals on this Mac stay out; the
   window's own local terminals keep their private core and saved layouts.
2. **Two-way sync** of the layout.
3. **A new terminal in a Herdr space gets a new one-pane tab there**, in both apps.
4. **Hide Pane removes the pane in both apps**; its terminal keeps running, like
   Herdr's "Send back".

Proposed here, to correct in review:

5. Sync lives in Electron's main process. The window gets validated layouts and
   sends typed intents; it never sees the document or the core.
6. Focus, zoom and which tabs are on Matrix's top bar stay local to Matrix.
7. Changed after check 0: remote `doc` events trigger a read, and a 60 s version
   check is the safety net. The approved draft polled every 3 s.
8. Matrix adds tabs (new terminal, first split) and removes a tab when its last
   pane goes. Creating, deleting and renaming spaces, and renaming and reordering
   tabs, stay in Herdr.
9. A resize changes only the two neighbours of the dragged gap.

## What was checked

- Core 0.1.23 stores the layout in the document `herdr-app`: `spaces[]`, each with
  `tabs[]`, each with a `root` tree. Nodes are `row` or `column` with any number of
  `children`, or `block` with `content.terminal`. `size.weight` is optional.
- Ids are stable: spaces `sp…`, tabs `t…`, blocks `p…`, nested containers `s…`, each
  followed by 32 hex digits. A tab's root has the tab's id. Spaces carry `folder`, `id`,
  `name`, `tabs`; tabs carry `id`, `name`, `root`. An unnamed one has `name: ""`.
- A tab's root was always a `row`, even with one pane. Nested containers always had
  the other axis and more than one child. Matrix writes the same shape: a same-axis
  split adds a sibling, and a nested container left with one child is collapsed.
- `content.terminal` is always bare (`t7`), so it names a terminal on the document's
  own machine. Main adds and strips the `machine/` prefix. A prefixed or unknown
  reference makes that tab read-only.
- Herdr's `herdr.d.ts` says tabs are "shared through that machine's core doc", while
  selection, focus and zoom belong to each screen. So the ssh machine's own document
  is the one to mirror, also when Herdr runs on the Mac.
- `doc.get { name, on }` read it from another machine. `doc.set` also takes `on`, takes the version
  it read, and by its schema fails with `conflict` if that changed. Values are at most 1 MiB.
- On the two machines read: 8 spaces, 39 tabs, at most 4 panes in a tab, and only
  `terminal` content and `weight` sizes.
- `doc.get` also works on the two other machines, whose cores are 0.1.20 and 0.1.22.

### Check 0 (2026-12-02, Herdr on the Mac, a throwaway 0.1.22 core session over ssh)

- Outside `doc.set { on }` worked. A stale version gave `conflict`.
- Herdr showed the outside pane, then split and renamed on top of it: both edits kept.
- A subscription without `docs` gets `doc` events from added machines:
  `{ type: "doc", machine, data: { name, version } }`. `docs: ["herdr-app"]` does too;
  `docs: ["machine/herdr-app"]` got none.
- Herdr keeps unknown fields on a tab but dropped one at the top of the document.
- Same-axis split: a sibling is added and the pane's weight is halved (0.5 to
  0.25 + 0.25). Other axis: a new container takes the pane's `size`, its children have none.
- `pane.close` ended the terminal. Its column collapsed, and the remaining pane took
  the column's `size`.
- **Not checked:** what `pane.resize` writes (it needs the pane on screen), closing a
  tab's last pane, and two edits landing in the same instant.

## Behaviour

- **Sidebar:** Herdr spaces are the spaces under their ssh machine. Terminals
  in no Herdr tab stay listed under the machine.
- **Open:** choosing a terminal opens its whole Herdr tab, with that pane focused.
- **Names:** a tab shows its Herdr name, else the focused terminal's title.
- **Split:** starts a terminal on that machine, then adds it beside the pane.
- **Resize, swap, move:** change only that tab. A resize is written once, on release.
- **Close:** as today, Cmd+W and the pane's close button end the terminal after
  the existing confirmation. Its node is then removed if Herdr has not done so.
- **Hide Pane** (Cmd+Shift+W, and close inside a terminal): removes the node in
  both apps. The terminal keeps running and is listed under the machine.
- **Last pane:** when a tab's last pane is closed or hidden, its tab is removed.
  The space stays, even when empty.
- **New terminal** (Cmd+T, Cmd+N, `+`) with a Herdr space active: starts it on that
  machine and appends a one-pane tab to that space. With only the machine or All
  active, it belongs to no Herdr tab, as today.
- **First split** of a terminal in no Herdr tab: creates its tab in the active Herdr
  space of that machine, else in its first space. With no space, it is refused with
  a short notice.
- **Change from Herdr:** appears as its event arrives, usually within a second.
  Focus stays on its terminal, or moves to a neighbour if that pane went away.
- **No document, or a core without `doc.*`:** the machine works as it does today,
  with layouts saved in the window. A machine with a document ignores those saved
  layouts but does not delete them.

| State | What the person sees |
| --- | --- |
| Loading | Terminals listed as today; panes appear when the layout arrives |
| Machine unreachable | Last layout, with the machine's existing status; layout edits disabled |
| Unknown format in one tab | Its readable terminals listed singly; that tab is read-only |
| Unknown document format | Today's flat list, and "Layout is managed in Herdr" |
| Edit failed | The layout returns to the stored one, with "Could not change the layout" |

## Design

**Source of truth:** the machine's `herdr-app` document. Matrix keeps no second copy.

**Reading.** The existing events connection already receives `doc` events. One for
`herdr-app` with a `machine` triggers `doc.get` there. Main also reads when the window
starts watching, when a machine connects, after `missed` or a reconnect, and every 60 s.
One read per machine is in flight; a change during it causes one more. Nothing runs when
the window is not watching. Main announces only when the version or state changes.

**Writing.** An intent names the machine, the tab and stable node ids. Main:

1. reads the latest document and finds the nodes by id;
2. changes only those nodes in the raw JSON, so unknown fields survive;
3. validates the result and calls `doc.set` with the version it read;
4. on `conflict`, starts again from step 1, at most 3 times;
5. if a named node is gone, gives up without writing.

Writes are queued per machine. A timed-out `doc.set` is not retried blindly: main
re-reads and shows what is stored.

**Tree conversion.** A pure module turns Herdr's n-ary tree into the existing
binary `PaneTab` for display. A container with children A, B, C becomes
A | (B | C), and each split keeps the container id and child index. Resizing it
changes the weights on either side and leaves their total unchanged. For A | B | C,
dragging the first gap changes A and B only; the drag preview also adjusts the inner
ratio so C stays still. A pointer resize is written on release and keyboard resizes
300 ms after the last key. `TerminalPaneTree` has no release callback today, so it
gains one. A missing weight counts as 1. Writing always edits the Herdr tree, never converts back.

**Splits and new tabs.** The terminal starts before the document write. If the write fails, it
keeps running and is listed on its own; main never kills it.

**IPC** (Terminal window only, enforced by the existing sender policy):

| Channel | Kind | Payload |
| --- | --- | --- |
| `local-terminal:layouts` | invoke | none; returns each machine's layout and state |
| `local-terminal:layout-edit` | invoke | one of `split`, `add-tab`, `remove-pane`, `resize`, `swap`, `move`; returns ok or a bounded reason |
| `local-terminal:layouts-changed` | event | one machine's layout and state |

## Security

| Boundary | Rule |
| --- | --- |
| Renderer to main | Strict Zod union per intent; machine, node and terminal ids use bounded patterns; main window refused |
| Core to main | Document is untrusted: at most 1 MiB, 64 spaces, 256 tabs, 16 panes per tab, depth 16; names stripped of control characters and capped at 64 |
| Main to renderer | Validated layout only, never raw JSON, core messages or paths |
| Credentials | None added; the core's existing ssh connection is used |

Over a limit, that tab or document is read-only; nothing is truncated and written
back. Errors shown to the person are fixed strings; main logs the stable kind.

## Wiring, limits and shutdown

- The sync service is created with the local terminal host and receives its core
  connection by injection. It starts with the window's first `layouts` call.
- `doc.get` and `doc.set` time out after 5 s, the client's current limit.
- At most 64 machines, one cached layout each, and 32 queued edits per machine.
- Removing a machine drops its cache, queue and timer. Closing the window stops
  polling. Quitting cancels queued edits; one already sent may still land.
- No new files or tables. The old saved layouts are untouched, so removing this
  feature restores today's behaviour.

## Goals and non-goals

Not here: Herdr's terminals on this Mac, Matrix computers, Web and mobile, Herdr
mods and themes, syncing focus or zoom, managing spaces, and the other Terminal
work (search and Cmd+K, list redesign, sounds), which gets its own designs.

**It fails if** it ever loses or scrambles someone's Herdr layout, even if
everything else works.

## Approaches

- **Main-process sync (recommended):** one validated place for reads, writes and
  conflicts. Costs three IPC channels.
- **Sync in the renderer:** less plumbing, but gives the window raw core access.
- **Drive the Herdr app:** reuses its commands, but only works while Herdr runs.

## Tests and acceptance

Written first, failing before the change:

1. Conversion: 1 to 16 panes, nested and n-ary, missing weights. A no-op edit leaves
   the raw JSON unchanged.
2. Every intent keeps unknown fields on documents, tabs and nodes.
3. A conflict between read and write keeps both changes; a vanished node writes nothing.
4. Oversized, too deep or unknown documents never cause a `doc.set`.
5. Sender policy refuses the main window; malformed intents are refused.
6. Integration against a real pinned core in a temporary session: two clients edit
   the same document, and both end with the same tree.
7. By hand on a disposable ssh machine with Herdr open: a four-pane tab matches,
   and split, resize, move and close show up in both directions.

Check 0 passed; its results are above.

Never test writes on a real `herdr-app` document before 1 to 6 pass.

| Surface | Scope |
| --- | --- |
| Electron Desktop | All of the above, with screenshots and a recording |
| Web Canvas, Web Desktop, Web Mobile, Native Mobile | N/A: they have no ssh machines from this device's core (reviewer to approve) |

## Delivery

1. herdr-core 0.1.23 (ENG-580, its own PR).
2. Check 0: done.
3. Read-only mirror: reading, conversion, sidebar and tabs.
4. Two-way edits.

3 and 4 are one native stack sharing one ticket.

**Public docs:** a separate `FinnaAI/matrix-os-site` PR under `content/docs/` (plan task 11). It merges
after the feature is released, because that site deploys from `main`.

## Risks

- **Herdr's format can change:** strict parsing plus read-only fallback.
- **Herdr may overwrite an outside edit:** it did not in check 0; check 7 repeats it
  on the finished feature.
- **Overlap:** #3635 (open, conflicting) and draft #3748 touch the same window
  files. Rebase onto whichever lands first.

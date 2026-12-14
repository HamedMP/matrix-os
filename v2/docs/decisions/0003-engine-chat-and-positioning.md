# 0003 Engine, terminals, chat and positioning

Status: decided by Hamed on 2026-12-14.

## Engine and terminals
- **matrix-core now, thin.** It supervises the terminal engine and serves one local socket; the app never talks to
  the engine directly. It starts with the app now and becomes a login service when remote computers arrive.
- **Remote computers:** matrix-core to matrix-core over SSH (installed by the onboarding SSH-hosts step). Later routes:
  Tailscale/Headscale and the Matrix platform relay. One protocol for terminals, files and agents everywhere.
- **⌘[ / ⌘]** move focus between panes. Back and forward move to ⌘⌥← / ⌘⌥→.
- **⌘Q** closes the app; terminals and agents keep running in matrix-core (one-time hint). ⌥⌘Q quits and ends them.

## Chat and providers
- **Claude Code and Codex together** in the first chat slice, with full parity with a mature MIT-licensed agent GUI
  (providers, harnesses, threads, composer, approvals, diffs, checkpoints). Its code may be ported; the license notice
  goes in `THIRD_PARTY_NOTICES.md`, never in code, docs or commits.
- **Storage:** SQLite inside matrix-core on each computer (chat history, session state, event log with a resume cursor).
  Postgres stays for Matrix Cloud and opt-in owner databases. This amends the 1.x Postgres-only rule for 2.0.
- **Approvals** (approve/deny commands) ship in the first slice; the default is "Ask before commands".
- **Chat UI:** AI Elements installed through shadcn on Base UI, with the `ai` package for message types; our
  contracts map to its message shape at the adapter edge.

## Positioning
- **Lead story:** your own computers first. The desktop app is free; a Matrix cloud computer is an optional add-on.
- **Audience:** individual builders first; teams and shared workspaces in Phase 2.
- **Approved designs:** Settings (4 frames), Onboarding 2 (6 frames), Positioning & moat board.

## Agents and orchestration (Hamed, 2026-12-14; on hold: "too complex, ship terminals and chats first")
- The Inbox (Needs you + Queue) is a rail item with a count badge; the status bar's "N need you" opens it.
- Pinned agents appear only under Pinned; the Agents count excludes them.
- Pipelines: the Polish stage (the person) can send work back to Build with notes.
- Every agent shows its own harness icon.

## Computers and Herdr (Hamed, 2026-12-14)
- Add computer over SSH: pick a host from `~/.ssh/config`; Matrix installs matrix-core there over SSH and tunnels to it.
- Existing Herdr work is attached live, not copied: Matrix connects to the same running terminals, so both apps see
  the same sessions. Closing from Matrix asks first.
- A Herdr space becomes a Matrix Space; its tabs become that Space's tabs; subagent terminals nest under their parent.

## Closing tabs (Hamed, 2026-12-14; replaces "close keeps it running")
- Closing a terminal tab or pane (× or ⌘W) ends it. There is no hidden background list and no "Open a session…".
  If something other than the idle shell is running, closing asks first. Quitting the app (⌘Q) still keeps every
  terminal running, and they come back on the next launch.
- Closing a chat archives it. Archived chats stay searchable in ⌘K and can be restored; deleting one asks first.

## Several computers (Hamed, 2026-12-14; Figma "70 · Computers" approved)
- Sidebar Tabs: under All computers, tabs are grouped per computer (collapsible); selecting one computer, project or
  Space shows only its tabs ("Tabs · <place>").
- ⌘T opens on the focused computer (or the project's or Space's); only under All computers it asks which. ⌥⌘T or
  right-click on New terminal opens "New on…".
- Sidebar rows stay 29px.
- Closing a live Herdr tab ends it in Herdr too, after asking. Removing a computer uninstalls matrix-core there but
  leaves running agents alone. Retrying after 20 s without a link, Offline after 2 min. Settings › Computers lists
  every computer under an "All computers" row.
- No modals for computers (Hamed): Add computer is a page in the workspace; confirmations and pickers live inside the
  page (an inline strip in the row or pane header), not in popovers or centered dialogs. Prefer this everywhere.

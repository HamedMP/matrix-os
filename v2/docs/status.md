# Status and where we are going

Last updated 2026-12-14. Branch: `hamed/mos2-foundation` (not merged to `main`; it will land as a stack of PRs).

## Where we are going

Matrix runs a swarm of agents across every computer you own, with the best UX on desktop, web and mobile. Phase 1 is
the Electron desktop app: terminals as good as the best terminal multiplexers, chat and agents as good as the best
agent GUIs, plus Files, apps, Settings, onboarding, and Studio (default) and Desktop modes. Everything is customizable
by people and by their agents. Lead story: your own computers first; individuals first.

Two references decide UX questions before anyone designs anything new:

1. **The prototype app** (private planning repo, `prototype/`): shell, sidebar, session tabs, place tabs and
   breadcrumb, chips, pane headers, the ⌘K finder and the keyboard model. Port it; do not redesign it.
2. **Figma, file "Desktop app", page "Matrix 2.0"**: every other screen. Section 00 is positioning, 02 components,
   03 shell, 10 onboarding, 20 library, 30 settings, 40 empty states, 50 desktop, 60 agents (on hold),
   70 computers (approved), 90 superseded. A "Build status" frame at the top of the page tracks what is built.

Parity target: every terminal and agent feature of the terminal multiplexer we used before, and every chat, driver and
side-panel feature of the agent GUI we used before, for all 24 agents in `docs/agents.md`.

## Built

| Area          | State                                                                                                                                                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell         | Rail, one sidebar, place tabs, status bar, adjustable sidebar, hold-⌘ hints, ⌘Q hold/double press                                                                                                                     |
| Settings      | Every page from Figma 30, incl. Appearance › Terminal (look), Notifications, Keyboard                                                                                                                                 |
| Library       | Projects and Spaces lists, edit sheet (name, colour, icon), delete confirmations with undo                                                                                                                            |
| Desktop mode  | Windows, dock, app icons, Matrix mark as mode switcher                                                                                                                                                                |
| Files         | List/icon/column/gallery views, cached deep navigation, resizable preview (PDF, media, markdown, CSV), Quick Look, up to 3 side-by-side editors, WYSIWYG markdown, create/rename/trash/duplicate/move/upload/download |
| Terminals     | matrix-core (Rust) supervising the engine; xterm panes, splits, zoom, looks, restore after quit, End with confirmation                                                                                                |
| Chat          | Agent host (Claude Code + Codex), new-chat screen, streaming, work log, approvals, model/effort picker, ⌘N                                                                                                            |
| Computers     | Add computer over SSH (install matrix-core, tunnel with reconnect), live sessions from the old multiplexer shown as Spaces                                                                                            |
| Notifications | Toasts and sounds for agent finished / needs you, desktop notifications                                                                                                                                               |

- **Place scope (2026-12-14).** Sidebar scope (All computers / computer / project / Space) filters Tabs, Projects and
  Spaces; one place page for all four (`library/place-overview.tsx`), ported from the prototype and the Figma
  "10 · Library · Electron captures" captures. Tabs show every open terminal and chat across computers.

## In progress

2026-12-15 session (parallel workers on branches `mos2/<task>`, merged through `mos2/integrate`):

- Merged: New project page + column folder browser; live mirror of the reference multiplexer (nested children,
  inline End, versioned edits); Apps place and Matrix Store screens; chat sidebar grouped by project, queue, turn
  diffs; chats on other computers (agent host per computer over SSH, SQLite, resume cursor); place pages (inline
  rename, All sessions table, Checkouts); terminals (image paste/drop to the terminal's computer, prompt-aware resize,
  Claude fresh screen, pane dock/swap/equalize, copy mode, 200k history, WebGL stall fix); two-region sidebar with
  prototype metrics; Desktop mode context menus, wallpapers, icon grid.
- In flight: one child-session model + agent icons/spinner/tree/+ menu (`mos2/herdrmirror`, merging
  `mos2/agentmarks`); remote Files over matrix-core (`mos2/newproject`); Apps wired into rail/router (`mos2/apps`);
  terminal parity round 2 (latency, OSC 52, links, keyboard protocols); chat parity round 2 (drivers, checkpoints,
  git, worktrees). Parity checklists: `docs/parity/{terminals,chat,live-mirror}.md`.

## Next, in order

1. Place scope follow-ups (Figma "10 · Library · Electron captures"): All sessions as the Figma table (Harness,
   Active time, Tokens, group/sort/filter); Checkouts with worktrees, ahead/behind and Chat/Agent/Terminal launchers;
   subagent rows nested under their parent; ⌘T under All computers asks which computer; New chat on a remote
   computer. Check "needs you" notifications now that Herdr agents report through the live world.
2. Work the prototype UX inventory (re-check against HEAD first) and the polish audit, top to bottom.
3. Terminals: prompt-aware resize (OSC 133); keep terminals alive across place switches; Claude Code starting at
   the top of the screen.
4. Computers from Figma 70: "New on…", connection states, Add computer as a page, inline confirmations (no modals),
   remote End.
5. Agents parity: chat drivers for every agent in `docs/agents.md`, icons for all 24, resume commands.
6. Motion: tab open/close; same motion for keyboard and pointer (decided); origin-aware popovers.
7. Onboarding 2 in code; then VPS/cloud computers; then apps and app-building skills.

## Checklists for the next agent (private planning repo)

- `prototype/UX-INVENTORY.md`: every prototype detail with its source line and whether Matrix 2.0 matches it.
  Work it top to bottom; it is the definition of done for the shell.
- `swarm/polish-audit.md`: the UI polish audit (3 high, 24 medium, 33 low findings) with exact fixes per area.
- `swarm/QUEUE.md`: everything queued, in Hamed's words.

## Decisions

`docs/decisions/0001-foundation.md`, `0002-everything-customizable.md`, `0003-engine-chat-and-positioning.md`
(engine, chat, positioning, orchestration on hold, closing tabs, several computers, no modals). Read 0003 before any
terminal, chat or computers work.

## How to run and verify

```bash
pnpm install
pnpm dev:desktop          # Electron + web renderer on :5310 (builds matrix-core with cargo if present)
pnpm dev                  # web only
pnpm check                # fmt, lint, theme, design-system validator, typecheck, tests
cargo test -p matrix-core
```

Workers verify in a scratch `git worktree` with `pnpm install --offline` there, and run Electron headless under
`xvfb-run -a` with an isolated `MATRIX_CORE_HOME` for screenshots. Never send keys to someone's live terminals.

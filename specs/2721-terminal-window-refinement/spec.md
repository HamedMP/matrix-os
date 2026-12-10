# 2721 · Terminal window refinement and desktop polish

Status: approved by Hamed, 2026-12-02. Linear: [ENG-653](https://linear.app/matrix-os/issue/ENG-653)
(Terminal window), [ENG-654](https://linear.app/matrix-os/issue/ENG-654) (desktop and Chat).
Related: [2706 Terminal window like Herdr](../2706-terminal-window-herdr/spec.md),
[2720 Herdr pane mirror](../2720-herdr-pane-mirror/spec.md) (ENG-650).

## Goal

The Terminal window is calmer to look at, quicker to move around in, and tells you
when an agent finishes or needs you. Three small desktop and Chat fixes ship beside it.

## Decisions (Hamed, 2026-12-02, from mockups)

1. Sidebar **A, two lists**: Machines, then agents by status.
2. One **Cmd+K** menu for terminals, spaces, machines and commands.
3. Sounds: **Soft** by default; **Wood** and **Glass** selectable in terminal settings,
   next to the theme. **More themes** there too.
4. Desktop: icons snap to a grid and can be tidied; Chat's sidebar rows line up;
   suggestions become slim rows in a small Chat window.

5. Matrix computers report each tab's agent: a gateway change, not an app-only guess.

Hamed approved the rest of this design, including "My calls".

## What exists today

- The Terminal window always starts on the dark terminal theme: only the Terminal
  app in the main window loads the setting (`TerminalsTab.tsx:158`).
- Web defines nine more themes (One Dark, One Light, Catppuccin Mocha, Dracula, Nord,
  Solarized Dark, Solarized Light, GitHub Dark, GitHub Light) that nobody can pick, and
  the gateway's `ShellThemeIdSchema` refuses them. Electron has no copy of them.
- Electron has no Terminal section in Settings.
- Cmd+P and Cmd+Shift+P open a picker that matches terminal and machine names only,
  while the status bar calls it "commands".
- Sidebar sections run Needs you, Done, Working, Idle. Plain shells can stay in Done for
  weeks. Section labels are uppercase, and the pane outline is a hard-coded blue;
  `DESIGN.md` has sentence-case section labels and a gold focus colour.
- A Matrix computer's stream says nothing about which program runs in a tab
  (`terminal-agent/events.ts:29-39`), and every exited tab becomes "done". That is why old
  shells fill Done. Shipped clients refuse unknown tab fields but ignore unknown frame types.
- Spec 2706 requires a header on every pane, a blue outline and a status bar. This spec
  replaces those three points, and PR 5 amends 2706.
- Desktop icons are free-form and saved where they are dropped.

## Piece 1: frame and lists

- **Machines:** one line each: icon, name, terminal count, and `+` on hover or focus.
  The description moves to the tooltip. A status dot shows only when a machine is not
  available. Preview computers fold into one **Previews** row, closed by default.
  A machine still expands to its projects, and later its Herdr spaces.
- **Agents:** Needs you, Working, Done, Idle. Needs you rows show the agent's message.
  The agent's logo replaces the generic icon when the agent is known.
- **Which terminals are agents:** this computer and ssh machines already report it. Matrix
  computers will too, through a new `agents` frame.
- **Done** is for agents: unseen results stay until you look at them. A plain shell
  never sits in Done; one that exited goes to Idle, marked "ended". The mockup's "Done today" becomes "Done", so an unseen result
  from yesterday is not lost.
- **Idle:** plain shells use their folder as the name when their own name is only
  "Terminal". The 8 you opened most recently in this window show; the rest fold under
  "Show N older". Nothing reports when a shell was last used, so age is not the test.
- **Kept as they are:** All, the space filter, group by machine, pinned terminals, the
  number rail, the Unavailable fold, space icons and colours, and drag order.
- An unavailable preview stays under Previews. The fold opens by itself while one of its
  machines is the active space. Agents that need you show in Agents either way.
- **Frame:** a lone pane has no header and no outline. Split tabs keep both. The outline
  and focus rings use a new solid `--focus-color` token (`#F1C379`, checked for contrast
  in each theme), because only a translucent `--focus-ring` shadow exists today. On macOS
  the title bar text goes away. Windows and Linux keep their title bar, and the tab bar
  leaves room for Windows' controls and the rail for macOS' buttons. The terminal's machine
  and folder sit at the right of the tab bar, replacing the status bar. Its agent counts
  go: the section counts already show them. Split, zoom and close stay reachable for a lone pane from
  Cmd+K, the menu and their shortcuts.
- Section labels are sentence case.

## Piece 2: search and Cmd+K

- **Opens** with Cmd+K, Cmd+P, Cmd+Shift+P, or the search box at the top of the sidebar.
  Ctrl+K stays with the shell on Linux and Windows, where the menu keeps today's keys.
- **Empty:** terminals that need you, then recent ones, then common commands.
- **Matches** every word typed, in any order, against a terminal's name, folder, program,
  agent, space and machine. Prefix matches rank above inner ones, then urgency.
- **Commands:** new terminal here or on a named machine, new agent terminal, split right
  and down, zoom, rename, close, overview, change theme (opens Terminal settings), sounds on or off, add machine,
  Terminal settings. Each shows its current shortcut. Unavailable ones are left out.
- Closing a running terminal still asks first.
- Built on the `cmdk` library the main window already uses. At most 50 terminals shown.
- It does not search terminal output; Cmd+F does that for the focused terminal.

## Piece 3: Terminal settings and themes

- A new **Terminal** section in Electron Settings holds **Theme** and **Sounds**. The
  Terminal window's Settings button opens it directly.
- **Themes:** the nine existing definitions become selectable, making 17. They move with
  the current eight into `packages/ui`, so Web and Electron share one list, and the
  gateway accepts the new ids.
- **Stored** on the Matrix computer the main window is connected to, as today. This device
  also keeps the last value it loaded or set, and the Terminal window shows that one for
  every terminal. So both windows match, and it works offline. Signed out, Settings
  changes only this device's copy.
- **Rollback-safe:** `shellThemeId` keeps its eight ids. A new theme saves the closest of
  `dark` or `light` there, and its own id in a new optional `themeVariant`. An older gateway
  reads and saves the rest of the preferences normally and shows the closest theme. An older
  gateway refuses a write with the new field; the choice then returns to the stored theme,
  with "Update this computer to use this theme".
- An unknown `themeVariant` is ignored. Zellij's theme follows `shellThemeId` unchanged.
- Web's three places that turn these ids back into dark or light are updated:
  `TerminalThemePicker.tsx`, `TerminalMenuBarControls.tsx` and `preferences-panel.tsx`.

## Piece 4: sounds

- **Finished** and **Needs you**, in Soft, Wood or Glass, with an on/off switch, a volume
  and a Play button for each. On by default. Settings are per device.
- Synthesized in the app from the values in the approved mockup. No audio files.
- A terminal you are looking at, in a focused window, makes no sound.
- Nothing plays for the state found at startup, after a reconnect or after waking.
- Bursts merge: at most one sound every 2 seconds, and Needs you wins over Finished.
- A blocked agent and an agent error both play Needs you. A plain shell exiting is silent.
- The main process decides. Each window reports status changes and which terminal it is
  showing with focus, under one key: machine, then terminal. Main drops duplicates and
  anything in view, merges bursts, then tells one window to play.
- The Terminal window reports changes for every terminal it lists, the main window for the
  ones it shows alerts for today. Alert cards stay as they are; terminals without a card
  get the sound and their place in Needs you or Done.
- Audio that cannot start is logged once. The alert cards still show.

## Piece 5: desktop and Chat

- **Icons:** dropping an icon puts it in the nearest free slot of the grid the desktop
  already uses for new icons. **Tidy up** orders all of them by column, then row, closes empty columns, saves
  once and offers Undo. It is in Electron's desktop right-click menu, and in Web's icon
  right-click menu, because Web has no desktop menu. Nothing moves until then.
- **Chat sidebar:** Schedules and Agents use the same padding, gap and icon size as
  the rows above them.
- **Suggestions:** the compact layout shows four slim rows with the icon beside the text.

## My calls

The 8-shell limit, previews closed by default, dropping the status bar and its counts, sounds
on by default, the 2-second merge, errors counting as Needs you, and one theme for every
terminal in the Terminal window.

## Surfaces

| Surface | Lists, Cmd+K | Themes | Sounds | Icons | Chat rows |
| --- | --- | --- | --- | --- | --- |
| Electron Desktop | yes | yes | yes | yes | yes |
| Web Desktop | N/A | yes | later | yes | yes |
| Web Canvas | N/A | yes | later | N/A | yes |
| Web Mobile | N/A | yes | later | N/A | check |
| Native Mobile | N/A | check | later | N/A | N/A |

The separate Terminal window exists only in Electron. "Later": browsers block sound until
the person interacts with the page, so Web sounds need their own design. "Check": confirm
in the plan whether the surface uses the shared code. N/A entries need reviewer approval.

## Security, wiring and failure

- New IPC, refused by the sender policy for any other window:
  - `terminal-preferences:get` and `:set` (strict schema: sound set, on/off, volume 0-1,
    cached theme id), and a `terminal-preferences:changed` event. Both windows may read
    them; only the main window may set the theme, and both may switch sounds.
  - `terminal-sound:changed` and `terminal-sound:looking-at` with bounded keys and kinds, and
    a `terminal-sound:play` event to one window.
- The main process remembers at most 256 changes for 10 seconds and clears them on quit.
- Preferences live in the existing local store with its atomic writes. Unreadable values
  fall back to the defaults.
- The gateway's preferences route keeps its auth and body limit and gains only the optional
  `themeVariant`, an enum. Errors shown to the person are fixed strings.
- Tidy up is one saved change through the existing revision check. If it fails, the icons
  return to where they were.

## Tests

Written first, for each piece: the sidebar's sections and folds; ranking, keyboard use and
hidden commands in Cmd+K; the 17 themes from one list, an older schema reading a file with
`themeVariant`, refused writes and unknown ids;
no sound at startup, for the terminal in view, or twice across windows; snap, Tidy up,
Undo and a failed save; aligned rows and slim suggestions. By hand on the Mac: listen to
all six sounds, and capture each affected surface live in light and dark.

## Delivery

| PR | Content | Depends on |
| --- | --- | --- |
| 1 | Desktop and Chat (piece 5) | nothing |
| 2 | Themes and Terminal settings (piece 3) | nothing |
| 3 | Sounds (piece 4) | PR 2 |
| 4 | `agents` frame (gateway) | nothing |
| 5 | Frame and lists (piece 1) | PR 4 |
| 6 | Cmd+K (piece 2) | PR 5 |

PR 1 stands alone. PRs 2-3 and 4-6 are two short native stacks. ENG-650's renderer tasks
rebase onto PR 5, because both change the sidebar, the pane header and `TerminalWindowApp`.

**Public docs:** each ticket ships with a separate `FinnaAI/matrix-os-site` PR under `content/docs/`:
ENG-654 covers icon snapping and Tidy up; ENG-653 covers the sidebar, Cmd+K, Terminal settings,
themes and sounds. They merge after the feature is released, because that site deploys from `main`.

## Approaches considered

- **One large redesign PR:** one review, but too big and it blocks on every piece.
- **Independent pieces (chosen):** each can ship or be dropped alone; some rebasing.
- **Wait for the pane mirror:** no overlap, but holds up work that does not need it.

## Risks

- Moving themes into `packages/ui` touches Web and Electron; snapshot both before moving.
- #3635 and #3748 change the same Terminal window files.
- Computers get logos, Done and Cmd+K's agent match only once each has the new gateway.

## Agents on Matrix computers

The gateway adds an `agents` frame to `/ws/terminal/events`, after each snapshot and when it
changes: ref key to `claude`, `codex`, `opencode` or `pi`. It follows the `attention` frame,
so shipped clients ignore it, and keeps the same auth, tab visibility and size limits. A tab
missing from it is a plain shell. Until the first `agents` frame, a tab that reports a status
counts as an agent.

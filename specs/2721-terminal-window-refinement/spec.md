# 2721 · Terminal window refinement and desktop polish

Status: draft, waiting for Hamed's approval. Linear: none yet.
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

Everything under "My calls" is proposed, not decided.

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
- Desktop icons are free-form and saved where they are dropped.

## Piece 1: frame and lists

- **Machines:** one line each: icon, name, terminal count, and `+` on hover or focus.
  The description moves to the tooltip. A status dot shows only when a machine is not
  available. Preview computers fold into one **Previews** row, closed by default.
  A machine still expands to its projects, and later its Herdr spaces.
- **Agents:** Needs you, Working, Done, Idle. Needs you rows show the agent's message.
  The agent's logo replaces the generic icon when the agent is known.
- **Done** is for agents: unseen results stay until you look at them. A plain shell
  never sits in Done. The mockup's "Done today" becomes "Done", so an unseen result
  from yesterday is not lost.
- **Idle:** plain shells use their folder as the name when their own name is only
  "Terminal". Idle terminals unused for 7 days fold under "Show N older".
- **Frame:** a lone pane has no header and no outline. Split tabs keep both. The outline
  and focus rings use the theme's focus token. The native title bar text goes away; the
  tab names the terminal, and its machine and folder sit at the right of the tab bar,
  replacing the status bar. Split, zoom and close stay reachable for a lone pane from
  Cmd+K, the menu and their shortcuts.
- Section labels are sentence case.

## Piece 2: search and Cmd+K

- **Opens** with Cmd+K, Cmd+P, Cmd+Shift+P, or the search box at the top of the sidebar.
  Ctrl+K stays with the shell on Linux and Windows, where the menu keeps today's keys.
- **Empty:** terminals that need you, then recent ones, then common commands.
- **Matches** every word typed, in any order, against a terminal's name, folder, program,
  agent, space and machine. Prefix matches rank above inner ones, then urgency.
- **Commands:** new terminal here or on a named machine, new agent terminal, split right
  and down, zoom, rename, close, overview, change theme, sounds on or off, add machine,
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
- The theme stays where it is stored now: the Matrix computer's
  `/api/terminal/preferences`. The Terminal window follows the main computer's value and
  keeps a local copy for when it is offline or signed out.
- An older gateway refuses a new id. The choice then returns to the stored theme, with
  "Update this computer to use this theme". A stored id a client does not know shows
  the dark theme and is not overwritten.

## Piece 4: sounds

- **Finished** and **Needs you**, in Soft, Wood or Glass, with an on/off switch, a volume
  and a Play button for each. On by default. Settings are per device.
- Synthesized in the app from the values in the approved mockup. No audio files.
- A terminal you are looking at, in a focused window, makes no sound.
- Nothing plays for the state found at startup, after a reconnect or after waking.
- Bursts merge: at most one sound every 2 seconds, and Needs you wins over Finished.
- The Terminal window covers every terminal it lists. The main window covers the ones it
  shows alerts for today. The main process lets one window claim each change, so it never
  plays twice.
- Audio that cannot start is logged once. The alert cards still show.

## Piece 5: desktop and Chat

- **Icons:** dropping an icon puts it in the nearest free slot of the grid the desktop
  already uses for new icons. **Tidy up** in the desktop's right-click menu orders all of
  them by column, then row, saves once and offers Undo. Nothing moves until then.
- **Chat sidebar:** Schedules and Agents use the same padding, gap and icon size as
  the rows above them.
- **Suggestions:** the compact layout shows four slim rows with the icon beside the text.

## My calls

The 7-day fold, previews closed by default, dropping the status bar, sounds on by
default, and the 2-second merge.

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
    them; only the main window may set the theme copy, and both may switch sounds.
  - `terminal-sound:claim` with a bounded terminal key and kind; returns a boolean.
- The main process keeps at most 256 claims for 10 seconds and clears them on quit.
- Preferences live in the existing local store with its atomic writes. Unreadable values
  fall back to the defaults.
- The gateway's preferences route keeps its auth and body limit; only the list of allowed
  theme ids grows. Errors shown to the person are fixed strings.
- Tidy up is one saved change through the existing revision check. If it fails, the icons
  return to where they were.

## Tests

Written first, for each piece: the sidebar's sections and folds; ranking, keyboard use and
hidden commands in Cmd+K; the 17 themes from one list, old-gateway refusal and unknown ids;
no sound at startup, for the terminal in view, or twice across windows; snap, Tidy up,
Undo and a failed save; aligned rows and slim suggestions. By hand on the Mac: listen to
all six sounds, and capture each affected surface live in light and dark.

## Delivery

| PR | Content | Depends on |
| --- | --- | --- |
| 1 | Desktop and Chat (piece 5) | nothing |
| 2 | Themes and Terminal settings (piece 3) | nothing |
| 3 | Sounds (piece 4) | PR 2 |
| 4 | Frame and lists (piece 1) | nothing |
| 5 | Cmd+K (piece 2) | PR 4 |

PR 1 stands alone. PRs 2-3 and 4-5 are two short native stacks. ENG-650's renderer tasks
rebase onto PR 4, because both change the sidebar, the pane header and `TerminalWindowApp`.

## Approaches considered

- **One large redesign PR:** one review, but too big and it blocks on every piece.
- **Independent pieces (chosen):** each can ship or be dropped alone; some rebasing.
- **Wait for the pane mirror:** no overlap, but holds up work that does not need it.

## Risks

- Moving themes into `packages/ui` touches Web and Electron; snapshot both before moving.
- #3635 and #3748 change the same Terminal window files.
- Some terminals only report "done" through older programs; the plan checks how an agent is
  told from a plain shell before changing what counts as Done.

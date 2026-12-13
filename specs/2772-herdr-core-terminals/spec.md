# 2772: herdr-core terminals, terminal themes and find-any-terminal (Studio v2 WS-1)

- **Workstream:** WS-1 of the Studio v2 program ([2780](../2780-studio-v2-program/spec.md)). Ticket **ENG-757** (parent ENG-756).
- **Folds in:** ENG-741 (engine), ENG-742 (find any terminal), the themes half of ENG-653. **Depends on** ENG-739 (PR #4055, draft).
- **Status:** engine decisions 1–4 approved by Hamed on 2026-12-07; this update adds themes, import, ENG-742 search and the program quality bar. Owner: Hamed. Adversarial review on 2026-12-07 checked Figma ids, code references on `origin/main` (1b7603845b) and the quality gates; open questions 7–11 are new.
- **Builds on:** 2692, 2701, 2706, 2716 (desktop link, ENG-574, open stack #3744–#3750). **Design:** Figma `USFVlYYFZ3WKJBAzFZSceC`, page "Studio · Orca core".
- **Companion spec:** [Herdr agent status and renderer qualification](agent-status.md).

## Goal and users

People who run many agents across several computers need terminals that feel local, look the way they like, and can be found wherever they run. WS-1 delivers:

1. **One engine.** herdr-core is the only terminal engine on every Matrix computer. Echo is near network RTT, idle terminals send nothing, and Zellij is gone.
2. **Terminal looks at Ghostty/Orca level.**
   - A theme gallery, follow-app-theme or pinned, and a palette editor.
   - Font and behavior settings, and per-pane overrides.
   - Import from Ghostty, iTerm2 and Terminal.app.
3. **One search over every terminal on every machine** (ENG-742), with names, addresses and attach-only links.
4. **A pinned direct link** from Electron to each computer, with the relay as fallback.

## Approved decisions (Hamed, 2026-12-07, unchanged)

1. Swap the engine first (gateway API unchanged), then add the Electron direct link. This reverses spec 2706, decision 2.
2. A host-bundle update migrates Zellij terminals into herdr-core. Zellij is then removed.
3. Idle agent tabs relaunch with their resume command. Working or waiting agents are never touched by a timer. A busy non-agent shell moves after 24 h, with notice.
4. The direct link goes to the nearest entry point from a platform route descriptor. Never a per-handle hostname. The ticket is single-use with a 60 s TTL.
   - Hetzner: public IP with a pinned gateway cert.
   - Metal guest: `ingressHost` with a Host header.
   - Self-host: its tunnel.
   - Otherwise: the relay.

Earlier calls that still hold:
- Splits stay client-side.
- `TerminalRef { workspaceId, tabId }` and the workspace store stay.
- Scroll moves to the client.
- Slice caps stay.
- Native hosts move into herdr-core.
- Self-host connects to the owner's core without taking it over.

## Scope by Figma frame

Frame ids below are frames, not their "Note /" cards (checked against the file on 2026-12-07; page `3026:2`, plus page `3209:188441` for mobile).

| Frame (node) | Req |
|---|---|
| 3b.1 Studio home · terminal split (3035:1000); 4.1 Dark (3064:22782) | E1–E5, T3 (pane header and split chrome are WS-3's `Studio/Pane header` 3034:888) |
| 8.3 Desktop · Chat, Terminal and Files open (3063:19229) | E1, T3 in the Web Desktop Terminal window (window chrome is WS-9) |
| 3a.6 First terminal · signed out (3041:6024); L3.1 First terminal · start your first agent (3183:122875) | E1 on the local core (the flow is WS-3) |
| 3b.16 New terminal · choose a computer (3090:46021) | E1 via `terminals.create({computerId})` (picker is WS-3) |
| 25.1 Terminal + menu · Antigravity (3127:74396) | E1 (+ menu on herdr; agent list is ENG-731) |
| 3f.3 Reconnecting (3046:9545) | E7 (reconnecting state and copy) |
| 3f.4 Computer offline (3046:9966) | E7 (offline state and copy) |
| 6.2 Engine update · migration notice (3068:22372) | M1–M5. In Settings → Terminal, Details expands the current computer’s migration counts inline. The frame gallery shows the per-terminal report. |
| 6.3 After the move · scrollback marker (3069:22514) | M3, M4 |
| 6.4 Computers · direct link vs relay (3069:22906) | D1–D5 |
| 3g.8 Settings · Computers (3049:12637) | D4 (WS-1 fills the Link column slot; the table is WS-3/WS-15) |
| 6.5 Terminal speed · warm tabs (3070:23128); journey card "Direct link speed" (3091:47888) | P1–P5, D3 |
| 6.7 Find and jump to any terminal (3071:23574) | S1–S4 |
| 3c.5 Search all terminal output (3039:6278) | S2, S5 |
| 19.1 Settings · Terminal · theme gallery (3113:57957) | T1–T4 |
| 19.2 Font, cursor & behavior (3113:58316) | T5 |
| 19.3 Palette editor and import (3113:58692) | T6–T8 |
| 19.4 Set up · pick a terminal look (3113:59080) | T9 |
| 19.5 Per-pane theme override (3113:59599) | T10 |
| 3g.13 Settings · Appearance (3050:12976), group "Terminal" (3181:120529) | T2 (3g.13 is the canonical Appearance page; 21.1 was merged into it, pointer 3181:123606) |
| 13.4 Agent reads another agent's terminal (3079:29769) | X1, X3 |
| 13.5 Coordinator on Main computer · workers on two others (3090:46818); 13.6 Cross-computer run (3095:47390) | X1 cross-computer, X2 (UI is WS-4) |
| 80.1 Spawn picker (3190:157616); 80.2 Agent spawns children (3190:158400); 80.3 Child cards (3190:159202); 80.4 Child blocked (3190:160009); 80.5 Spawn on another computer (3191:169752); 80.6 Message a child (3191:170523); 80.7 Space tree (3191:171311) | X1–X3 (UI is WS-4) |
| 39.5 CLI and MCP · spawn (3191:163818) | X1–X3 as SDK verbs; the `matrix spawn/children/send/read/wait/stop` CLI and MCP tools are WS-4 on WS-2's CLI |
| 18.3 Voice in terminal (3081:32432); 24.4 Dictation (3127:73454) | X4 (feature is WS-14) |
| Mobile M2.7 Reconnect grace (3215:1443), M2.8 Computer offline (3215:1634), M3.3 Take control · dark (3218:190517), M3.11 Reconnecting in a session (3218:191545), M3.13 Attaching (3218:191704) | E7, P2, T3 as contracts; the screens are WS-17 |

Not WS-1, listed so nothing is lost:
- 3b.13, 3b.17, 3a.1–3a.5, 3a.7–3a.9: WS-3.
- 6.1, 6.6, 6.8–6.11: WS-3, WS-11, WS-15.
- 3b.9–3b.12, 4.7: WS-3. WS-1 adds commands only (⌘P "Find terminal", ⌘⇧F "Search all terminal output").
- 3b.14 Right panel · Search (3062:16715): project file search, WS-3.
- 13.2 worker tree, 13.3 agent guide (3079:29345), 5.2, 3c.1–3c.4: WS-4, built on X1–X3.
- 17.8 Session history (3086:35034), 34.12 terminal to chat (3148:94694): WS-4/WS-5.
- 18.16 Settings · Quick commands (3088:37835): WS-15; runs through `terminals.run`/`send` (E1).
- Components `Studio/Terminal card` (3031:478) and `Studio/Pane header` (3034:888): WS-3 `packages/ui`; WS-1 supplies name, address, status and theme data.

## Requirements

### Engine (E)

- **E1.** Every client can create, attach, type, resize, rename, read and end a terminal on the herdr engine, through the unchanged `/api/terminal/workspaces` and `/ws/terminal/tab` contracts. Clients: Web Desktop, Web Canvas, Electron, Native and Web Mobile, the `matrix` CLI, and the Chat terminal tools.
- **E2.** `MATRIX_TERMINAL_ENGINE=herdr|zellij` picks the engine for new workspaces. Each workspace records its own `engine` (the engine for its new tabs), and both engines run until migration ends. Migration moves single tabs, so a workspace can be mixed: each tab also records its own `engine`, and every per-tab call (attach, read, write, resize, rename, observe, close) routes by the tab's engine. Workspace-wide calls (list, `subscribeWorkspace`) query both engines and merge while any tab is still on the other one.
- **E3.** Agent status, exit code and live cwd come from herdr FACTS. Herdr workspaces run none of these: the 2 s pane sweep, the scroll bridge plugin, the `matrix-status` file shim.
- **E4.** Managed launches (`PrepareNativeTab`/`CompleteNativeTab`) on herdr use `terminal.run` with keep and create no `matrix-terminal-native-*.service`. Tab creation is rate-limited, not count-capped (repo rule): there is no user-facing tab ceiling, and herdr admission does not apply the legacy `MATRIX_TERMINAL_MAX_TABS_*` counts in `runtime-config.ts`. Creation goes through the existing canonical route rate limiter (`SHELL_SESSION_CREATE_RATE_LIMIT`); over it the client gets 429 `rate_limited` with `Retry-After`, never a silent queue. Resources stay bounded instead: connections, attachments, observers, output buffers and pending writes have caps with eviction (Small caps, Resource management), and the runtime's cgroup limits bound processes and memory.
- **E5.** Clients advertising `features:["binary-output"]` get binary output frames. Mobile and the CLI keep JSON frames.
- **E6.** Herdr terminals without the `matrix.workspace`/`matrix.tab` labels (the owner's own Herdr sessions on self-host) are never listed as Matrix tabs, killed or migrated.
- **E7.** If the core or the computer is unreachable, tabs stay open with their last frame dimmed.
  - Nothing changes for the first 800 ms. After that the output dims and one banner reads "Reconnecting to <computer>. Your tabs and agents keep running there. · Last update <hh:mm>" (3f.3).
  - After 5 s: "<computer> is offline · Output up to <hh:mm> is kept. Agents resume when it's back; nothing is lost." with Retry (3f.4).
  - Re-attach with backoff from 250 ms to 5 s, capped at 30 s once offline.
  - The banner overlays the content: no spinner overlay and no layout shift (CLS 0 in the reconnect journey).

### Migration (M)

- **M1.** The migration pass runs inside `matrix-terminal-runtime` after `restoreAll` and the socket server are up, then every 10 min (single-flight, timer `unref()`ed and cleared on shutdown). It never runs in `ExecStartPre`, so a slow pass (budget 5 min) cannot hold terminals offline at boot. `--migrate-engine` runs one pass by hand and exits. Per tab, in order:
  1. Check idle.
  2. Capture up to 10,000 lines.
  3. Create the herdr terminal.
  4. Seed it.
  5. Fence input: new client input to the tab is held (the existing 64 KB held-input buffer per attachment, at most 2 s), not written to either terminal.
  6. Re-check idle, under the fence.
  7. Commit the store, revision-checked: the tab's runtime id and `engine` switch to the herdr terminal.
  8. Release the fence: held input goes to the herdr terminal.
  9. Close the Zellij tab.

  If the re-check fails (or the fence hits 2 s or the buffer fills), the store is not touched: the fence releases held input to the Zellij tab, the new herdr terminal is ended, and the tab is retried on a later pass. A crash before step 7 leaves the Zellij tab as the saved reference plus an orphan labelled herdr terminal that the next pass ends; a crash after step 7 leaves two terminals, never zero, and the next pass closes the Zellij one.
- **M2.** Idle means:
  - no agent in `working` or `waiting`;
  - no foreground process except the shell or an idle agent;
  - no client input to the tab in the last 60 s (`terminalInputActivity`), so nobody is typing into a tab that is about to close.

  A busy non-agent shell moves after 24 h, with a notification at 23 h ("`bun run watch` for 23h · moves in 1h, you were notified", 6.2).
- **M3.** The seed runs in this order:
  1. Prints the capture, stripped of every control sequence except `\n` and `\t`.
  2. Prints a marker line ("Moved to the new terminal engine · 14:02 · 2,340 lines kept above"). Agent tabs also print "Relaunched · `<exact command>` · <hh:mm>".
  3. Execs the shell or the resume command.
  4. A busy non-agent shell moved at 24 h re-runs its captured foreground command line in the same folder and prints "Restarted · `<command>`" (6.2 shows "restarted `bun run dev` in the same folder"). Proposal pending Hamed (open question 7); until approved, it only prints "Was running · `<command>`" and does not re-run it.
  - Clients keep the same `TerminalRef`: the store commit swaps the tab's runtime id, and attached clients re-attach to the new terminal on the `terminal.engine.migration` event without a reload.
- **M4.** Resume commands:
  - claude: `claude --resume <id>`.
  - codex: `codex resume <id>`.
  - opencode, pi and antigravity: flags pinned in tests from each CLI's `--help`.

  The id comes from the newest agent session whose cwd matches the tab. If there is none, the agent starts fresh and prints a one-line notice.
- **M5.** `GET /api/terminal/engine` and the `terminal.engine.migration` event carry `{revision, moved, relaunched, waiting[{ref, reason, eta?}], failed}`.
  - The 6.2 banner shows these counts once per revision per computer.
  - If nothing moved, there is no banner.
  - Copy (6.2): "Your terminals moved to the new, faster engine. <n> idle terminals kept their scrollback, <n> agents were relaunched with resume. <n> working agents move when they finish." Clauses with a 0 count are omitted. The details list one row per tab: name, folder and outcome ("2,340 lines of scrollback kept", "claude --resume 8f2c4e1a", "agent is working · moves when idle", "waiting for you · never moved on a timer").
  - The banner overlays the content area (CLS 0) and is dismissible; the event and `GET` stay the source of truth.
- **M6.** With no Zellij tab left, the `matrix-zellij@*` units stop. `--rollback-engine` works for one release after the default flips, so the flip (A6) keeps the Zellij adapter code and binary.
- **M7. Removing Zellij** (code, binary, units, tests) is a separate PR (Z), allowed only when all of these hold:
  - one full release has shipped since the flip;
  - fleet telemetry (`terminal_engine_status` event, M5 counts) shows 0 Zellij tabs on every reporting computer for 7 days, or Hamed has decided what happens to agents that never go idle (open question 8);
  - no open high bug in WS-1.
- **M8. Bundle downgrade.** From the flip onward, `matrix-update` to an older bundle first runs the current bundle's `matrix-terminal-runtime --rollback-engine`, so an older runtime never finds herdr workspaces it cannot attach to. If that rollback fails, the downgrade stops with a visible error.

### Performance (P)

- **P1.** The three most recent tabs stay attached (ENG-739), in Web and Studio too, not only Electron. Warm tabs only receive output; input and resize go to the active tab only (6.5). A 120 ms hover on a sidebar row, or keyboard focus on a ⌘P result, prefetches one more. Cap: 4 warm attachments per client.
- **P2.** A cold tab paints its last cached frame at once and goes live with no spinner. A skeleton appears only after 150 ms.
- **P3.** Idle terminals send 0 bytes.
- **P4.** Input is admitted once per attachment. No scroll polling.
- **P5.** Relay and gateway terminal sockets set `TCP_NODELAY` (Nagle off, 6.5).
- **P6.** Keystroke to painted echo stays under 50 ms p95 on loopback (quality bar input-to-paint).

### Themes (T)

- **T1. Gallery (19.1).** Above the gallery, a "Theme" card has three rows: Theme source (Follow app theme / Pinned), Light look and Dark look (in pinned mode, one "Look" row).
  - Gallery tabs All/Light/Dark/Plugins, plus "Import…" (opens T8) and "Get more" (opens the WS-2 plugin gallery filtered to terminal themes; hidden until WS-2 ships it).
  - Plugin and imported cards carry a "Plugin" or "Imported" badge; built-ins carry none. The selected card has a check; a live preview sits below ("Live preview · <name> · Updates every open terminal that follows the app theme").
  - Built-ins: Matrix Light, Matrix Night, Paper, Midnight, Forest, High contrast, `matrix-classic`, plus the 10 legacy palettes. Built-in ids are reserved; a user or imported theme with a clashing id gets a `-2` suffix.
  - Synthwave arrives as a plugin through WS-2. Catppuccin Mocha appears in 19.1 as an imported example, not a built-in.
  - The gallery is bounded: at most 200 user themes plus built-ins and plugin themes, rendered as a virtualised grid past 60 cards.
- **T2. Theme source in Settings → Appearance (3g.13 group 3181:120529).** The "Terminal" group ("Full palette editor and gallery live in Settings · Terminal.") has three rows, reading and writing the same appearance document as T1:
  - "Terminal theme": Follow app / Pinned.
  - "Pin a terminal theme": Not pinned / a theme.
  - "Import a terminal theme" with "Import…", plus source chips Ghostty, iTerm2, Terminal (macOS) and "From a file…". On Web only "From a file…" shows; on Electron, chips for undetected apps are hidden.
- **T3. Applying a change.**
  - It repaints every open terminal on every computer within 1 frame on this client, and within 1 s on others (`terminal.appearance.changed`).
  - The client sends herdr FACTS `{fg, bg, cursor}`, so programs querying OSC 10/11 see the new colors.
- **T4.** Hovering a card previews it in the preview pane only. Selecting applies it optimistically.
- **T5. Font, cursor and behavior.**
  - Font family: on Electron, any installed monospace font. On Web, a curated list plus free text, falling back when the font is missing.
  - Size 9–32 px, line height 1.0–2.0, ligatures.
  - Cursor style and blink; padding 0–32 px.
  - Bell: off, visual flash or sound.
  - Scrollback 1,000–50,000 lines (default 10,000). It sets the client buffer and the attach `history`.
  - Option as Meta.
  - Defaults, from 19.2: Geist Mono, 13 px, line height 1.35, ligatures on, Bar cursor, blink on, padding 10 px, bell "Visual flash", scrollback 10,000, Option as Meta on. A live ligature preview sits at the top of the page.
- **T6. Palette editor.**
  - Edits the 16 ANSI colors plus background, foreground, cursor and selection.
  - Editing a built-in creates "<name> (copy)".
  - Shows foreground/background contrast as "N : 1 · passes/fails", with the pass mark at 4.5:1. Below 3:1, saving still works but shows a warning.
- **T7. Import.**
  - Electron detects these apps:
    - Ghostty: `~/.config/ghostty/config`, `~/.config/ghostty/themes/*`, `~/Library/Application Support/com.mitchellh.ghostty/config`.
    - iTerm2: `~/Library/Preferences/com.googlecode.iterm2.plist`.
    - Terminal.app: `~/Library/Preferences/com.apple.Terminal.plist` (archived NSColor).
  - Every surface offers "From a file…" for `.itermcolors`, Ghostty theme files and Base16 YAML. Web parses the file in the renderer with the same pure `packages/terminal-themes` parsers (never `DOMParser`), then sends normalized themes; the server re-validates.
  - Ghostty `config-file` includes and `theme = <path>` references outside the fixed directories are not followed.
  - Imported themes become Matrix theme files.
- **T8. Import dialog (19.3, "Import a terminal theme").**
  - Each source shows its count and path, for example "Ghostty · 3 themes · ~/.config/ghostty", "iTerm2 · 5 profiles", "Terminal (macOS) · 2 profiles", and a Found badge.
  - The button reads "Import N themes" and is disabled at N = 0.
  - Bad files are skipped and listed with a reason; the rest import.
- **T9. First-run step (19.4).** It shows 4 looks and the follow-app-theme toggle. It adds "Found N themes from <app> on This Mac" when N > 0.
- **T10. Per-pane override.** "Theme" in the pane menu overrides one terminal, and "Use default · <name>" clears it. The override follows the terminal across clients and is stored on the terminal's own computer.

### Search and addresses (S)

- **S1.** Each terminal has an address `<computer>:<space>/<n>` (for example `main:matrix-os-site/3`), shown next to its name on tabs and rows.
- **S2.** ⌘P (6.7) and ⌘⇧F (3c.5) search address, name, space and screen text.
  - Coverage: This Mac, every Matrix computer, linked desktops (2716) and SSH machines.
  - Results are grouped by computer. Each shows status, name, address, machine chip and the matching line.
- **S3.** Addresses in output are links. Hover shows name, state with age ("needs you · 4m"), folder and machine, plus "Links attach only. They never type into the terminal." Click attaches. Links never send keys.
  - Hover intent: the card opens after 300 ms and stays open while the pointer travels toward it (200 ms overshoot grace).
- **S4.** In ⌘P, Enter attaches and ⌘Enter opens in a split. In ⌘⇧F, Enter attaches and scrolls to the hit line ("↵ open at line").
- **S5. ⌘⇧F filters and states.**
  - Filters: All computers or one computer, Last 24 h, Agents only.
  - Each hit shows status, name, "<space> › tab <n> · line <n>", machine and the matching line.
  - The preview shows ±3 lines around the hit, with line numbers.
  - Offline computers return their last cached output, marked "last seen <ago>", with the footer "Offline computers show their last synced output".
  - The header reads "<N> matches · <M> computers" (3c.5). When any computer timed out or was unreachable, it adds "Searched 3 of 4 computers".
  - Empty states: "No matches" only when at least 1 computer was searched; with 0 searched, "No computers reachable · Retry".

### Direct link (D)

- **D1.** `POST /api/computers/:computerId/herdr-route` returns `{url, tlsServerName, certSha256, hostHeader?, ticket, expiresAt}`, or `relay_only`.
- **D2.** `/ws/herdr/direct?ticket=` bridges to the owner's core for the data plane only. Allowlist: `terminal.list, get, attach, send, keys, interrupt, wait, read, events.subscribe`.
  - Creating, renaming, closing and labelling (`terminal.run, label, kill, rm`) stay on the gateway REST path, so terminal-runtime remains the single writer of tab state and admission caps still apply.
  - `list`, `get` and events are filtered to terminals carrying `matrix.owner=matrix`; any call naming an unlabeled terminal is refused (E6).
  - Every frame is parsed and checked with a bounded Zod schema (max 1 MiB per frame, method in the allowlist) before it reaches `hc`.
- **D3.** Electron opens one connection per computer, with binary frames and credit. It falls back to the relay on a pin mismatch, on `relay_only`, or when the connection drops. Heartbeat every 10 s; two misses count as a drop.
- **D4.** The Settings → Computers table (6.4, 3g.8) shows Link (Direct/Tunnel/Relay/Local), the entry point, latency and Engine.
  - A relay row explains itself inline ("office-box has no tunnel, so terminals go through the relay. Typing still works; it is just slower. Install the tunnel to get a direct link.").
  - The hover card shows the entry and pin, "Ticket single use · expires in 60 s", "Frames binary with credit flow control" and the fallback state.
  - Latency is measured by the Electron client, never by a platform or gateway probe.
- **D5.** The direct link is owner-only. Collaborators keep the gateway path.

### Primitives for other workstreams (X)

- **X1.** `terminal.run` accepts:
  - `parent?: TerminalAddress`;
  - `lifetime: "outlives-parent" | "dies-with-parent"` (default `outlives-parent`);
  - `focus: false` (default for spawns: focus and selection never move, 80.2);
  - `placement?: "split-right" | "split-below" | "tab" | "space"`, stored in the tab's `uiState` so every client renders the split or tab without stealing focus (splits stay client-side);
  - up to 16 `labels`, keys `^[a-z0-9][a-z0-9._-]{0,63}$`, values ≤ 128 characters.

  It works across computers: the client SDK calls the target computer's gateway (`client.computer(slot)`) with the owner principal. Gateways never call each other for spawns.
  - Cross-computer `dies-with-parent` uses a lease: the spawning client renews it every 30 s; the target computer kills the child 90 s after the last renewal or at once when told the parent exited. Same-computer children are killed within 2 s of the parent's exit fact.
- **X2.** A `terminal.children {parent, child, state}` event, and `wait {targets | children: true, until: ("done" | "blocked" | "exit" | "needs-you")[], timeoutMs ≤ 24 h}`, returning the event that ended the wait (39.5 `matrix wait --until done,blocked,exit`).
  - Each wait records an edge waiter → target. A wait that would close a cycle is refused with `wait_cycle`, and the cycle is reported in the `terminal.children` stream for WS-4's wait-graph view.
  - Caps: 256 open waits and 1,024 child relations per owner per computer. Shutdown resolves open waits with `runtime_unavailable`.
- **X3.** `send` carries a `matrix.sender` FACT, so the receiving pane can show who typed. `send` may target one terminal or up to 16 terminals selected by label (80.6 "Send to…").
- **X4.** `TerminalView` exposes an `inputOverlay` slot. WS-14 dictation draws faint text there and writes nothing until Enter; Esc discards it (18.3).

### Cleanup (C)

- **C1.** Delete the dead code listed below. Zellij code and binary leave only through PR Z under the M7 conditions, never in the flip layer.
- **C2.** The legacy theme pickers and palettes stay as the flag-off path until `studio_v2_terminals` defaults on; they are then deleted in a cleanup PR, so turning the flag off is always a working rollback.

## UX rules (quality bar, applied)

- **Perceived latency.**
  - Keystrokes render only when the PTY echoes them. No predictive echo in v1, so nothing has to be corrected later.
  - Theme and font changes apply within 1 frame.
  - Warm attach per P1; cold paint per P2.
- **Optimistic UI.**
  - Appearance, theme select, override, rename and palette edits apply instantly, then PATCH with `baseRevision`.
  - On a 409 the user's value stays, with the toast "Changed on another device · Keep mine / Use theirs".
  - Local state clears only after the server confirms.
- **Coyote time.**
  - Lost heartbeat: "reconnecting" at 800 ms, "offline" at 5 s.
  - A direct-link drop switches to the relay silently; the Relay chip shows only after 800 ms.
  - Closing a terminal tab hides it and delays the `DELETE` for 5 s, with Undo. If the client dies in that window, the terminal survives.
  - Deleting a theme also has a 5 s Undo.
  - Keys typed while detached are held (at most 64 KB) and shown as faint pending text in the `inputOverlay`. They are sent on re-attach only within the 5 s offline threshold; past it they are dropped with "N keystrokes were not sent", so delayed input never lands in a changed context.
  - Address hover cards use hover intent (S3).
- **Hitstop.** None on terminal actions; they are routine. The 6.2 banner icon gets one accent frame when a migration completes. Skipped under reduced motion.
- **Graceful degradation.**
  - While Zellij still ships, `MATRIX_TERMINAL_ENGINE=zellij` plus `--rollback-engine` is the kill switch. After PR Z, the quality bar's "herdr-core falls back to Zellij" no longer applies; core down means E7 (open question 2).
  - Core down: E7.
  - Offline computer: dimmed rows and cached search hits.
  - Web: file import only.
  - Postgres down, or the primary computer unreachable: the cached appearance stays read-only, with "Terminal settings are read-only until <computer> is back". Edits queue, at most 20 (see Failure modes).
  - A failed search on one computer never blanks the results from the others.
  - Every new UI path has a flag-off path that still works (C2).
- **Progressive disclosure.** Settings → Terminal opens on Theme. Then "Edit colors" and "Import…". Font and behavior come last.
- **Information scent.**
  - Cards show source badges.
  - Results show address, machine and line number.
  - Import rows show count and path.
  - "Use default · Matrix Night" names what the default is.
- **Liveness.**
  - Status dots carry `observedAt`, and anything older than 10 s is drawn stale.
  - A migration pass has 5 min; each tab has 30 s. A tab that times out is marked `failed` with a reason and retried next pass, never left "moving".
  - Waiting tabs show their reason and owner ("agent is working · moves when idle", "waiting for you · never moved on a timer"). A tab that has waited 7 days surfaces in the 6.2 details as "Needs you".
  - Search allows 2 s per computer and returns partial results after that.
  - Every `wait` (X2) has a timeout ≤ 24 h; cross-computer children have a lease (X1).
- **Deadlock freedom.**
  - No `hc`, network or file call inside a store lock or SQL transaction.
  - Lock order: workspace store, then tab.
  - Migration passes are single-flight.
  - Agent waits form a tracked graph; a wait that would close a cycle is refused (`wait_cycle`, X2).
- **Linearizability.**
  - The appearance doc has one writer, the account's primary computer: `UPDATE … WHERE revision = :base`. Clients connected to another computer send appearance and theme calls to the primary through `client.computer(primaryComputerId)`.
  - Engine and tab state are written only by terminal-runtime (the direct link cannot create, rename or close terminals, D2).
  - Every surface reads one ordered stream per computer, `/ws/terminal/events`; appearance events come from the primary's stream. On reconnect, clients refetch the appearance revision, theme list and engine status instead of replaying missed events.
- **Vacuously true.** Never show:
  - "All moved" when 0 moved;
  - "No matches" when 0 computers were searched;
  - "Found" with 0 themes;
  - "passes" without a computed ratio.

  Perf lanes assert a minimum sample count.

## Data model and contracts

### Postgres

`terminal_appearance` lives in the gateway's owner DB on the primary computer (Kysely), following the `os_view_states` pattern: `bootstrap()` creates the table (`os-view-state/repository.ts:149-162`), `patch()` runs inside one transaction (`:264`), and `destroy()` closes only a pool the repository created (`:194`). Columns:
- `owner_type` (text, `CHECK (owner_type = 'user')`) and `owner_id` (text), primary key `(owner_type, owner_id)`, as in `os_view_states`;
- `revision` (int), `schema_version` (int);
- `document` (jsonb), `recent_mutation_ids` (jsonb, last 64 ids, so a replayed `mutationId` is a no-op);
- `created_at`, `updated_at`.

The PATCH is one statement: `UPDATE … SET revision = revision + 1 … WHERE owner_id = :owner AND revision = :baseRevision`. Zero rows updated returns 409 `terminal_appearance_conflict` with `latestRevision`.

Rollout follows expand → migrate → contract:
- **Expand:** create the table and read `system/shell-preferences/terminal-global.json` as a fallback.
- **Migrate:** the first GET imports `fontFamily`, `ligatures`, `cursorStyle` and `smoothScroll` with `ON CONFLICT DO NOTHING`. It maps `shellThemeId`:
  - `dark` → `matrix-night`;
  - `light` → `matrix-light`;
  - `matrix` → `matrix-classic`;
  - `powerlevel10k-*` → the built-ins of the same name.
- **Contract (bundle N+2):** drop the fallback. `keyboard` stays in the file because the server reads it.

### Files

- User themes live in `~/system/terminal-themes/<id>.json` on the primary computer. They are data-only and exportable: at most 200 files, 16 KB each. Count-then-create runs under one per-owner async mutex in the gateway (no network inside it), with a `wx` exclusive create, so two concurrent imports cannot pass 200. Writes are atomic (temp file, then rename).
- Signed-out Electron keeps the appearance doc and themes in `userData/terminal-appearance/`. On first sign-in it uploads them if the server revision is 0.
- These are owner config files under the constitution's file rule (identity/config/export state), not app data, so they stay files.

### terminal-runtime JSON store

The existing `workspace-store.ts` gains:
- workspace `engine`;
- tab `herdrTerminal`;
- tab `migration {state, movedAt, resumeCommand?}`;
- `engineMigrationRevision`.

### Zod schemas

New subpath files in `packages/contracts`:
- `terminal-themes.ts`: `TerminalThemeSchema {id, name, base, palette{16}, background, foreground, cursor, selection, source}`.
- `terminal-appearance.ts`: `{themeSource, lightThemeId, darkThemeId, pinnedThemeId, font, cursor, padding, bell, scrollbackLines, optionAsMeta}` and `PatchTerminalAppearanceRequest {baseRevision, mutationId, patch}`.
- `terminal-search.ts`:
  - `TerminalAddressSchema`, matching `^[a-z0-9][a-z0-9-]{0,31}:[a-z0-9][a-z0-9._-]{0,63}/[1-9][0-9]{0,4}$`;
  - `TerminalSearchQuery` and `TerminalSearchResult`.
- `terminal-engine.ts`: engine status and the migration event.
- `herdr-direct.ts`: `HerdrRouteDescriptor`.

One additive change in `index.ts`: `TerminalTabSchema.uiState.themeOverrideId`.

### Routes

WS-2 generates the OpenAPI document from these schemas.

"Owner" means `requireRequestPrincipal` plus `isInteractiveOwnerPrincipal` (`request-principal.ts:170`, `:80`); never `getUserIdFromContext`. Every param, query and body has a Zod schema at the route boundary.

| Route | Auth | Limits |
|---|---|---|
| `GET /api/terminal/appearance` | owner | 60/min per owner |
| `PATCH /api/terminal/appearance` | owner | bodyLimit 16 KB |
| `GET /api/terminal/themes`, `POST` (create or import, batch ≤ 50 themes; the client splits batches to fit) | owner | bodyLimit 256 KB; 10 imports/min |
| `PUT`/`DELETE /api/terminal/themes/:themeId` | owner | bodyLimit 16 KB / 1 KB |
| `GET /api/terminal/engine`; `POST /api/terminal/engine/migrate-now {ref}` (non-agent busy shells only) | owner | bodyLimit 1 KB |
| `GET /api/terminal/search?q&limit&cursor&since&agentsOnly&computer` | owner | q ≤ 128, limit ≤ 50; 2 concurrent and 10/s per owner, else 429 `rate_limited` |
| `GET /api/terminal/directory?cursor&limit` | owner | limit ≤ 200 |
| `POST /api/terminal/spawn` (X1), `POST /api/terminal/wait` (X2), `POST /api/terminal/send` (X3) | owner; delegated agent principals only for their own space | bodyLimit 16 KB / 1 KB / 64 KB |
| existing `PATCH …/tabs/:tabId/ui-state` (adds the override and `placement`) | owner / live ownership | existing |
| `POST /api/computers/:computerId/herdr-route` (platform) | Clerk owner of that computer | bodyLimit 4 KB; 30/min |
| `WS /ws/herdr/direct?ticket=` | single-use ticket only (no session token); registered in `auth.ts` next to `WS_QUERY_TOKEN_PATHS` (`:118`) as a ticket path | per computer: 1 per client, 4 per owner; frames ≤ 1 MiB |
| Electron IPC `terminal-themes:detect`, `:import-file`, `terminal-search:cache-*`, `herdr-direct:*` | renderer → main, payloads Zod-checked in main; fixed paths or the native picker | 200 files, 1 MiB each |

### SDK and events

SDK: `@matrix-os/client` is the WS-2 package; WS-1 owns these modules.
- `terminals.appearance.get`/`patch`.
- `terminals.themes.list`/`create`/`update`/`remove`/`importBatch`.
- `terminals.setThemeOverride`.
- `terminals.engine.status`/`migrateNow`.
- `terminals.search`, `terminals.directory`.
- `terminals.run({computerId, parent, lifetime, focus, placement, labels})`, `terminals.children`, `terminals.wait`, `terminals.send`, `terminals.read`.
- `computers.herdrRoute`.

Events on `/ws/terminal/events` (each frame type has a bounded Zod schema in `terminal-engine.ts` / `terminal-search.ts`, validated by the client before use):
- `terminal.appearance.changed {revision, updatedAt}`;
- `terminal.themes.changed {revision}`;
- `terminal.engine.migration {revision, moved, relaunched, waiting, failed}`;
- `terminal.children {parent, child, state}`.

## Security architecture

- **Exposure.** herdr-core listens only on an owner-owned Unix socket. The gateway and the ticketed direct route are the only network entries to it.
- **Collaborators** never reach herdr-core. Theme, search and direct routes return 403 to non-owners. Shared terminals keep the live-ownership path.
- **Validation.**
  - Zod `.strict()` on every param, query and body.
  - Theme ids match `^[a-z0-9][a-z0-9-]{0,63}$`, and their files go through `resolveWithinHome`.
  - Colors match `^#[0-9a-fA-F]{6}$`.
  - Font family: at most 64 printable characters, with `;{}<>` rejected.
  - Search `q` is literal, never a regex, so there is no ReDoS.
- **Imported files.** The pure `packages/terminal-themes` parsers handle them: size and depth caps, no entity expansion, no includes followed. Electron detection uses `lstat` and reads regular files only (symlinks skipped). The renderer never receives raw file contents, only parsed themes. The server re-validates the result.
- **Seeded scrollback** is stripped of all escape sequences, so OSC 52, title changes and OSC 7501 cannot replay.
- **Tickets.** HMAC-SHA256 with audience `{computerId, ownerId}`, a random `jti`, `iat`, 60 s TTL ±5 s skew, single use.
  - Used `jti`s sit in a bounded LRU of 10,000, kept until expiry. Tickets with `iat` before the gateway's boot time are refused, so a restart that empties the LRU cannot allow a replay.
  - Key: `HERDR_DIRECT_TICKET_KEY`, one per computer, written by provisioning into `/opt/matrix/env/host.env` (0600) and held by the platform in its secret store. Rotation accepts the current and previous key for one TTL. The key never appears in URLs, logs or errors.
  - The `ticket` query value is redacted from gateway and platform access logs.
- **Direct-link descriptors.** The platform builds them only from its own computer records (Hetzner IP, metal `ingressHost`, registered tunnel URL); it never fetches them, so no server-side SSRF path exists. Descriptors are `wss:` only and never a per-handle hostname.
- **Terminal text at rest.** The search index lives in terminal-runtime memory only. The Electron offline cache is encrypted with `safeStorage`, written 0600 under `userData`, and wiped on sign-out.
- **Errors.** Clients get generic codes only: `invalid_request`, `forbidden` (403), `not_found`, `terminal_appearance_conflict` (with `latestRevision`), `theme_limit_reached` (409), `capacity_exceeded` (409), `wait_cycle` (409), `rate_limited` (429), `incompatible`, `runtime_unavailable` (503) and `misconfigured` (503). Zod issues, paths, `hc` errors and Postgres text are logged only. Client stores map these codes to fixed copy; any other string shows a generic message.
- **Telemetry privacy.** PostHog events never carry terminal text, search queries, paths, commands or theme file contents.

## Integration wiring

**Host start order:**
1. `matrix-terminal.slice`.
2. The user unit `matrix-herdr-core.service`, with linger.
3. `matrix-terminal-runtime.service`. Its existing `ExecStartPre --migrate-only` (workspace migration) is unchanged; no engine migration runs there.
4. `ensureHerdrCore()`.
5. `HerdrCoreRuntimeAdapter`, wrapped in `EngineRoutingAdapter` together with the existing `ZellijCliRuntimeAdapter` (`service.ts:83-92`).
6. `restoreAll` (`service.ts:114`).
7. The socket server (`service.ts:115-120`).
8. The engine-migration pass and its 10 min timer (M1), only when the effective engine is herdr and any Zellij workspace exists. The effective engine is `MATRIX_TERMINAL_ENGINE`, except that `--rollback-engine` writes a persisted rollback marker in the runtime store that pins it to Zellij until an explicit `--migrate-engine` clears it. With Zellij selected or the marker present, no pass is scheduled and a running timer is cleared, so a rollback stays rolled back.

**New socket ops:** `search`, `directory`, `engineStatus`, `migrateNow`, `runChild`, `children`, `wait`, `send`.

**Gateway `server.ts`:** create `TerminalAppearanceRepository` after the owner pool and call `bootstrap()`; create the theme-file store with `homePath`; add one additive mount per route group; on shutdown drain direct sockets, resolve open waits, then destroy the repository.

**Shutdown (terminal-runtime):** stop the migration timer, resolve waits with `runtime_unavailable`, free the search index, close `hc` connections; programs keep running in herdr-core.

**Flags:**
- `studio_v2` plus `studio_v2_terminals` gate all new UI, read through WS-2's flag API. With the flag off, the existing pickers and stores keep working (C2).
- The engine is chosen by host `MATRIX_TERMINAL_ENGINE`.
- The direct link sits behind platform flag `terminal_direct_link`. When it is off, the route returns `relay_only`.

**Consumes:**

| From | Interface |
|---|---|
| WS-2 | the `@matrix-os/client` skeleton, the flag API, the plugin theme source `themes.list({ has: "terminal" })`, the app light/dark signal |
| WS-2 | `client.computer(slot)` fan-out; the CLI skeleton that WS-4's spawn verbs sit on |
| WS-3 | `ComputerDirectory.primaryComputerId()` and computer slugs, the pane-menu, command-palette, first-run and banner slots, the Settings → Computers column slot, `Studio/Pane header` and `Studio/Terminal card` |
| WS-15 | the Settings registry entry "Terminal" (under Workspace) and the Appearance group slot |
| 2716 | linked-desktop machines |
| Provisioning (WS-15 / platform) | `HERDR_DIRECT_TICKET_KEY` per computer in `host.env` |

**Produces:**

| For | Interface |
|---|---|
| WS-3, WS-9 and WS-17 | `TerminalView`, the warm-attach manager, `resolveTerminalTheme()`, E7 connection states, the address and status data for tabs and rows |
| WS-4 | X1–X3 (`terminals.run/children/wait/send/read`, the `terminal.children` stream, wait-cycle reports) |
| WS-14 | the `inputOverlay` slot |
| WS-15 | Quick commands run through `terminals.run`/`send` |
| WS-17 | the appearance read path, search API, JSON frames |

The interface types live in the WS-1 contract files above; a change to them is a contract PR reviewed by each consumer's owner.

## Failure modes

- **Core restart** (a `server.restart` handover or a crash).
  - Attachments reject with `runtime_unavailable`, then re-attach per E7. Programs survive in their holders.
  - Input typed while detached follows the coyote-time rule: held up to 64 KB for at most 5 s, else dropped with a visible notice.
- **Timeouts.** Every `hc` call has a 5 s timeout. Every SDK call from a client to a gateway has a 10 s timeout (search: 2 s per computer). The platform route call has a 10 s timeout.
- **Primary computer changes** (WS-3 `primaryComputerId()` moves): the new primary's first GET imports the doc from the client's cached copy when its own revision is 0, keeping `revision` monotonic; user theme files follow through the normal export. Open question 9.
- **Bundle downgrade:** M8.
- **Migration.**
  - Passes are single-flight.
  - A crash between the store commit and closing Zellij is cleaned up on the next pass.
  - A tab that turns busy at the re-check is skipped.
  - A failed tab stays on Zellij and is retried.
  - If the disk is full, the snapshot is skipped and the tab waits.
  - Shutdown during a pass: the in-flight tab finishes its current step or is left with two terminals (never zero); the next pass reconciles.
- **Appearance races** resolve through revisions, with a 409 to the losing write. Offline edits queue (at most 20) and replay against the latest revision.
- **Per-pane look save interrupted.** The workspace revision and incarnation-keyed palette sidecar are separate durable writes for downgrade compatibility. If the runtime stops between them, the workspace can reopen at the newer revision with its previous palette. The unacknowledged edit can be retried against the refreshed revision. The terminal, its history and the pane incarnation survive either file write.
- **Import.**
  - A bad file is skipped with a reason.
  - Each theme commits on its own, with a `wx` exclusive create, under the per-owner mutex.
  - A name clash gets the suffix "(2)".
  - The 201st theme returns `theme_limit_reached`; earlier themes in the batch stay imported and the dialog lists the rest as skipped.
- **Search.**
  - Timeouts return partial results; offline computers return the cache.
  - A newer query aborts the older one (one in-flight query per client per computer).
- **Direct link.**
  - A pin mismatch, an expired ticket or a drop falls back to the relay.
  - Renewal fetches a new ticket before 45 s.
  - A protocol-generation skew is refused (`incompatible`) and the relay is used.
  - Gateway restart: open direct sockets close with a reason, Electron falls back to the relay within the 800 ms grace and fetches a fresh ticket.
- **Spawns.** A child on an unreachable computer keeps running until its lease expires (X1); `wait` on it ends at its timeout with `runtime_unavailable` for that child, never hangs.

## Resource management

- **Attachments.** Existing caps, plus 4 warm attachments per client.
- **Search index.**
  - The last 2,000 lines per terminal, 512 characters per line, at most 64 MiB per computer.
  - Evicted least-recently-used per terminal, and purged when a terminal ends.
- **Electron offline cache.** 500 terminals × 200 lines per computer, at most 8 MiB, 7-day TTL, encrypted, wiped on sign-out. Web keeps a session-only in-memory cache (same caps).
- **Snapshots and seed files.** Deleted after seeding. A 7-day sweep uses `lstat`, skips symlinks, and clears its timer on shutdown.
- **Small caps.** Ticket LRU: 10,000. Pending undo-close timers: at most 20. Held detached input: 64 KB per attachment. Queued offline appearance edits: 20. Open waits: 256 and child relations: 1,024 per owner per computer. Direct sockets: 4 per owner per computer. In-flight searches: 2 per owner per computer. Installed-font list: 500 entries.
- **Electron detection.** At most 200 files and 1 MiB per file per detection run; detection results are not kept after the dialog closes.
- **The core** runs inside `matrix-terminal.slice` (MemoryMax 90%, TasksMax 4096). A self-host core that Matrix did not start is not capped.

## Performance budgets (CI)

| Budget | Measured by | Gate |
|---|---|---|
| Echo adds ≤ 5 ms p50, ≤ 12 ms p95 over loopback (gateway path, herdr) | `scripts/bench/terminal-echo.ts`: real `hc` + terminal-runtime + gateway harness, 200 keys at 10/s, asserts ≥ 200 samples | `Terminal Perf` job |
| Live echo ≤ RTT + 10 ms on the gateway path, ≤ RTT + 5 ms on the direct link | the same bench against a preview VPS, RTT from `ping` | PR evidence for A4 and C6 |
| 0 bytes in 60 s from 5 idle attached terminals (≥ 1 byte before idle) | `tests/terminal-runtime/herdr-idle-bytes.test.ts` with real `hc` | `Terminal Perf` |
| Warm switch < 100 ms, cold < 300 ms (p95 over 20 switches) | Playwright `performance.measure("terminal-switch")` on Web Desktop and Electron | journey e2e |
| Theme applies within 1 frame locally and 1 s remotely | Playwright with 4 open terminals and a second browser context | journey e2e |
| Search p95 < 150 ms in the index, < 500 ms via the route (200 × 2,000 lines) | `tests/terminal-runtime/search-index.bench.ts` | `Terminal Perf` |
| Parsing 100 themes < 200 ms | vitest bench | `Terminal Perf` |
| Keystroke to painted echo < 50 ms p95 on loopback (P6) | Playwright: `keydown` timestamp to the xterm `onRender` that shows the echoed glyph, 100 keys, asserts ≥ 100 samples | journey e2e (`terminal-warm-switch`) |
| No layout shift on reconnect, migration banner and hover cards | Playwright `PerformanceObserver("layout-shift")`, CLS = 0 | journey e2e |
| 60 fps scrolling of 50 search results and a 200-card gallery | Playwright frame timing, ≥ 55 fps p5 over a 2 s scroll | journey e2e |

The `Terminal Perf` job runs on the dedicated `matrix-ci` runner so timings are stable; it fails on fewer samples than stated, on skipped benches, and on a regression past the budget.

## Surface matrix

| Surface | Engine | Themes | Import | Search | Direct link | Evidence |
|---|---|---|---|---|---|---|
| Web Canvas | yes (`__terminal__` in `CanvasWindow.tsx`) | yes | file only | yes | relay (N/A) | preview VPS |
| Web Desktop | yes (`__terminal__` in `Desktop.tsx`, 8.3) | yes | file only | yes | relay (N/A) | preview VPS |
| Electron Desktop | yes, plus This Mac and SSH (local herdr) | yes | detect + file | yes (+ This Mac, SSH) | yes | Mac |
| Web Mobile | yes (JSON frames) | applies appearance | — | WS-17 | relay | WS-17 |
| Native Mobile | yes (JSON frames) | applies appearance (M3.3) | — | WS-17 | relay | WS-17, device |

Recorded exceptions (each needs reviewer approval in the PR that ships it):
- **Detection** needs local file access, so Web gets file import only.
- **The direct link** is Electron-only by decision 1; browsers cannot pin certificates.
- **Mobile.** WS-17 owns the settings and search UI there (M2.7, M2.8, M3.3, M3.11, M3.13). Until it ships, mobile renders the account's look read-only; WS-1 PRs record Web Mobile and Native Mobile as "N/A · contract only, UI in WS-17" and keep the JSON-frame and appearance-read contract tests green.
- **Offline search cache** is persisted on Electron and session-only on Web.

## Observability

- PostHog events (no terminal text, queries, paths or commands): `terminal_engine_status` (counts per engine, daily), `terminal_engine_migration_pass` (moved, relaunched, waiting, failed), `terminal_attach` (warm or cold, ms), `terminal_direct_link_fallback` (reason code), `terminal_search` (computers searched/total, partial, ms), `terminal_theme_changed` (source kind), `terminal_theme_import` (source, imported, skipped).
- Error tracking on every `runtime_unavailable`, `misconfigured` and migration `failed`.
- SLO dashboard "WS-1 Terminals": attach success ≥ 99.5 %, warm switch p95 < 100 ms, migration failed tabs = 0 after 3 passes, direct-link fallback rate, search partial rate. Dashboard provisioning sits with the program's PostHog bootstrap.

## Zero-bug policy and kill switches

- A high bug in WS-1 blocks the next layer of every WS-1 stack until fixed (2 days); low bugs within 7 days or won't-fix with a reason.
- Kill switches: `studio_v2_terminals` (all new UI, legacy path stays), `MATRIX_TERMINAL_ENGINE` + `--rollback-engine` (engine, until PR Z), `terminal_direct_link` (direct link → relay).
- A6 (flip) and PR Z each need a quality-week pass with no open WS-1 bug.

## Design fidelity

- Every UI layer names its frames (ids above) and attaches a side-by-side capture per surface, checked by an agent, then a human.
- Components come from `packages/ui` and tokens from `@matrix-os/brand`. Missing pieces (theme card, color field, address link, import row) are built in `packages/ui/src/terminal-*` first, never as one-off styles.
- Keyboard-first: ⌘P "Find terminal", ⌘⇧F "Search all terminal output", ⌘K "Terminal theme…", "Import terminal themes…" and "Move now" are palette commands. Gallery cards, palette fields and result rows are reachable by arrow keys with visible focus rings.
- Accessibility: theme cards and swatches have names ("Matrix Night, dark, selected"); the contrast label is text, not color alone; address links have an accessible name with the target; the banner pulse and preview transitions honor reduced motion.

## Acceptance

Acceptance matrix (testing-effectiveness format; actor is the owner unless noted):

| Starting state | Action | Observable completion | Failure/recovery | Authority/data boundary | Surface and lane |
|---|---|---|---|---|---|
| Owner on herdr engine | Create, type, rename, read, end a terminal | Command output visible; tab persists across reload | Core restart mid-session → re-attach, program alive | Owner only; collaborator via live ownership | Web Canvas, Web Desktop, Electron, CLI, Chat tool · journey e2e |
| Computer with idle, busy and agent Zellij tabs | Install the new bundle | Idle tabs moved with marker; agents relaunched; busy wait | Crash between commit and close → next pass cleans up, two terminals never zero | Owner's computer; unlabeled herdr terminals untouched | Web Desktop, Electron · journey e2e on real `hc` + Zellij |
| Two signed-in clients | Change theme on one | Other repaints within 1 s | Stale revision → 409, local value kept, resolution toast | Primary computer is the single writer | Web Canvas, Web Desktop, Electron · journey e2e |
| Electron with fixture HOME | Import from Ghostty/iTerm2/Terminal.app | Themes appear as Imported cards | Bad file skipped with reason; 201st theme refused | Renderer never gets raw file bytes | Electron · journey e2e; Web file import |
| Two computers online, one offline | ⌘P / ⌘⇧F | Grouped results; offline hits marked | One computer times out → partial with "Searched 3 of 4" | Collaborator → 403 | Web Desktop, Electron · journey e2e |
| Electron, flag on | Open a terminal | Direct link used | Pin mismatch → relay within 800 ms grace | Ticket single-use, owner-only | Electron · journey e2e + preview VPS |
| Agent in a terminal | Spawn a child on another computer, wait | Child labelled, parent link kept | Parent exits → child killed (lease) | Owner principal per computer | SDK journey e2e |

The journey tests below run in Playwright on Web Desktop and Electron; tests 2 and 6 also run on Web Canvas. Required lanes fail on zero collected tests or skips.

1. **`terminal-look-first-run`** (19.4). Signed-out Electron with a Ghostty fixture HOME shows "Found 3 themes from Ghostty". Picking Paper repaints the terminal.
2. **`terminal-theme-follow`** (19.1, 3g.13, 4.1). Switching the app between dark and light swaps the terminal look. A pinned look holds. A second context updates within 1 s.
3. **`terminal-font-behavior`** (19.2). Font, cursor and scrollback settings apply to open terminals live.
4. **`terminal-palette-import`** (19.3).
   - Editing a built-in creates a copy.
   - `.itermcolors` imports on Web.
   - Electron fixtures import from all three apps.
   - With 0 found, the import button is disabled.
5. **`terminal-pane-override`** (19.5). One pane uses Paper and the other is unchanged, and both survive a reload.
6. **`terminal-engine-lifecycle`** (3b.1). Create, type, rename, read and end a terminal on herdr via Web, Electron, the CLI and the Chat tool.
7. **`terminal-engine-migration`** (6.2, 6.3).
   - The idle shell moves with its marker line.
   - The idle agent relaunches, showing its command.
   - The working agent waits.
   - The banner counts match.
8. **`terminal-warm-switch`** (6.5). The switch budgets above hold.
9. **`terminal-find-jump`** (6.7). ⌘P finds terminals across two computers. Clicking an address attaches, and the target terminal, running a sentinel `cat >> received.log`, has received 0 bytes.
10. **`terminal-search-all`** (3c.5). Filters and preview work, offline results are marked, the header reads "4 matches · 3 computers", and with one computer timed out it adds "Searched 3 of 4 computers".
11. **`terminal-direct-link`** (6.4). Electron uses the direct link and falls back to the relay on a pin mismatch.
12. **`terminal-reconnect`** (3f.3, 3f.4). After killing the core, nothing changes for 800 ms, then the output dims with the banner (CLS 0); after 5 s the offline copy shows; the terminal re-attaches when the core returns.
13. **`terminal-spawn-primitives`** (80.2, 80.5, 39.5). A cross-computer child carries its labels, and `dies-with-parent` is enforced.
14. **`terminal-undo-close`.** Undo within 5 s keeps the process alive.
15. **`terminal-held-input`.** Keys typed during an 800 ms–5 s outage arrive once after re-attach; keys typed in a longer outage are dropped with the notice and never arrive.

## Dead code removed (verified on origin/main)

Where the code and the gap reports disagree, this spec follows the code:
- `gaps-claude` lists only `/ws/terminal/herdr`, but the gateway also has `/api/terminal/herdr` (`herdr/register.ts:56`).
- Theme state is split three ways, not two:
  - the shell Zustand store;
  - the Electron store plus local-store;
  - the gateway's `terminal-global.json`.

**Dead now (standalone PR S0):**

| Code | Evidence |
|---|---|
| `gateway/src/user-systemd-zellij-runtime.ts` (218 lines), `zellij-runtime.ts` (349) | They import only each other, plus their tests. |
| `shell/user-systemd-zellij-adapter.ts` (298) | Its factory is never called; only re-exported from `shell/index.ts:22`. |
| `shell/session-deletion-reconciler.ts` (44) | No importer in `packages/`. |
| The `shellThemeConfig`/`setShellTheme` path (`shell/routes.ts:102,116,745,767`; `shell/zellij.ts:706`) | Never wired (`server/shell-terminal-routes.ts:76`). |
| `createShellWsHandler` (`shell/ws.ts:168`) | No caller. |
| The `ShellRegistry` class (`shell/registry.ts:192-1182`) and its `terminalIncarnation` helper (`:1184-1187`) | Nothing calls `new ShellRegistry`. Keep `inferAgentFromCommand` (`:1189`). |
| `/api/terminal/pty-sessions` (`terminal-session-routes.ts`, 79 lines) | Never mounted in production: `registerTerminalSessionRoutes` is only re-exported from `server.ts:298-303` and called by `tests/gateway/terminal-ws.test.ts:32`. No client calls the path. |

**Zellij removal (PR Z, under M7; not in the flip layer A6):**
- `terminal-runtime`: the 7 `zellij-*.ts` files (`zellij-adapter`, `-bootstrap`, `-config`, `-observer`, `-screen-dump`, `-structured-output`, `-viewer-return`), `native-scroll-bridge.ts` (imported by `runtime.ts`, `service.ts`, `zellij-adapter.ts`), `held-pane-exit-sweep.ts` (`runtime.ts:34`, `:943-963`), and the Zellij adapter construction and `initializeMatrixZellijConfig` call in `service.ts:83-98`. The existing `--migrate-only`/`--rollback` workspace migration (`service.ts:93-100`) uses the Zellij adapter as its cutover, so PR Z retires it or points it at the herdr adapter.
- Gateway: `shell/zellij.ts`, `shell/zellij-config.ts`, `legacy-session-stop.ts`, and the 426 stubs `/ws/terminal` and `/ws/terminal/session` (`terminal-ws-routes.ts:297-302`).
- Host and scripts: `matrix-zellij@.service`, `host-bin/matrix-status`, the 3 `scripts/smoke-zellij-*` scripts, and the Zellij parts of `build-host-bundle.sh` (lines 13–28, 103–125, and `bin/zellij` in the `chmod` on line 172).
- The 11 Zellij tests left after S0 (14 on main today; S0 deletes `tests/gateway/user-systemd-zellij-runtime.test.ts`, `user-systemd-zellij-adapter.test.ts` and `zellij-runtime.test.ts`).

**Themes (cleanup PR after `studio_v2_terminals` defaults on, C2):**
- The duplicate palettes `desktop/.../lib/terminal/terminal-themes.ts` (128 lines) and `shell/.../terminal/terminal-themes.ts` (515).
- `TerminalThemePicker.tsx` (1,070 lines).
- `DesktopTerminalThemePicker.tsx`.
- The theme ids in `terminal-defaults.ts`.
- `LegacyThemeIdSchema` and `ShellThemeIdSchema` in `gateway/src/shell/preferences.ts`, after the contract step.

## Risks and open questions for Hamed

1. **Echo target.** The quality bar and ENG-757 say RTT + 5 ms; decision 1 allowed RTT + 10 ms on the gateway path. Proposal: CI gates ≤ 5 ms of added latency on loopback; the live gateway path keeps RTT + 10 ms and the direct link gets RTT + 5 ms.
2. **Fallback.** The quality bar names "herdr-core falls back to Zellij", but decision 2 removes Zellij. Proposal: keep the fallback until PR Z (at least one release after the flip, M7), then core-down is E7 ("Reconnecting… · Retry"). The quality-bar line should then be amended by the coordinator.
3. **Move now.** Should a user-initiated, confirmed "Move now" be allowed to interrupt a working agent? Today it is allowed only for busy non-agent shells.
4. **Resume ids.** Picking the newest session by cwd can choose the wrong one when two agents share a cwd. Accept, or ask herdr-core to carry the session id in OSC 7501?
5. **Terminal.app.** Parsing its archived NSColor data is the riskiest import. If it slips, ship Ghostty and iTerm2 first?
6. **Flag API.** It is owned by the coordinator/WS-2. Until it lands, WS-1 reads `MATRIX_FLAGS` from env.
7. **Restart busy commands after a forced move.** 6.2 shows "restarted `bun run dev` in the same folder". Auto re-running a command can repeat side effects (deploys, migrations). Proposal: re-run only after the 23 h notice and only commands the user did not dismiss; otherwise print "Was running · `<command>`". Approve, or never re-run?
8. **Agents that never go idle.** Decision 3 never moves a working or waiting agent on a timer, but PR Z removes Zellij. Proposal: after 7 days waiting, the tab shows "Needs you · Move now (relaunches with resume)"; PR Z ships only when the fleet count is 0 or the remaining tabs were explicitly moved by their owners. Accept?
9. **Primary computer change.** When `primaryComputerId()` moves, the appearance doc and theme files must move with it. Proposal in Failure modes (import from the client cache when the new primary is at revision 0). Accept, or should WS-3 own a general "move primary" migration?
10. **Waves.** The program spec lists WS-1 only in wave 1, but this plan puts stack B (themes) and C4–C6 (direct link) in wave 2 because they depend on WS-15 Settings and on 2707/2712 computer records. Confirm, so the coordinator updates the program wave table.
11. **Spawn CLI ownership.** 39.5 shows `matrix spawn/children/send/read/wait/stop`. This spec gives WS-1 the SDK verbs and leaves the CLI and MCP tools to WS-4 on WS-2's CLI. Confirm WS-4 owns them.


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Renamed (consumed):** `client.forComputer(id)` → `client.computer(slot)`; `themes.list({contributes:"terminal"})` → `themes.list({ has: "terminal" })`; flags through WS-2 `featureGate` / `client.flags.get` (`MATRIX_FLAGS` is the F1 dev fallback, so Q6 is answered: WS-2 owns the flag registry).
- **Path:** the SDK module moves to `packages/client/src/terminals/**` (`terminals.ts`, `herdr-route.ts`); WS-2 owns top-level `packages/client/src/*.ts`.
- **Added to Produces:** `terminals.agentStatus(ref) → { agent, nativeSessionId, state }` and `terminals.markContinuedInChat(ref)` in A3 (for WS-5 D2); `TerminalTranscriptReader.readCommitted(tabRef, sinceSeq, maxBytes)` in C3 (for WS-7 7A-L6, opted-in terminals only); optional `cwd` on `terminals.run` in X (WS-9 "Open terminal here"); the warm-attach manager's canonical export is `prefetch(ref)` (what WS-3 called `terminals.prewarm` and WS-4 `terminal.prefetch`).
- **Renamed (produced):** the terminal theme gallery component is `TerminalThemeGallery` so it never collides with WS-2's `ThemeGallery`.
- **Not produced:** `herdr.files` (WS-9 falls back) and `computerLink` (a WS-4 adapter over WS-2 `client.computer(slot)`; gateways still never call each other).
- **Ownership:** WS-1 owns `gateway/src/terminal-agent/{status-source,events}.ts` and new X files; WS-4 owns the rest of `terminal-agent/**` and `gateway/src/shell/agent-session-bridge{-cli,s}.ts`. All CLI files are WS-2's: `matrix spawn` (from WS-4 operations) is canonical and `matrix shell spawn --parent` ships only as a one-release alias (Q11 answered: WS-4 owns the verbs' behaviour, WS-2 the commands).
- **Primary computer (Q9):** `ComputerDirectory.primaryComputerId()` is WS-3's: the oldest `computer:<slot>`, else the first enrolled owned machine, changeable in Settings. When the primary changes, the new primary imports the appearance doc from the client cache (no general WS-3 migration).
- **Waves (Q10):** Stack B and C4–C6 in Wave 2 accepted; the program table is updated.

# Terminal parity

Audit at 16649d13ac. Paths below use T for apps/web/src/terminal, K for apps/web/src/keyboard,
C for crates/matrix-core/src, U for packages/ui/src/components. Line numbers refer to that revision.
Partial means at least one operation still needs work. An absent feature lists its nearest implementation boundary.
The reference multiplexer was checked against its keyboard, configuration, session-state, agents and
persistence guides, src/config/keybinds.rs, src/copy_mode.rs, src/selection.rs, src/client/clipboard_images.rs,
src/detect/manifests and src/agent_resume.rs. Follow decision 0003 for intentional differences.

| Operation                                                                                      | Baseline evidence                                                       | Plan                                                                          |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Long output, scroll wheel, trackpad, render fallback                                           | Partial T/xterm-host.ts:67–84,157, C/link/attach.rs:10 credit window    | Trace long transcript and compare renderers, font, scroll and layout cost     |
| Image clipboard and drop on local or SSH host                                                  | Missing T/xterm-host.ts:87, C/link/terminal.rs:29                       | Stream bounded image to owning computer, quote path, expire files             |
| Mouse selection, word/line, rectangular, drag across scroll, text copy/paste                   | Partial T/xterm-host.ts:61–88 native xterm                              | Preserve bracketed paste, verify drag and copy, consider auto-copy preference |
| Clipboard forwarding and OSC 52                                                                | Missing T/xterm-host.ts:90                                              | Require explicit trust before allowing remote clipboard changes               |
| History, clear and edit scrollback                                                             | Partial T/xterm-host.ts:29,67,154 replay 3k, retain 10k                 | Align limits, add clear and export to editor                                  |
| Find forward/back, smart case, repeat, next/previous                                           | Missing T/shortcuts.ts:23                                               | Search logical lines including wraps, move viewport                           |
| Keyboard copy mode, word/WORD, paragraphs, pages, half pages, visual and line selections, yank | Missing T/shortcuts.ts:33                                               | Add scoped navigation and selection, keep output live                         |
| Links, URL opening, explicit OSC 8, file locations                                             | Partial T/xterm-host.ts:74                                              | Check allowed schemes and desktop opener, route file locations through Files  |
| Split right/down, nested, click focus, cycle, zoom                                             | Present T/store.ts:119–145, T/workspace.tsx:25                          | Preserve stable pane identities and eight-pane limit                          |
| Directional focus, last pane, directional swap                                                 | Missing T/tree.ts:50                                                    | Resolve neighbors from rectangles and exchange leaves                         |
| Drag divider, keyboard resize, resize mode, equalize                                           | Partial T/workspace.tsx:74, T/store.ts:235                              | Normalize nested splits and preserve direct nudges                            |
| Move pane to tab, drag re-dock to any edge                                                     | Missing T/tree.ts:35–50                                                 | Remove then insert atomically, retain host and focus                          |
| Close pane, last pane, tab, quit and end                                                       | Present T/pane-view.tsx:102, T/session-tabs.ts:75, K/use-keyboard.ts:70 | Keep busy confirmation and quit detach semantics                              |
| Title OSC, rename pane/tab, reset labels                                                       | Partial T/xterm-host.ts:89, T/pane-view.tsx:103, C/link/terminal.rs:55  | Preserve custom titles, distinguish default titles, allow reset               |
| New tab in scope, select by number, move, pin, close                                           | Present T/actions.ts:39, T/store.ts:95,207,217, K/use-keyboard.ts:125   | Verify order follows visible sidebar                                          |
| Previous/next place, session, agent, indexed jumps                                             | Partial K/catalog.ts:83, K/use-keyboard.ts:182                          | Verify Ctrl+Tab both ways in xterm, add agent navigation                      |
| Spaces create/rename/close, groups, linked projects, saved tabs                                | Partial T/session-tabs.ts:28, T/actions.ts:39                           | Preserve membership across splits, coordinate Library owner                   |
| Worktree create, open, group, remove, branch/path context                                      | Partial T/breadcrumb.tsx:1, T/facts.ts:86                               | Route through checkout owner, confirm removal                                 |
| Workspace navigation, goto by pane/path/status, sidebar and context menus                      | Partial K/use-keyboard.ts:104, K/catalog.ts:74                          | Extend finder with pane destinations and agent filters                        |
| Prefix, multiple bindings, direct controls, help, filter, custom commands/popups               | Partial K/catalog.ts:38, K/keymap.ts:1                                  | Use Matrix catalog and configurable modifiers, preserve shell chords          |
| Prompt-aware resize and initial fit, avoid duplicate SIGWINCH                                  | Partial T/xterm-host.ts:118,144,215                                     | Wait for fit, track OSC 133 and clear stale prompt                            |
| Shell selection, login mode, default and inherited cwd, OSC 7                                  | Partial C/link/terminal.rs:40, T/store.ts:119, T/xterm-host.ts:90       | Integrate bash, fish, zsh without editing dotfiles                            |
| Claude startup, DA, version, scroll region, alternate screen                                   | Partial C/link/terminal.rs:44, T/xterm-host.ts:157                      | Probe real PTY responses and startup behavior                                 |
| Focus, mouse reporting, wheel in alternate screen                                              | Partial T/xterm-host.ts:87,102, C/link/attach.rs:105                    | Preserve xterm mouse modes and validate binary input                          |
| IME composition, cursor tracking, non-Latin and Kitty keyboard, modifier releases              | Partial T/keys.tsx:25, T/xterm-host.ts:68,75                            | Preserve composition, verify modified keys, audit advanced modes              |
| Fonts, size, Unicode widths, colors, theme updates                                             | Present T/font.ts:4–22, T/xterm-host.ts:72,179                          | Keep live changes and measure font costs                                      |
| Inline graphics, Kitty images                                                                  | Missing T/xterm-host.ts:71                                              | Evaluate bounded decoder separately from image uploads                        |
| Bell, visual/audible feedback, terminal notifications                                          | Missing T/xterm-host.ts:86                                              | Wire bell with user preferences                                               |
| Done, blocked, failed, sound and jump to sender                                                | Partial T/agent-notifications.tsx:30,49, C/facts.rs:38                  | Include remote terminals, avoid duplicate alerts for viewed session           |
| Agent state, icons, aliases, labels, rollups, wrappers and detection overrides                 | Partial C/facts.rs:48,82, T/facts.ts:18,119, U/harness-icon.tsx:8       | Normalize engine and mirrored names, retain statuses across all 24 agents     |
| Detach, reconnect, restore after app quit, cold agent restore                                  | Partial T/store.ts:41, T/xterm-host.ts:134,234, C/engine/mod.rs:178     | Retain mounts on route changes, resume only validated sessions                |
| Saved machines, named sessions, direct attach, reconnect over SSH                              | Partial T/computer-place.tsx:23, C/link/attach.rs:40                    | Use existing tunnel, coordinate mirror and computers owners                   |
| Multiple client sizing, headless fallback                                                      | Partial C/link/contracts.rs:14, C/link/attach.rs:57                     | Avoid hidden size writes, validate holder behavior                            |
| Config reload, custom labels and shortcuts, integration hooks, automation API                  | Partial T/font.ts:46, K/keymap.ts:1, C/link/terminal.rs:29              | Keep preferences live, coordinate settings and API owners                     |

## Resume matrix

At baseline every row is partial for status and missing for cold resume. C/facts.rs:82 forwards status.app,
T/facts.ts:119 discards unsupported harnesses and C/link/terminal.rs:44 starts only a login shell.
Use an explicit id or path from a trusted source, preserve cwd, and never guess the latest conversation.
The manifest set has 22 files. Pi covers its variant and Mastra has a planner entry.
Use the planner for Oh My Pi and Antigravity where docs/agents.md differs.

| Agent              | Engine id  | Plan for restored command                                    |
| ------------------ | ---------- | ------------------------------------------------------------ |
| Claude Code        | claude     | claude --resume ID                                           |
| Codex              | codex      | codex resume ID                                              |
| OpenCode           | opencode   | opencode --session ID                                        |
| Pi                 | pi         | pi --session ID or PATH                                      |
| Oh My Pi           | omp        | omp --resume=PATH                                            |
| Cursor Agent       | cursor     | cursor-agent --resume ID                                     |
| Antigravity        | agy        | agy --conversation ID                                        |
| Kiro               | kiro       | fresh                                                        |
| Muse               | muse       | fresh                                                        |
| Gemini CLI         | gemini     | fresh                                                        |
| GitHub Copilot CLI | copilot    | copilot --resume=ID                                          |
| Grok CLI           | grok       | grok --resume ID                                             |
| Kimi CLI           | kimi       | kimi --session ID                                            |
| Qwen Code          | qwen       | qwen --resume ID                                             |
| Factory Droid      | droid      | droid --resume ID                                            |
| Devin              | devin      | devin --resume ID                                            |
| Amp                | amp        | fresh                                                        |
| Cline              | cline      | fresh                                                        |
| Kilo Code          | kilo       | kilo --session ID                                            |
| Qoder CLI          | qodercli   | qodercli --resume ID                                         |
| Hermes             | hermes     | hermes --resume ID                                           |
| Letta Code         | letta      | letta --conversation ID or --conversation default --agent ID |
| Mastra Code        | mastracode | mastracode --thread ID                                       |
| Maki               | maki       | fresh                                                        |

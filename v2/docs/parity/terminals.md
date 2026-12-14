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

## Round one results

The first audit is `84f2011a85`. Rows below supersede its baseline for this branch. Other rows retain the baseline status.

| Operation                                   | Revision                                 | Result and remaining work                                                                                                                                                                                                                    |
| ------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Long output, wheel and rendering            | `30a9556535`, `df02410ee4`               | Software WebGL falls back to DOM. Title updates coalesce. 200k live rows, up to 10k replayed on reconnect. Linux scroll target met. Tail latency and idle CPU remain above budget.                                                           |
| Paste and drop on the terminal computer     | `3c73904daf`                             | PNG, JPEG, GIF and WebP up to 8 MiB through the owning core. Quoted paths, private files and cleanup on the next save after 24 hours. Separate core transport verified locally. SSH and macOS remain unverified.                             |
| Marked prompts, cwd, initial fit and resize | `5138a401c1`                             | Bash, zsh and fish integration. Verified bash and zsh. Custom prompt overrides, fish and right-prompt themes need coverage.                                                                                                                  |
| Claude startup                              | `30e2db45fd`                             | Home after the observed initialization sequence. Retain prior scrollback. Version dependent.                                                                                                                                                 |
| Mounted panes and place cycling             | `9cccdab565`                             | Keep hosts when navigating. Reclaim detached hosts at the 32-channel limit. Ctrl+Tab and reverse work across places.                                                                                                                         |
| Restructure panes                           | `03e680ec41`                             | Header drag to edges or swap in center. Directional focus and swap, move to a new tab and equalize. No cross-window drag.                                                                                                                    |
| All 24 resume rows above, status and marks  | `5f47b1eaf5`, `b0925c00e2`               | Alias lookup and status from facts. Explicit reference launches for 18 agents. Start fresh for the other six or if no reference was captured. Missing automatic conversation discovery, complete per-agent detection rules and some artwork. |
| Done and needs-you                          | `1f173389fc`                             | Monitor across computers and jump to originating item and pane. OS notification delivery unverified.                                                                                                                                         |
| Find and copy                               | `6c260460df`, `df02410ee4`, `4f16eeda32` | Smart case, wrapped lines, reverse, repeat, word, paragraph, page, character and line selection, yank. Long scans yield. External editor and clipboard forwarding still open.                                                                |
| End pane, tab or local terminals            | `c9ca8f4e46`, `603fccf9a8`               | Confirm inline, await the owning computer and keep remote tabs on local quit. Check integrated live Space routing after merge.                                                                                                               |
| Mouse and bell                              | `9802a6b673`                             | Preserve binary mouse coordinates and coalesce visual bells. No audible bell setting.                                                                                                                                                        |

The shortcut catalog in K/catalog.ts covers the new commands. Split and session controls use the existing pane headers.

## Round two results

These rows supersede the corresponding round one results. Measurements are from isolated Linux Electron sessions on Xvfb.

| Operation                     | Revision                   | Result and remaining work                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Key echo, idle CPU, scroll    | `254f3184e9`               | Flush pending xterm 6 rows on the first write after a key, grow the row index on demand and coalesce facts from one engine list. Keydown to Chromium paint p95 went from 13.23 to 8.76 ms over 60 samples per run. Settled Electron CPU with 16 tabs was 0.2% of one core over 20 s. The guarded flush uses private xterm fields. Check on hardware after upgrades.                                                                      |
| Clipboard and bracketed paste | `8790da8709`               | ⌘⌥⇧C opts a computer into focused OSC 52 writes, up to 256 KiB. No clipboard reads. ⌘⇧C toggles copy on select, initially on. Verified clipboard readback, selection and bracketed multiline paste locally. Check macOS over SSH.                                                                                                                                                                                                        |
| Web and file links            | `efe6469297`, `9476d2b53c` | ⌘-click HTTP(S), OSC 8, file URLs or paths including quoted names and line/column. Open files in the owning computer's editor. Verified Vim at 2:4. Relative paths require a known cwd. Some editors receive only the path.                                                                                                                                                                                                              |
| Keyboard and composition      | `b83566583d`               | Per-screen Kitty flags and stack, repeat and release, modifyOtherKeys levels, native composition passthrough. Verified ⇧↵, Alt+B, Ctrl+M and UTF-8 input in a negotiating PTY. Extended key layouts and native macOS IME need testing.                                                                                                                                                                                                   |
| Inline graphics               | `84d7ba52ff`               | Direct Kitty RGB, RGBA and PNG, continuation, deflate, query, placement and deletion. Verified a query and RGB display. Bounded to 4,194,304 pixels per image and 32 entries. No file transport, animation, placeholders or full cropping. No sixel or iTerm2 image support identified in the reference.                                                                                                                                 |
| History replay                | `4b9c2c6d0c`               | Negotiate up to 200k rows on a capable owning core. Verified rows 1, 12000 and 199999 after reattach. A new default engine config reserves a 256 MiB budget. Existing configs stay intact. Wide rows can exhaust the byte budget. Older and mirrored sessions retain a 10k fallback.                                                                                                                                                     |
| External history              | `74cb89c025`               | ⌘⇧E opens a plain UTF-8 copy of the normal buffer in $EDITOR, falling back to vi. Private file on the owning computer, up to 32 MiB. Cleanup on the next save after 24 hours.                                                                                                                                                                                                                                                            |
| Shared size                   | `e70ace1c63`               | Follow the shared PTY size via resize and facts. Reclaim fitted dimensions on focus. Verified two local attachments at 106×31, 62×18 and back. Check remote focus races.                                                                                                                                                                                                                                                                 |
| Popup shell                   | `64167d87bb`               | ⌘⇧P shows or hides a shell per workspace, ⌘⇧↵ zooms it. Verified session continuity and exit. No configurable popup commands or plugins.                                                                                                                                                                                                                                                                                                 |
| Resume discovery              | `9dfdf5f680`               | Fresh direct Claude launches get a UUID. Check PID metadata or a unique open transcript in the owning home. Keep explicit launch arguments as fallback. A Codex fixture retained its reference through renderer reload. Discovery depends on CLI paths, foreground identity and open files. Agents with private stores or short-lived file handles may require hooks. Live restart coverage across all 18 resumable agents remains open. |

The initial round one paint p95 was 26.72 ms. Repeat runs vary with frame scheduling. The fresh baseline used a shorter
idle warmup and measured 2.2% during tracing. The settled final run measured 0.7% during tracing. These CPU figures exclude
the Rust processes. The final scroll test on 200k rows measured 16.7 ms p95. A 100 MB cat reached its marker in 1.52 s
without a frame over 50 ms. The renderer observed 55 MB, so this measures responsiveness only.

Other open work includes the separate prefix system, workspace management differences and the unverified cases above.

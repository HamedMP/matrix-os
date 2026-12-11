# 2772 · Agent status like Herdr (section of spec 2772, E3 and X2)

- **Ticket:** ENG-757 (parent ENG-756). Owner: herdr-parity pane, with WS-1 (relay review) and fidelity-shell (terminal UI).
- **Why:** Hamed, 2026-12-09 17:15: "why not doing terminals and agent states like herdr?" Today Matrix has four status enums, three emitters and a Web Studio that shows every terminal as idle. This section replaces them with Herdr's model.
- **Source:** Herdr (`herdrdev/herdr`, `herdr-core`, `herdr-app`, Apache-2.0), read 2026-12-09. Ideas and assets reused with attribution in `NOTICE`.
- **Amends E3:** a screen-manifest fallback is allowed, bounded as described in S4. Everything else in E3 stands: no status files, no pane sweeps, no Zellij shim on herdr tabs.

## S1. One status model

`packages/contracts/src/terminal-agent-status.ts` is the only place that turns facts into a status. The gateway, Electron main and renderer, Web shell and Native Mobile all import it. Surfaces never derive status by themselves.

Input facts per terminal (all optional, all bounded):

| Fact | From | Notes |
|---|---|---|
| `report` `{state, kind?, app?, title?, msg?, progress?, atMs}` | herdr-core `status`/`status_ms` (OSC 7501 root record) | `atMs` stays `null` when the core gave none. It is never replaced with now (D58) |
| `records{id → report}` | herdr-core `records` (7501 with `id`) | In-pane sub-agents. At most 64 are shown |
| `integration` `{source, agent, state, atMs, fullLifecycle}` | A Matrix status call from an agent hook | For agents that cannot write 7501 |
| `screen` `{agent, state, ruleId, priority, visibleBlocker}` | The S4 manifest fallback | Only when there is no 7501 report |
| `foreground` `{pid, name, argv, cwd}` | herdr-core `foreground` | Identifies the agent and program. It never sets state by itself |
| `turn`, `seenTurn` | herdr-core `turn`, label `herdr.seen` | Used to derive `done` |
| `finished`, `exitCode`, `parent` | herdr-core | |

Output `TerminalAgentStatus`:
`{agent, program, cwd, status, kind?, activity, source, observedAt, stale, explain[], children[], records[]}`.

## S2. Precedence (Herdr's, in order)

1. **Exit.** A finished terminal is `done` when its exit code is 0 and `failed` otherwise.
2. **OSC 7501 report** from the program. herdr-core stores it as reported. Claude Code speaks 7501 natively.
3. **Integration report.**
   - A full-lifecycle source (Pi, OpenCode, Codex through Matrix's helper) wins over the screen while its agent is still the foreground process.
   - A partial source only names the agent and session. When the screen shows a visible blocker, that blocker overrides a partial source's non-blocked state.
4. **Screen manifest** (S4), keeping its priority order.
5. **Foreground process only.** The agent icon and program are known, and the status is `idle`.
6. **Nothing.** The terminal is a plain shell: `idle`, with agent `null`.

**Status words.** Herdr's words map onto Studio's as follows: working → `working`, blocked → `needs-you` (with `kind` permission, question or auth), error → `failed`, idle and unknown → `idle`.

**`done`.**
- `done` means a turn ended while nobody was looking: `turn > seenTurn` and the state is `idle` or `done`.
- Once a viewer sees the terminal, it becomes `idle`, and the client writes `herdr.seen = turn`.
- A working → idle change from the screen alone counts only after 3 reads 100 ms apart, or after 700 ms. This is Herdr's pending-idle rule; it stops spinner flicker.

**Staleness.** `stale` is true when `observedAt` is more than 10 s old (UX rule, Liveness). A stale dot is drawn dimmed. Missing source time stays unknown and never counts as fresh.

## S3. One tree and one aggregate

- **Children** are terminals whose herdr-core `parent` is this terminal (X1). **Records** are the program's own sub-agents (7501 ids such as `a/b`). The pane header, tab, sidebar and Agents page all show both.
- A tab, space, computer or rail badge takes the most urgent status of its agents: `needs-you` > `failed` > `done` > `working` > `idle`. This is Herdr's order, with error ranked as stuck.
- **Needs you** lists every terminal with `needs-you` or `failed`, newest first. Mobile reads the same events.

## S4. Screen-manifest fallback (bounded)

- Herdr's `distribution/agent-detection/*.toml` are vendored as JSON in `packages/contracts/src/agent-detection/`. A TypeScript port of the rule engine (regions, contains, regex, line_regex, any/all/not, priority, skip_state_update, visible_*) applies them.
- The fallback runs only for a live terminal whose foreground is a known agent and that has **never** reported 7501 (`reported: false`).
- It reads only the screen (`terminal.read lines:0`), at most once every 2 s per terminal and at most 32 terminals per computer. It is triggered by output, never by a timer on idle terminals (P3).
- Historical replay never publishes a status.
- There is no remote manifest update in v1. A local override in `~/system/agent-detection/<id>.json` wins.

## S5. Integrations: agents report directly

- **Claude Code:** native 7501. Matrix adds nothing; its existing hooks keep only session ids, for resume.
- **Codex** (`notify` plus `hooks.json`), **OpenCode** (plugin) and **Pi** (extension) call the existing `matrix-status <state> [message]` helper (Electron `status-reporter.ts`, now also shipped in the host bundle), extended with `--app <agent>` and `--kind <kind>`.
  - It writes `ESC ] 7501 ; state=…:app=…:kind=…:msg=<b64> ESC \` to the controlling tty (`/dev/tty`) when stdout is not a terminal, because agents capture hook stdout. herdr-core then records the state as the program's own.
  - Managed Codex 0.171.0 writes fixed tool descriptions through `matrix-agent-bridge` on the Linux host. Its command hooks start in a new session. The bridge can write to the nearest controlling PTY only after checking the same-UID process ancestry and matching the open device to that ancestor's descriptor. It uses no terminal address or path from the hook payload.
  - On first launch or after a hook definition changes, Codex offers its native hook review. The owner can review the exact Matrix `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop` and `Interrupt` definitions there or in `/hooks`. Codex skips any definition the owner leaves untrusted. Bridge registration never writes Codex trust state.
  - The pre-tool report runs asynchronously. A private bounded journal under the runtime directory uses hashed identities to reject late starts after tool completion or turn end. A pending approval takes precedence over unrelated tool reports. Its scope-bound tool digest retires on matching completion, Stop or Interrupt for its turn, or a confirmed successor turn. A trusted prompt marks a successor. When that hook does not run, a tool event from the same session with a strictly newer Codex UUIDv7 turn timestamp also proves succession. The journal stores no command text, paths or model output.
  - On Zellij tabs it keeps writing the status file until migration ends.

## S6. Explain

- Every result carries `explain[]`: one bounded line per source that was considered, giving its verdict and age.
  - Example: "7501 from claude-code: done, 12 s ago", "turn 33 seen → idle", "screen rule claude/live_prompt_box skipped: program reports".
- The pane header's "i" tip shows these lines, and so does `matrix terminal explain <ref>` (WS-2). This copies `herdr agent explain`.
- The explain lines never contain screen text, argv beyond the program name, or paths beyond the folder name.

## S7. Speed (P additions; relay with WS-1)

- **P7.** `/ws/terminal/tab` gets credit flow control when the client advertises `features:["credit"]`.
  - Each stream starts with 256 KiB of credit, charged in UTF-8 bytes. The client acks the bytes its renderer has written.
  - A duplicate ack, or an ack from an earlier attachment, adds nothing.
  - A viewer more than 4 MiB behind gets a fresh repaint instead of the backlog.
  - A stalled viewer never blocks other viewers, the writer, input, or the core. Credit reaches the core only as fast as the slowest *active* viewer.
  - Old clients keep the current behaviour. The acceptance fixture is in `requests/herdr-parity-ws1-relay.md`.
- **P8.** Output is written to xterm once per animation frame, in batches. React state never sits in the render loop.
- **P9.** The WebGL addon loads after first paint. A pool allows at most 8 live WebGL contexts per window, for visible panes only. Hidden panes, and any pane after a context loss, fall back to the DOM renderer.
- **P10.** The libghostty-vt WASM spike against xterm.js reports latency, throughput and memory with numbers before any switch.

### P10 benchmark (2026-12-09)

Keep xterm for interactive rendering. The Ghostty parser ran 2.3–9.0× faster on these inputs and used less renderer memory. The xterm DOM renderer had lower echo latency in the SwiftShader run. The tested Ghostty build still needs search, scrollback serialization, image rendering and screen-reader support for Matrix's terminal surfaces.

The spike used Node 24.22 and headless Chromium 149 on AMD Raphael. It compared xterm/headless 6.0.0, xterm WebGL 0.19.0 and t3code `bb3d32f7`'s libghostty-vt `1.0.2+573c4a21` WASM build with its Canvas 2D renderer. Browser results below are from the SwiftShader run with one WebGL context per terminal. Matrix's deferred WebGL pool still needs a GPU-backed Electron measurement.

| Workload | Ghostty + Canvas 2D | xterm DOM | xterm WebGL (software) |
| --- | ---: | ---: | ---: |
| ASCII parse, median MB/s (50 MB) | 341.8 | 38.2 (headless parser) | Same parser |
| SGR-heavy parse, median MB/s (20 MB) | 85.8 | 36.7 (headless parser) | Same parser |
| TUI redraw parse, median MB/s (20 MB) | 187.3 | 61.3 (headless parser) | Same parser |
| Local echo to rendered frame, median / p95 ms (500 samples) | 9.4 / 24.1 | 8.6 / 20.7 | 18.4 / 35.8 |
| Sustained 5 MB/s output for 10 s, median FPS | 49.0 | 49.7 | 9.1 |
| Renderer process PSS, median MiB (1 / 8 / 16 terminals) | 53 / 206 / 319 | 60 / 209 / 371 | 64 / 276 / 454 |
| GPU process PSS, median MiB (1 / 8 / 16 terminals) | 43 / 51 / 51 | 45 / 48 / 48 | 62 / 145 / 182 |
| Navigation to first paint, median ms | 272 | 204 | 544 |

Xterm 6 schedules one paint per animation frame and merges dirty rows into a contiguous range. Its WebGL renderer updates that range in the model except when a full refresh is required. Measure P8's separate transport write batching on GPU-backed Electron before changing how writes are scheduled. Include echo latency and credit acknowledgment timing.

## Acceptance

- One unit suite runs the resolver over recorded hc 0.1.23 records: Claude 7501 done/unseen, then seen; Codex through the helper; a Pi blocked report; a screen-only blocked agent; a plain shell; an exited terminal with code 1. Each case asserts its `explain`.
- Web Studio, Electron Studio, the sidebar, the Agents page and Needs you show the same status for the same terminal within 1 s.
- The two-viewer credit fixture passes, with old clients unchanged.

## S8. Account-limit screens (limit producer, 2026-12-10)

- **Goal:** a terminal agent stopped at an account limit shows as Needs you, with its reset time. The account pool gets one observation per limit episode.
- **Detect** (runtime, `MATRIX_TERMINAL_SCREEN_DETECTION=1`):
  - Claude Code: "You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin)", also 5-hour/session.
  - Codex: "You’ve hit your usage limit. … or try again at 3:42 PM."
  - The message must be the agent's last words: within the bottom 12 non-blank lines, with no shell prompt after it.
  - Only stopped claude/codex agents are read: at most once per terminal per 10 s and 8 screens per pass. A one-second cache shares a pass's screen with S4.
  - Wire facts carry `limit {agent, window, resetsAt, line, episodeId, observedAtMs}`. `episodeId` stays the same while the same message stays.
- **Status:** a stopped agent with `limit` resolves to needs-you, kind `limit`, source `screen`, with `limit {window, resetsAt}` and the message as activity. Working again or an exit wins.
- **Pool** (gateway module `herdr-parity-terminal-limits`, same switch, every 15 s): one `HarnessLimitSignal` per episode through WS-15's `lifecycle.accountSwitch` port.
  - Fields: `sessionRef terminal:<workspaceId>:<tabId>`, `memberId null`, `model "unknown"`, no executor.
  - Screen text cannot attest the account, model or conversation, so nothing resumes automatically. Starting the task on another account is a human click (WS-15 and the UI).
  - A failed hand-off is retried on the next tick.

## S9. Goto state filter (6.7)

- Web and Electron use one filter in `@matrix-os/ui/terminal-search`. All (`a`), Needs you (`b`, including failures), Working (`w`), Idle (`i`), and Done (`d`) narrow the same rows the picker renders and opens with the keyboard. Letter shortcuts are available outside the text field.
- Use resolved live agent state for the same computer and terminal when available. Otherwise use the directory's explicit state. Lifecycle-only `running` is unclassified and an `exited` directory row has ended. Both are eligible only in All unless `running` has live agent state.
- Filter state-only results from the existing terminal directory and text results from the existing search. Keep the existing reachability and partial-result messages when narrowing the rows. Changing the filter updates the active option before Enter can attach.

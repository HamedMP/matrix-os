# 2772 plan: herdr-core engine, terminal themes, find any terminal (WS-1)

> **For agentic workers:** use superpowers:subagent-driven-development or superpowers:executing-plans. Each layer goes in this order: write the failing tests, implement, run `typecheck`, `check:patterns` and `test` (plus react-doctor for any `.tsx` change), compare against the Figma frames, then capture live evidence.

- **Goal:** herdr-core becomes the only terminal engine; Zellij is migrated away and removed; terminals gain themes and import; any terminal can be found on any machine; Electron gets a pinned direct link.
- **Spec:** `specs/2772-herdr-core-terminals/spec.md`. Requirement ids (E, M, P, T, S, D, X, C) refer to it.
- **Ticket:** ENG-757. Every stack and standalone PR links ENG-757, the stack link, and the folded tickets it touches (ENG-741, ENG-742, ENG-653).
- **Base:** `origin/main` after ENG-739 (#4055) merges. Stack A layer 4 rebases on it. If #4055 is still open when A4 starts, A4 stacks on top of it.

## Global constraints

- **Pinned herdr-core:** 0.1.23 from `desktop/herdr-core.json`, for linux-x64 and linux-arm64, with sha256 verification. Never an unpinned download.
- **Flags:**
  - All new UI sits behind `studio_v2` plus `studio_v2_terminals`.
  - The engine is chosen by the host's `MATRIX_TERMINAL_ENGINE=herdr|zellij`. The default is `zellij` until layer A6.
  - The direct link is gated by the platform flag `terminal_direct_link`.
  - Each layer works on main with its flags off, and again with them on. Flag off means the existing UI and stores still work: no layer deletes a legacy path that the flag-off state needs (spec C2).
  - Kill switches and rollbacks are listed in the spec's "Zero-bug policy and kill switches".
- **Herdr labels:** `matrix.workspace`, `matrix.tab`, `matrix.owner=matrix`, `matrix.parent`, `matrix.lifetime`, `matrix.theme`.
- **AGENTS.md patterns:**
  - Every `hc` call has a 5 s timeout.
  - Maps and Sets are bounded and evict.
  - No bare or empty `catch`.
  - Clients get generic errors only.
  - Every mutating route, DELETE included, has `bodyLimit`.
  - Zod validates every param.
  - Request-principal helpers are used.
  - No network call happens inside a lock or transaction.
- **Size:**
  - Every PR stays within 50 files and 3,000 additions, lockfile excluded.
  - Stacks are GitHub native stacks (`gh stack`) of at most 6 layers.
  - Large deletions count toward the 50-file limit, which is why S0 is a separate PR.
- **Test-first:** list each test as failing before writing the implementation, and record the red run in the PR. Tests follow `docs/dev/testing-effectiveness.md`:
  - terminal-runtime behavior is asserted against a real `hc` binary (pinned 0.1.23) in a temporary HOME; a fake `HcConnection` is used only to inject failures (timeouts, restarts, refused calls), never to assert a mapping;
  - gateway routes run for real against the existing test PostgreSQL harness (no pg-mem, no in-memory substitute); revision conflicts and `ON CONFLICT` imports are tested with two independent connections;
  - UI tests use the real component, real state derivation and the real `@matrix-os/client` against a real gateway in journeys; a fake gateway is only a renderer test;
  - protocol fixtures validate frames with the production Zod schemas;
  - required lanes fail on zero collected tests or skips.
- **Zero-bug gate:** a high WS-1 bug blocks starting the next layer of any WS-1 stack.

## Ownership

### Owned exclusively by WS-1

**Terminal engine:**
- `packages/terminal-runtime/**`
- `packages/herdr-core-client/**`
- `packages/terminal-themes/**` (new)

**Contracts:**
- `packages/contracts/src/terminal-themes.ts`
- `packages/contracts/src/terminal-appearance.ts`
- `packages/contracts/src/terminal-search.ts`
- `packages/contracts/src/terminal-engine.ts`
- `packages/contracts/src/herdr-direct.ts`

**Gateway:**
- `packages/gateway/src/terminal/**`
- `packages/gateway/src/herdr/**`
- `packages/gateway/src/shell/**`
- `packages/gateway/src/terminal-appearance/**` (new)
- `packages/gateway/src/terminal-search/**` (new)
- `packages/gateway/src/terminal-*.ts`
- `packages/gateway/src/server/terminal-ws-routes.ts`
- `packages/gateway/src/server/shell-terminal-routes.ts`
- `packages/gateway/src/user-systemd-zellij-runtime.ts`
- `packages/gateway/src/zellij-runtime.ts`
- `packages/gateway/src/legacy-session-stop.ts`

**Platform:**
- `packages/platform/src/herdr-direct-route.ts` (new)

**Desktop (Electron):**
- `desktop/src/main/local-terminals/**`
- `desktop/src/main/terminal-themes/**` (new)
- `desktop/src/main/herdr-direct/**` (new)
- `desktop/src/renderer/src/features/terminal/**`
- `desktop/src/renderer/src/lib/terminal/**`
- `desktop/src/renderer/src/stores/terminal-appearance.ts`

**Shell (Web):**
- `shell/src/components/terminal/**`
- `shell/src/stores/terminal-settings.ts`
- `shell/src/stores/terminal-defaults.ts`

**Shared UI:**
- `packages/ui/src/terminal/**`
- `packages/ui/src/terminal-appearance/**` (new)
- `packages/ui/src/terminal-search/**` (new)
- `packages/ui/src/terminal-engine/**` (new)

**Host bundle and system units:**
- `distro/customer-vps/systemd-user/matrix-herdr-core.service` (new)
- `distro/customer-vps/systemd-user/matrix-zellij@.service`
- `distro/customer-vps/systemd-user/matrix-terminal.slice`
- `distro/customer-vps/systemd/matrix-terminal-runtime.service`
- `distro/customer-vps/host-bin/matrix-status`
- `distro/customer-vps/host-bin/matrix-terminal-seed` (new)

**Scripts and CI:**
- `scripts/host-bundle/herdr-core-artifact.mjs` (new)
- `scripts/build-terminal-generation.mjs` and `.d.mts`
- `scripts/bench/terminal-*.ts`
- `scripts/smoke-zellij-*`
- `scripts/smoke-herdr-core.mjs` (new)
- `.github/workflows/terminal-perf.yml` (new)

**Tests:**
- `tests/terminal-runtime/**`
- `tests/terminal-themes/**`
- `tests/gateway/terminal*`, `tests/gateway/herdr*`, `tests/gateway/shell-*`
- `tests/platform/herdr-direct-route.test.ts`
- `tests/deploy/customer-vps/matrix-update-engine-rollback.test.ts`, and for PR Z only `tests/deploy/customer-vps/zellij-smoke-supervisor.test.ts` and `tests/scripts/zellij-watcher-startup.test.ts`
- `tests/contracts/terminal-*`, `tests/ui/{warm-attach,address-link-provider,fanout-search,search-all-panel,computer-link-cell,theme-gallery,palette-editor}*`
- `tests/desktop/terminal*`, `tests/desktop/herdr-*`, `tests/desktop/attach-manager.test.ts`
- `tests/e2e/terminal-*.e2e.test.ts`
- `shell/e2e/terminal-*.spec.ts`

### Shared files: additive edits only

Each edit is a single mount line, a new export line, or a new optional field.

- `packages/contracts/package.json`: one subpath export per new contract file.
- `packages/contracts/src/index.ts`: the optional `uiState.themeOverrideId`.
- `packages/gateway/src/server.ts`: mounts for appearance, themes, search, engine and direct routes, plus their shutdown calls.
- `packages/gateway/src/server/route-inventory.ts`: path rows.
- `packages/client/src/terminals/terminals.ts` and `packages/client/src/terminals/herdr-route.ts`: WS-1 owns these modules inside WS-2's package. If WS-2's L2 skeleton uses a different layout, the modules move and the method names stay.
- `desktop/src/shared/ipc-contract.ts`: the `terminal-themes:*` and `herdr-direct:*` channels.
- `desktop/src/main/persistence/local-store.ts`: the `terminalAppearance` v2 shape.
- `scripts/build-host-bundle.sh`: the terminal block only.
- The platform route registration file: one mount.
- `.github/workflows/ci.yml` "CI Results": adds `Terminal Perf` to `needs`.
- `packages/gateway/src/auth.ts`: one entry registering `/ws/herdr/direct` as a ticket-authenticated path, next to `WS_QUERY_TOKEN_PATHS` (`auth.ts:118`).
- `distro/customer-vps/host-bin/matrix-update`: one downgrade hook calling `matrix-terminal-runtime --rollback-engine` (spec M8), in A6.
- Provisioning host env (WS-15 / platform): `HERDR_DIRECT_TICKET_KEY`, in C4.
- `shell/src/components/Desktop.tsx` and `shell/src/components/canvas/CanvasWindow.tsx`: no edits expected; `__terminal__` routing is unchanged. Any needed change is one line and reviewed by WS-9.
- `AGENTS.md`: one line, "Zellij-backed" → "herdr-core", in A6.
- Registries owned by other workstreams, one line each: the WS-15 Settings registry, the WS-3 pane menu and command palette, and the WS-3 Settings → Computers column slot.

## Stacks and waves

| Stack | Layers | Wave | Depends on |
|---|---|---|---|
| S0: dead gateway Zellij code (standalone PR) | 1 | 0 | nothing |
| A: herdr engine (ENG-741) | A1-A6 | A1 in wave 0; A2-A5 in wave 1; A6 (flip only) in wave 1, after the preview-VPS soak | #4055 for A4 |
| C: find any terminal and direct link (ENG-742, ENG-741 step 2) | C1-C6 | C1-C3 in wave 1, after A2; C4-C6 in wave 2, after A6 | A2, WS-2 client, WS-3 directory |
| X: spawn primitives (standalone PR) | 1 | 1, after A3 | A3; consumed by WS-4 |
| B: terminal looks (ENG-653 themes) | B1-B6 | 2, after the WS-15 Settings consolidation | WS-2 client and flag API, WS-15 Settings registry |
| Z: remove Zellij (standalone PR) | 1 | 3 or later, under spec M7 | A6 shipped for one release; fleet Zellij tabs = 0 for 7 days (or open question 8 decided) |
| B-clean: delete legacy theme pickers and palettes (standalone PR) | 1 | quality week after `studio_v2_terminals` defaults on | B6 |

Program alignment: the program spec (2780) lists WS-1 in wave 0 (A1, "the engine seam") and wave 1. Stack B and C4–C6 land in wave 2 here because of their dependencies; spec open question 10 asks Hamed to confirm so the coordinator updates the program table. WS-1 is off the critical path (ENG-739 → WS-2 client → WS-3 store → WS-4); only A4 waits on #4055.

Size check: every layer below is estimated under 40 files and 2,500 additions. Z is about 33 files (7 runtime + 3 gateway + 1 unit + 1 host-bin + 3 smoke scripts + 11 tests + edits to `service.ts`, `runtime.ts`, `build-host-bundle.sh`, `agent-session-manager.ts`, `terminal-ws-routes.ts`). If any layer passes 50 files or 3,000 additions it is split before review, never merged oversized.

---

## S0: chore(gateway): delete dead Zellij runtime and retired shell registry (wave 0)

**Files:**
- Delete:
  - `packages/gateway/src/user-systemd-zellij-runtime.ts`
  - `packages/gateway/src/zellij-runtime.ts`
  - `packages/gateway/src/shell/user-systemd-zellij-adapter.ts`
  - `packages/gateway/src/shell/session-deletion-reconciler.ts`
  - `packages/gateway/src/terminal-session-routes.ts` (pty-sessions)
- Edit:
  - `packages/gateway/src/shell/routes.ts`: remove `shellThemeConfig` and `setShellTheme`.
  - `packages/gateway/src/shell/zellij.ts`: remove `setShellTheme`.
  - `packages/gateway/src/shell/ws.ts`: remove `createShellWsHandler`.
  - `packages/gateway/src/shell/registry.ts`: keep only `inferAgentFromCommand` and the shared types.
  - `packages/gateway/src/shell/index.ts`: drop the `user-systemd-zellij-adapter` re-export (`index.ts:22`).
  - `packages/gateway/src/server.ts`: drop the `registerTerminalSessionRoutes` re-export (`server.ts:298-303`). The route was never mounted in production, so there is nothing to unmount.
- Tests:
  - Delete `tests/gateway/user-systemd-zellij-runtime.test.ts`, `tests/gateway/user-systemd-zellij-adapter.test.ts` and `tests/gateway/zellij-runtime.test.ts` (their modules go away), plus `tests/gateway/session-deletion-reconciler.test.ts`.
  - Remove the pty-sessions cases from `tests/gateway/terminal-ws.test.ts` (lines 18, 32, 224-304).
  - Remove the dead-path cases from `tests/gateway/shell-preferences.test.ts`.
  - Before removing `createShellWsHandler`, review the assertions in `tests/gateway/terminal-zellij-ws.test.ts`. Move coverage of any retained route to its production handler and delete handler-only coverage with the S0 removal. Record the retained coverage or the retired behavior in the S0 PR.

**Tests first:**
- `tests/gateway/dead-terminal-code.test.ts`: `no production module exports or imports a retired terminal module`. It resolves the real module graph of `packages/gateway/src/server.ts` (not a string grep of one file) and asserts the deleted modules and `ShellRegistry`/`createShellWsHandler` are unreachable. It must fail before the deletion.
- No route test is added for `/api/terminal/pty-sessions`: it already 404s in production, so such a test could not fail first (vacuous).

**Acceptance:**
- `knip`-style evidence in the PR: `rg` output showing no importers.
- Gateway and terminal suites green.
- Fewer than 50 files changed.

**Figma:** none.

---

## Stack A: herdr engine (`gh stack` "ws1-herdr-engine")

### A1: feat(terminal): ship pinned herdr-core and report the engine (wave 0, the "engine seam")

**Files:**
- Create:
  - `scripts/host-bundle/herdr-core-artifact.mjs`
  - `distro/customer-vps/systemd-user/matrix-herdr-core.service`
  - `packages/contracts/src/terminal-engine.ts`
  - `packages/terminal-runtime/src/herdr-core-service.ts` (`ensureHerdrCore`)
  - `packages/terminal-runtime/src/engine-status.ts`
  - `packages/gateway/src/terminal/engine-routes.ts`
  - `packages/client/src/terminals/terminals.ts` (`engine.status`)
  - `packages/ui/src/terminal-engine/EngineStatusRow.tsx`
  - `scripts/smoke-herdr-core.mjs`
- Edit:
  - `scripts/build-host-bundle.sh`: download `hc`, sha256 check, `hc --version`, run/read/kill smoke.
  - `scripts/build-terminal-generation.mjs`: copy `hc` into the generation directory.
  - `packages/terminal-runtime/src/user-systemd-controller.ts`: `assertInstallationReady` checks the herdr unit.
  - `packages/terminal-runtime/src/socket-protocol.ts` and `socket-server.ts`: the `engineStatus` op.
  - `packages/gateway/src/server.ts`: mount.
  - `packages/contracts/package.json`.
  - The Settings → Terminal footer mount (WS-15 registry, one line).

**Tests first:**
- `tests/terminal-runtime/herdr-core-artifact.test.ts`:
  - `resolves the pinned linux-x64 artifact`: url `https://releases.herdr.dev/core/0.1.23/herdr-core-linux-x86_64.tar.gz`, sha256 `c2779a18…066d`.
  - `rejects an unknown arch and a manifest without sha256`.
- `tests/terminal-runtime/herdr-core-unit.test.ts`:
  - `unit runs hc server in matrix-terminal.slice with Restart=always`.
  - `ensureHerdrCore starts the unit and returns the socket`.
  - `self-host: connects to the owner's running core without restarting it; refuses a different protocol generation`.
- `tests/gateway/terminal-engine-routes.test.ts`:
  - `GET /api/terminal/engine returns {engine:"zellij", herdr:{ready:true, version:"0.1.23"}}`.
  - `403 for a collaborator`.
  - `503 runtime_unavailable when the runtime socket is down`.

- The packaging check runs the produced bundle: `scripts/smoke-herdr-core.mjs` starts the staged `hc` from the bundle stage directory and does run/read/kill (artifact in the intended runtime, not a unit-file string match).

**Acceptance:**
- A preview VPS bundle contains `hc`, and `matrix-herdr-core.service` is active.
- With `studio_v2_terminals` on, Settings → Terminal shows "Engine: Zellij · herdr-core 0.1.23 ready".
- No user-visible change with the flags off.

**Figma:** 6.2 (3068:22372), engine row data only.

**Dependencies:** WS-2 `@matrix-os/client` skeleton (L1-L2). Until it lands, the module is written against the skeleton's interface and kept behind the flag.

### A2: feat(terminal-runtime): run new workspaces on herdr-core behind the engine flag

**Files:**
- Create:
  - `packages/terminal-runtime/src/herdr-core-adapter.ts` (under 500 LOC)
  - `packages/terminal-runtime/src/engine-routing-adapter.ts`
  - `packages/terminal-runtime/src/herdr-labels.ts`
- Edit:
  - `packages/terminal-runtime/src/workspace-store.ts`: add workspace `engine`, per-tab `engine` (defaults to the workspace's) and `herdrTerminal`; branch the runtime-id assignment.
  - `packages/terminal-runtime/src/service.ts` (lines 83-120): build both adapters, plus `resolveTerminalEngine(env)`.
  - `packages/terminal-runtime/src/runtime.ts`: adapter interface comments only.
- Tests:
  - `tests/terminal-runtime/herdr-core-adapter.integration.test.ts`, with a real `hc` in a temporary HOME: the mapping rows below.
  - `tests/terminal-runtime/herdr-core-adapter.test.ts`, with a fake `HcConnection`: failure injection only (timeouts, restart, refused calls).
  - `tests/terminal-runtime/engine-routing-adapter.test.ts`
  - `tests/terminal-runtime/workspace-store-engine.test.ts`
  - `tests/e2e/terminal-engine-lifecycle.e2e.test.ts`

**Tests first:**
- One real-`hc` test per adapter mapping row, asserting the observable effect, not the call: `createTab` makes a labelled terminal that `hc list` shows; `openAttachment` replays `history` lines; `writeToPane` input appears in `read`; `dumpPaneText` returns the screen; `closeTab` leaves no process; `renameTab` changes the label; `subscribeWorkspace` delivers an exit event; `resizeSession` changes `tput cols`.
- `reattaches or reports runtime_unavailable when the core restarts`.
- `bounds every hc call at 5s`.
- `returns credit only after onData returns`.
- `routes each per-tab call by the tab engine`: in one mixed workspace with a moved idle shell (herdr) and a waiting agent (Zellij), read, write, resize and observe each reach the right terminal, and `subscribeWorkspace` delivers events from both (E2).
- `new workspaces take the flag's engine; existing ones keep theirs`.
- `loads pre-2772 state as engine zellij`.
- `ignores unlabeled herdr terminals` (E6).
- e2e: `create, type, rename, read, end on herdr via /api/terminal/workspaces and /ws/terminal/tab`.

**Acceptance:**
- On a preview VPS with `MATRIX_TERMINAL_ENGINE=herdr`, Web Desktop, Web Canvas, Electron, the CLI (`matrix run -it`, `matrix shell list`) and the Chat terminal tools pass E1.
- Zellij workspaces keep working.

**Figma:** 3b.1 (3035:1000), 4.1 (3064:22782).

**Dependencies:** none outside WS-1.

### A3: feat(terminal-runtime): status, exits, cwd and managed launches from herdr facts

**Files:**
- Edit:
  - `packages/terminal-runtime/src/agent-status.ts`: `applyHerdrFact`.
  - `packages/terminal-runtime/src/runtime.ts`: skip `held-pane-exit-sweep` and `native-scroll-bridge` for herdr workspaces (around lines 943-963); exits come from the `exit_code`/`reason` facts.
  - `packages/terminal-runtime/src/native-host-lifecycle.ts`: herdr launches create no unit.
  - `packages/gateway/src/terminal/host-service.ts`
  - `packages/gateway/src/terminal-agent/status-source.ts`: read herdr status.
- Tests:
  - `tests/terminal-runtime/herdr-facts.test.ts`
  - `tests/terminal-runtime/herdr-native-launch.test.ts`
  - `tests/terminal-runtime/herdr-idle-bytes.test.ts` (real `hc`)

**Tests first:**
- `herdr status fact drives agent status without status files`.
- `no sweep or scroll query for herdr workspaces over 10s` (fake timers, zero adapter calls).
- `exit fact archives the ended tab`.
- `managed agent launch on herdr creates no native host unit`.
- `herdr tab creation over the route rate limit returns 429 rate_limited with Retry-After, and no tab count ceiling applies` (E4).
- `5 idle attached terminals send 0 bytes in 60s after first paint`. It asserts at least 1 byte before idle, so the test cannot pass on an empty stream.

**Acceptance:**
- The Studio sidebar status lane shows working, waiting and idle for herdr tabs within 2 s.
- The idle-bytes test is green in CI.

**Figma:** 3b.1, 6.5 (3070:23128).

**Dependencies:** none.

### A4: perf(terminal): binary output frames, warm tabs on every surface, perf CI

**Files:**
- Edit:
  - `packages/gateway/src/server/terminal-ws-routes.ts`: `features:["binary-output"]` negotiation.
  - `desktop/src/renderer/src/lib/shell-socket.ts`
  - `desktop/src/renderer/src/features/terminal/attach-manager.ts`: generalise from #4055 and add the hover prefetch.
  - `shell/src/components/terminal/terminal-attach-manager.ts` (new, shared logic re-exported from `packages/ui/src/terminal/warm-attach.ts`, also new).
  - `shell/src/components/terminal/TerminalPane.tsx`
- Create:
  - `scripts/bench/terminal-echo.ts`
  - `.github/workflows/terminal-perf.yml`
  - `tests/gateway/terminal-ws-binary.test.ts`
  - `tests/ui/warm-attach.test.ts`
  - `shell/e2e/terminal-warm-switch.spec.ts`
  - `tests/e2e/terminal-warm-switch.e2e.test.ts` (Electron)

**Tests first:**
- `sends binary output frames when the client advertises binary-output` (frames decoded by the real desktop `shell-socket.ts` consumer).
- `terminal sockets set TCP_NODELAY` (P5).
- `warm attachments receive output but never input or resize` (P1).
- `keeps JSON frames for mobile and CLI clients`.
- `keeps at most 3 recent + 1 prefetched attachment`.
- `cold tab paints its cached frame before the first live byte`.
- `no skeleton before 150ms`.
- Bench `echo added latency p50 ≤ 5ms, p95 ≤ 12ms, samples ≥ 200`.
- Playwright `warm switch p95 < 100ms, cold < 300ms over 20 switches`.
- Playwright `keystroke-to-paint p95 < 50ms over ≥ 100 keys` (P6) and `CLS 0 while switching`.

**Acceptance:**
- `Terminal Perf` is required in CI Results.
- The PR body carries live preview-VPS numbers: echo ≤ RTT + 10 ms, measured against `ping`.
- The warm/cold dots stay hidden (review-only, per 6.5).

**Figma:** 6.5 (3070:23128).

**Dependencies:** ENG-739 #4055.

### A5: feat(terminal-runtime): migrate idle Zellij tabs into herdr-core with a visible marker

**Files:**
- Create:
  - `packages/terminal-runtime/src/engine-migration.ts`
  - `packages/terminal-runtime/src/agent-resume.ts`
  - `packages/terminal-runtime/src/migration-seed.ts`
  - `distro/customer-vps/host-bin/matrix-terminal-seed`
  - `packages/ui/src/terminal-engine/EngineMigrationBanner.tsx`
  - `packages/ui/src/terminal-engine/EngineMigrationDetails.tsx`
- Edit:
  - `packages/terminal-runtime/src/service.ts`: add the `--migrate-engine` (one pass, exit) and `--rollback-engine` modes; in normal mode, start the pass after `restoreAll` and `server.start()` (`service.ts:114-120`), then every 10 min with `unref()`, clearing the timer on shutdown. No `ExecStartPre` change: a slow pass must never block terminals at boot (spec M1).
  - `packages/terminal-runtime/src/user-systemd-controller.ts`: `stopZellijUnits()`.
  - `packages/gateway/src/terminal/engine-routes.ts`: `migrate-now`, plus the `terminal.engine.migration` event.
  - The Studio content-area banner slot (WS-3 registry, one line).
- Tests:
  - `tests/terminal-runtime/engine-migration.test.ts`
  - `tests/terminal-runtime/agent-resume.test.ts`
  - `tests/terminal-runtime/migration-seed.test.ts`
  - `tests/terminal-runtime/engine-migration-service.test.ts`
  - `tests/e2e/terminal-engine-migration.e2e.test.ts`

**Tests first:**
- `runtime answers attach requests while a pass is still running` (boot is not blocked).
- `does not move a tab that received client input in the last 60s`.
- `attached clients re-attach to the same TerminalRef after the move`.
- `migrates an idle shell with its scrollback and cwd`.
- `relaunches an idle agent with its resume command`: claude `--resume`, codex `resume`, and opencode, pi and antigravity flags pinned from `--help`.
- `starts fresh with a notice when no session id is found`.
- `never migrates a working or waiting agent`.
- `migrates a busy non-agent command only after 24h, notifying at 23h, printing "Was running · <command>"` (auto re-run waits on spec open question 7).
- `a tab waiting 7 days is reported as needs-you in the migration event`.
- `a tab whose step exceeds 30s is marked failed with a reason and retried`.
- `rechecks idleness under the input fence before switching the runtime id` (M1 steps 5-7).
- `input typed during capture or seeding fails the re-check: the saved reference stays on zellij, held input reaches the zellij tab, and the herdr terminal is ended`.
- `input typed after a passing re-check is held and delivered to the herdr terminal after the commit`.
- `ends an orphan labelled herdr terminal left by a crash before the commit`.
- `closes a leftover zellij tab after a crash mid-migration`.
- `a failed tab stays on zellij and is retried next pass`.
- `seed strips every escape sequence (OSC 52, OSC 0, OSC 7501) and prints the marker`.
- `banner absent when nothing moved`.
- `stops matrix-zellij units once no zellij tabs remain`.
- `rollback restores zellij workspaces`.
- `after rollback, advancing fake timers past two scheduled passes moves nothing back to herdr`, both with `MATRIX_TERMINAL_ENGINE=zellij` and with the env still `herdr` plus the rollback marker; `--migrate-engine` clears the marker and resumes migration.
- `sweeps snapshots after 7 days and skips symlinks`.
- `single-flight: overlapping passes do not double-migrate`.

**Acceptance:** update a preview VPS that has busy and idle Zellij tabs.
- Idle tabs move with the 6.3 marker.
- Agents show the exact resume command.
- Busy tabs wait, with their reason.
- The banner counts match.
- No `zellij` process is left after the last tab moves.
- `--rollback-engine` restores Zellij.

**Figma:** 6.2 (3068:22372), 6.3 (3069:22514).

**Dependencies:** WS-3 Studio banner slot. The banner also renders in the Web Desktop Terminal window, which is owned by WS-1. The banner overlays content (CLS 0) and pulses once on completion (skipped under reduced motion).

### A6: feat(terminal): herdr-core by default (flip only; Zellij stays for rollback)

**Files:**
- Edit:
  - `resolveTerminalEngine`: the default becomes `herdr`.
  - `distro/customer-vps/host-bin/matrix-update`: before switching to an older bundle, run the current bundle's `matrix-terminal-runtime --rollback-engine`; stop with a visible error if it fails (spec M8).
  - `AGENTS.md`: one line, "Zellij-backed" → "herdr-core".
- Nothing is deleted. The Zellij binary, adapter, units and smokes stay so `MATRIX_TERMINAL_ENGINE=zellij` + `--rollback-engine` remains the kill switch, and tabs still waiting to move stay reachable.
- Create: `tests/terminal-runtime/engine-default.test.ts`, `tests/deploy/customer-vps/matrix-update-engine-rollback.test.ts`.

**Tests first:**
- `default engine is herdr; MATRIX_TERMINAL_ENGINE=zellij still selects zellij`.
- `existing zellij workspaces keep working after the flip until migrated` (real `hc` + real Zellij).
- `downgrade runs --rollback-engine first and aborts when it fails` (runs the real `matrix-update` script against a fixture install tree).

**Acceptance:**
- Full terminal-runtime, gateway terminal and desktop terminal suites are green.
- On a preview VPS (`preview-vps` label): every client passes E1, echo ≤ RTT + 10 ms, idle traffic is 0 B in 60 s, and a downgrade to the previous bundle restores Zellij tabs.
- Hamed signs off the flip.

**Figma:** 6.2.

**Dependencies:** A5 soak of at least 3 days on preview VPSes with no open high bug; a quality-week pass.

---

## Z: chore(terminal): remove Zellij (standalone PR, under spec M7)

**Files:**
- Delete:
  - `packages/terminal-runtime/src/zellij-{adapter,bootstrap,config,observer,screen-dump,structured-output,viewer-return}.ts` (7 files)
  - `packages/terminal-runtime/src/native-scroll-bridge.ts`, `held-pane-exit-sweep.ts`
  - `packages/gateway/src/shell/zellij.ts`, `shell/zellij-config.ts`, `legacy-session-stop.ts` (rewiring `agent-session-manager.ts`)
  - `distro/customer-vps/systemd-user/matrix-zellij@.service`, `distro/customer-vps/host-bin/matrix-status`
  - `scripts/smoke-zellij-{host-query.mjs,watcher-sizing.mjs,session-config.ts}`
  - The `/ws/terminal` and `/ws/terminal/session` 426 stubs (`terminal-ws-routes.ts:297-302`)
  - The remaining Zellij tests (`tests/terminal-runtime/zellij-*`, `unreadable-zellij-output`, `tests/gateway/shell-zellij`, `tests/scripts/zellij-watcher-startup`, `tests/deploy/customer-vps/zellij-smoke-supervisor`)
- Edit:
  - `packages/terminal-runtime/src/service.ts`: drop the Zellij adapter (`:83-92`), `initializeMatrixZellijConfig`, and retire or re-point the `--migrate-only`/`--rollback` workspace migration that uses Zellij as its cutover (`:93-100`).
  - `packages/terminal-runtime/src/runtime.ts`: drop the held-pane sweep (`:943-963`) and scroll bridge.
  - `scripts/build-host-bundle.sh`: drop lines 13–28, 103–125 and `bin/zellij` in the `chmod` on line 172.
  - `distro/customer-vps/host-bin/matrix-update`: the M8 hook now refuses a downgrade below the flip bundle instead of rolling back.
- Create: `tests/terminal-runtime/no-zellij.test.ts`.

**Tests first:**
- `no runtime module is reachable that references zellij` (module-graph check from the service entrypoints).
- `bundle manifest has no zellij binary`.
- `startup with a leftover zellij workspace in the store marks it failed with a visible reason, never crashes`.

**Acceptance:** M7 conditions recorded in the PR body (release, fleet telemetry link, zero open high bugs); full suites green; preview VPS has no `zellij` process or unit.

**Dependencies:** A6 shipped for one release; spec open question 8.

---

## Stack C: find any terminal and direct link (`gh stack` "ws1-find-and-link")

### C1: feat(terminal): names, addresses and attach-only address links (wave 1)

**Files:**
- Create:
  - `packages/contracts/src/terminal-search.ts` (address schema and directory)
  - `packages/terminal-runtime/src/terminal-directory.ts`
  - `packages/gateway/src/terminal-search/directory-routes.ts`
  - `packages/ui/src/terminal-search/TerminalAddress.tsx`
  - `packages/ui/src/terminal-search/AddressHoverCard.tsx`
  - `packages/ui/src/terminal-search/address-link-provider.ts` (xterm link provider)
  - `desktop/src/main/local-terminals/local-directory.ts` (This Mac and SSH machines)
- Edit:
  - `socket-protocol.ts` (`directory`)
  - `packages/client/src/terminals/terminals.ts` (`directory`)
  - `shell/src/components/terminal/TerminalPane.tsx`
  - `desktop/src/renderer/src/features/terminal/TerminalView.tsx`
  - The tab label components in `packages/ui/src/terminal/`
- Tests:
  - `tests/contracts/terminal-address.test.ts`
  - `tests/terminal-runtime/terminal-directory.test.ts`
  - `tests/gateway/terminal-directory-routes.test.ts`
  - `tests/ui/address-link-provider.test.ts`

**Tests first:**
- `address is <computer>:<space>/<n> and stable across reorder of other tabs`.
- `rejects addresses outside the schema`.
- `link click attaches and sends 0 input bytes`: the target terminal runs a sentinel `cat >> received.log` on a real `hc`, and the file stays empty after the click (asserted at the PTY, not on a socket spy).
- `hover shows name, state with age, folder, machine and the attach-only line; opens after 300ms and survives a 200ms overshoot`.
- `directory 403 for collaborators`.
- `address link has an accessible name naming the target`.

**Acceptance:** tabs and rows show the address on Web and Electron, and clicking an address in output attaches.

**Figma:** 6.7 (3071:23574).

**Dependencies:** WS-3 `ComputerDirectory` (computer slug, primary). 2716 linked desktops appear when that stack lands.

### C2: feat(terminal): search terminal output on a computer and ⌘P across computers (wave 1)

**Files:**
- Create:
  - `packages/terminal-runtime/src/search-index.ts`: bounded ring, LRU, 64 MiB cap.
  - `packages/gateway/src/terminal-search/search-routes.ts`
  - `packages/ui/src/terminal-search/QuickTerminalSearch.tsx`
  - `packages/ui/src/terminal-search/use-fanout-search.ts`
- Edit:
  - `socket-protocol.ts` (`search`)
  - `packages/client/src/terminals/terminals.ts` (`search`)
  - The command palette registry (one line: ⌘P "Find terminal")
- Tests:
  - `tests/terminal-runtime/search-index.test.ts`
  - `tests/terminal-runtime/search-index.bench.ts`
  - `tests/gateway/terminal-search-routes.test.ts`
  - `tests/ui/fanout-search.test.ts`
  - `tests/e2e/terminal-find-jump.e2e.test.ts`
  - `shell/e2e/terminal-find-jump.spec.ts`

**Tests first:**
- `literal match only; regex metacharacters are not interpreted`.
- `evicts least-recent terminal past 64MiB`.
- `purges an ended terminal`.
- `q > 128 chars → 400 invalid_request without zod issues`.
- `a third concurrent search from one owner → 429 rate_limited`.
- `the index holds nothing on disk` (no file written under HOME or `/tmp`).
- `per-computer 2s timeout yields partial results flagged partial`.
- `newer query aborts the older`.
- `header reads "<N> matches · <M> computers", adds "Searched 3 of 4 computers" only when a computer was skipped; "No matches" only when ≥1 computer searched, else "No computers reachable · Retry"`.
- Bench: `p95 < 150ms over 200×2000 lines`.

**Acceptance:** ⌘P finds a terminal by screen text on two computers. Enter attaches; ⌘Enter opens a split.

**Figma:** 6.7 (3071:23574).

**Dependencies:** WS-2 client fan-out over computers (`client.computer(slot)`).

### C3: feat(terminal): search all terminal output with filters, preview and offline cache (wave 1)

**Files:**
- Create:
  - `packages/ui/src/terminal-search/SearchAllPanel.tsx`
  - `packages/ui/src/terminal-search/SearchResultRow.tsx`
  - `packages/ui/src/terminal-search/SearchPreview.tsx`
  - `desktop/src/main/local-terminals/search-cache.ts`: 500 terminals × 200 lines, 8 MiB, 7-day TTL.
- Edit:
  - `desktop/src/shared/ipc-contract.ts` (`terminal-search:cache-*`)
  - The command palette registry (⌘⇧F)
- Tests:
  - `tests/desktop/terminal-search-cache.test.ts`
  - `tests/ui/search-all-panel.test.tsx`
  - `tests/e2e/terminal-search-all.e2e.test.ts`
  - `shell/e2e/terminal-search-all.spec.ts`

**Tests first:**
- `filters by computer, last 24h, agents only`.
- `preview shows ±3 lines with the hit highlighted`.
- `offline computer returns cached hits marked last seen`.
- `cache evicts past caps and expires after 7 days`.
- `cache file is safeStorage-encrypted, mode 0600, and wiped on sign-out`.
- `Enter attaches and scrolls to the hit line`.
- `Web keeps session-only cache` (a recorded difference; noted in the PR).

**Acceptance:** 3c.5 matches side by side. The surface matrix row is filled for Web Canvas, Web Desktop and Electron.

**Figma:** 3c.5 (3039:6278).

**Dependencies:** C2.

### C4: feat(platform): herdr route descriptor and single-use ticket (wave 2)

**Files:**
- Create:
  - `packages/contracts/src/herdr-direct.ts`
  - `packages/platform/src/herdr-direct-route.ts`
  - `packages/client/src/terminals/herdr-route.ts`
  - `packages/ui/src/terminal-engine/ComputerLinkCell.tsx`
  - `packages/ui/src/terminal-engine/LinkRouteHoverCard.tsx`
- Edit: the platform route registration (one line); the WS-3 Settings → Computers column slot (one line).
- Tests:
  - `tests/platform/herdr-direct-route.test.ts`
  - `tests/ui/computer-link-cell.test.tsx`

**Tests first:**
- `hetzner: public IP + gateway cert pin`.
- `metal guest: ingressHost + Host header + host pin`.
- `self-host with tunnel: tunnel url; without: relay_only`.
- `refuses non-owners (403)`.
- `ticket expires at 60s ±5s skew`.
- `ticket ids held in LRU ≤ 10k`.
- `flag terminal_direct_link off → relay_only`.
- `never returns a per-handle hostname; descriptors are wss: only`.
- `ticket carries jti and iat; key read from HERDR_DIRECT_TICKET_KEY and rotated keys accepted for one TTL`.
- `ticket query value is redacted from access logs`.
- `platform never fetches the descriptor URL` (no outbound call in the route).

**Acceptance:** the Computers table shows Link, entry point, latency and Engine, with the inline relay explanation and hover card (6.4).

**Figma:** 6.4 (3069:22906), 3g.8 (3049:12637).

**Dependencies:** WS-3 Settings → Computers table; platform computer records from 2707 (owned machines) and 2712/2726 (metal).

### C5: feat(gateway): owner-only herdr direct link with a method allowlist (wave 2)

**Files:**
- Create:
  - `packages/gateway/src/herdr/direct-route.ts`
  - `packages/gateway/src/herdr/direct-allowlist.ts`
- Edit: `packages/gateway/src/auth.ts` (register `/ws/herdr/direct` as a ticket path); `packages/gateway/src/server.ts` (mount and shutdown drain).
- Tests: `tests/gateway/herdr-direct-route.test.ts`.

**Tests first:**
- `rejects a reused ticket`.
- `rejects an expired ticket`.
- `refuses terminal.run, label, kill, rm, file.write, machine.*, server.*, doc.* without calling hc`.
- `list, get and events show only matrix-labelled terminals; naming an unlabeled terminal is refused` (E6).
- `rejects a ticket issued before gateway boot` (LRU empty after restart).
- `rejects frames over 1MiB and frames failing the Zod schema`.
- `refuses collaborators`.
- `passes terminal.attach frames with credit untouched`.
- `caps 4 direct sockets per owner`.
- `drains direct sockets on shutdown`.

**Acceptance:** a direct socket on a preview VPS runs `terminal.list`, and a refused method returns a generic 403.

**Figma:** 6.4.

**Dependencies:** C4.

### C6: feat(desktop): direct herdr link per computer with relay fallback (wave 2)

**Files:**
- Create:
  - `desktop/src/main/herdr-direct/direct-link.ts`: TLS pin through `checkServerIdentity`, and ticket renewal at 45 s.
  - `desktop/src/main/herdr-direct/direct-link-ipc.ts`
- Edit:
  - `desktop/src/renderer/src/features/terminal/attach-manager.ts`: prefer direct per computer.
  - `desktop/src/shared/ipc-contract.ts`
- Tests:
  - `tests/desktop/herdr-direct-link.test.ts`
  - `tests/e2e/terminal-direct-link.e2e.test.ts`

**Tests first:**
- `one connection per computer for all open terminals`.
- `falls back to relay on pin mismatch`.
- `falls back on relay_only`.
- `falls back on drop within 800ms grace, chip shown only after 800ms`.
- `renews ticket before 45s`.
- `two missed 10s heartbeats count as a drop and switch to the relay`.
- `the direct link never issues run, label, kill or rm` (creation and close stay on the gateway REST path).

**Acceptance:** the PR body carries preview-VPS numbers: echo ≤ RTT + 5 ms, warm switch < 100 ms.

**Figma:** 6.4, 6.5.

**Dependencies:** C5.

---

## X: feat(terminal): spawn primitives (parent, lifetime, children, wait, sender) (standalone PR, wave 1)

**Files:**
- Create:
  - `packages/terminal-runtime/src/terminal-relations.ts`: parent labels, enforcing `dies-with-parent` on the parent's exit.
  - `packages/gateway/src/terminal/spawn-routes.ts`
- Edit:
  - `socket-protocol.ts` (`runChild`)
  - `packages/gateway/src/terminal-agent/events.ts` (`terminal.children`)
  - `packages/client/src/terminals/terminals.ts` (`run`, `children`, `wait`, `send`, `read`)
  - `packages/contracts/src/index.ts`: optional `uiState.placement` (one field).
  - `packages/ui/src/terminal/TerminalView` `inputOverlay` slot (X4).
  - No CLI file: the 39.5 verbs (`matrix spawn/children/send/read/wait/stop`) and MCP tools are WS-4's, on WS-2's CLI skeleton (spec open question 11).
- Tests:
  - `tests/terminal-runtime/terminal-relations.test.ts`
  - `tests/gateway/terminal-spawn-routes.test.ts`
  - `tests/e2e/terminal-spawn-primitives.e2e.test.ts`

**Tests first:**
- `child carries matrix.parent and lifetime labels`.
- `dies-with-parent child is killed within 2s of parent exit; outlives-parent child survives`.
- `wait children times out at the given bound and reports per-child state; until=[done,blocked,exit] returns the ending event`.
- `a wait that would close a cycle is refused with wait_cycle and reported on terminal.children`.
- `the 257th open wait is refused; shutdown resolves open waits with runtime_unavailable`.
- `send carries matrix.sender fact; send by label reaches at most 16 terminals`.
- `spawn with focus:false and placement split-right leaves focus and selection unchanged on a second client`.
- `cross-computer child dies 90s after the last lease renewal and survives while renewed`.
- `runChild on another computer goes through that computer's gateway (client.computer(slot)) with the owner principal; collaborator refused; no gateway-to-gateway call`.
- `inputOverlay text is never written until Enter; Esc discards it`.

**Acceptance:** WS-4 can build 80.1-80.7 and 39.5 on these verbs; the SDK journey `terminal-spawn-primitives` spawns, waits and messages a child on two computers on preview VPSes.

**Figma:** 80.1 (3190:157616), 80.2 (3190:158400), 80.3 (3190:159202), 80.4 (3190:160009), 80.5 (3191:169752), 80.6 (3191:170523), 80.7 (3191:171311), 39.5 (3191:163818), 13.4 (3079:29769), 13.5 (3090:46818), 18.3 (3081:32432) and 24.4 (3127:73454), primitives only.

**Dependencies:** produces for WS-4 and WS-14; needs A3.

---

## Stack B: terminal looks (`gh stack` "ws1-terminal-looks", wave 2)

### B1: feat(terminal): one theme model and the account appearance, applied everywhere

**Files:**
- Create:
  - `packages/terminal-themes/package.json`
  - `packages/terminal-themes/src/{schema,builtins,resolve,contrast,xterm,facts}.ts`. Built-ins: the 6 from Figma, the 10 legacy palettes and `matrix-classic`.
  - `packages/contracts/src/terminal-themes.ts`
  - `packages/contracts/src/terminal-appearance.ts`
  - `packages/gateway/src/terminal-appearance/{repository,routes,legacy-import}.ts`
  - `packages/ui/src/terminal-appearance/use-terminal-appearance.ts`
- Edit:
  - `packages/gateway/src/server.ts` (mount and close)
  - `packages/client/src/terminals/terminals.ts` (`appearance`)
  - `desktop/src/renderer/src/stores/terminal-appearance.ts`: reads the client when `studio_v2_terminals` is on, the existing local store when off; plus the local-store cache.
  - `shell/src/stores/terminal-settings.ts`: same flag split; the flag-off path is untouched.
  - `desktop/src/renderer/src/features/terminal/terminal-display-facts.ts`: FACTS from the resolved theme.
- Tests:
  - `tests/terminal-themes/resolve.test.ts`
  - `tests/terminal-themes/contrast.test.ts`
  - `tests/gateway/terminal-appearance-repository.test.ts`
  - `tests/gateway/terminal-appearance-routes.test.ts`

**Tests first:**
- `follow mode resolves light/dark look from app mode; pinned ignores it`.
- `contrast ratio matches WCAG for known pairs`.
- `first GET imports terminal-global.json once (ON CONFLICT DO NOTHING)`.
- `PATCH with stale baseRevision → 409 with latestRevision, user value not overwritten`.
- `two independent Postgres connections PATCH the same baseRevision: exactly one wins` (revision enforced in the UPDATE).
- `two concurrent first GETs import terminal-global.json exactly once`.
- `a replayed mutationId is a no-op`.
- `client on a non-primary computer writes through client.computer(primary)`.
- `flag off: the legacy store and picker still read and write terminal-global.json`.
- `bodyLimit 16KB`.
- `403 collaborator`.
- `503 misconfigured without Postgres`.
- `repository destroyed on shutdown only when it owns the pool`.
- `signed-out Electron uploads local doc when server revision is 0, else server wins`.
- `appearance.changed event updates a second client`.

**Acceptance:**
- Terminals on Web and Electron follow the app's dark and light modes.
- FACTS `{fg, bg, cursor}` are sent to herdr.

**Figma:** 3g.13 (3050:12976), 4.1 (3064:22782).

**Dependencies:**
- WS-2 client and flag API.
- WS-3 `ComputerDirectory.primaryComputerId()`.
- WS-2 app theme mode (light/dark) signal.

### B2: feat(terminal): theme gallery, Appearance group and first-run look

**Files:**
- Create:
  - `packages/ui/src/terminal-appearance/TerminalThemeGallery.tsx` (renamed from `ThemeGallery` so it never collides with WS-2's app-theme `ThemeGallery`)
  - `packages/ui/src/terminal-appearance/ThemeCard.tsx`
  - `packages/ui/src/terminal-appearance/ThemeSourceGroup.tsx`
  - `packages/ui/src/terminal-appearance/LivePreview.tsx`
  - `packages/ui/src/terminal-appearance/PickTerminalLook.tsx`
  - `packages/ui/src/terminal-appearance/AppearanceTerminalRow.tsx`
- Edit: the registry lines for WS-15 Settings "Terminal", the Appearance group (3 rows plus source chips, spec T2), and the WS-3 first-run step slot. The legacy pickers keep rendering when the flag is off.
- Nothing is deleted here. The legacy palettes and pickers (`desktop/src/renderer/src/lib/terminal/terminal-themes.ts`, `shell/src/components/terminal/terminal-themes.ts`, `TerminalThemePicker.tsx`, `DesktopTerminalThemePicker.tsx`, the theme ids in `terminal-defaults.ts`) are removed by the standalone B-clean PR after the flag defaults on.
- Tests:
  - `tests/ui/theme-gallery.test.tsx`
  - `tests/e2e/terminal-theme-follow.e2e.test.ts`
  - `shell/e2e/terminal-theme-follow.spec.ts`
  - `tests/e2e/terminal-look-first-run.e2e.test.ts`

**Tests first:**
- `tabs filter All/Light/Dark/Plugins`.
- `hover previews only the preview pane`.
- `select applies within one frame and reconciles`.
- `source badges Plugin/Imported`.
- `plugin themes come from WS-2 themes.list({ has: "terminal" })`.
- `first-run step shows "Found N themes from <app> on This Mac" only when N>0`.
- `Appearance group shows Terminal theme, Pin a terminal theme and Import rows; Web shows only "From a file…"`.
- `"Get more" is hidden until the WS-2 plugin gallery is available`.
- `flag off renders the legacy picker` (real component with the flag store).
- `cards are keyboard-navigable and announce name, base and selection`.

**Acceptance:**
- 19.1, 19.4 and 3g.13 match side by side.
- react-doctor is clean.
- Shell production build passes.

**Figma:** 19.1 (3113:57957), 19.4 (3113:59080), 3g.13 (3050:12976), group "Terminal" (3181:120529).

**Dependencies:** B1, the WS-15 Settings registry, the WS-3 first-run slot.

### B3: feat(terminal): font, cursor and behavior settings

**Files:**
- Create:
  - `packages/ui/src/terminal-appearance/FontCursorBehavior.tsx`
  - `desktop/src/main/terminal-themes/monospace-fonts.ts`: an installed-font list, bounded to 500 entries.
- Edit:
  - The xterm option mapping in `packages/terminal-themes/src/xterm.ts`
  - The scrollback mapping into attach `history`, in `attach-manager.ts` and `TerminalPane.tsx`
  - `desktop/src/shared/ipc-contract.ts`
- Tests:
  - `tests/terminal-themes/xterm-options.test.ts`
  - `tests/desktop/monospace-fonts.test.ts`
  - `tests/e2e/terminal-font-behavior.e2e.test.ts`

**Tests first:**
- `ranges enforced (size 9-32, line height 1.0-2.0, padding 0-32, scrollback 1k-50k)`.
- `defaults match 19.2 (Geist Mono 13px, 1.35, ligatures, Bar, blink, 10px, visual flash, 10,000, Option as Meta)`.
- `missing font falls back to default`.
- `font family rejects ;{}<>`.
- `Option as Meta maps to macOptionIsMeta`.
- `scrollback setting drives attach history`.

**Acceptance:** 19.2 matches side by side; changes apply to live terminals.

**Figma:** 19.2 (3113:58316).

**Dependencies:** B1.

### B4: feat(terminal): user theme files and the palette editor

**Files:**
- Create:
  - `packages/gateway/src/terminal-appearance/theme-files.ts` (`resolveWithinHome`, `wx` create, at most 200 files)
  - `packages/gateway/src/terminal-appearance/theme-routes.ts`
  - `packages/ui/src/terminal-appearance/PaletteEditor.tsx`
  - `packages/ui/src/terminal-appearance/ColorField.tsx`
- Edit: `packages/client/src/terminals/terminals.ts` (`themes.*`).
- Tests:
  - `tests/gateway/terminal-theme-files.test.ts`
  - `tests/ui/palette-editor.test.tsx`

**Tests first:**
- `editing a built-in creates "<name> (copy)"`.
- `rejects non-#rrggbb and unknown keys`.
- `name clash gets "(2)"`.
- `201st theme → 409 theme_limit_reached; two concurrent creates at 199 produce exactly 200` (per-owner mutex + `wx`).
- `a user theme id equal to a built-in id gets a -2 suffix`.
- `theme writes are atomic (no partial file after a crash between write and rename)`.
- `delete has 5s undo and DELETE has bodyLimit`.
- `contrast label shows "passes" only with a computed ratio; < 3:1 warns`.

**Acceptance:** the 19.3 palette area matches; a theme edited on Web appears on Electron within 1 s.

**Figma:** 19.3 (3113:58692).

**Dependencies:** B1.

### B5: feat(terminal): import themes from Ghostty, iTerm2, Terminal.app and files

**Files:**
- Create:
  - `packages/terminal-themes/src/import/{ghostty,itermcolors,iterm2-prefs,terminal-app,base16,plist-xml,bplist}.ts`: size and depth caps, no entities.
  - `desktop/src/main/terminal-themes/detect.ts` (fixed paths, `lstat`, regular files only, 1 MiB per file, 200 files)
  - `desktop/src/main/terminal-themes/ipc.ts`
  - `packages/ui/src/terminal-appearance/ImportThemesDialog.tsx`
  - `tests/terminal-themes/fixtures/**` (anonymised sample configs)
- Edit: `desktop/src/shared/ipc-contract.ts`; the B2 Appearance group's source chips open this dialog.
- Tests:
  - `tests/terminal-themes/import-*.test.ts`
  - `tests/terminal-themes/import.bench.ts`
  - `tests/desktop/terminal-theme-detect.test.ts`
  - `tests/e2e/terminal-palette-import.e2e.test.ts`
  - `shell/e2e/terminal-palette-import.spec.ts`

**Tests first:**
- One fixture round-trip per format.
- `rejects a 2MiB file`.
- `rejects a billion-laughs plist and a 1000-deep YAML`.
- `skips symlinked theme files`.
- `bad file is listed with a reason; others import`.
- `button disabled at 0 found`.
- `renderer never receives raw file contents`.
- `Ghostty config-file includes and theme paths outside the fixed directories are not followed`.
- `Web parses .itermcolors with the shared parser, never DOMParser` (module-graph check of the Web bundle).
- `server re-validates imported themes and rejects a tampered batch`.
- Bench: `100 themes < 200ms`.

**Acceptance:**
- The 19.3 import dialog and the "Found" state in 19.4 match.
- Web imports `.itermcolors`.
- Electron detects all three apps from fixtures.

**Figma:** 19.3 (3113:58692), 19.4 (3113:59080).

**Dependencies:** B4. Open question 5: if Terminal.app slips, it moves to a follow-up and the rest ships.

### B6: feat(terminal): per-pane theme override

**Files:**
- Create: `packages/ui/src/terminal-appearance/PaneThemeMenu.tsx`.
- Edit:
  - `packages/contracts/src/index.ts`: `uiState.themeOverrideId`.
  - `packages/terminal-runtime/src/workspace-store.ts`: persist the override.
  - `desktop/src/main/local-terminals/hc-sessions.ts`: the `matrix.theme` label for local and SSH terminals.
  - The WS-3 pane-menu registry (one line).
- Tests:
  - `tests/terminal-runtime/theme-override.test.ts`
  - `tests/e2e/terminal-pane-override.e2e.test.ts`

**Tests first:**
- `override applies to one pane; "Use default · <name>" clears it`.
- `override survives reload and shows on a second client`.
- `override sends that pane's FACTS only`.
- `unknown override id falls back to default`.

**Acceptance:** 19.5 matches side by side.

**Figma:** 19.5 (3113:59599).

**Dependencies:** B2, the WS-3 pane menu.

---

## Evidence and review per layer

- **Live evidence:** screenshots and a short recording from a preview VPS for Web Desktop and Web Canvas, and on the Mac for Electron, for every UI layer (A1, A5, C1–C4, C6, B2–B6). Web Mobile and Native Mobile are recorded per the spec's surface matrix ("N/A · contract only, UI in WS-17", reviewer-approved), with the JSON-frame and appearance-read contract tests green. A side-by-side comparison against the named Figma frame ids goes in the PR, checked by an agent, then a human. Evidence is shared in `#tech` per AGENTS.md.
- **Observability:** each layer that adds a user action adds its PostHog event from the spec's Observability list (no terminal text, queries or paths) and wires errors to error tracking.
- **Program cadence:** after wave 1 and wave 2, the quality week covers WS-1 bugs, perf and polish only; the wave ends with a recorded walkthrough of every WS-1 journey on Electron and Web.
- **Gates:**
  - Greptile 5/5 on the current head;
  - `check:patterns`;
  - react-doctor;
  - `bun run build:shell:production` for shell changes;
  - `Terminal Perf` green (sample floors met, no skipped benches);
  - PR ≤ 50 files and ≤ 3,000 additions (CI `PR Size`);
  - the ENG-757 ticket, the stack link and the folded ticket in the PR body.
- Hamed approves each merge. Agents never merge, publish or deploy.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering the terminal engine move (what happens to running agents, the migration banner, rollback), terminal themes and theme import, and the direct link. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-1 builder (ENG-757), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_terminals` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-757 and from that last layer's PR body.

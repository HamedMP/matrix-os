# herdr-core terminals: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Matrix computer runs terminals on herdr-core. Zellij is migrated away and then removed. Electron Desktop gets a direct, platform-pinned herdr link.

**Architecture:** `TerminalRuntime` keeps its adapter seam (`ZellijRuntimeAdapter` in `packages/terminal-runtime/src/runtime.ts:53`). A new `HerdrCoreRuntimeAdapter` implements that interface over `HcConnection` (`packages/herdr-core-client`). An `EngineRoutingAdapter` sends each call to Zellij or herdr according to the workspace's `engine`, so both engines run side by side during migration. The gateway API is unchanged until the direct-link layer.

**Tech Stack:** TypeScript (Node 24, ESM), Vitest, Zod 4, systemd user units, herdr-core 0.1.23 (`desktop/herdr-core.json`), Hono gateway, Electron.

**Spec:** `specs/2772-herdr-core-terminals/spec.md` (approved by Hamed on 2026-12-07). Ticket: ENG-741.

## Global Constraints

- **Pinned herdr-core:** 0.1.23 from `desktop/herdr-core.json`. Install `linux-x64` and `linux-arm64` with sha256 verification. Never download an unpinned version.
- **Engine flag:** `MATRIX_TERMINAL_ENGINE=herdr|zellij`, default `zellij` until layer 4 flips it. The flag picks the engine for new workspaces only.
- **Store compatibility:** `TerminalRef { workspaceId, tabId }` and the gateway `/api/terminal/workspaces` and `/ws/terminal/tab` contracts stay compatible.
- **Herdr labels:** `matrix.workspace=<workspaceId>`, `matrix.tab=<tabId>`, `matrix.owner=matrix`.
- **Migration rules:**
  - Never migrate a tab whose agent status is `working` or `waiting`.
  - A non-agent foreground command is migrated only after 24 h, with a notification first.
  - Scrollback seeding is capped at 10,000 lines.
  - Migration snapshots are deleted after 7 days.
  - The pass runs at startup and every 10 minutes.
  - Rollback (`--rollback-engine`) is kept for one release.
- **Direct link:** single-use ticket with a 60 s TTL, scoped to audience `{computer, owner}`.
  - Method allowlist: `terminal.run, list, get, attach, send, keys, interrupt, wait, read, label, kill, rm, events.subscribe`.
  - Machine, server, file and doc methods are refused. Owner-only, and the relay stays as the fallback.
- **AGENTS.md patterns apply:**
  - Write tests first.
  - Every `hc` call is bounded by a timeout.
  - Maps are bounded with eviction.
  - No bare `catch`.
  - Generic client errors (`runtime_unavailable`).
  - `bodyLimit` on mutating routes.
- **Delivery:** ship as a native GitHub stack (`gh stack`) with one layer per section below, each PR under 50 files and 3,000 additions.

## Review Focus

1. **The herdr-core server restarts while a viewer is attached.** Expected: the attachment reconnects or closes with `runtime_unavailable`, and the client re-attaches. Input must not be lost silently. → Task 3, test `reattaches or reports unavailable when the core restarts`.
2. **The core holds terminals with no Matrix label** (the owner's own Herdr sessions on self-host). Expected: Matrix never lists them as Matrix tabs, never kills them, and migration ignores them. → Task 4, test `ignores unlabeled herdr terminals`.
3. **A crash between "store updated" and "Zellij tab closed".** Expected: the next pass finds the leftover Zellij tab, closes it, and never ends with zero terminals. → Task 8, test `closes a leftover zellij tab after a crash mid-migration`.
4. **A tab whose agent flips from `working` to idle partway through a migration pass.** Expected: the idle check is repeated right before the tab is closed, and a tab that became busy is skipped. → Task 8, test `rechecks idleness immediately before closing`.
5. **A replayed or expired direct-link ticket, or a call to a method off the allowlist.** Expected: generic 401/403, nothing upgraded, no herdr-core call made. → Task 12, tests `rejects a reused ticket` and `refuses file.write over the direct link`.

---

## Layer 1: ship herdr-core on every computer

### Task 1: Pinned hc in the host bundle

**Files:**
- Create: `scripts/host-bundle/herdr-core-artifact.mjs`
- Modify: `scripts/build-host-bundle.sh` (next to the Zellij download at lines 17-28 and the smoke tests at lines 103-119)
- Modify: `packages/terminal-runtime/src/build-terminal-generation.mjs` (copy `hc` into the generation directory)
- Test: `tests/terminal-runtime/herdr-core-artifact.test.ts`

**Interfaces:**
- Produces: `resolveHerdrCoreArtifact(manifest: unknown, arch: "x64" | "arm64"): { url: string; sha256: string; version: string }`, which throws on an unknown arch or a malformed manifest.
- Produces: the generation directory contains `hc` next to `zellij`.

- [ ] Write a failing test: `resolves the pinned linux-x64 artifact`. It expects `url` to be `https://releases.herdr.dev/core/0.1.23/herdr-core-linux-x86_64.tar.gz` and `sha256` to be `c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d`.
- [ ] Write a failing test: `rejects an unknown arch and a manifest without sha256`.
- [ ] Run `pnpm exec vitest run tests/terminal-runtime/herdr-core-artifact.test.ts` and confirm it fails because the module is not found.
- [ ] Implement `resolveHerdrCoreArtifact` with a Zod schema over `desktop/herdr-core.json`.
- [ ] In `build-host-bundle.sh`, download, verify sha256, and extract `hc` into the bundle.
  - Add a smoke test: `hc --version` must print `0.1.23`, followed by `hc run` → `hc read` → `hc kill` in a temporary HOME.
- [ ] Run the test, then `./scripts/build-host-bundle.sh` locally with `HOST_BUNDLE_VERSION=dev-test`. The smoke lines must pass.
- [ ] Commit: `feat(host-bundle): ship pinned herdr-core in the terminal generation (ENG-741)`.

### Task 2: herdr-core user service in the terminal slice

**Files:**
- Create: `distro/customer-vps/systemd-user/matrix-herdr-core.service`
- Modify: `packages/terminal-runtime/src/user-systemd-controller.ts` (`assertInstallationReady` also checks the herdr unit when `MATRIX_TERMINAL_ENGINE=herdr`)
- Test: `tests/terminal-runtime/herdr-core-unit.test.ts`

**Interfaces:**
- Produces: the unit `matrix-herdr-core.service`, with `Slice=matrix-terminal.slice`, `ExecStart=<generation>/hc server run`, `Restart=always`, and `RestartSec=1`.
- Produces: `controller.ensureHerdrCore(): Promise<{ socketPath: string }>`.

- [ ] Write a failing test: `herdr unit runs hc in matrix-terminal.slice and restarts`. Parse the unit file and assert those keys.
- [ ] Write a failing test: `ensureHerdrCore starts the unit and returns the core socket`. Use a fake systemctl, as the existing controller tests do.
- [ ] Run both tests and confirm they fail.
- [ ] Write a failing test: `self-host connects to the owner's running core without restarting it`.
  - When `hc server status` reports a running core that Matrix did not start, `ensureHerdrCore` returns its socket and starts no unit.
  - It accepts any version whose protocol `generation` matches, and rejects a different generation with a generic error.
- [ ] Implement the unit and `ensureHerdrCore`. Find the socket path with `hc server status --json`, bounded to 5 s.
- [ ] Run the tests and confirm they pass.
- [ ] Commit: `feat(terminal-runtime): run herdr-core as a user service in the terminal slice (ENG-741)`.

## Layer 2: herdr engine behind the flag

### Task 3: HerdrCoreRuntimeAdapter

**Files:**
- Create: `packages/terminal-runtime/src/herdr-core-adapter.ts` (keep it under 500 lines)
- Test: `tests/terminal-runtime/herdr-core-adapter.test.ts` (with a fake `HcConnection`)

**Interfaces:**
- Consumes: `HcConnection` and `HcStream` from `@matrix-os/herdr-core-client`; `ZellijRuntimeAdapter` from `runtime.ts:53`.
- Produces: `class HerdrCoreRuntimeAdapter implements ZellijRuntimeAdapter`, constructed with `{ connect(): Promise<HcConnection>; callTimeoutMs?: number /* default 5000 */ }`.
- Produces: `herdrTabId(address: string): number`, a stable 31-bit FNV-1a hash of the herdr address. This is the `tabId` the runtime keeps.
- Mapping. `paneId` is the herdr address. `sessionName` exists only in labels.

  | Adapter method | herdr-core call |
  | --- | --- |
  | `ensureSession` | no-op |
  | `createTab` | `terminal.run {cwd, name, labels, keep: true, command?}` |
  | `openAttachment` | `attach {terminal, cols, rows, history: 2000}` |
  | `writeToPane` | `send` |
  | `dumpPaneText(full)` | `read {terminal, lines: full ? 10000 : 0}` |
  | `closeTab` | `kill`, then `rm` |
  | `renameTab` | `label` |
  | `subscribeWorkspace` | `events.subscribe`, filtered by the `matrix.workspace` label. `status`, `title` and `doc` events become `pane-update`; `lost` becomes `pane-closed`. |
  | `resizeSession` | `HcStream.resize` |
  | `scrollState`, `paneAction` | not implemented. The runtime treats them as unsupported. |

- [ ] Write failing tests, one per row of the mapping, asserting the exact `call(method, params)` sent to the fake.
- [ ] Write a failing test: `reattaches or reports unavailable when the core restarts`. Simulate `onDisconnect`; the attachment's `write` must reject with `TerminalRuntimeError("runtime_unavailable")`, and a fresh `openAttachment` must succeed after reconnecting.
- [ ] Write a failing test: `bounds every hc call`. A call that never settles rejects after `callTimeoutMs`.
- [ ] Implement the adapter.
- [ ] Return each data chunk's `consumed()` credit only after `onData` returns.
- [ ] Run the tests and confirm they pass. Commit: `feat(terminal-runtime): herdr-core runtime adapter (ENG-741)`.

### Task 4: Engine per workspace and routing

**Files:**
- Create: `packages/terminal-runtime/src/engine-routing-adapter.ts`
- Modify: `packages/terminal-runtime/src/workspace-store.ts`. Add `engine: z.enum(["zellij","herdr"]).default("zellij")` to the workspace schema. Add `herdrTerminal: z.string().regex(/^[a-z0-9/._-]{1,64}$/).nullable().optional()` to the tab schema. `zellijPaneId` stays null on herdr tabs. Branch the runtime-id assignment (around line 295) by engine.
- Modify: `packages/terminal-runtime/src/service.ts:83-113`. Build both adapters, wrap them in `EngineRoutingAdapter`, and read `MATRIX_TERMINAL_ENGINE`.
- Test: `tests/terminal-runtime/engine-routing-adapter.test.ts` and `tests/terminal-runtime/workspace-store-engine.test.ts`

**Interfaces:**
- Produces: `class EngineRoutingAdapter implements ZellijRuntimeAdapter`, constructed with `{ zellij: ZellijRuntimeAdapter; herdr: ZellijRuntimeAdapter; engineFor(sessionName: string): "zellij" | "herdr" }`.
- Produces: `store.engineFor(workspaceId): "zellij" | "herdr"` and `store.setEngine(workspaceId, engine)`.
- Produces: `resolveTerminalEngine(env): "zellij" | "herdr"`, defaulting to `"zellij"`.

- [ ] Write a failing test: `routes each call by the workspace engine`.
- [ ] Write a failing test: `new workspaces take the flag's engine; existing ones keep theirs`.
- [ ] Write a failing test: `loads pre-2772 state files as engine zellij`.
- [ ] Write a failing test: `ignores unlabeled herdr terminals`. They never appear in `listWorkspaces`, and migration and cleanup never touch them.
- [ ] Implement, run the tests and confirm they pass. Commit: `feat(terminal-runtime): choose the terminal engine per workspace (ENG-741)`.

### Task 5: Agent status, exit and cwd from herdr FACTS

**Files:**
- Modify: `packages/terminal-runtime/src/agent-status.ts`. For herdr workspaces, read the `status` fact from the adapter's event stream instead of `~/system/terminal-status` files.
- Modify: `packages/terminal-runtime/src/runtime.ts`. The held-pane exit sweep (`runtime.ts:943-963`) and the scroll bridge skip herdr workspaces. Exit comes from the `exit_code` and `reason` facts, and live cwd from `foreground.cwd`.
- Test: `tests/terminal-runtime/herdr-facts.test.ts`

**Interfaces:**
- Produces: `TerminalAgentStatusIndex.applyHerdrFact(ref: TerminalRef, fact: { status?: string; exitCode?: number | null; cwd?: string }): void`.

- [ ] Write a failing test: `herdr status fact drives agent status without status files`.
- [ ] Write a failing test: `no 2s sweep or scroll-query runs for herdr workspaces`. Use a fake timer and assert zero adapter calls over 10 s.
- [ ] Write a failing test: `exit fact archives the ended tab`.
- [ ] Implement, run the tests and confirm they pass. Commit: `feat(terminal-runtime): agent status and exits from herdr-core facts (ENG-741)`.

### Task 6: Native-host launches on herdr

**Files:**
- Modify: `packages/terminal-runtime/src/runtime.ts`. `PrepareNativeTab`/`CompleteNativeTab` on a herdr workspace become `terminal.run` with keep and the managed command; no `matrix-terminal-native-<id>.service` unit is created.
- Modify: `packages/gateway/src/terminal/host-service.ts` (follow it through)
- Test: `tests/terminal-runtime/herdr-native-launch.test.ts`

- [ ] Write a failing test: `managed agent launch on herdr creates no native host unit`.
- [ ] Write a failing test: `admission still counts herdr terminals against maxTabsTotal`.
- [ ] Implement, run the tests and confirm they pass. Commit: `feat(terminal-runtime): run managed launches in herdr-core (ENG-741)`.

### Task 7: Binary output frames on /ws/terminal/tab

**Files:**
- Modify: `packages/gateway/src/server/terminal-ws-routes.ts`. Negotiate binary output when the client's first frame carries `features: ["binary-output"]`.
- Modify: `desktop/src/renderer/src/lib/shell-socket.ts:395` and the Web client in `shell/src/components/terminal/`. Advertise the feature and handle `ArrayBuffer` frames.
- Test: `tests/gateway/terminal-ws-binary.test.ts`, plus the desktop and shell client tests next to the existing ones.

- [ ] Write a failing test: `sends output as binary frames when the client advertises binary-output`.
- [ ] Write a failing test: `keeps JSON frames for clients without the feature (mobile, CLI)`.
- [ ] Implement, run the tests and confirm they pass. Commit: `feat(terminal): binary output frames for Electron and Web (ENG-741)`.

## Layer 3: migration

### Task 8: Migrate idle Zellij tabs into herdr-core

**Files:**
- Create: `packages/terminal-runtime/src/engine-migration.ts`
- Create: `packages/terminal-runtime/src/agent-resume.ts`
- Test: `tests/terminal-runtime/engine-migration.test.ts` and `tests/terminal-runtime/agent-resume.test.ts`

**Interfaces:**
- Produces: `migrateIdleTabs(options: { store; zellij: ZellijRuntimeAdapter; herdr: ZellijRuntimeAdapter; agentStatus; now(): number; notify(ref: TerminalRef, message: string): Promise<void> }): Promise<{ migrated: TerminalRef[]; waiting: TerminalRef[]; failed: TerminalRef[] }>`.
- Produces: `resolveResumeCommand(tab: { agent?: string; agentSessionId?: string; cwd: string }): string[] | null`.
  - Pinned values: claude → `["claude","--resume",id]`; codex → `["codex","resume",id]`.
  - For opencode and pi, read each CLI's `--help` (installed in the runtime node prefix) in Step 1 and pin the flag in the test. If a CLI has no resume flag, start the agent fresh in the same cwd and print a one-line notice.
- **Per-tab order:**
  1. Check idleness.
  2. Capture the snapshot with `dumpPaneText(full)`, capped at 10,000 lines.
  3. Create the herdr terminal with the same labels.
  4. Seed the scrollback.
  5. Call `store.setEngine` and update the tab mapping.
  6. Check idleness again.
  7. Close the Zellij tab.

- [ ] Write a failing test: `migrates an idle shell with its scrollback and cwd`.
- [ ] Write a failing test: `relaunches an idle agent with its resume command`.
- [ ] Write a failing test: `never migrates a working or waiting agent`.
- [ ] Write a failing test: `migrates a busy non-agent command only after 24h and notifies first`.
- [ ] Write a failing test: `rechecks idleness immediately before closing`.
- [ ] Write a failing test: `closes a leftover zellij tab after a crash mid-migration`.
- [ ] Write a failing test: `a failed tab stays on zellij and is retried next pass`.
- [ ] Implement, run the tests and confirm they pass. Commit: `feat(terminal-runtime): migrate idle zellij tabs into herdr-core (ENG-741)`.

### Task 9: Migration modes, schedule, Zellij shutdown, rollback

**Files:**
- Modify: `packages/terminal-runtime/src/service.ts`. Add `--migrate-engine` and `--rollback-engine` modes, and run `migrateIdleTabs` at startup and every 10 minutes with `unref()`, clearing the timer on shutdown.
- Modify: `packages/terminal-runtime/src/user-systemd-controller.ts`. Add `stopZellijUnits()` for when no Zellij tabs remain.
- Modify: `distro/customer-vps/systemd/matrix-terminal-runtime.service`. Run `ExecStartPre=... --migrate-engine` only when the flag is herdr.
- Test: `tests/terminal-runtime/engine-migration-service.test.ts`

**Interfaces:**
- Produces: `rollbackEngine(options): Promise<void>`, which moves herdr workspaces back to Zellij using the same steps in reverse. Kept for one release.
- Produces: snapshot cleanup that deletes migration snapshots older than 7 days.

- [ ] Write a failing test: `stops matrix-zellij units once no zellij tabs remain`.
- [ ] Write a failing test: `rollback restores zellij workspaces`.
- [ ] Write a failing test: `sweeps migration snapshots after 7 days`.
- [ ] Write a failing test: `clears the 10-minute timer on shutdown`.
- [ ] Implement, run the tests and confirm they pass. Commit: `feat(terminal-runtime): schedule engine migration and retire zellij units (ENG-741)`.

## Layer 4: flip the default and remove Zellij

### Task 10: herdr by default; Zellij leaves the bundle

**Files:**
- Modify: `resolveTerminalEngine` so the default becomes `"herdr"`.
- Modify: `scripts/build-host-bundle.sh`. Drop the Zellij download and smoke test, and keep `--rollback-engine` working until the next release.
- Delete: `native-scroll-bridge.ts`, the `matrix-status` file shim, and the held-pane sweep. Delete each only once its tests show no herdr path uses it.
- Modify: AGENTS.md. Replace "Zellij-backed" in the OS View Gotchas terminal bullet with herdr-core, keeping it to one line.
- Test: update existing suites, plus `tests/terminal-runtime/no-zellij-after-migration.test.ts`.

- [ ] Write a failing test: `default engine is herdr`.
- [ ] Write a failing test: `bundle smoke has no zellij binary`.
- [ ] Implement the change and run the full terminal-runtime, gateway terminal and desktop terminal suites.
- [ ] Verify on a preview VPS (`preview-vps` label):
  - every client creates, attaches, types, renames, reads and ends a terminal;
  - echo is at most `ping` + 10 ms;
  - idle traffic is 0 bytes over 60 s;
  - after an update with busy and idle Zellij tabs, no `zellij` process remains once they are idle;
  - `--rollback-engine` restores Zellij.
- [ ] Commit: `feat(terminal): herdr-core is the default engine; remove zellij (ENG-741)`.

## Layer 5: direct link for Electron

### Task 11: Route descriptor and ticket (platform)

**Files:**
- Create: `packages/platform/src/herdr-direct-route.ts`
- Modify: platform route registration, adding `POST /api/computers/:computerId/herdr-route` with `bodyLimit` 4 KB, Zod params, and Clerk owner auth.
- Test: `tests/platform/herdr-direct-route.test.ts`

**Interfaces:**
- Produces: the response `{ url: string; tlsServerName: string; certSha256: string; hostHeader?: string; ticket: string; expiresAt: string }`.
  - Hetzner: the public IP plus the gateway cert pin.
  - Metal: `ingressHost` plus `hostHeader=<handle>` plus the host cert pin.
  - NAT self-host: the tunnel URL, or `404 relay_only`.
- Produces: a ticket that is single-use, has a 60 s TTL, and is HMAC-signed with audience `{computerId, ownerId}`. Used-ticket ids are held in a bounded LRU of 10,000 entries with TTL eviction.

- [ ] Write a failing test: `returns a pinned descriptor for a hetzner computer`.
- [ ] Write a failing test: `uses the metal host ingress with a Host header`.
- [ ] Write a failing test: `refuses non-owners`.
- [ ] Write a failing test: `ticket expires after 60s`.
- [ ] Implement, run the tests and confirm they pass. Commit: `feat(platform): herdr direct-link route descriptor (ENG-741)`.

### Task 12: Gateway herdr upgrade route with allowlist

**Files:**
- Create: `packages/gateway/src/herdr/direct-route.ts`, which upgrades `/ws/herdr/direct?ticket=` (registered in the query-token allowlist) and bridges frames to the owner's core.
- Test: `tests/gateway/herdr-direct-route.test.ts`

- [ ] Write a failing test: `rejects a reused ticket`.
- [ ] Write a failing test: `rejects an expired ticket`.
- [ ] Write a failing test: `refuses file.write over the direct link`, and likewise `machine.*`, `server.*` and `doc.*`.
- [ ] Write a failing test: `refuses collaborators`.
- [ ] Write a failing test: `passes terminal.attach frames with credit untouched`.
- [ ] Implement, run the tests and confirm they pass. Commit: `feat(gateway): owner-only herdr direct link with method allowlist (ENG-741)`.

### Task 13: Electron uses the direct link, with the relay as fallback

**Files:**
- Modify: `desktop/src/main/local-terminals/`, adding a computer target that dials the descriptor URL with TLS pinning (`checkServerIdentity` compares `certSha256`).
- Modify: `desktop/src/renderer/src/features/terminal/attach-manager.ts`, which prefers the direct link per computer and falls back to `/ws/terminal/tab`.
- Test: `tests/desktop/herdr-direct-link.test.ts`

- [ ] Write a failing test: `uses one connection per computer for all open terminals`.
- [ ] Write a failing test: `falls back to the relay when the pin does not match`.
- [ ] Write a failing test: `falls back to the relay when the route is relay_only`.
- [ ] Implement, run the tests and confirm they pass.
- [ ] Measure Electron echo against `ping` on a preview VPS (target: within 5 ms) and a warm tab switch (target: under 100 ms), and put the numbers in the PR.
- [ ] Commit: `feat(desktop): direct herdr link to Matrix computers (ENG-741)`.

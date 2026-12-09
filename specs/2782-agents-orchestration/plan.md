# 2782 plan: Agents orchestration (WS-4)

Spec: [spec.md](./spec.md) · Ticket: ENG-760 (shared by every layer below) · Flags: `studio_v2` + `studio_v2_agents` (client), `MATRIX_STUDIO_V2_AGENTS` (gateway)

Three GitHub native stacks with 6, 4 and 6 layers. Every layer:

- is a vertical slice (contract → gateway → SDK → UI → tests) that works on its own behind the flags;
- stays within 50 files and 3,000 additions;
- writes its failing tests first (testing-effectiveness: real gateway, real Postgres and the real terminal runtime; only the LLM is replaced, by `tests/fixtures/agents/fake-harness.mjs`, which replays hook payloads recorded from the real Claude Code, Codex and OpenCode CLIs (fixtures under `tests/fixtures/agents/hooks/`, refreshed by a scripted capture) and is driven through the real bridge CLI, never a test-local copy of it);
- names the frames it implements **by node id** (from the spec's Scope table) in the PR body and attaches a side-by-side Figma comparison per surface;
- passes `typecheck`, `check:patterns`, `test`, react-doctor and `build:shell:production`;
- runs concurrency, uniqueness and migration tests against **independent real PostgreSQL connections** (testing-effectiveness), validates gateway-produced stream frames and DTOs with the real `@matrix-os/client` consumer parser, and records red/green proof (fault injected, assertion failed, fault removed) for every CAS, cycle and idempotency guard;
- uses required lanes that fail on zero collected tests or skips;
- records its estimated and actual additions in the PR body; a layer whose estimate passes 2,500 additions splits before review, not after;
- is not opened for review while WS-4 has an open high bug (zero-bug policy).

## Ownership

**Owned exclusively by WS-4** (no other workstream edits these):

- `packages/contracts/src/agents-orchestration/**`
- `packages/gateway/src/agents/**`
- `packages/gateway/src/server/agents-routes.ts`
- `packages/gateway/src/terminal-agent/{agents,registry,supervisor,agent-routes,wait,templates}.ts` (coordinator to confirm with WS-1, spec question 7)
- `packages/gateway/src/shell/agent-session-bridge-cli.ts`, `packages/gateway/src/shell/agent-session-bridges.ts`
- `packages/client/src/agents/**` (subfolder in WS-2's package)
- `packages/ui/src/agents/**`
- `desktop/src/renderer/src/features/agents/**`
- `shell/src/components/agents/**`
- `packages/kernel/src/tools/agent-orchestration.ts`
- CLI commands: **not owned here** (2780 ownership.md). WS-2 owns `packages/sync-client/src/cli/**` and generates `matrix spawn|children|send|read|wait|notes|stop`, `matrix agents …`, `matrix inbox`, `matrix review` from WS-4 operations; WS-4 supplies the operations and the `CLI_MAP` rows
- `skills/matrix/matrix-agents/**`
- `tests/{gateway,ui,contracts,client,e2e,perf}/agents/**`, `tests/fixtures/agents/**`

**Shared files: single-line or additive edits only.**

| File | Addition |
|---|---|
| `packages/gateway/src/server.ts` (1,970 lines) | 1 line: `mountAgentOrchestration(app, deps)` |
| `packages/gateway/src/terminal-agent/services.ts` | skip `startTerminalAgentSupervisor` when the agents watchdog is injected (A6); inject the Postgres registry (A3) |
| `packages/kernel/src/tools/terminal-agents.ts` | `terminal_run` delegates to the shared spawn service (A3) |
| `shell/src/app/globals.css`, `desktop/src/renderer/src/design/index.css` | one `@source` line for `packages/ui/src/agents` (A1); remove the `desktop-agent-inbox.tsx` line (C6) |
| `packages/ui/package.json` | `./agents` subpath export (A1) |
| `desktop/src/renderer/src/features/terminal/use-terminal-attention-toasts.tsx` | flag check that suppresses duplicate terminal toasts (A2) |
| `packages/gateway/src/auth.ts` | `/ws/agents/stream` in `WS_QUERY_TOKEN_PATHS` |
| `packages/gateway/src/terminal-agent/local-token.ts` | local-token route entries |
| `packages/gateway/src/notifications/schema.ts`, `events-schema.ts` | one coordinator-reserved migration version: `agent_item_id`, source `agents`, target CHECK (spec Integration wiring) |
| `packages/contracts/package.json` | `./agents-orchestration` export |
| `packages/sync-client/src/cli/index.ts` (CLI framework is WS-2's) | `spawn`, `children`, `send`, `read`, `wait`, `notes`, `stop`, `agents`, `inbox`, `review` sub-commands |
| `packages/kernel/src/ipc-server.ts` | one spread of the agent tools |
| `shell/src/components/Desktop.tsx`, `shell/src/components/canvas/CanvasWindow.tsx` | `__agents__` built-in case |
| WS-3 rail registry, ⌘K registry, notification host | one registration each |
| `scripts/install-agent-matrix-skills.sh`, `scripts/install-hermes-matrix-skills.sh`, `tests/platform/matrix-agent-skills-sync.test.ts` | the `matrix-agents` entry |
| `shell/src/components/desktop/WebDesktopControls.tsx`, `desktop/src/renderer/src/features/desktop-shell/DesktopModeControls.tsx` | A2: flag-gated swap of the `inbox` element to `ActivityInbox`; C6: remove the old component and the 30 s `loadActivity` |
| `packages/ui/src/chat/{project-conversations.ts,ProjectConversationList.tsx}` | C6: import swap to `@matrix-os/ui/agents` helpers |

## Stack A: `ws4-agents-core` (Wave 1)

### A1 feat(agents): agents event stream and Activity inbox

- **Files:**
  - `packages/contracts/src/agents-orchestration/{index,inbox,stream}.ts`
  - `packages/gateway/src/agents/{services,flags,database,events,stream-hub,inbox-service}.ts`
  - `packages/gateway/src/agents/sources/{terminal-status,coding-threads,types}.ts`
  - `packages/gateway/src/agents/routes/inbox.ts`
  - `packages/gateway/src/server/agents-routes.ts`
  - `packages/client/src/agents/{index,inbox,stream}.ts`
  - `packages/ui/src/agents/{AgentsPage,ActivityInbox,InboxRow,InboxEmpty}.tsx`
  - `packages/ui/src/agents/{inbox-store,use-agents-stream,thread-placement,multi-computer-inbox}.ts` (`agent-inbox-model.ts` re-exports `threadPlacement`, so one implementation exists)
  - `desktop/src/renderer/src/features/agents/AgentsTab.tsx`
  - `shell/src/components/agents/AgentsWindow.tsx`
  - Shared mounts: `server.ts`, `auth.ts`, contracts and ui `package.json` subpaths, the two `@source` lines, `Desktop.tsx`, `CanvasWindow.tsx`
  - Migration v1 (`agent_events`, `agent_inbox_items`)
  - Dead code deleted: `packages/gateway/src/review-control.ts`, `tests/gateway/review-control.test.ts`
- **Failing tests first:**
  - `tests/gateway/agents/database-bootstrap.test.ts`: two concurrent bootstraps apply each version once; an older ledger leaves the tables usable.
  - `tests/gateway/agents/inbox-service.test.ts`: an upsert with the same `(source, sourceRef)` updates the row and does not duplicate it; a dismiss with a stale revision gets 409; the 2,000 open-item cap resolves the oldest `done` item.
  - `tests/gateway/agents/stream.test.ts`: resuming from a cursor replays in order; two transactions committing out of seq-allocation order are still seen in commit order (two real connections); an evicted `after` cursor gets `resync_required`, and the real `@matrix-os/client` SDK refetches the inbox and nodes and resumes with no gap and no duplicate; a backlog over 1 MiB forces the same `resync_required`; a failed send evicts that subscriber only; shutdown drains before the database closes; a 65th subscriber evicts the stalest.
  - `tests/contracts/agents/stream-frames.test.ts`: frames produced by the real stream hub parse with the client's real parser; a malformed client frame is rejected.
  - `tests/gateway/agents/database-ledger-gaps.test.ts`: a ledger holding v1 and v6 still applies v2–v5.
  - `tests/gateway/agents/inbox-routes.test.ts`: auth matrix; `bodyLimit` 413; invalid cursor/limit/filter gets 400 with a generic code; the env capability off or the PostHog flag off (each alone) gets 503 `unavailable` through `featureGate`; missing database gets 503 `unavailable` (not 404); preview principal gets 404.
  - `tests/ui/agents/activity-inbox.test.tsx` (real component + real store + real `multi-computer-inbox` derivation): "All caught up" only when every computer answered; the partial state names the unreachable computer; a timed-out computer never counts as empty; an unknown server error code shows the generic copy.
  - `tests/e2e/agents/inbox-empty.spec.ts`.
- **Acceptance:** a terminal agent that reports `blocked` appears in Activity on Web Desktop and Electron within 1 s of the status change. A source change reaches the stream at p95 < 100 ms (`tests/perf/agents/stream-latency.perf.test.ts`).
- **Frames:** 3c.3 (3039:5283), 3c.4 (3039:5831), 4.4 (3064:23913), L6.1 (3185:126455), 34.4 (3147:89277) read-only rows.
- **Depends on:**
  - WS-2 L1–L2: `@matrix-os/client` core, `defineApiRoute`.
  - WS-3 L1: `packages/ui` primitives; `registerRailItem` (without it, the page opens only as `__agents__`).
  - WS-3 per-computer store (`useStudioComputers`/`clientFor`), the program critical path. Until it lands, A1 ships the single-computer inbox with the "This computer only" label and the multi-computer test runs against two real gateways once it exists.

### A2 feat(agents): answer structured approvals from any surface

- **Files:**
  - `packages/contracts/src/agents-orchestration/approvals.ts`
  - `packages/gateway/src/agents/{approvals-service,notification-bridge}.ts`
  - `packages/gateway/src/agents/routes/approvals.ts`
  - `packages/gateway/src/agents/sources/approvals.ts`
  - `packages/gateway/src/shell/agent-session-bridge-cli.ts` (blocking `PermissionRequest`/`permission.asked`, hold 120 s)
  - `packages/gateway/src/shell/agent-session-bridges.ts` (hook timeout)
  - `local-token.ts` and the notifications migration (shared)
  - `packages/client/src/agents/approvals.ts`
  - `packages/ui/src/agents/{ApprovalCard,AgentToastCard}.tsx`
  - `packages/ui/src/agents/jump-to-prompt.ts`
  - `desktop/src/renderer/src/features/agents/AgentNotificationHost.tsx` (adapter over the sonner `Toaster`; suppresses duplicate `useTerminalAttentionToasts` cards under the flag)
  - `shell/src/components/agents/AgentNotificationHost.tsx` (adapter over `ShellNotificationStack`)
  - Migration v2 (`agent_approvals`), plus the reserved notifications version
  - Behind the flag, the top-bar inbox entry switches to `ActivityInbox`.
- **Failing tests first:**
  - `tests/gateway/agents/approvals-cas.test.ts`: two concurrent decisions give one 200 and one 409 `stale_approval`; a wrong digest gets 409; the same `clientRequestId` gets the stored result with `replayed: true` and no second apply, including after a simulated crash between decide and the caller's own commit (APR-8).
  - `tests/gateway/agents/approvals-authority.test.ts`: a local-token, agent, CLI-token or WS-2 scoped-token principal gets 403 on `decision`; a terminal cannot register, await or mark applied another terminal's approval.
  - `tests/gateway/agents/approvals-restart.test.ts`: restart with an approval held; the re-await applies once.
  - `tests/gateway/agents/notification-bridge.test.ts`: an `agents` row needs `agent_item_id`; a `coding_agent` thread item does not push twice; an older-bundle `canonical_chat` insert still passes the widened CHECK.
  - `tests/gateway/agents/approval-bridge.test.ts`: with the fake harness, an allow decision is returned to the hook. When the hold expires, the hook returns no decision and the item becomes "Answer in the pane". A `PostToolUse` for the same request moves it to `resolved_elsewhere`.
  - `tests/e2e/agents/approve-anywhere.spec.ts`.
- **Acceptance:** approving from a toast in Electron applies once, and the Web inbox clears through the stream with no refresh. Phone push goes through `notification_events`, once. Approve input-to-paint is < 50 ms.
- **Frames:** 3c.2 (3039:5102), 5.4 (3062:19688), 34.4 (3147:89277), 34.5 (3147:89718), 6.9 (3072:24161).
- **Depends on:** ENG-363 router (on main); Web `ShellNotificationStack` and Electron sonner `Toaster` (both on main).
- **Spike before layer:** spec question 3 (do Codex hooks honour a returned decision?).

### A3 feat(agents): spawn panes, tabs and spaces from the spawn picker

- **Files:**
  - `packages/contracts/src/agents-orchestration/spawn.ts`
  - `packages/gateway/src/agents/{nodes-repository,registry-import,spawn-service}.ts`
  - `packages/gateway/src/agents/routes/spawn.ts`
  - `packages/gateway/src/terminal-agent/{registry,services,agent-routes}.ts` (Postgres registry injected; the JSON file is still written asynchronously after commit)
  - Migration v3 (`agent_nodes`, `agent_spaces`, `agent_remote_children`, `agent_spawn_requests`)
  - `packages/kernel/src/tools/agent-orchestration.ts`, `ipc-server.ts` (shared)
  - `packages/client/src/agents/spawn.ts`
  - `packages/ui/src/agents/SpawnPicker.tsx`, `packages/ui/src/agents/spawn-placement.ts`
  - `desktop/src/renderer/src/features/agents/use-spawn-placement.ts`
  - `shell/src/components/agents/use-spawn-placement.ts`
  - `packages/sync-client/src/cli/commands/spawn.ts`
  - MCP `matrix.spawn`
- **Failing tests first:**
  - `tests/gateway/agents/registry-import.test.ts`: importing twice is a no-op; after a write, the old file registry still reads current facts (rollback).
  - `tests/gateway/agents/spawn.test.ts`: the same `clientRequestId` sent concurrently on two real connections returns one node; the per-parent rate limit returns 429 and the bucket map stays ≤ 4,096 keys; depth 5 returns 422; `end_with_parent` children end when the parent ends; `cwd` outside home gets 400.
  - `tests/e2e/agents/spawn.spec.ts`: an agent-initiated split leaves focus and selection unchanged; the card is visible within 1 s.
- **Acceptance:** spawning from ⌘D, ⌘K and `matrix spawn` gives the same tree.
- **Frames:** 80.1 (3190:157616), 80.2 (3190:158400), 5.3 (3062:19197; agent, computer, worktree, ping rows), 39.5 (3191:163818; spawn).
- **Depends on:**
  - WS-3 `studio.openTab` with the `placement` and `focus:false` options, and `registerStudioCommand`.
  - WS-2 `PUBLIC_API_BINDINGS` lines (MCP tools and CLI commands are generated by WS-2 C2).
  - WS-15 `accountPool.choices` (the 5.3 account row is hidden until it exists).

### A4 feat(agents): child cards, approve in the parent, send to children, shared notes

- **Files:**
  - `packages/gateway/src/agents/{children-service,notes-service}.ts`
  - `packages/gateway/src/agents/routes/{children,notes}.ts`
  - `packages/client/src/agents/{nodes,spaces}.ts`
  - `packages/ui/src/agents/{ChildCardStrip,ChildCard,FinishedChip,SendToChild,SharedNotes}.tsx`
  - `packages/sync-client/src/cli/commands/spawn.ts` (`children`, `send [--label]`, `read [--tail]`, `wait`, `notes`, `stop`)
  - Migration v4 (`agent_space_notes`)
  - MCP tools for the same verbs
- **Failing tests first:**
  - `tests/gateway/agents/children.test.ts`: finished children fold; a blocked child is one inbox item, referenced by the parent card and the toast.
  - `tests/gateway/agents/notes.test.ts`: the 500-entry cap evicts the oldest entries with a marker; 2 KiB per entry.
  - `tests/ui/agents/child-strip.test.tsx`: 6 visible cards then "+N"; zero children renders nothing.
  - `tests/e2e/agents/child-approve.spec.ts`, `tests/e2e/agents/send-to-child.spec.ts`.
- **Acceptance:** approving in the parent continues the child's pane, and the inbox clears on both surfaces.
- **Frames:** 80.3 (3190:159202), 80.4 (3190:160009), 80.6 (3191:170523).

### A5 feat(agents): Running tab, swarm overview, space tree, worker tree and the agent-session menu

- **Files:**
  - `packages/gateway/src/agents/{tree-service,sessions-service}.ts`
  - `packages/gateway/src/agents/routes/{tree,sessions}.ts`
  - `packages/ui/src/agents/{RunningTab,SwarmOverview,SpaceTree,WorkerTree,AgentSessionMenu}.tsx`
  - `packages/ui/src/agents/archived-sessions-provider.ts`
  - ⌘K "Space tree" and `registerSidebarRowMenu` registrations (shared)
- **Failing tests first:**
  - `tests/gateway/agents/tree.test.ts`: depth, order, and remote-child placeholders.
  - `tests/perf/agents/inbox-scroll.perf.test.tsx`: 10k nodes and 1,000 inbox rows at < 16 ms per commit.
  - `tests/gateway/agents/sessions.test.ts`: rename/pin revision checks; archive of a running session needs `confirmStop`; delete is soft for 5 s, then hard; a repeat delete does not refresh the tombstone; deleted sessions stay out of normal reads; `listArchived` is paginated.
  - `tests/e2e/agents/swarm-reply.spec.ts`, `tests/e2e/agents/space-tree.spec.ts`, `tests/e2e/agents/session-menu.spec.ts`.
- **Frames:** 3c.1 (3039:4549), 4.3 (3064:23613), 5.2 (3061:16356), 80.7 (3191:171311), 13.2 (3079:28805), L10.2 (3186:142512), L11.1 (3186:145936, agent-session rows).
- **Produces:** `WorkerTree` for WS-6 (34.7); `ArchivedKindProvider` for WS-5's archive view.
- **Depends on:**
  - WS-3 `registerSidebarRowMenu`.
  - WS-5 `chats.fork` (Fork is hidden until it exists).
  - WS-11 share link (Share is hidden until it exists).

### A6 feat(agents): watchdog liveness and wait-graph deadlock detection

- **Files:**
  - `packages/contracts/src/agents-orchestration/wait-graph.ts`
  - `packages/gateway/src/agents/{watchdog,wait-graph,wait-edges-repository}.ts`
  - `packages/gateway/src/agents/routes/wait-graph.ts`
  - `packages/gateway/src/terminal-agent/{supervisor,wait,agents}.ts` (edges registered and renewed per poll; the supervisor delegates to the watchdog) and the `services.ts` one-loop switch
  - Migration v5 (`agent_wait_edges`)
  - `packages/ui/src/agents/{DeadlockCard,StalledCard}.tsx`
- **Failing tests first:**
  - `tests/gateway/agents/wait-graph.test.ts`: A waits on B, then B waits on A, gives 409 `wait_cycle` with the path; A→B and B→A inserted concurrently on two real connections leave exactly one edge; an expired lease sweeps the edge.
  - `tests/gateway/agents/watchdog-single-loop.test.ts`: with the watchdog injected, `startTerminalAgentSupervisor` is not started (one supervision pass per tick).
  - `tests/gateway/agents/watchdog.test.ts` (fake clock): 10 min without progress creates a Stalled item; a needs-you item re-pings once at 30 min; an offline computer creates an item after 5 min.
  - `tests/perf/agents/wait-graph.perf.test.ts`: 4,096 nodes in < 5 ms.
  - `tests/e2e/agents/deadlock.spec.ts`.
- **Acceptance:** no fixture run ends without a terminal state or a visible item.
- **Frames:** none yet (spec question 1). Ships with the spec text; restyled when the frames land.

## Stack B: `ws4-race` (Wave 1 late → Wave 2; base `main` after A3 merges)

### B1 feat(agents): race 2–4 agents in worktrees with live panes

- **Files:**
  - `packages/contracts/src/agents-orchestration/race.ts`
  - `packages/gateway/src/agents/race/{repository,service,worktrees,metrics-basic,routes}.ts`
  - `packages/client/src/agents/races.ts`
  - `packages/ui/src/agents/race/{RaceView,RacePane,ComparisonBar,RaceLauncher}.tsx`
  - Migration v6 (`agent_races`, `agent_race_entries`, `agent_race_benchmarks`)
- **Failing tests first:**
  - `tests/gateway/agents/race-create.test.ts` (real git repo, real worktree manager): 3 entries create 3 worktrees and 3 `race/<id6>/<harness>` branches; the same `clientRequestId` twice creates one race; one failed worktree leaves the others running; a crash between the race commit and worktree creation is reconciled at startup; files and diff come from `git diff --numstat`.
  - `tests/ui/agents/comparison-bar.test.tsx`: a null metric renders "—".
  - `tests/e2e/agents/race-launch.spec.ts`.
- **Frames:** 5.3b (3120:68367), 5.3e (3120:70463).
- **Depends on:** WS-5 composer action slot (`registerComposerAction`); until it exists, launch from the Agents page and the CLI.

### B2 feat(agents): race tests, cost and compare diffs

- **Files:**
  - `packages/gateway/src/agents/race/{test-runner,usage-metrics,diff}.ts`
  - `packages/gateway/src/agents/race/test-parsers/{vitest,jest,bun,pytest}.ts`
  - `packages/ui/src/agents/race/{CompareDiffs,best-value}.tsx`
- **Failing tests first:**
  - Parser fixtures from real tool output.
  - The runner uses argv with no shell, a 15 min timeout and a 1 MiB output cap; a test that prints `env` sees none of the gateway's secrets; a timed-out run leaves no child process.
  - Best value needs at least 2 known values.
  - Diff pagination caps: 500 files, 2 MiB.
- **Frames:** 5.3c (3120:69047).

### B3 feat(agents): pick a winner, benchmarks and `matrix agents race`

- **Files:**
  - `packages/gateway/src/agents/race/{pick,benchmarks,branch-retention}.ts`
  - `packages/ui/src/agents/race/PickWinnerDialog.tsx`
  - `packages/sync-client/src/cli/commands/agents.ts`
  - MCP tools
- **Failing tests first:**
  - Pick with a stale revision gets 409.
  - Undo within 5 s keeps every worktree.
  - "Pick" is disabled while no entry has finished with tests run.
  - Branches are swept after 7 days, with a tombstone event.
  - A benchmark rerun creates a linked race.
  - `tests/e2e/agents/race-pick.spec.ts`, `tests/e2e/agents/cli-race.spec.ts`.
- **Frames:** 5.3d (3120:69733; keep one, benchmark), 39.3 (3152:111418).

### B4 feat(agents): merge the best parts of several racers

- **Files:** `packages/gateway/src/agents/race/merge-hunks.ts`, `packages/ui/src/agents/race/MergeHunksPanel.tsx`
- **Failing tests first:** disjoint hunks combine into `race/<id>/merged`; overlapping hunks block and show the conflict, never an auto-resolve.
- **Frames:** 5.3d (3120:69733; merge). Can slip without blocking B1–B3.

## Stack C: `ws4-cross-computer` (Wave 2 → Wave 3; base `main` after Stack A)

### C1 feat(agents): spawn on another computer and see its children

- **Files:**
  - `packages/gateway/src/agents/{remote-children,computer-link-adapter}.ts`
  - `packages/ui/src/agents/ComputerFitList.tsx` (the multi-computer inbox moved to A1)
- **Failing tests first:**
  - Fit, queue and disabled-offline states.
  - The parent link survives across computers.
  - An unreachable B shows its card with last-seen.
  - A revoked link fails within 60 s.
  - `tests/e2e/agents/cross-computer-spawn.spec.ts` on two preview VPS gateways.
- **Frames:** 80.5 (3191:169752), 13.5 (3090:46818).
- **Depends on:** WS-2 A3 token transport (for the WS-4 `computerLink` adapter over `client.computer(slot)`); WS-3 computers store connection state, `useStudioComputers`/`clientFor(id)` and `ComputerPicker`.

### C2 feat(agents): coordinator handoffs and decision gates

- **Files:**
  - `packages/gateway/src/agents/{handoff-service,decision-gate}.ts`
  - `packages/gateway/src/agents/routes/ask.ts`
  - kernel tools `agents_ask`
  - CLI `matrix agents ask|handoff`
  - `packages/ui/src/agents/{HandoffCard,DecisionGateCard,CoordinatorLog}.tsx`
- **Failing tests first:** the gate pauses the run and the pick reaches the asker exactly once; after 24 h the gate expires into an item; a handoff card names both computers.
- **Frames:** 13.6 (3095:47390), 13.4 (3079:29769).

### C3 feat(agents): race entries on other computers

- **Files:** `packages/gateway/src/agents/race/remote-entries.ts`, plus a computer chip in `RacePane.tsx`
- **Failing tests first:** a remote worktree failure is isolated; metrics come back across the link.
- **Frames:** 5.3b (3120:68367; multi-computer), 39.3 (3152:111418; `--on`).

### C4 feat(agents): Orchestration settings and the matrix-agents skill

- **Files:**
  - `skills/matrix/matrix-agents/SKILL.md`
  - `packages/gateway/src/agents/routes/coverage.ts`
  - `packages/ui/src/agents/OrchestrationSettings.tsx`
  - Skill installer lines and the sync test (shared)
  - Settings registration through the WS-15 settings registry
- **Failing tests first:** coverage reports Installed or Missing per harness, Antigravity included; the skills sync test passes.
- **Frames:** 13.1 (3079:28244), 13.3 (3079:29345).

### C5 feat(agents): broadcast to many agents and batched review comments

- **Files:**
  - `packages/contracts/src/agents-orchestration/review.ts`
  - `packages/gateway/src/agents/{broadcast-service,review-batches}.ts`
  - `packages/gateway/src/agents/routes/{broadcast,review}.ts`
  - `packages/client/src/agents/review.ts`
  - `packages/ui/src/agents/{BroadcastComposer,ReviewBatchPanel}.tsx`
  - CLI/MCP `matrix review addressed`
  - Migration v7 (`agent_review_batches`, `agent_review_comments`, `agent_broadcasts`)
- **Failing tests first:**
  - `tests/gateway/agents/broadcast.test.ts`: 20 recipients max; per-agent outcomes; partial failure never reports "sent to all"; a retry with the same `clientRequestId` re-sends only to failed recipients; a crash injected after the terminal accepts the text but before `delivered` is saved leaves that recipient `uncertain` on retry, with no automatic resend (the terminal receives the note exactly once) until a deliberate Send again; chat-backed sessions go through WS-5 queue/steer.
  - `tests/gateway/agents/review-batches.test.ts`: 100-comment cap; `addressed` needs the commit sha and the agent's own principal; counts are correct.
  - `tests/e2e/agents/broadcast.spec.ts`, `tests/e2e/agents/review-batch.spec.ts`.
- **Frames:** 3c.6 (3096:50432), 3h.4 (3095:50701).
- **Depends on:**
  - WS-5 queue/steer and its diff comment entry point.
  - WS-9 Canvas multi-select (optional).

### J7 review surfaces assigned to WS-4 (ENG-760)

| Studio frame | Build status on `59e6612060` | Planned layer and acceptance |
| --- | --- | --- |
| 3h.2 Review · pull request (`3052:15028`) | Not built as a Studio PR review surface. C5 already supports batching review comments, and the Tests/CI tab can link to a PR and list its checks. | Extend C5 with the PR review surface. Open an actual PR from the registered Studio entry and verify that the displayed repository, PR and head match the selection. Reuse the C5 comment flow where the frame calls for it. |
| 3h.5 PR & stack monitor (`3096:49719`) | Not built. The existing per-PR CI list and goal-board design do not provide this monitor. | Implement with Mission Control M1's repository-scoped GitHub status source (MC-D5). Verify a multi-PR stack, a changed head, stale checks and a disconnected GitHub client. |

Both frames need signed-in Studio evidence in Electron Light and Dark. Existing Activity P1s and visual QA retain priority. WS-5 keeps its D22 Changes/source-control surface.

### J9 secret detected in a commit (ENG-760)

Frame 29.2 (`3135:78286`) is unbuilt. Specs 2789 and 2792 assign the blocked-commit warning to WS-4. The planned terminal content shows a masked finding, its file and line, the blocked push and the three actions shown in Figma. Coordinate placement inside the existing terminal pane with WS-1. The fixture uses a display-only masked value and local action state. Verify the warning in saved Studio Light and Dark. Real redaction, false-positive review and credential rotation require their respective runtime owners.

### C6 refactor(agents): contract the legacy registry file and Desktop inbox

- **Gate:** at least one stable release after A3. The coordinator confirms no rollback target reads the file.
- **Deletes:**
  - `packages/ui/src/desktop-agent-inbox.tsx`, `agent-inbox-model.ts`, `agent-inbox-pill-style.ts` (`threadPlacement`, `formatInboxTime` and the pill style already live under `packages/ui/src/agents/`)
  - `tests/desktop/desktop-agent-inbox.test.tsx`, `tests/shell/web-agent-inbox.test.tsx`, `tests/ui/agent-inbox-model.test.ts` (retained-coverage proof recorded in the PR: `tests/ui/agents/activity-inbox.test.tsx`, `tests/e2e/agents/*`)
  - the `desktop-agent-inbox.tsx` `@source` lines in both CSS files and its three `packages/ui/src/index.ts` exports (:386-388)
  - the 30 s `loadActivity` polling
  - the file implementation of `TerminalAgentRegistry`
- **Edits:** the shared import swaps listed above.
- **Wave:** 3.

## Waves and order

| Wave | Layers | Gate |
|---|---|---|
| 1 | A1 → A2 → A3 → A4 → A5 → A6; B1 after A3 | Wave 0 merged: WS-2 L1–L2 and WS-3 L1 (program spec). A1's multi-computer view also waits on the WS-3 per-computer store (critical path), falling back to this computer only |
| 2 | B2–B4; C1–C5 | WS-2 A3 (token transport) merged for C1 and C3; the `computerLink` adapter itself is WS-4 code |
| 3 | C6 | one stable release after A3 |

The program critical path runs through A1 → A2 (inbox) and then A3 + B1 (spawn and race), matching the program spec (WS-3 per-computer store → WS-4 inbox → WS-4 race/spawn). Stack C starts in Wave 2 because C1 and C3 need the `computerLink` adapter over WS-2 `client.computer(slot)` (WS-2 A3 token transport); C2, C4 and C5 have no Wave 2 dependency and may start as soon as Stack A merges.

## CI lanes

- `tests/gateway/agents/**`, `tests/ui/agents/**`, `tests/contracts/agents/**`: the unit lane, with the real Postgres service already used by gateway tests.
- `tests/perf/agents/**`: a new required `Agents Perf` job, path-gated on WS-4 files, hard budget assertions.
- `tests/e2e/agents/**`: the Playwright Web lane and the Electron lane, with the real gateway, Postgres and terminal runtime and the fake harness; C1/C3 cross-computer specs run in the preview-VPS lane on two gateways.
- Each lane fails on zero collected tests.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering the agent inbox and approvals, race and compare, spawning agents, the wait graph, and notes between agents. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-4 builder (ENG-760), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_agents` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-760 and from that last layer's PR body.

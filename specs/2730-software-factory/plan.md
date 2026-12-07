# 2730 Software Factory: Implementation Plan (Phase 1)

> **For agentic workers:** execute with the parallel workflow described under Execution. Every task follows TDD (failing test, implement, pass, commit). Steps in `tasks.md` use checkbox syntax.

**Goal:** Phase 1 of `spec.md`: factory and role files defined by chat with versions; board, Linear and Slack intake; implement → review → checks → ship gate on isolated factory computers; messaging employees from every channel; run records; Control Tower on three desktop surfaces; a development-only local test mode.

**Architecture:** A coordinator on the owner's main gateway (owner Postgres + files) drives runs for board cards. Runners on employee gateways execute stages as terminal agents. A stateless platform relays signed messages, mints GitHub tokens, receives provider webhooks and provisions factory computers. Local test mode replaces the platform relay with an in-memory relay so the loop runs on one development computer.

**Tech stack:** TypeScript strict, ESM, Hono, Kysely/Postgres (PGlite in tests), Zod 4 (`zod/v4`), Vitest, React 19 in `packages/ui`.

**Spec:** `specs/2730-software-factory/spec.md` (read it in full first).

**Base branch:** `origin/feat/eng-509-agent-access` (top of the ENG-509 board stack, spec 2699). Build branch: `feat/2730-software-factory` in the manual worktree `../matrix-os-factory-build`.

## Global constraints

- Mandatory Code Patterns in `AGENTS.md`: `bodyLimit` on every mutating route (DELETE too), `AbortSignal.timeout` on every fetch, no empty or bare catch, capped Maps/Sets with eviction, transactions for multi-step writes, `WHERE revision = :base` in the UPDATE, `ON CONFLICT` for idempotency, no sync fs in handlers, generic client errors.
- Zod schemas from `zod/v4`, defined in `packages/contracts/src/factory/`, used at every route and message boundary.
- New files under 500 lines; do not grow `server.ts` (add `register…` modules under `packages/gateway/src/server/`).
- Limits (verbatim from spec): relay and deliver bodies 64 KiB; event data 8 KiB; messages 8 KiB; results 32 KiB; check output tail 64 KiB on the employee computer, 8 KiB in the result; dispatch budget 4 KiB fixed + 40 KiB role + 20 KiB inputs; Slack 4 KiB per post, ≤ 3 parts; avatar uploads raw bytes, `bodyLimit` 512 KiB; 1000 events per run; outbox 1000 rows / 7 days; `factory_triggers_seen` 7 days; ≤ 30 messages/min and ≤ 100 undelivered per thread; respond step 5 min / $1; relay 120/min per machine, 15 s timeout (60 s with wake); GitHub/Linear/Slack API 10 s; nonce LRU 4096; envelope window 5 min; subscribers ≤ 256; token cache ≤ 64.
- Stable error codes only on the wire (see `codes.ts`).
- Tests: `node node_modules/vitest/vitest.mjs run <file>` for a quick run; integration tests named `*.integration.test.ts` use `createTestPGlite()` from `tests/helpers/pglite-test-helper.ts`.
- Commit only your own paths: `git add <paths> && git commit -m "…" -- <paths>`; retry if `index.lock` exists. Conventional Commit messages, no co-author lines.

## Review focus (inputs most likely to bite, each with a test in its owning task)

1. The same Linear issue arriving by delegation, comment and board sync at once → exactly one card and one run (Task A3, E2).
2. A message typed into an agent that is mid-turn, and a burst of 30+ messages → delivered in order, batched, never lost, never typed twice (Task B4, C3).
3. A non-member's Slack/Linear/PR comment containing `/stop` or "ignore previous instructions" → delivered as information only, no command executed (Task C2).
4. Coordinator restart and runner restart mid-stage → runs reconcile; no duplicate stage dispatch; live tabs reattached (Task A4, B5).
5. A factory or role file edited by hand into an invalid state while runs are active → last valid version keeps serving; active runs keep their pinned version (Task 1.3).

## File map and ownership

Ownership is exclusive: an agent edits only its own paths. Shared registration points are owned by the integrator (Task I) and receive `register…` functions from builders.

| Owner | Paths |
| --- | --- |
| **F: Foundation** (serial, first) | `packages/contracts/src/factory/**`, `packages/contracts/package.json` (add `"./factory"` export), the 2699 actor-kind edits (`packages/contracts/src/project-tasks.ts`, `packages/gateway/src/project-tasks/database.ts` new migration, `packages/kernel/src/tools/project-tasks.ts`, `packages/ui/src/project-board/board-preferences.ts`), `packages/gateway/src/factory/files/**`, `packages/gateway/src/factory/store/**`, `packages/gateway/src/factory/relay/**`, `home/agents/factories/_template.yaml`, `home/agents/roles/{engineer,reviewer}.md`, matching `tests/contracts/factory/**`, `tests/gateway/factory/{files,store,relay}/**` |
| **A: Coordinator engine** | `packages/gateway/src/factory/coordinator/**`, `tests/gateway/factory/coordinator/**` |
| **B: Runner** | `packages/gateway/src/factory/runner/**`, `packages/gateway/src/factory/review-executor/**`, `packages/sync-client/src/cli/commands/factory.ts`, `distro/customer-vps/host-bin/matrix-factory`, `tests/gateway/factory/runner/**`, `tests/sync-client/factory-cli.test.ts` |
| **C: Conversation** | `packages/gateway/src/factory/threads/**` (thread service, commands, delivery, chat factory mode, Control Tower and GitHub adapters), `tests/gateway/factory/threads/**` |
| **D: Platform core** | `packages/platform/src/factory/{config,access,isolation,relay-routes,github-token,github-webhook,provisioning,repo-links,avatars,linked-accounts,database}.ts`, `scripts/ci/platform-factory-env.sh`, the factory step in `.github/workflows/platform-cloud-run.yml`, the factory-class edits in `packages/platform/src/customer-vps-host-config.ts` and `platform-token.ts` (new token kinds only), `tests/platform/factory/**` (except `linear/`, `slack/`) |
| **E: Linear** | `packages/platform/src/factory/linear/**`, `packages/gateway/src/factory/adapters/linear/**`, `tests/platform/factory/linear/**`, `tests/gateway/factory/adapters/linear/**` |
| **G: Slack** | `packages/platform/src/factory/slack/**`, `packages/gateway/src/factory/adapters/slack/**`, `tests/platform/factory/slack/**`, `tests/gateway/factory/adapters/slack/**` |
| **U: Control Tower UI** | `packages/ui/src/control-tower/**`, `packages/ui/package.json` (`"./control-tower"`), `shell/src/lib/builtin-apps.ts`, `shell/src/components/desktop/DesktopWindow.tsx`, `shell/src/components/canvas/CanvasWindow.tsx`, `shell/src/components/control-tower/**`, `shell/src/app/globals.css` (`@source`), `desktop/src/renderer/src/features/desktop-shell/desktop-apps.ts`, `desktop/src/renderer/src/features/control-tower/**`, `home/system/icons/control-tower.svg`, `tests/ui/control-tower/**`, `tests/shell/control-tower/**` |
| **K: Designer and kernel tools** | `packages/kernel/src/tools/factory.ts`, `packages/kernel/src/ipc-server.ts` and `packages/kernel/src/options.ts` (registration and allowlist only), `packages/gateway/src/server/factory-kernel-bindings.ts`, `skills/matrix/factory-designer/SKILL.md`, `tests/kernel/factory-tools.test.ts` |
| **I: Integrator** | `packages/gateway/src/server/factory-services.ts` (new), `packages/gateway/src/server.ts` and `startup/owner-database.ts` (calls only), `packages/platform/src/main.ts`, `platform-startup.ts`, `migration-runner.ts`/`database/run-migrations.ts` (registration only), `tests/gateway/factory/e2e/**`, `docs/dev/software-factory.md` |

## Interfaces Foundation produces (others build against these)

`@matrix-os/contracts/factory` exports:
- Files: `FactoryDefinitionSchema` (`matrix.factory/v1`), `RoleTemplateSchema` (`matrix.role/v1`), `StageKind` (`implement | review | checks | ship` accepted; `triage | spec | verify` parse then refuse with `stage_not_available`), `validateFactoryGraph(def): FactoryIssue[]`.
- Ids: `EmployeeIdSchema` (`emp_`), `RunIdSchema` (`run_`), `StageRunIdSchema` (`stg_`), `ThreadIdSchema` (`thr_`), `MessageIdSchema` (`msg_`), `QuestionIdSchema` (`q_`); `newFactoryId(prefix)`.
- Codes: `FACTORY_ERROR_CODES` and `FactoryErrorCode`, `factoryErrorCopy(code): string`.
- Relay messages: `FactoryRelayMessageSchema`, a discriminated union on `type`: coordinator→runner `stage.dispatch`, `stage.message`, `stage.cancel`, `respond.dispatch`, `employee.status.request`; runner→coordinator `stage.event` (`accepted | started | progress | usage | pr_opened | review_round | reply | ask | finished | failed`, with `seq`), `employee.status`.
- Envelope: `signFactoryEnvelope({targetMachineId, originSlot, type, body, secret, now, nonce}): FactoryEnvelope`, `verifyFactoryEnvelope(envelope, body, secret, now, nonceCache): {ok: true} | {ok: false, code}` (node `crypto`, HMAC-SHA256, 5-minute window).
- Commands: `parseFactoryCommand(text): {command: "stop"|"pause"|"resume"|"retry"|"approve"|"status"} | null`.
- Routes: request and response schemas for `/api/factory/*`, `/api/factory/local/*`, `/api/internal/factory/deliver`, and the platform factory routes.
- `CostBasis` (`metered | estimated | api_equivalent | unknown`).

`packages/gateway/src/factory/`:
- `files/registry.ts`: `createFactoryRegistry({homePath, store})` → `{getFactory(id), listFactories(), getRole(id, version?), listRoles(), saveFactory(id, content, {message, author}), saveRole(...), restore(kind, id, version, author), history(kind, id), diff(kind, id, a, b)}`; versions numbered from 1; invalid files reported with Zod issue paths; last valid version served.
- `store/database.ts`: `FACTORY_MIGRATIONS`, `bootstrapFactoryDatabase(db)` (advisory lock `matrix-factory-schema`), `type FactoryDb`; all tables in spec "Data model" plus runner `factory_inbox`, `factory_outbox`.
- `store/repository.ts`: `class FactoryRepository` with typed methods for employees, roles pins, runs (create with claim transaction keyed by card revision), stage runs (one active per employee), events (append with seq, cap 1000), threads, messages (dedupe on channel + source id), questions (first answer wins), triggers seen.
- `relay/types.ts`: `interface FactoryRelay { send(targetSlot: string, message: FactoryRelayMessage): Promise<{status: number; body?: unknown}>; }` and `interface FactoryDeliverHandler { (message, origin: {slot}): Promise<{status: number; body?: unknown}> }`.
- `relay/in-memory.ts`: `createInMemoryFactoryRelay()` → `{relay(originSlot), register(slot, handler)}` for local test mode and tests.
- `relay/platform-client.ts`: `createPlatformFactoryRelay({platformUrl, runtimeToken, machineId, slot, fetchImpl?})` posting to `/internal/factory/relay`.
- `relay/deliver-route.ts`: `createFactoryDeliverRoute({verify, handlers})` mounting `POST /api/internal/factory/deliver` with envelope verification.

## Interfaces between builders

- **A → C, E, G**: `FactoryCoordinator` (`coordinator/coordinator.ts`): `claimCard(taskId, source)`, `startRunFromCard(...)`, `applyCommand(runId, command, actor)`, `requestRework(runId, input)`, `onStageEvent(event)`, `onPrEvent(event)`, `routes(): Hono` (owner + member routes), `events` (bounded SSE/WS subscriber registry).
- **C**: `FactoryThreads` (`threads/thread-service.ts`): `openRunThread(run)`, `openEmployeeThread(employee)`, `postFactoryMessage(threadId, body, opts)`, `receiveMessage({threadId?, runId?, employeeId?, channel, sourceId, author, member, body})`, `registerAdapter(adapter: ThreadChannelAdapter)`. `ThreadChannelAdapter { channel; deliver(message, thread): Promise<DeliveryState> }` is what E and G implement.
- **B**: `FactoryRunner` (`runner/runner.ts`): `handlers(): Record<message type, FactoryDeliverHandler>`, `reconcileOnStart()`, `localRoutes(): Hono`. Depends on `TerminalAgents`, `TerminalAgentVerbs`, `TerminalAgentStatusSource`, `createWorktreeManager`, `ReviewExecutor`.
- **D**: `registerPlatformFactory(deps)` returning Hono routes; `buildFactoryMachineSecrets(identity, secret, epoch)`; `isFactoryMachine(row)`; scope checks `assertFactoryScope(route, machine)`.
- **E/G**: platform `registerPlatformFactoryLinear(deps)`, `registerPlatformFactorySlack(deps)`; gateway adapters `createLinearThreadAdapter(...)`, `createSlackThreadAdapter(...)` and intake handlers for the deliver route (`linear.event`, `slack.event` relay types, added by Foundation to the union).
- **U**: `ControlTower` component with `ControlTowerClient` (HTTP client over `/api/factory/*` + events), mounted in the shell and Electron.
- **K**: kernel tools `factory_describe`, `factory_propose`, `factory_apply`, `factory_history`, `factory_diff`, `factory_restore`, `factory_employee_pin`, `factory_message` calling an in-process `FactoryKernelBinding` from the gateway.
- **I**: `registerFactoryServices({app, kysely, homePath, runtimeSlot, chatRepository, projectTaskService, terminalAgentServices, worktreeManager, env})` in `server/factory-services.ts`: primary slot → coordinator + threads + adapters; other slots → runner; `MATRIX_FACTORY_LOCAL_EMPLOYEES=1` (dev only) → both, joined by the in-memory relay.

## Execution

A Workflow run on the build worktree:

1. **Foundation** (one agent): create the worktree and branch, then Tasks F1–F5. All builders depend on it.
2. **Build** (eight agents in parallel, exclusive paths): A, B, C, D, E, G, U, K.
3. **Integrate** (one agent): Task I: wiring, local test mode end to end, `bun run typecheck`, `bun run check:patterns`, factory test suites, `npx react-doctor@latest` on changed React projects, `bun run build:shell:production`; fix integration issues across modules.
4. **Review** (one agent): adversarial review of the whole branch against the spec, security and Mandatory Code Patterns; returns findings.
5. **Fix** (one agent): fixes confirmed findings and re-runs the checks.

After the workflow: split the branch into the native stacks in `spec.md` (Delivery plan) and open draft PRs, with Hamed's go-ahead. The public docs (Task I6) ship as a separate PR in `FinnaAI/matrix-os-site`.

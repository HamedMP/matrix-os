# Blackboard domain (spec 2797)

Owns the owner's blackboard space, views and view versions, and the `home/shell/` mirror. Spec: `specs/2797-blackboard-views/spec.md`. Independent of Studio v2 (2773, 2791); every path, route and table uses the `blackboard` name.

## Source of truth

- Owner Postgres is canonical: `blackboard_space` (one row per owner), `blackboard_view`, `blackboard_view_version` (append only, cascades with its view), `blackboard_view_grant` (risky scopes the owner approved per view; cascades with its view).
- `home/shell/space.json` and `home/shell/views/<id>.json` are a write-behind mirror. It is never read on the hot path. It is imported only when the owner has no views in Postgres (a restore or a move), in one transaction, and only files that pass `parseView` with a matching id are imported.
- `home/shell/` is owner data: listed in the host bundle's protected paths and in template sync's user-owned prefixes.

## Writes and transactions

- Every view write takes `baseRevision` and `mutationId`. The `UPDATE` carries `WHERE revision = :base` (and `deleted_at IS NULL`); a repeated mutation id returns the current state; the last 64 ids are kept per row.
- A view's new revision and its version row (ops, inverse ops, optional snapshot) are written in one transaction. Creating, deleting and importing views also update the space's view order in that transaction.
- A full snapshot is stored at revision 1 and every 50th revision, so reading an old revision replays at most 49 patches. Restore writes a new revision equal to the old one; history is never rewritten. Undo is `restore(revision - 1)`.
- Delete is soft. The space's home view cannot be deleted (409, `home-view`). Repeat deletes find nothing, so a tombstone is never refreshed. `purgeDeletedViews()` hard-deletes views deleted more than 30 days ago.

## Limits

| Resource | Cap | Enforced |
| --- | --- | --- |
| Views per owner | 200 | `createView`, inside the space row lock |
| View size, nodes, depth, sources | 256 KB, 500, 12, 40 | `parseView` before every write |
| Patch | 200 ops | `JsonPatchSchema` |
| Mutation ids per row | last 64 | write path |
| Version listing | 100 per page | `listVersions` |

## Mirror failures

A mirror write that fails is logged with an error code only and leaves Postgres committed; `pending()` stays true and the next `sync()` rewrites everything. Writes are atomic (exclusive temp file, then rename); temp files are removed on failure. Concurrent `sync()` calls coalesce into one follow-up run, so the mirror holds no queue. Reads skip symlinks and files over the view size cap.

## Startup, shutdown and the gate

`startup.ts` is called once from `server.ts`. It skips the module (no routes) when there is no owner database or storage fails to start; it mounts `/api/blackboard/*` and `/ws/blackboard` last. Timers: a daily purge of views deleted over 30 days ago and a five-minute retry of a lagging mirror, both `unref`'d and cleared on `close()`. `close()` drains WebSocket subscribers and never closes the shared owner pool.

The `blackboard-shell` gate (`flag.ts`) is `MATRIX_BLACKBOARD=1` AND the PostHog flag, read from the platform at `/internal/containers/:handle/flags/blackboard-shell` with the machine bearer: cached five minutes, five-second timeout, failures off for 30 seconds. Without a platform the capability alone decides. Every route returns 404 when the gate is off.

The validator (`validate.ts`) runs inside the write transaction through the repository's `validate` hook, from the server-safe `@matrix-os/blocks/manifests`. Restores skip it so recovery is never blocked. Only the machine owner's space is mirrored; a collaborator's writes never touch `home/shell/`.

## In-memory registries

| Registry | Cap | Eviction | Shutdown |
| --- | --- | --- | --- |
| WebSocket connections (`subscriptions.ts`) | 100 | idle over 5 minutes swept before the cap; a failed send drops the connection | `close()` sends `server.closing` and clears |
| Views per connection | 20 | unsubscribe | cleared with the connection |
| Gate cache (`flag.ts`) | one entry | 5 minutes (30 seconds after a failure) | none needed |
| Mirror run (`mirror.ts`) | one in flight plus one follow-up | coalesced | none needed |
| Agent tabs per `agents.events` stream (`ops/agents.ts`) | 1,024 | oldest dropped; cleared on each snapshot | released with the stream's `close()` |
| Message ids per `chats.stream` stream (`ops/chats.ts`) | 500 | oldest dropped | released with the stream's `close()`, which also clears its debounce timer and outbox sink |
| Source cache (`sources.ts`) | 200 entries and 8 MB per owner, 50 owners | 30 s TTL; LRU past the caps; swept every minute | `close()` clears it and the sweep timer |
| Live sources (`live.ts`) | 12 per view, 60 per owner (the rest answer `busy`) | released when the last subscriber of the view leaves (unsubscribe, disconnect, idle sweep, dead send) | `close()` closes every stream and poll timer before the hub drains |
| Compose turns (`compose-turns.ts`) | 256 turns; 1 running per view, 3 per owner, 30 started a minute per owner; 256 owners in the rate window | finished turns swept 10 minutes after they end (every minute); waiting turns 10 minutes after their question timed out; a full registry evicts the oldest finished turn, never a running one | `close()` refuses new turns, aborts running ones and discards every draft |
| Turn drafts (`compose-drafts.ts`) | one per turn, 256 KB, 200 ops; patches 50 ops and 24 KB each | dropped with the turn | dropped with the turn |
| Source samples (`compose-sources.ts`) | one per turn, 24 operations, 3 rows of 600 characters each | dropped with the turn | none needed |

## App OS operations (`ops/`)

`ops/index.ts` runs App OS operations for a view: known name and kind, strict input, then `ops/permissions.ts` (the caller's live view, else `not_found`; the scope must be one the view's sources or actions need, else `undeclared`; a risky scope needs the owner's grant for that view, else `approval_required` with the view's installation), then the handler, then the contract's output or event schema. Errors leave as App OS codes with fixed messages; the log gets the error name only. A view's scopes are computed by `ops/scopes.ts`, never stored. Backing modules: `apps.ts` `listApps`, the canonical Chat service (`chat/routes.ts`), the workspace session orchestrator and terminal event hub, the notification events store, the usage history reader, `projects.ts`, `worktree-manager.ts`, `git-log.ts`, the project manager's pull requests, the bridge file reads in `app-files/`, the cron service, the kernel memory store, the app table query engine (`app-db-query.ts`), the app gallery, app manifests with `app-capabilities/policy.ts`, and the blackboard service. Each is optional; without one its operations answer `unavailable`. `db.*` may name only tables of the apps in the view's own `apps` list, read from the stored view on every call (`denied` otherwise). `integrations.query`, `computers.*`, `runs.*` and `org.apps.list` have contracts but no backing module yet; `ops/unavailable.ts` names what each waits for. `APP_OS_WRITE_OPERATIONS` lists the operations a view may run only as actions, never as sources.

## View data (`sources.ts`, `transforms.ts`, `live.ts`)

`POST /api/blackboard/views/:id/data` (8 KB body) resolves only sources stored in the view, through `ops/`: write operations (`APP_OS_WRITE_OPERATIONS`) are never run as sources, `{{ state.x }}` and `{{ params.x }}` in inputs are filled first, and each source has its own 10 s timeout, so one slow source answers `unavailable` and the rest render (the timed-out call is not aborted; its result is dropped). Operation results are capped at 10,000 rows (marked `truncated`) and cached 30 s per view and input. Derived sources are transformed in the gateway, and every result is projected to the fields the view's bindings and their blocks name (`boundFields`). Live sources follow `/ws/blackboard` subscriptions: subscribe operations push `source.changed` as events arrive (Chat messages from the Chat outbox; notifications by a 15 s re-read inside the handler), calls are polled every 15 s and sent only when changed. `machineOwners` limits operations over the machine's own data to its owners; Chats and views stay per principal.

## Compose turns (`compose*.ts`)

`POST /api/blackboard/compose` (16 KB, owner from the shell, never an agent run's bearer) resolves the model route from the Provider V3 snapshot exactly as bots do (`compose-routing.ts`, `bots/route-resolver.ts`), checks the Matrix AI budget for funded routes, then admits the turn synchronously against the limits above and answers 202 with the turn id. A refusal (no route, no budget, limits) starts nothing, stores nothing and spends no rate slot. The turn runs either through the kernel (`runComposeKernelTurn`: the Agent SDK with only the eight blackboard tools, for the owner's own Anthropic key) or through the funded relay loop (`compose-funded.ts`: each request leased, queued in the funded admission queue and tagged `x-matrix-funded-claim-key: compose-<turnId>`, so the relay holds and settles it as it does for App AI and bots). Both register the same tool definitions from the turn's `BlackboardToolDeps` (`compose-workspace.ts`), resolved when the turn starts. Both get the same system prompt: the kernel's compose instructions plus the `matrix-blackboard` skill (`skills/matrix-blackboard/SKILL.md`, read once at startup; without the file, turns run on the instructions alone). On Auto, `composeWeight` reads the request before the turn: one selected node is light, a new app or a new block is strong, and `resolveComposeRoute` then picks a model of that tier on the same access source and runner when the snapshot marks one runnable, else the default.

Patches change only the turn's in-memory draft and stream as `compose.op`; `views_commit` writes the view and any staged space change in one transaction (`compose-commit.ts`), tagging the version with the turn id. A view the owner edited meanwhile is rebased once when the two touched different nodes (checked node by node after replaying the ops); otherwise the turn fails `view_changed` and the owner's edit stays. The first two commits that break a rule return the issues for repair; a third commits the valid part instead (`TurnDraft.keepValid`: blocks the turn added that still break a rule are dropped, blocks it changed are restored, and the summary ends "Left out: ..."), and fails `invalid` only when nothing valid is left. A taste-rule `override` the turn adds is a hard issue unless the owner's request asks for it (`compose-overrides.ts`, phrase rules per taste rule) and it carries the turn's id; the summary then ends "Set aside: ...". Sample rows reach the model only fenced as untrusted data. A stop or the 90 s clock (paused while a `views_ask` waits) aborts the model and drops the draft; a stop that arrives during the commit transaction waits for its outcome. A question unanswered for 2 minutes stops the turn as `waiting` and keeps its draft 10 minutes; an answer in that time resumes it. `blackboard_compose_turn` keeps one row per turn; startup marks rows left `running` or `waiting` as `failed` (`restarted`).

## Deferred to later layers

- The host grant route behind the trust prompt (`ViewPermissions.grant`), and write-triggered re-fetch of sources reading the same table.
- T068: a live run of `tests/blackboard-evals` (run by hand, see `run.eval.ts`) on the managed route and one own-subscription route, then the confirmed numbers in plan.md.
- `right-chart` in the validator: the skill teaches chart choice and the evals score it, but the validator does not check it until it can see data shapes per period and part.
- Compose on Bedrock-backed Matrix AI models (their relay accepts only streamed chat completions) and on harness routes (ChatGPT plan, Claude login, Pi, OpenCode, Hermes).
- C5: `blocks_create` builds owner-made blocks; until then it answers `blocks_unavailable`.
- Publishing routes.
- C4: theme contrast on space changes; Electron Desktop's WebSocket auth path arrives with stack D.

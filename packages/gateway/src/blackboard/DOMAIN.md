# Blackboard domain (spec 2797)

Owns the owner's blackboard space, views and view versions, and the `home/shell/` mirror. Spec: `specs/2797-blackboard-views/spec.md`. Independent of Studio v2 (2773, 2791); every path, route and table uses the `blackboard` name.

## Source of truth

- Owner Postgres is canonical: `blackboard_space` (one row per owner), `blackboard_view`, `blackboard_view_version` (append only, cascades with its view), `blackboard_view_grant` (risky scopes the owner approved per view; cascades with its view), `blackboard_publication` (every page and gallery listing an owner published; a page row holds its last good HTML) and `blackboard_gallery_listing` (gallery packages on this machine).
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
| Trust prompts (`trust.ts`) | 256, 8 per owner; one per view and scope, one grant prompt per block | 10 minutes, swept every minute and on each use; past a cap the oldest resolves `expired` | `close()` clears them before the hub drains |
| Critic reviews (`critic.ts`) | one per owner, 64 owners reviewing | a second review for a reviewing owner is skipped, not queued; removed in `finally`; 20 s for render plus score | none needed: the review aborts with its turn |
| Publish tokens (`publish.ts`) | 256 | 5 minutes, swept every minute; spent on first use whether or not it matched; past the cap the oldest is dropped | `close()` clears them |
| Owner-made block builds (`owner-blocks.ts`) | one per owner, 64 owners building | removed when the build settles; staging directories older than an hour swept daily | the build process is killed at its own deadline |

## App OS operations (`ops/`)

`ops/index.ts` runs App OS operations for a view: known name and kind, strict input, then `ops/permissions.ts` (the caller's live view, else `not_found`; the scope must be one the view's sources or actions need, else `undeclared`; a risky scope needs the owner's grant for that view, else `approval_required` with the view's installation), then the handler, then the contract's output or event schema. Errors leave as App OS codes with fixed messages; the log gets the error name only. A view's scopes are computed by `ops/scopes.ts`, never stored. Backing modules: `apps.ts` `listApps`, the canonical Chat service (`chat/routes.ts`), the workspace session orchestrator and terminal event hub, the notification events store, the usage history reader, `projects.ts`, `worktree-manager.ts`, `git-log.ts`, the project manager's pull requests, the bridge file reads in `app-files/`, the cron service, the kernel memory store, the app table query engine (`app-db-query.ts`), the app gallery, app manifests with `app-capabilities/policy.ts`, and the blackboard service. Each is optional; without one its operations answer `unavailable`. `db.*` may name only tables of the apps in the view's own `apps` list, read from the stored view on every call (`denied` otherwise). `integrations.query`, `computers.*`, `runs.*` and `org.apps.list` have contracts but no backing module yet; `ops/unavailable.ts` names what each waits for. `APP_OS_WRITE_OPERATIONS` lists the operations a view may run only as actions, never as sources.

## View data (`sources.ts`, `transforms.ts`, `live.ts`)

`POST /api/blackboard/views/:id/data` (8 KB body) resolves only sources stored in the view, through `ops/`: write operations (`APP_OS_WRITE_OPERATIONS`) are never run as sources, `{{ state.x }}` and `{{ params.x }}` in inputs are filled first, and each source has its own 10 s timeout, so one slow source answers `unavailable` and the rest render (the timed-out call is not aborted; its result is dropped). Operation results are capped at 10,000 rows (marked `truncated`) and cached 30 s per view and input. Derived sources are transformed in the gateway, and every result is projected to the fields the view's bindings and their blocks name (`boundFields`). Live sources follow `/ws/blackboard` subscriptions: subscribe operations push `source.changed` as events arrive (Chat messages from the Chat outbox; notifications by a 15 s re-read inside the handler), calls are polled every 15 s and sent only when changed. `machineOwners` limits operations over the machine's own data to its owners; Chats and views stay per principal.

## Compose turns (`compose*.ts`)

`POST /api/blackboard/compose` (16 KB, owner from the shell, never an agent run's bearer) resolves the model route from the Provider V3 snapshot exactly as bots do (`compose-routing.ts`, `bots/route-resolver.ts`), checks the Matrix AI budget for funded routes, then admits the turn synchronously against the limits above and answers 202 with the turn id. A refusal (no route, no budget, limits) starts nothing, stores nothing and spends no rate slot. The turn runs either through the kernel (`runComposeKernelTurn`: the Agent SDK with only the eight blackboard tools, for the owner's own Anthropic key) or through the funded relay loop (`compose-funded.ts`: each request leased, queued in the funded admission queue and tagged `x-matrix-funded-claim-key: compose-<turnId>`, so the relay holds and settles it as it does for App AI and bots). Both register the same tool definitions from the turn's `BlackboardToolDeps` (`compose-workspace.ts`), resolved when the turn starts. Both get the same system prompt: the kernel's compose instructions plus the `matrix-blackboard` skill (`skills/matrix-blackboard/SKILL.md`, read once at startup; without the file, turns run on the instructions alone). On Auto, `composeWeight` reads the request before the turn: one selected node is light, a new app or a new block is strong, and `resolveComposeRoute` then picks a model of that tier on the same access source and runner when the snapshot marks one runnable, else the default.

Patches change only the turn's in-memory draft and stream as `compose.op`; `views_commit` writes the view and any staged space change in one transaction (`compose-commit.ts`), tagging the version with the turn id. A view the owner edited meanwhile is rebased once when the two touched different nodes (checked node by node after replaying the ops); otherwise the turn fails `view_changed` and the owner's edit stays. The first two commits that break a rule return the issues for repair; a third commits the valid part instead (`TurnDraft.keepValid`: blocks the turn added that still break a rule are dropped, blocks it changed are restored, and the summary ends "Left out: ..."), and fails `invalid` only when nothing valid is left. A taste-rule `override` the turn adds is a hard issue unless the owner's request asks for it (`compose-overrides.ts`, phrase rules per taste rule) and it carries the turn's id; the summary then ends "Set aside: ...". Sample rows reach the model only fenced as untrusted data. A stop or the 90 s clock (paused while a `views_ask` waits) aborts the model and drops the draft; a stop that arrives during the commit transaction waits for its outcome. A question unanswered for 2 minutes stops the turn as `waiting` and keeps its draft 10 minutes; an answer in that time resumes it. `blackboard_compose_turn` keeps one row per turn; startup marks rows left `running` or `waiting` as `failed` (`restarted`).

## Actions and trust prompts (`action-routes.ts`, `trust.ts`)

`POST /api/blackboard/views/:id/actions` (8 KB) runs one action stored on a node of the owner's view: the body names `nodeId` and `event` and may fill `row`, `state` and `params` templates; host ops (`view.open`, `view.back`, `state.set`, `toast`) and anything not stored are 400. It runs through `ops/` like a source. When the action's risky scope is not yet granted for the view, nothing runs: the trust broker sends `{ type: "trust.request", request: { kind: "permission", id, view, scope } }` to every shell of the owner, and the route answers 202 `{ ok: false, code: "approval_required", trustId }`. The host draws the prompt and words the risk from its own copy of `APP_OS_SCOPES`. The answer is accepted only as a `trust.answer` frame (`{ id, answer: { kind: "permission", decision: "approve" | "deny" } }`) on that owner's own `/ws/blackboard` connection, never over HTTP, so neither a view nor an owner-made block can answer it. Approve calls `ViewPermissions.grant` (scope and installation must still match the view) and then runs the held action once; deny, expiry and a grant that no longer matches grant nothing. Every outcome is broadcast as `{ type: "trust.resolved", id, outcome: "approved" | "denied" | "expired" }`; a prompt leaves the registry before any await, so it resolves once. A shell that connects later gets the open prompts after `ready`.

## Owner-made blocks (`owner-blocks.ts`, `owner-block-store.ts`, `owner-block-routes.ts`)

`blackboard_owner_block` (one row per block, slug unique across owners) is the source of truth for a block's owner, manifest, revision and approved bridge powers; the bundle is the hidden Vite app at `home/apps/block-<slug>`. `blocks_create` validates the manifest, scaffolds it with the kernel's `scaffoldOwnerBlock` into `system/blackboard/builds/`, builds it with `BuildOrchestrator` (120 s), checks `dist/` is at most 2 MB with no links, moves it into place and records the revision in one statement that also enforces 100 blocks per owner. If recording fails the old bundle is put back; the view is never touched, so a failed build leaves it unchanged. A turn may build twice (one retry with the build error, paths stripped). A rebuild keeps only approvals the new manifest still asks for; a gallery import starts with none. A block's manifest scopes join the scope list of every view that uses it (`requiredViewScopes`). Grant prompts (`POST /owner-blocks/:slug/grants`, 1 KB) go through the trust broker as `{ kind: "grant", block, capabilities }` and apply at the revision the owner saw. The daily sweep removes blocks unused for 30 days that no live view and no stored revision names, unlinking links without following them. Every change broadcasts `{ type: "blocks.changed" }`.

## Design critic (`render.ts`, `critic.ts`, `critic-scorer.ts`, `compose-critic.ts`)

After a turn's first commit, the committed view (read back from Postgres, so a rebased commit is what is judged) is drawn as static HTML by `render.ts`: no script, a `default-src 'none'` CSP, every string escaped, theme tokens as CSS variables, and no owner data (bindings draw as placeholders). The gateway runtime has no headless browser, so a `ViewScreenshotter` is an optional dependency; without one the model reads the HTML. The rubric (hierarchy, density, alignment, answers the request; 1 to 5 each) passes at a mean of 3.5 with no criterion below 3. The review runs on the turn's own route only when the Provider V3 snapshot marks that model `vision` and the scorer can call its runner: today the funded relay (`createFundedCriticScorer`, leased, admission-queued and claimed as `compose-<turnId>`). Owner-key turns run through the Agent SDK and are not reviewed yet. The turn clock pauses during the review. Below the bar the draft restarts from the committed revision and `views_commit` answers `{ ok, revision, critique, next }`; the kernel may patch and commit once more (mutation ids tagged `_pass2`). There is exactly one pass. The first commit is held and is the result when the pass saves nothing, is stopped, times out or fails; subscribers hear of the first commit only when the turn ends, so a shell never draws the pass's ops twice. A busy, failed or timed-out review is logged and the turn ends as composed.

## Publishing (`publish.ts`, `publish-package.ts`, `publish-store.ts`, `publish-routes.ts`)

Routes (owner only, gate, Zod params and bodies, fixed errors): `POST /views/:id/publish` (4 KB, `{ visibility: "link" | "gallery", refreshMinutes? >= 60, confirmToken? }`), `POST /space/publish` and `POST /blocks/:type/publish` (4 KB, gallery only), `GET /publications`, `DELETE /publications/:id` (1 KB, `{}`), `GET /gallery/:id` (re-validated preview) and `POST /gallery/:id/import` (1 KB, `{}`).

A publish without `confirmToken` prepares everything (view, theme check, public data, package) and opens a host prompt through the trust broker: `{ kind: "publish", title, destination, sources, sample, risky }`. Nothing leaves. The owner's approve on their own socket mints a one-time token bound to owner, target, destination and the revision shown, sent only in `trust.resolved` to that owner. The second request carries it; a forged, spent, expired or mismatched token is 403. So the kernel or a view can at most open the prompt.

matrix.page (views only): only sources marked `public: true` are resolved, through the normal source resolver as the owner; the page is `render.ts` HTML (no script, `default-src 'none'`). A space theme that fails contrast is refused, override or not. `savePage` runs under a per-owner advisory transaction lock and checks the 10-page cap inside its insert, so two publishes cannot both take the tenth; a republish updates the live row. The page store is canonical and `serve(id)` is what a host reads; takedown nulls the HTML and stops `serve` in one statement, then tells the host (a failure there is logged; the store no longer serves it). The refresh timer (every 5 minutes, ten pages a run) re-renders pages due by their own interval (at least 60 minutes), pushes to the host first and records the new HTML only after; three failures in a row pause the page, keep the last good HTML serving and send `publication.paused` to the owner.

Gallery: views, spaces (up to 50 views) and owner-made blocks as packages of at most 512 KB. A package holds specs without `state`, the space theme and composer, and the manifest and `src/Block.jsx` of every owner-made block the views use (read without following links, 256 KB cap); no source result ever enters one. A republish replaces the owner's listing and withdraws the old one; takedown withdraws it, and copies others imported stay theirs.

Import trusts nothing: views get new ids (exact references to old ids, such as `view.open` inputs, are rewritten), `state` and every taste-rule override are removed, each view is parsed and checked by the importer's validator, every owner-made block a view names must travel with it, and a space theme loses its override and must pass contrast. A failing package is 400 with the rules it broke. Otherwise the host import prompt shows the risky scopes, the apps whose tables the views read and the block powers asked for (they start ungranted); approve installs: blocks build first as `origin: "gallery"` (an import that names a block the owner already has is refused), then every view and the space's home, theme and composer in one transaction. Risky scopes are not granted by an import; each asks on first use. A block built before a failed view transaction stays as an unused block and is swept after 30 days.

Not here yet: a matrix.page host. `PageHost` is the interface the platform must implement (accept a page's HTML, remove it, serve `https://matrix.page/...`); without one, page publishing answers 503. The gallery is this machine's (`PostgresGalleryStore`); a platform-wide gallery implements `GalleryStore`. Takedown from Versions in the shell, a list of publications in the shell, and a kernel tool that prepares a publish are later layers.

## Space changes and contrast (`space-theme.ts`)

Every theme written to the space is resolved and checked for contrast first (`@matrix-os/blocks/theme-check`). A failing theme is refused (`rule: "contrast"`) unless it carries `override: [{ rule: "contrast" }]`. From a compose turn (`space_patch`) the override must carry the turn's id and the owner's words in that turn must ask for low contrast; an override saved earlier stays valid only while the theme is unchanged. The owner's own `PATCH /space` may set it without a turn. A kept override always returns `warning` (and a compose summary ends "Set aside: contrast. Some text in this theme may be hard to read").

## Starter spaces (`starters.ts`, `starter-routes.ts`)

Starters (Desktop, Canvas, Daybook, Orbit) are OS-owned templates in `home/shell-templates/<id>/`: `space.json` (name, summary, theme, composer, home file) and the home view without an id. Template sync manages that folder; it never writes `home/shell/`. `POST /api/blackboard/starters/:id` (1 KB, `{ mutationId }`, id from a fixed list) reads the template fresh from the owner's home (symlinked folders and files over the view cap refused), then in one transaction that holds the space row creates the home view as the owner (revision 1, `forked_from = starter:<id>`, validated like any owner write) and patches the space's home, theme and composer with the same mutation id, so a retry changes nothing and a refused space change rolls the view back. A missing or broken template answers 503, never 404. The service then broadcasts `view.created` and `space.patched` and mirrors.

## Built-in views (`builtins.ts`)

Chats (`kind: chat`) and Settings (`kind: os`) are views, one each per owner, made from `home/shell-templates/<id>.json` on first use: `POST /api/blackboard/builtins/:id` (1 KB, body `{}`, id from a fixed list) returns the owner's live copy (`forked_from = builtin:<id>`) or creates it, in a transaction holding the space row; a unique partial index on live built-in copies backs that up, and a racing loser returns the winner's copy. It never changes home. A soft-deleted copy is not reused. Settings' credential and money sections (account, security, billing, AI providers and keys, recovery) are never part of the view: the shell's host draws them and leaves out any view node that names one. The Chats view's open Chat is `state.chat`: its thread source is `chats.stream` with `{{ state.chat }}`, and its `chats.send` action is how the shell's composer sends into it (the action route, so the view's scopes and the trust prompt apply).

Every save that changes a followed view's sources or state restarts its live sources (`LiveSources.restart`, called through `BlackboardService.onViewSaved`), so a stream reading `{{ state.x }}` follows the new value. Saves that change neither leave streams running.

## Suggested apps (`suggested.ts`) and host ops

Notes, Tasks, Inbox, Agent board and Money are gallery specs in the OS-owned `home/shell-templates/suggested/<id>.json`, made only of built-in blocks and App OS operations (Notes and Tasks read the `notes` and `todo` app tables, Money the spec's `money.expenses` shape). `POST /api/blackboard/suggested/:id` (1 KB, `{ mutationId }`, id from a fixed list) reads the spec fresh, then in one transaction holding the space row returns the owner's live copy (`forked_from = suggested:<id>`) or creates it as the owner, validated like any owner write, and makes it home when the space has none. It answers `{ viewId, created, home }`; a missing template is 503.

Host ops (`view.open`, `view.back`, `state.set`, `toast`) run in the shell (`shell/src/blackboard/host/host-ops.ts`), never through the actions route: the shell fills the node's stored action with the event, checks it against bounded schemas (view ids of the owner's space only, at most 16 scalar state keys in 4 KB, a 120-character toast without control characters), then moves between views with a back stack, saves state as an owner edit to the view, or draws the toast in the host. App OS actions carry the view's current state, so `{{ state.x }}` reads a `state.set` the owner made a moment ago.

## Deferred to later layers

- Write-triggered re-fetch of sources reading the same table.
- `view.open` params: a host op may name `params`, but the opened view's sources do not read `{{ params.x }}` from it yet.
- Email and Slack in the suggested Inbox: `integrations.query` answers `unavailable` until integrations have per-service scopes, so Inbox shows notifications and Chats waiting on the owner.
- The suggested apps are copied as written: the kernel adapting a gallery spec to the owner's own tables (for example Money onto `expense-tracker`) is a compose turn the owner asks for.
- Per-subscriber state for live sources: a live stream follows the view's saved state, so the Chat a shell opens is saved into the view (one owner revision per Chat opened).
- Space history: the space has a revision but no version rows, so the composer's Undo of a theme or composer change writes the earlier settings back from the shell. A turn that created a view offers no Undo (there is no earlier revision); Versions and delete remain.
- T068: a live run of `tests/blackboard-evals` (run by hand, see `run.eval.ts`) on the managed route and one own-subscription route, then the confirmed numbers in plan.md.
- `right-chart` in the validator: the skill teaches chart choice and the evals score it, but the validator does not check it until it can see data shapes per period and part.
- Compose on Bedrock-backed Matrix AI models (their relay accepts only streamed chat completions) and on harness routes (ChatGPT plan, Claude login, Pi, OpenCode, Hermes).
- Rung 4 (forking a built-in, `forkedFrom` switching every use in one revision) and block versions in Versions.
- Electron Desktop's WebSocket auth path arrives with stack D.

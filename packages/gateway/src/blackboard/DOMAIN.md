# Blackboard domain (spec 2797)

Owns the owner's blackboard space, views and view versions, and the `home/shell/` mirror. Spec: `specs/2797-blackboard-views/spec.md`. Independent of Studio v2 (2773, 2791); every path, route and table uses the `blackboard` name.

## Source of truth

- Owner Postgres is canonical: `blackboard_space` (one row per owner), `blackboard_view`, `blackboard_view_version` (append only, cascades with its view).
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

## Deferred to later layers

- B: compose routes and turns, `blackboard_compose_turn`, data sources (`POST /views/:id/data`) and their cache, publishing routes.
- C4: theme contrast on space changes; Electron Desktop's WebSocket auth path arrives with stack D.

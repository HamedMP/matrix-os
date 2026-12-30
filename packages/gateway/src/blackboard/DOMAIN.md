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

## Deferred to later layers

- A6: routes, `/ws/blackboard`, the validator's design rules, the flag client, the startup module that schedules `purgeDeletedViews()` daily and calls `sync()` after commits, and the in-memory registries (source cache, WebSocket subscribers), which get their caps and sweeps here.
- B3: `blackboard_compose_turn` and the compose-turn registry.

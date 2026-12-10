# Attention shelves: snooze, settle, Archive (server state)

ENG-756. Hamed 14:3x research decisions; Figma 97.7 (3610:2) sidebar shelves, 97.9 (3620:2) Inbox. Contract:
`packages/contracts/src/studio/attention.ts`, ops `packages/contracts/src/public-api/domains/studio-attention.ts`.
UI: fid-shell (sidebar shelves, Inbox tabs Snoozed / Settled today / Archive, settle footer).

## Goal

The owner can put a chat, terminal or agent out of the way and get it back, on every surface:

- **Snooze** until a time (presets resolve on the client) or until the agent replies. Hidden until it wakes.
- **Settle**: a done item leaves the Done shelf on visit, on PR merge, or after 7 idle days. New activity after the
  settle shows it again; nothing is lost.
- **Archive**: separate from settle, reversible, never cleared by a send or new work. Only `unarchive` clears it.
- **Undo** for each change; **paged history** for Settled and Archive.

## Behavior

- One item key per computer and item: chat id, terminal `TerminalRef` plus incarnation (a new program in a reused tab
  is a new item), agent node id.
- This Computer and SSH terminals from Electron's local engine have no `tws_`/`tt_` ids: `native-terminal` keys them
  by computer (`local` or `ssh:<name>`) and native address (`t7`, `vps/t7`). Herdr reports no incarnation, so a
  reused address inherits the shelf state.
- `applyAttentionAction` is the only write rule. No-ops (a repeat visit with no new activity, archiving an archived
  item) write nothing and record no history.
- `effectiveAttention` is the only placement rule: archived > snoozed > settled; needs-you, failed and working never
  settle. Automatic settles (`pr-merged`, `idle`) are derived. When a client sees `settleUnstored`, it calls `settle`
  with that reason and the item's `activityAt` so the settle lands in history. The call is idempotent.
- Archived counts per scope come from scope tags (`project:<id>`, `computer:<id>`, `space:<id>`, at most 4) that the
  client writes with the change, so the server never needs the sidebar grouping.

## Ops (platform, owner from session, `grantableTo: []`)

| Op | Scope | Notes |
| --- | --- | --- |
| `studio.attention.get {items ≤500}` | read | Stored states only; missing = default |
| `studio.attention.list {shelf, scope?, since?, cursor?, limit ≤100}` | read | Snoozed soonest first, Settled/Archive newest first; keyset cursor |
| `studio.attention.counts {}` | read | Archived per scope tag (500 largest), totals |
| `studio.attention.set {item, action, scopes?}` | write | Returns `{state, eventId}`; `eventId` null on a no-op |
| `studio.attention.undo {eventId}` | write | Restores the before-state only while the item is still at that event's revision; else `conflict` |

## Security

- Auth: platform session or owner token, the same admission as `studio.ui.*`. The owner comes from the principal and
  every query filters `owner = principal`. Unknown or another owner's `eventId` answers `not_found`, never a
  cross-owner read.
- Input: strict Zod at the op boundary (ids match the existing tab, workspace, incarnation and node-id rules; ISO
  times; at most 4 bounded scope tags; at most 500 items per get; at most 100 per page; cursor is base64url and at
  most 1024 chars, decoded and revalidated). No path or SQL is built from input.
- Errors: generic codes (`invalid_request`, `conflict`, `not_found`, `unavailable`); database errors are logged
  server-side only.

## Persistence (platform Postgres, Kysely, scope `studio-attention`)

- `studio_attention_items` (owner, item_key PK; item jsonb; snooze, settle and archive columns; scopes text[];
  revision; updated_at). Partial indexes on (owner, settled_at DESC), (owner, archived_at DESC) and
  (owner, snoozed_at) where each is set.
- `studio_attention_events` (id uuid PK, owner, item_key, before jsonb, after_revision, created_at). Used for undo.
- `set`: one transaction. Lock the row (`SELECT … FOR UPDATE`, or an insert with `ON CONFLICT DO NOTHING`), apply
  the rule, then `UPDATE … WHERE revision = :base`, insert the event, and prune events. `undo` locks the row, checks
  `revision = after_revision`, and restores `before` with a new revision and a new event.
- Bounds: 20,000 items per owner (`set` on a new item past the cap answers `invalid_request`). Events are kept for 30
  days, at most 2,000 per owner, pruned in the same transaction.
- Startup: registered in `run-migrations.ts` with its own scope and revision. The schema baselines
  (`platform-schema-baseline.json`, `expectedScopes`) are updated in the same change, coordinated with WS-15.

## Failure modes

- Concurrent writes to the same item serialize on the row lock. A lost race re-reads and reapplies; it never
  overwrites a newer state.
- An undo after a newer change answers `conflict`; the client refetches.
- Platform unavailable: clients keep the last good states and place items from facts alone (nothing snoozed,
  settled or archived shows as live). Nothing is hidden by stale state.
- Derived settles that no client has rendered yet are absent from Settled history until a surface renders the item.
  A gateway-side settler that does not wait for a surface is a follow-up.

## Deferred

- Realtime push of `studio.attention.changed` to other surfaces. For launch, clients refetch on focus and after
  their own writes.
- Gateway-side PR-merge and idle settler.
- CLI verbs (`matrix attention …`).

## Acceptance

- Contract tests: `tests/contracts/studio-attention.test.ts`.
- Platform tests: owner isolation, set and undo with the revision guard, idempotent visit, list ordering and paging,
  counts per scope, caps and pruning, concurrent set.
- fid-shell wires the sidebar and Inbox; QA on :3890 covers snooze, wake, settle on visit, archive, unarchive and undo.

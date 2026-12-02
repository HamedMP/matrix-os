# Desktop Chat improvements (ENG-461)

## Source and decisions

- [Requester message and six screenshots](https://matrixos.slack.com/archives/C0C3ZFXQ83W/p1792424251016989)
- [Desktop design section](https://www.figma.com/design/USFVlYYFZ3WKJBAzFZSceC/Desktop-app?node-id=2343-13253)
- Both Electron and Web Desktop have parity. Browser redesign is deferred; Electron Browser access remains.
- A project chat appears in its project and in its status group. Each placement references the same chat ID and state.
- Archive preserves history until confirmed permanent deletion. Its notice lasts six seconds; the latest archive remains undoable for the current account/runtime until replaced by another lifecycle action.
- Archive selections and open delete confirmations expire when another action refreshes the list. Only failed targets from the page's own action survive its immediate refresh for retry. Permanent-delete confirmation lists chat titles.
- Side chat is a saved owner-scoped child conversation. It reads the latest committed main context and its own transcript, and can only answer without tools or writes. Sending an answer to main fills an editable draft.
- Closing an active Terminal tab confirms, then stops the associated session.

## Gateway contracts

`DELETE /api/chats/:chatId/archived?clientRequestId=...&baseRevision=...` is an owner-authenticated archive-only deletion. It validates the chat ID, bounded request ID and integer revision, applies the existing DELETE body limit, and checks archived lifecycle plus revision under the same row lock/transaction as tombstone creation and deletion. A concurrent restore or changed revision returns a safe 409 without deleting data; owner mismatch returns 404. Idempotent retries keep existing tombstone behavior. Both desktop clients use this dedicated path for archive deletion; older gateways return 404 and clients never fall back to unconditional deletion. No new storage, background resource or permission is introduced.

| Route | Authentication | Public | Failure/recovery |
| --- | --- | --- | --- |
| `DELETE /api/chats/:chatId/archived` | Existing verified gateway principal and owner-scoped repository | No | Validation 400, owner 404, revision/lifecycle conflict 409; reload archives and confirm the current selection |

1. Authenticated `PATCH /api/chats/:chatId/lifecycle` accepts `{lifecycle, baseRevision}`. The owner and revision are checked in the write transaction. Archive rejects active runs; restore preserves history. Commit emits a navigation event. `archived_at` is set on archive and cleared on restore.
2. Authenticated `POST /api/projects/:projectId/chats/archive` operates transactionally on the owner's active chats in that project. It skips chats with active runs and returns archived and skipped counts and IDs for Undo. Revision changes and events follow committed writes.
3. Group/project navigation uses independently cursor-paged owner-scoped queries. Each status group starts with 10 rows, project groups with 5, and Show more requests 20. Counts are returned independently of loaded rows; no 1,000-chat cap controls discoverability.
4. Search covers titles and committed message text across all owner chats and accepts an active or archived lifecycle filter. Archived browse orders by archive time. The response is bounded and paginated.
5. Side-chat creation and turns validate owner and source chat. The server, rather than a client permission setting, enforces a read-only execution policy with no mutating tools. Side chats remain absent from ordinary navigation and search.

## Repository extraction

`packages/gateway/src/chat/repository.ts` already exceeds 1,000 lines. Keep the public repository facade stable while moving lifecycle, bulk archive, and navigation/search SQL into focused modules with the same transaction owner and database dependency. Move new archive/search assertions out of the existing oversized `tests/gateway/chat-repository.test.ts` into focused test files with shared fixtures. Finish this extraction before merge so ownership and review boundaries are clear.

## Security and wiring

Side-chat requests retain the original Electron account/credential generation and runtime. The shared panel checks its active session immediately after child-chat creation; its native transport pins the runtime and supplies a non-secret session fence. Before injecting credentials or forwarding request bytes, the trusted core rejects a changed/signed-out session or gateway origin and strips the fence from allowed requests. Session-bound requests reject redirects. Production-boundary tests hold creation/network dispatch open across account and runtime switches and verify no question reaches the replacement runtime. Renderer network setup in the existing large main entrypoint is an extraction boundary before further growth.

| Route | Method | Authentication and authorization | Public |
| --- | --- | --- | --- |
| `/api/chats/:chatId/lifecycle` | PATCH | Gateway verified principal; personal chat owner; matching revision; archive excludes active runs | No |
| `/api/projects/:projectId/chats/archive` | POST | Gateway verified principal; only that owner's project chats; active runs skipped | No |
| `/api/chat-navigation/page` | GET | Gateway verified principal; owner-scoped status/project query | No |
| `/api/chats/search` | GET | Gateway verified principal; owner-scoped title and committed-message search | No |
| `/api/chats/:chatId/side-chat` | GET, POST | Gateway verified principal; main-chat owner | No |
| `/api/chats/:chatId/side-chat/turns` | POST | Gateway verified principal; main-chat and side-thread owner | No |
| `/api/chats/:chatId` | DELETE | Existing verified-principal and owner check; explicit UI confirmation | No |

The Gateway derives owner ID from its verified request principal, never from request fields. Zod validates route IDs, lifecycle values, revisions, page group and limit, search text and cursor, and side-chat text and request IDs at the boundary. Mutations use Hono `bodyLimit`; cursor pages and search results are capped at 100, side-chat prompts and transcripts are bounded, and the generation call has a 90-second abort signal. The side-chat generator receives an empty tool set and denies tool calls server-side; its transcript is stored separately from main-chat messages. Failed provider calls return a generic client error and release the side-thread lease.

Side-chat crash recovery uses the persisted two-minute lease. If Gateway stops before saving the answer, PostgreSQL rolls back any unfinished transaction; the committed transcript stays intact and the lease becomes reclaimable after its stored `busy_until` deadline. Requests during that interval return busy. Recovery does not resume generation automatically: retrying an unfinished request after expiry can repeat generation and its provider cost. The user/assistant message pair and lease release commit together. Retrying a completed `clientRequestId` returns the saved transcript without another generation or duplicate messages, including when the response was lost after commit; a newly assigned request ID is a new turn.

The chat routes mount inside the authenticated Gateway app; navigation paging uses the registered chat navigation repository, and side-chat routes resolve their repository and generator when the server registers them. Archive and bulk archive commit their writes and outbox notifications in a transaction. The clients refresh navigation only after successful mutations; a pending Undo uses the returned post-archive revision. Search cursors bind the query and filters and use stable `(updated_at, id)` ordering.

## UI behavior

- Archive feedback stays at the bottom-right inside its Chat window, including when that window moves, resizes, or is on Web Canvas. It must escape the clipped Chat sidebar without escaping the owning window.
- On Electron Desktop, Web Desktop, and Web Canvas, Ctrl-Z or Command-Z outside an editor opens **Undo archive?** for the latest completed archive. Name the chat or number of chats. **Cancel** and Escape keep the archive; **Undo archive** restores it using the returned revision. Keep normal text/editor/Terminal undo and redo shortcuts. Ignore inactive windows, repeats, composition, and other open modal/menu workflows. The toast's existing Undo button stays a direct action.
- Center the Undo confirmation inside the owning Chat app and confine its blur/dimming to that app's bounds. Keep the desktop, dock, and other apps visually clear. Preserve native modal focus handling and Escape dismissal, and update the bounds when Chat resizes.
- Keep keyboard Undo after the notice fades and while confirmation is open. Account/runtime changes invalidate pending confirmations. Prevent duplicate restore requests, retain failed/uncompleted restores for retry, and never replay them against a replacement account/runtime.
- The web shell's global Edit Undo handler must offer Ctrl-Z / Command-Z to active Chat before running its fallback command. This routing must work regardless of listener mount order, preserve editor Undo, and leave inactive chats unclaimed.
- Native Mobile is unchanged: these controls belong to desktop Chat. Web Mobile keeps its existing touch archive workflow. Shared notification placement remains inside its Chat surface.
- The requester chose an **Archived** category directly below **Done**, using the same heading style as **Needs you**, **Working**, and **Done**. On Electron Desktop, Web Desktop and Web Canvas it stays collapsed in the scrolling list; clicking opens the existing Archived chats screen instead of expanding inline. Indicate when that page is active. Keep Search → Archived and the temporary **View archived** toast action. Desktop-only navigation does not add a category to the phone drawer.
- Keep new archive presentation and keyboard handling in focused shared modules. `ChatApp.tsx` only supplies its active state and window anchor to the existing history hook; extract its main-content/header composition before adding further behavior to that 1,000+ line container.
- Both desktops show Projects plus Needs you, Working, Done; Electron's existing shared/Drive access and Web's organization Drive Projects remain accessible.
- Row actions respect active-run restrictions. Archived list supports multi-select Restore and confirmed Delete. Project Archive all reports skipped running chats.
- Right panel tabs: Files, Terminal, Side chat. Files show tree above a full-width preview separated by a draggable horizontal divider. Panel layout is saved per verified user, runtime, and chat. Width is 240–820 px, main chat is at least 360 px, drag under 192 px closes, double-click resets to 400 px.
- Terminal tab close stops its session after active-session confirmation. Side chat transcript persists and Send to main inserts an editable composer draft.
- File browsing and message previews use the active run's checkout, or the latest committed run when idle. A shared canonical scope selector preserves the worktree ID and rejects missing active-run or mismatched-project roots; Gateway ownership checks remain authoritative.

## Verification

- Archive feedback regressions exercise real renderer components and DOM keyboard events: window-local toast placement, Ctrl/Command confirmation/cancel/restore, post-dismissal Undo, editor/Terminal exclusion, inactive-window isolation, duplicate requests, partial failures, account/runtime invalidation, and direct access from the collapsed Archived category below Done without Search or a toast. Gateway responses are deterministic fixtures; these tests do not qualify deployed UI or native event delivery.
- The required Linux Electron archive flow must first observe the archived gateway lifecycle, then assert the toast, Chat-bounded confirmation with a transparent global backdrop, Cancel preserving archive, and confirmed Undo restoring the chat. Sidebar ordering checks must include Archived immediately after Done.
- Collect live screenshots and a short recording for Electron Desktop, Web Desktop, and Web Canvas before review-readiness. Keep missing preview/native access explicit. Update public archive instructions in a separate `FinnaAI/matrix-os-site` documentation PR. Stakeholder review of these UX changes is recommended; the requester has already authorized the toast and keyboard work, so this recommendation adds no approval gate.
- For the archive feedback follow-up (PR #3850), the requester authorized the local Electron build and existing local gateway for screenshots/recordings, and explicitly deferred the help-site update because site-repository access is unavailable. Label this local Electron evidence; it does not establish live web-surface parity.
- Red/green production-boundary tests cover owner isolation, revision conflicts, active runs, bulk skip/Undo, search beyond 1,000 chats, independent paging, duplicate placements, read-only side-chat policy, and terminal close.
- Publish the separate public documentation PR in `FinnaAI/matrix-os-site` under `content/docs/`, covering archive, search, and Side chat instructions: [site PR #354](https://github.com/FinnaAI/matrix-os-site/pull/354).
- Validate the approved local runtime in Electron and Web Desktop at normal and narrow widths in light and dark themes. Attach distinct captures for both surfaces to every existing PR, with exact commit/build and fixture limitations. Per requester instruction, prepare the review message here for the requester to copy; send nothing to Slack.
- CI and Greptile must pass before merge. Product/design/engineering owners should review the substantial behavior and visual changes.

### Native stack CI reconciliation

CI consumes main’s shared immutable review-base output. Before the PR Size scanner runs, the stack guard independently verifies the live PR head and parent, the checked-out head, and exact equality with that shared review base. Missing, stale or inconsistent metadata fails closed. Real-Git process tests retain individual-layer sizing, standalone sizing, oversized-layer rejection and API failures, plus a regression for disagreement between the shared output and live parent. This preserves main’s CI producer/consumer contract and the stricter stack-layer guard together.

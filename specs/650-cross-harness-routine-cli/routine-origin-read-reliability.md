# Source Chat read reliability

Follow-up to ENG-93 and the shared source Chat approval/receipt renderer. No new UI, source permission, schedule approval policy, database migration or provider routing.

## Scope and trigger

An ordinary private Chat can query its source view before it has a scheduled task. Web and Electron previously polled once every five seconds, including when a Chat had no schedule. The active eligible private Chat now shares the canonical Chat event connection it already uses for messages and history. A failed speculative read stays quiet in ordinary Web and Electron Chat until scheduling context is known. Native Mobile shows read failures so the user can retry from the conversation.

## Interfaces

Web and Electron pass their existing event source to `useRoutineOrigin`. A successful authenticated `GET /api/chats/:chatId/routine-origin?timeline=3` carries the same JSON as timeline 2 and signals that the Gateway publishes original-Chat approval events. If a Gateway rejects the new version with HTTP 400, the client remembers that rejection and negotiates an older version. The bounded compatibility poll begins after the first valid legacy response. The explicit browser review and Native Mobile clients retain their existing read paths. Native Mobile opts into read errors with `reportReadErrors: true` so its existing refresh control appears even before the first successful response. Decisions still use the canonical interaction revision through the existing POST alias.

## Read and decision contracts

- Current Web and Electron Chat make an initial read when the Chat becomes eligible. A matching approval change, delivered schedule receipt, or canonical replay invalidation requests another authoritative read. The client retains a trailing read if a change lands during another read, a decision, or the minimum five-second spacing. Model token updates and changes in another Chat do not trigger a read.
- The Gateway commits the original-Chat invalidation with the canonical approval request, decision, expiry, or cancellation. It uses the accepted request ledger and the active owner-private source Chat. The source notification contains no approval content or execution identifiers. The existing receipt event carries the committed output in canonical Chat order.
- On reconnect, the shared stream coalesces replay or a cursor gap into one refresh. The same read budget applies to replay and live events.
- HTTP 429 starts a sixty-second cooldown, matching the Gateway's existing per-owner read window. Revision changes, manual refresh and post-decision reconciliation cannot bypass that cooldown. Do not raise the server quota to conceal excessive frontend reads.
- A user refresh or one post-decision reconciliation may read sooner than the ordinary poll when no rate-limit cooldown applies. No failed or timed-out decision is automatically resubmitted.
- Discard private view/decision state when owner, Computer, transport or Chat authority changes. Unmount cancels work. A temporary eligibility change cannot reset the same authority's rate-limit cooldown. Callers must pass a stable authority identity; wrapping it in an object keyed by eligibility would defeat this separation.

## Errors and cases

| Case | Required behavior |
| --- | --- |
| Initial speculative read or version negotiation hits a temporary failure | Keep ordinary Chat free of schedule warnings and retry using the event-read backoff. A legacy Gateway can recover from timeline 3 returning 400 followed by timeline 2 returning 503, then start the poll after timeline 2 succeeds. |
| Native Mobile fails to read before discovering a schedule | Show the existing alert and Refresh scheduled tasks. A successful read clears the alert. An initial HTTP 404 from a Gateway without the endpoint stays quiet. The 429 cooldown still limits refresh requests. |
| Explicit browser approval review initially returns 404, 429 or 503 | Show the existing actionable error and refresh control; do not leave the named review loading indefinitely. |
| Previously observed scheduled task/approval becomes unavailable | Keep explicit schedule-state feedback and prevent stale approval actions. |
| Decision outcome is uncertain | Preserve uncertainty; reconcile the same interaction without blindly repeating its mutation. |
| Event-triggered read hits a temporary server or network failure | Keep the refresh pending with exponential backoff from five to sixty seconds. A successful read, permanent failure, or scope change stops the retry. |
| Electron HTTP headers arrive but reading the response body fails | Surface the transport category for disconnects and timeouts so a pending approval read can retry. A completed body with malformed JSON is a response error. |
| Read returns 429 | Wait for cooldown, then make a recovery read without waiting for another event. |
| Scope changes during an in-flight request | Ignore the old response and expose no old private data. |

## Regression boundaries

Tests exercise the production read client, hook, rendered Web Chat and built Electron Chat with schema-valid HTTP/SSE fixtures. They cover a quiet idle Chat, the first approval after a truncated HTTP response, legacy negotiation after a temporary failure, resolution and ordering, cooldown, and reconnect. Native Mobile component and transport tests verify first-read error recovery, oversized responses, the missing-endpoint exception, and 429 cooldown. The real PostgreSQL suite exercises transactional approval creation and changes, private source associations and receipt delivery. Provider invocation, approvals and result reconciliation retain their existing Gateway paths.

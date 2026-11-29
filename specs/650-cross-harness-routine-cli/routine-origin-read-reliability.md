# Source Chat read reliability

Follow-up to ENG-93 and the shared source Chat approval/receipt renderer. No new UI, source permission, schedule approval policy, database migration or provider routing.

## Scope and trigger

An ordinary private Chat can query its source view before it has a scheduled task. Both Web and Electron advance the hook's revision on selected-Chat `bot.*` and `interaction.*` events. Restarting an immediate-read effect on each revision bypasses the nominal five-second polling interval. A failed speculative read must not make ordinary Chat appear blocked by scheduling.

## Interfaces

The shared hook accepts `useRoutineOrigin({ client, chatId, eligible, revision, identity, requiredReview = false })`. The named browser review page sets `requiredReview: true` because its route already identifies a specific approval. Ordinary Chat callers retain the speculative default. `GET /api/chats/:chatId/routine-origin?timeline=2` is unchanged; decisions still use the canonical interaction revision through the existing POST alias.

## Read and decision contracts

- The five-second automatic poll remains active independently of revision updates. Bursts of revisions cannot initiate automatic reads more often than that cadence; overlapping ordinary reads are coalesced.
- HTTP 429 starts a sixty-second cooldown, matching the Gateway's existing per-owner read window. Revision changes, manual refresh and post-decision reconciliation cannot bypass that cooldown. Do not raise the server quota to conceal excessive frontend reads.
- A user refresh or one post-decision reconciliation may read sooner than the ordinary poll when no rate-limit cooldown applies. No failed or timed-out decision is automatically resubmitted.
- Discard private view/decision state when owner, Computer, transport or Chat authority changes. Unmount cancels work. A temporary eligibility change cannot reset the same authority's rate-limit cooldown. Callers must pass a stable authority identity; wrapping it in an object keyed by eligibility would defeat this separation.

## Errors and cases

| Case | Required behavior |
| --- | --- |
| Initial/previously empty speculative source read fails | Keep ordinary Chat free of schedule warnings; later reads may discover real approvals. |
| Explicit browser approval review initially returns 404, 429 or 503 | Show the existing actionable error and refresh control; do not leave the named review loading indefinitely. |
| Previously observed scheduled task/approval becomes unavailable | Keep explicit schedule-state feedback and prevent stale approval actions. |
| Decision outcome is uncertain | Preserve uncertainty; reconcile the same interaction without blindly repeating its mutation. |
| Read returns 429 | Wait for cooldown, then recover through an authoritative read. |
| Scope changes during an in-flight request | Ignore the old response and expose no old private data. |

## Regression boundaries

Tests mount the production hook/renderer with the real routine client. Replay completed reads interleaved with rapid revision updates, so overlap suppression alone cannot hide the failure. Assert bounded GET counts, cooldown behavior and recovery, quiet speculative failures, stale real-approval safety, uncertain decisions and identity cancellation. Exercise the Electron wrapper's eligibility transitions and the built Electron Chat's real SSE event consumer, so a hook-only test cannot hide a caller identity reset.

## Wrong and correct

Wrong: treat each Bot event as a new polling lifecycle, then show every probe failure beside the ordinary composer.

Correct: keep polling cadence stable across event bursts, respect rate limiting, and present scheduling errors only when there is relevant scheduling or unresolved decision context.

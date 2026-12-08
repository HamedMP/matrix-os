# WS-8 Matrix Store formal model (spec 2786, quality bar §9)

`StorePublish.tla` models the publish pipeline: the on-device privacy scrub (scans are snapshots of a
file's bytes), the creator's Remove/Keep decisions, blocked high-confidence secrets, leaving a file
out, agent fixes that rebuild any set of files, submit, automated checks and human review.
`MCStorePublish.tla` + `.cfg` is the checked instance (3 files, 4 findings with 2 blocked secrets,
2 checks, up to 2 rebuilds; about 139k distinct states).

Run: `scripts/formal/check-models.sh specs/2786-matrix-store` (CI job "Formal Models").

Invariants (`Safety`):
- `NoUnresolvedFindingPublished`: nothing is submitted while any finding in the current bytes of an
  included file is unrevealed or undecided (covers "rescan every changed file", R-SC-9).
- `BlockedNeverPublished`: a high-confidence secret is never published (R-SC-7).
- `LiveOnlyAfterChecks`: live needs at least one passed check and no failed one (R-RV-3, no vacuous pass).
- `ReviewGateHolds`: a version that needs human review is never live without approval (R-RV-2).

Non-vacuity, checked by hand on 2026-12-08 with mutations (each must produce a counterexample):

| Mutation | Result |
|---|---|
| a rebuild keeps earlier scans and decisions | Safety violated |
| checks settle before every check ran | Safety violated |
| capability growth / first public publish skips review | Safety violated |
| Keep allowed for blocked secrets **and** the submit guard accepts any decision | Safety violated |
| either of the last two layers alone | holds (the other layer still protects it: defense in depth) |

The gateway's draft state machine (`packages/gateway/src/store/publish-state.ts`) is tested against
these invariants with random action sequences in `tests/gateway/store/publish-state.model.test.ts`.

# WS-8 Matrix Store formal model (spec 2786, quality bar §9)

`StorePublish.tla` models the publish pipeline: the on-device privacy scrub (scans are snapshots of a
file's bytes), the creator's Remove/Keep decisions, blocked high-confidence secrets, leaving a file
out, agent fixes that rebuild any set of files, submit, automated checks and human review.
`MCStorePublish.tla` + `.cfg` is the checked instance (3 files, 4 findings with 2 locked secrets (1 unrewritable),
2 checks, up to 2 rebuilds; about 102k distinct states).

Run: `scripts/formal/check-models.sh specs/2786-matrix-store` (CI job "Formal Models").

Invariants (`Safety`):
- `NoUnresolvedFindingPublished`: nothing is submitted unless every included file's current bytes
  were scanned and every finding in them is revealed and decided (covers "rescan every changed
  file", R-SC-9). The scan requirement holds even for a file with no findings.
- `BlockedNeverPublished`: a locked secret (high confidence) is never published: it is rewritten out
  or its file is left out; an unrewritable one (minified or vendor code) only by leaving its file out
  or a rebuild that drops it (R-SC-7, R-SC-9).
- `LiveOnlyAfterChecks`: live needs every automated check to have run and passed (R-RV-3).
- `ReviewGateHolds`: a version that needs human review is never live without approval (R-RV-2).

Non-vacuity, checked with mutations on 2026-12-08 (each must produce a counterexample):

| Mutation | Result |
|---|---|
| a rebuild keeps earlier scans and decisions | Safety violated |
| submit no longer requires every included file scanned | Safety violated (added after Greptile #4110) |
| checks settle before every check ran (live after the first pass) | Safety violated |
| capability growth / first public publish skips review | Safety violated |
| Remove allowed on unrewritable findings **and** Resolved ignores them | Safety violated |
| Keep allowed on locked findings **and** Resolved accepts kept locked findings | Safety violated |
| any one of those last four guards alone | holds: the other layer still protects it (defense in depth) |

The gateway's draft state machine (`packages/gateway/src/store/publish-state.ts`) is tested against
these invariants with random action sequences in `tests/gateway/store/publish-state.model.test.ts`.

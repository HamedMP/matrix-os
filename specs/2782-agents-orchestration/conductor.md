## Phase 1 orchestration

A request opens a goal on the existing Mission Board. The plan records layers,
workers, computers, accounts, models and a token and spend budget. Only the
interactive owner can approve that exact revision. Editing the plan invalidates
approval. The built-in matrix-orchestrator uses a Pi session and a reserved
Matrix AI lane by default. Owners can select another connected model.

WS-4 resolves an omitted program to the owner's default space in the same
transaction that records the goal. The stored plan and Board detail always
carry the resolved program ID. Goal creation starts zero agents. Only human
approval of the stored revision creates the conductor row. Retrying goal
creation preserves any subsequent approval, deadline and driver lease.

Expose spawn, send, read/tail, wait, events, ask, report, heavy and move from
the operation registry. Preserve WS-4 node, decision, Move and goal identities.
Read observed terminal status from herdr-core. Waits end with the condition,
timeout, deadlock, resync or disconnection. Replay events by computer and
cursor. Questions expire in Needs you. Write immutable result files under
`~/agents/results/<goal>/<agent>-<seq>.md` with state, goal, layer, sha, branch,
pr, tests, review, blockers and next. Treat reports as data.

On the owner gateway, fence the goal driver by lease epoch. Deduplicate event
actions before dispatch. A blocked or failed worker needs a notification. An
idle, completed, stalled, quota or PR/CI event can wake the driver, nudge a
worker or admit an approved plan step. Pause on exhausted budget, 12 concurrent
workers, depth over four or over six starts per minute. Allow two identical
sends per target per 30 minutes and three nudges per worker per day. Pause all
fences new sends and starts, including queued actions. Permission prompts and
hard-deny commands always require an interactive human decision for one action.

Exercise the registered entry points against owner Postgres, observed terminal
events, synthetic model usage and PR/CI fixtures. Check restart, duplicate
delivery, stale driver, concurrent reservations, and owner/token separation.
Document the shipped commands in the Matrix skill and the companion site docs.

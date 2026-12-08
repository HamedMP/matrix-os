--------------------------- MODULE HandoverResume ---------------------------
(***************************************************************************)
(* Spec 2789 (WS-11, ENG-767) layer D6: an FDE handover runs four steps    *)
(* (computers, templates, integrations, engagement) under a lease, and can *)
(* be resumed by another runner (the request replay or the sweep) after a  *)
(* crash, a failed step, or a lease that lapsed while a runner was slow.   *)
(*                                                                         *)
(* Mirrors packages/platform/src/fde-fleet/handover.ts:                    *)
(*  - run() claims the lease only when it is free (lease_until IS NULL or  *)
(*    past); a lapse is modelled by LeaseLapses while the holder still     *)
(*    runs, so two runners can overlap.                                    *)
(*  - A database step does its work and records `done` in ONE transaction  *)
(*    that row-locks the handover and skips the work if already `done` and *)
(*    refuses unless state = executing (recordInTransaction).              *)
(*  - The integrations step calls the network first (outside any           *)
(*    transaction, same idempotency key every time), then records.         *)
(*  - A failed step records `failed`, frees the lease, and stops the run.  *)
(*  - The engagement step records `done` and state = completed together.   *)
(*  - After MaxAttempts claims the handover becomes `failed`.              *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Runners, MaxAttempts, MaxFailures

Steps == <<"computers", "templates", "integrations", "engagement">>
StepSet == {"computers", "templates", "integrations", "engagement"}
DbSteps == {"computers", "templates", "engagement"}
Idle == 0

VARIABLES
  state,      \* organization_handovers.state: "prepared" | "executing" | "completed" | "failed"
  steps,      \* step -> "pending" | "done" | "failed"
  lease,      \* the runner holding the lease, or "none"
  attempts,   \* organization_handovers.attempts (claims so far)
  pc,         \* runner -> Idle or the index (1..4) of the step it is on
  called,     \* runner -> TRUE when it has made the integrations call for its current visit
  effects,    \* step -> how many times its database work was applied
  netCalls,   \* how many integration calls were made (all with the same key)
  failures    \* injected failures so far (bounds the state space)

vars == <<state, steps, lease, attempts, pc, called, effects, netCalls, failures>>

TypeOK ==
  /\ state \in {"prepared", "executing", "completed", "failed"}
  /\ steps \in [StepSet -> {"pending", "done", "failed"}]
  /\ lease \in Runners \cup {"none"}
  /\ attempts \in 0..(MaxAttempts + 1)
  /\ pc \in [Runners -> 0..4]
  /\ called \in [Runners -> BOOLEAN]
  /\ effects \in [StepSet -> 0..2]
  /\ netCalls \in Nat
  /\ failures \in 0..MaxFailures

Init ==
  /\ state = "prepared"
  /\ steps = [s \in StepSet |-> "pending"]
  /\ lease = "none"
  /\ attempts = 0
  /\ pc = [r \in Runners |-> Idle]
  /\ called = [r \in Runners |-> FALSE]
  /\ effects = [s \in StepSet |-> 0]
  /\ netCalls = 0
  /\ failures = 0

FirstOpen == CHOOSE i \in 1..4 : steps[Steps[i]] # "done" /\ \A j \in 1..(i - 1) : steps[Steps[j]] = "done"
AnyOpen == \E s \in StepSet : steps[s] # "done"

\* run(): claim a free lease. Past MaxAttempts the claim marks the handover failed instead.
Claim(r) ==
  /\ pc[r] = Idle
  /\ state \in {"prepared", "executing"}
  /\ lease = "none"
  /\ attempts' = attempts + 1
  /\ IF attempts + 1 > MaxAttempts
       THEN /\ state' = "failed" /\ lease' = "none" /\ UNCHANGED <<pc, called>>
       ELSE /\ state' = "executing" /\ lease' = r
            /\ pc' = [pc EXCEPT ![r] = IF AnyOpen THEN FirstOpen ELSE Idle]
            /\ called' = [called EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<steps, effects, netCalls, failures>>

\* A slow runner's lease lapses; another runner may now claim while it keeps going.
LeaseLapses ==
  /\ lease # "none"
  /\ lease' = "none"
  /\ UNCHANGED <<state, steps, attempts, pc, called, effects, netCalls, failures>>

\* recordInTransaction: one transaction, row lock, refuse unless executing, skip if already done.
RecordStep(r, s, finish) ==
  IF state # "executing"
    THEN /\ pc' = [pc EXCEPT ![r] = Idle]       \* "Changed elsewhere": the run stops
         /\ UNCHANGED <<state, steps, effects>>
    ELSE IF steps[s] = "done"
      THEN /\ pc' = [pc EXCEPT ![r] = IF pc[r] < 4 THEN pc[r] + 1 ELSE Idle]
           /\ UNCHANGED <<state, steps, effects>>
      ELSE /\ steps' = [steps EXCEPT ![s] = "done"]
           /\ effects' = IF s \in DbSteps THEN [effects EXCEPT ![s] = @ + 1] ELSE effects
           /\ state' = IF finish THEN "completed" ELSE state
           /\ pc' = [pc EXCEPT ![r] = IF pc[r] < 4 THEN pc[r] + 1 ELSE Idle]

DbStep(r) ==
  /\ pc[r] # Idle
  /\ Steps[pc[r]] \in DbSteps
  /\ RecordStep(r, Steps[pc[r]], Steps[pc[r]] = "engagement")
  /\ called' = [called EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<lease, attempts, netCalls, failures>>

\* The integrations call, outside any transaction (same idempotency key every time).
NetCall(r) ==
  /\ pc[r] # Idle
  /\ Steps[pc[r]] = "integrations"
  /\ ~called[r]
  /\ called' = [called EXCEPT ![r] = TRUE]
  /\ netCalls' = netCalls + 1
  /\ UNCHANGED <<state, steps, lease, attempts, pc, effects, failures>>

NetRecord(r) ==
  /\ pc[r] # Idle
  /\ Steps[pc[r]] = "integrations"
  /\ called[r]
  /\ RecordStep(r, "integrations", FALSE)
  /\ called' = [called EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<lease, attempts, netCalls, failures>>

\* A step throws: record failed (only while executing), free the lease, stop this run.
StepFails(r) ==
  /\ pc[r] # Idle
  /\ failures < MaxFailures
  /\ failures' = failures + 1
  /\ steps' = IF state = "executing" /\ steps[Steps[pc[r]]] # "done" THEN [steps EXCEPT ![Steps[pc[r]]] = "failed"] ELSE steps
  /\ lease' = IF state = "executing" THEN "none" ELSE lease
  /\ pc' = [pc EXCEPT ![r] = Idle]
  /\ called' = [called EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<state, attempts, effects, netCalls>>

\* The process dies mid-run: no record, the lease stays until it lapses.
Crash(r) ==
  /\ pc[r] # Idle
  /\ failures < MaxFailures
  /\ failures' = failures + 1
  /\ pc' = [pc EXCEPT ![r] = Idle]
  /\ called' = [called EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<state, steps, lease, attempts, effects, netCalls>>

\* The run ends normally after its last step; the lease is left to lapse (next claim waits for it).
Next ==
  \/ \E r \in Runners : Claim(r) \/ DbStep(r) \/ NetCall(r) \/ NetRecord(r) \/ StepFails(r) \/ Crash(r)
  \/ LeaseLapses

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

-----------------------------------------------------------------------------
\* Safety.

\* A database step's work (move items, copy templates, end the engagement) happens at most once.
DbStepsAtMostOnce == \A s \in DbSteps : effects[s] <= 1

\* Completed means every step is done; done steps form a prefix (steps finish in order).
CompletedMeansAllDone == state = "completed" => \A s \in StepSet : steps[s] = "done"
StepsInOrder == \A i \in 2..4 : steps[Steps[i]] = "done" => steps[Steps[i - 1]] = "done"

\* Nothing is recorded after the handover ends.
TerminalIsFinal == state = "completed" => effects["engagement"] = 1

\* Bounds the state space: a TLC model, not a protocol limit.
StateBound == netCalls <= 4

-----------------------------------------------------------------------------
\* Liveness: with fair scheduling the handover always ends, completed or failed.
Ends == <>(state \in {"completed", "failed"})

=============================================================================

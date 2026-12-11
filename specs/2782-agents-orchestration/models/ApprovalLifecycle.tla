---------------------------- MODULE ApprovalLifecycle ----------------------------
(***************************************************************************)
(* Spec 2782 APR-2..5, quality bar §9: the agent approval state machine.     *)
(*                                                                           *)
(*   pending -> decided -> applied | resolved_elsewhere | stale | expired    *)
(*                                                                           *)
(* Several human surfaces (Studio, phone, channel link) read the approval    *)
(* and decide with a compare-and-set on (state = pending, revision = base,   *)
(* hold not passed), the write in approvals-service.ts `decide`. A retry of  *)
(* the same clientRequestId is a replay that writes nothing. The bridge in   *)
(* the tab is the only consumer of a decision and applies it with a CAS on   *)
(* the revision it saw. The hold passes; the pane may answer itself.         *)
(*                                                                           *)
(* Checked: a decision is applied at most once and only after exactly one    *)
(* winning decision; no decision lands after the hold or after the pane     *)
(* answered; terminal states never change; every approval ends (liveness).  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Surfaces, Decisions

VARIABLES
  state,        \* the approval row's state
  rev,          \* its revision
  decision,     \* the stored decision, or "none"
  winner,       \* the surface (clientRequestId) whose decision won, or "none"
  base,         \* per surface: the revision it last read, or 0 (has not read)
  outcome,      \* per surface: "idle" | "won" | "stale" | "replayed"
  holdPassed,   \* the hold deadline has passed (hold_until <= now)
  wins,         \* standing decisions: CAS writes minus revokes (must stay <= 1)
  revokes,      \* revokes that wrote
  applies,      \* number of applied writes (must stay <= 1)
  bridgeRev,    \* the revision the bridge's await last returned with a decision, or 0
  bridgeSaw     \* the decision that await returned, or "none"

vars == <<state, rev, decision, winner, base, outcome, holdPassed, wins, revokes, applies, bridgeRev, bridgeSaw>>

States == {"pending", "decided", "applied", "resolved_elsewhere", "stale", "expired"}
Terminal == {"applied", "resolved_elsewhere", "stale", "expired"}

TypeOK ==
  /\ state \in States
  /\ rev \in 1..12
  /\ decision \in Decisions \cup {"none"}
  /\ winner \in Surfaces \cup {"none"}
  /\ base \in [Surfaces -> 0..12]
  /\ outcome \in [Surfaces -> {"idle", "won", "stale", "replayed"}]
  /\ holdPassed \in BOOLEAN
  /\ wins \in 0..2
  /\ revokes \in 0..3
  /\ applies \in 0..2
  /\ bridgeRev \in 0..12
  /\ bridgeSaw \in Decisions \cup {"none"}

Init ==
  /\ state = "pending" /\ rev = 1 /\ decision = "none" /\ winner = "none"
  /\ base = [s \in Surfaces |-> 0] /\ outcome = [s \in Surfaces |-> "idle"]
  /\ holdPassed = FALSE /\ wins = 0 /\ revokes = 0 /\ applies = 0 /\ bridgeRev = 0 /\ bridgeSaw = "none"

\* A surface shows the card: it reads the current revision.
Read(s) ==
  /\ outcome[s] = "idle"
  /\ base' = [base EXCEPT ![s] = rev]
  /\ UNCHANGED <<state, rev, decision, winner, outcome, holdPassed, wins, revokes, applies, bridgeRev, bridgeSaw>>

\* `UPDATE ... WHERE state='pending' AND revision=:base AND hold_until > now` (digest and generation
\* are part of what the card read, so a different prompt is a different base).
Decide(s, d) ==
  /\ outcome[s] = "idle" /\ base[s] > 0
  /\ IF state = "pending" /\ base[s] = rev /\ ~holdPassed
       THEN /\ state' = "decided" /\ rev' = rev + 1 /\ decision' = d /\ winner' = s
            /\ outcome' = [outcome EXCEPT ![s] = "won"] /\ wins' = wins + 1
       ELSE /\ outcome' = [outcome EXCEPT ![s] = "stale"]
            /\ UNCHANGED <<state, rev, decision, winner, wins>>
  /\ UNCHANGED <<base, holdPassed, revokes, applies, bridgeRev, bridgeSaw>>

\* The same clientRequestId again: the stored result, no write.
Replay(s) ==
  /\ outcome[s] = "won"
  /\ outcome' = [outcome EXCEPT ![s] = "replayed"]
  /\ UNCHANGED <<state, rev, decision, winner, base, holdPassed, wins, revokes, applies, bridgeRev, bridgeSaw>>

HoldPasses ==
  /\ ~holdPassed
  /\ holdPassed' = TRUE
  /\ UNCHANGED <<state, rev, decision, winner, base, outcome, wins, revokes, applies, bridgeRev, bridgeSaw>>

\* `await` or the sweep sees the hold passed with nothing decided.
Expire ==
  /\ state = "pending" /\ holdPassed
  /\ state' = "expired" /\ rev' = rev + 1
  /\ UNCHANGED <<decision, winner, base, outcome, holdPassed, wins, revokes, applies, bridgeRev, bridgeSaw>>

\* A later hook for the same tab: the pane answered first (APR-5).
PaneAnswers ==
  /\ state = "pending"
  /\ state' = "resolved_elsewhere" /\ rev' = rev + 1
  /\ UNCHANGED <<decision, winner, base, outcome, holdPassed, wins, revokes, applies, bridgeRev, bridgeSaw>>

\* The bridge's await returns a decision with the revision it carries.
BridgeSees ==
  /\ state = "decided" /\ bridgeRev < rev
  /\ bridgeRev' = rev /\ bridgeSaw' = decision
  /\ UNCHANGED <<state, rev, decision, winner, base, outcome, holdPassed, wins, revokes, applies>>

\* `UPDATE ... SET state='applied' WHERE state='decided' AND revision=:seen`.
Apply ==
  /\ bridgeRev > 0
  /\ state = "decided" /\ rev = bridgeRev
  /\ state' = "applied" /\ rev' = rev + 1 /\ applies' = applies + 1
  /\ UNCHANGED <<decision, winner, base, outcome, holdPassed, wins, revokes, bridgeRev, bridgeSaw>>

\* A decision nobody applies stops being handed out (30 min): stale.
DecidedExpires ==
  /\ state = "decided" /\ holdPassed /\ bridgeRev < rev
  /\ state' = "stale" /\ rev' = rev + 1
  /\ UNCHANGED <<decision, winner, base, outcome, holdPassed, wins, revokes, applies, bridgeRev, bridgeSaw>>

\* D16 revoke: the winning surface takes its decision back at the revision it saw, only while
\* the run has not consumed it (state still decided). It races Apply: whichever CAS writes first wins.
Revoke(s) ==
  /\ state = "decided" /\ winner = s /\ revokes < 2
  /\ state' = IF holdPassed THEN "expired" ELSE "pending"
  /\ rev' = rev + 1 /\ decision' = "none" /\ winner' = "none" /\ wins' = wins - 1 /\ revokes' = revokes + 1
  \* The surface may decide again after reading the new revision.
  /\ outcome' = [outcome EXCEPT ![s] = "idle"]
  /\ UNCHANGED <<base, holdPassed, applies, bridgeRev, bridgeSaw>>

\* A finished approval has nothing left to do (not a deadlock).
Done == state \in Terminal /\ UNCHANGED vars

Next ==
  \/ Done
  \/ \E s \in Surfaces : Read(s) \/ Replay(s) \/ Revoke(s) \/ \E d \in Decisions : Decide(s, d)
  \/ HoldPasses \/ Expire \/ PaneAnswers \/ BridgeSees \/ Apply \/ DecidedExpires

Spec == Init /\ [][Next]_vars /\ WF_vars(HoldPasses) /\ WF_vars(Expire) /\ WF_vars(BridgeSees) /\ WF_vars(Apply)

\* ---- Safety ----
AtMostOneWinningDecision == wins <= 1
AppliedAtMostOnce == applies <= 1
AppliedOnlyAfterADecision == applies = 1 => (wins = 1 /\ decision # "none")
\* Consumed-before-revoke: once applied, the decision can never be revoked (state stays applied).
NoRevokeAfterConsume == applies = 1 => state = "applied"
\* The harness gets exactly the decision that stands: never a revoked or replaced one.
AppliedWhatStands == applies = 1 => bridgeSaw = decision
\* A decision is stored exactly when one won; it stays on the row if it goes stale unapplied.
DecisionIffDecided == (decision # "none") <=> (state \in {"decided", "applied"} \/ (state = "stale" /\ wins = 1))
\* A revoked decision is never applied: Apply needs the revision the bridge saw to be current.
\* Exactly one surface is told it won; every other decider was told stale.
OneWinnerReported == Cardinality({s \in Surfaces : outcome[s] \in {"won", "replayed"}}) <= 1
WinnerMatches == \A s \in Surfaces : outcome[s] \in {"won", "replayed"} => winner = s
Safety == TypeOK /\ AtMostOneWinningDecision /\ AppliedAtMostOnce /\ AppliedOnlyAfterADecision
          /\ DecisionIffDecided /\ OneWinnerReported /\ WinnerMatches /\ NoRevokeAfterConsume /\ AppliedWhatStands

\* Terminal states never change (a late decision never lands after expiry or a pane answer).
TerminalAbsorbing == [][(state \in Terminal) => (state' = state)]_vars

\* ---- Liveness: nothing waits forever ----
EveryApprovalEnds == <>(state \in Terminal)
=============================================================================

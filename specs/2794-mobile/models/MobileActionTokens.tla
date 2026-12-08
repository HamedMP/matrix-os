---------------------------- MODULE MobileActionTokens ----------------------------
(***************************************************************************)
(* Spec 2794 §6: approving from a push with a single-use action token.     *)
(*                                                                         *)
(* Each push request runs claim -> decide -> consume:                       *)
(*   claim:   UPDATE tokens SET claimed = d WHERE not consumed AND not      *)
(*            expired AND (claimed = NULL OR claimed = d)                   *)
(*   decide:  WS-4 ApprovalDecisionPort.decide with the token's            *)
(*            clientRequestId, outside any transaction (may crash)         *)
(*   consume: UPDATE tokens SET consumed WHERE not consumed                 *)
(* The approval itself is the WS-4 CAS (APR-3) with clientRequestId        *)
(* dedupe (APR-8). An in-app surface may decide the same approval at any   *)
(* time with its own clientRequestId.                                      *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Requests,      \* push requests that carry the token, e.g. {r1, r2, r3}
          Decisions      \* {"approve", "deny"}

VARIABLES claimed,       \* NULL or the decision that claimed the token
          consumed,      \* the token was consumed
          expired,       \* the token expired
          approval,      \* "pending" or the decision applied to the approval
          approvalBy,    \* "token", "app" or "none": who applied it
          applies,       \* how many times the approval was applied
          pc,            \* per request: "idle" | "claimed" | "done"
          choice         \* per request: its decision

NULL == "null"
vars == <<claimed, consumed, expired, approval, approvalBy, applies, pc, choice>>

TypeOK ==
  /\ claimed \in Decisions \cup {NULL}
  /\ consumed \in BOOLEAN /\ expired \in BOOLEAN
  /\ approval \in Decisions \cup {"pending"}
  /\ approvalBy \in {"token", "app", "none"}
  /\ applies \in 0..2
  /\ pc \in [Requests -> {"idle", "claimed", "done"}]
  /\ choice \in [Requests -> Decisions]

Init ==
  /\ claimed = NULL /\ consumed = FALSE /\ expired = FALSE
  /\ approval = "pending" /\ approvalBy = "none" /\ applies = 0
  /\ pc = [r \in Requests |-> "idle"]
  /\ choice \in [Requests -> Decisions]

\* Step 1: the conditional claim. A request whose claim fails is answered
\* (already_decided or expired) and is done.
Claim(r) ==
  /\ pc[r] = "idle"
  /\ IF ~consumed /\ ~expired /\ (claimed = NULL \/ claimed = choice[r])
       THEN /\ claimed' = choice[r] /\ pc' = [pc EXCEPT ![r] = "claimed"]
       ELSE /\ UNCHANGED claimed /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<consumed, expired, approval, approvalBy, applies, choice>>

\* Step 2: the port. Same clientRequestId (the token's) replays; another
\* caller after a decision is stale. Either way the request then consumes.
DecideAndConsume(r) ==
  /\ pc[r] = "claimed"
  /\ IF approval = "pending"
       THEN /\ approval' = choice[r] /\ approvalBy' = "token" /\ applies' = applies + 1
       ELSE UNCHANGED <<approval, approvalBy, applies>>
  /\ consumed' = TRUE
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<claimed, expired, choice>>

\* The gateway crashes after the claim, before consume: the request is lost,
\* the claim stays, and a later request with the same decision may retry.
CrashAfterClaim(r) ==
  /\ pc[r] = "claimed"
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<claimed, consumed, expired, approval, approvalBy, applies, choice>>

\* A crash after the port applied but before consume.
CrashAfterDecide(r) ==
  /\ pc[r] = "claimed"
  /\ approval = "pending"
  /\ approval' = choice[r] /\ approvalBy' = "token" /\ applies' = applies + 1
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<claimed, consumed, expired, choice>>

InAppDecide(d) ==
  /\ approval = "pending"
  /\ approval' = d /\ approvalBy' = "app" /\ applies' = applies + 1
  /\ UNCHANGED <<claimed, consumed, expired, pc, choice>>

Expire ==
  /\ ~expired /\ expired' = TRUE
  /\ UNCHANGED <<claimed, consumed, approval, approvalBy, applies, pc, choice>>

\* Every request answered and nothing left to happen: the run is over.
Terminated ==
  /\ \A r \in Requests : pc[r] = "done"
  /\ UNCHANGED vars

Next ==
  \/ \E r \in Requests : Claim(r) \/ DecideAndConsume(r) \/ CrashAfterClaim(r) \/ CrashAfterDecide(r)
  \/ \E d \in Decisions : InAppDecide(d)
  \/ Expire
  \/ Terminated

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
\* The approval is applied exactly once at most, whatever the interleaving.
AppliedAtMostOnce == applies <= 1

\* Once a decision claims the token, the claim never changes: Approve and
\* Deny cannot both win on one token.
ClaimIsStable == [][claimed # NULL => claimed' = claimed]_vars

\* What the token applied is what it claimed: a token never applies a
\* decision other than the one that won its claim.
TokenAppliesItsClaim == (approvalBy = "token") => (approval = claimed)

\* A consumed token was claimed first.
ConsumedImpliesClaimed == consumed => claimed # NULL
=============================================================================

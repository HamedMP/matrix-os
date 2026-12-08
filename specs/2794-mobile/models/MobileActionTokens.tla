---------------------------- MODULE MobileActionTokens ----------------------------
(***************************************************************************)
(* Spec 2794 §6: approving from a push with a single-use action token.     *)
(*                                                                         *)
(* Each push request runs claim -> decide -> consume:                       *)
(*   claim:   UPDATE tokens SET claimed = d WHERE not consumed AND not      *)
(*            expired AND (claimed = NULL OR claimed = d)                   *)
(*   decide:  WS-4 ApprovalDecisionPort.decide with the token's            *)
(*            clientRequestId, outside any transaction (may crash)         *)
(*   consume: UPDATE tokens SET consumed, outcome WHERE not consumed        *)
(*            (outcome = what the approval actually is after decide)      *)
(* A request whose claim fails answers from the stored outcome when the   *)
(* token was used, and otherwise "try again" or "expired", never a guess. *)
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
          choice,        \* per request: its decision
          outcomeWon,    \* NULL or the approval's decision stored at consume
          said,          \* per request: NULL or the decision its answer named
          delivery,      \* "issued", "removed" or "replacement" delivery generation
          grant          \* the current generation has a valid device grant

NULL == "null"
registration == <<delivery, grant>>
vars == <<claimed, consumed, expired, approval, approvalBy, applies, pc, choice, outcomeWon, said, registration>>
Authorized == delivery = "issued" /\ grant

TypeOK ==
  /\ claimed \in Decisions \cup {NULL}
  /\ consumed \in BOOLEAN /\ expired \in BOOLEAN
  /\ approval \in Decisions \cup {"pending"}
  /\ approvalBy \in {"token", "app", "none"}
  /\ applies \in 0..2
  /\ pc \in [Requests -> {"idle", "claimed", "done"}]
  /\ choice \in [Requests -> Decisions]
  /\ outcomeWon \in Decisions \cup {NULL}
  /\ said \in [Requests -> Decisions \cup {NULL}]
  /\ delivery \in {"issued", "removed", "replacement"}
  /\ grant \in BOOLEAN

Init ==
  /\ claimed = NULL /\ consumed = FALSE /\ expired = FALSE
  /\ approval = "pending" /\ approvalBy = "none" /\ applies = 0
  /\ pc = [r \in Requests |-> "idle"]
  /\ choice \in [Requests -> Decisions]
  /\ outcomeWon = NULL
  /\ said = [r \in Requests |-> NULL]
  /\ delivery = "issued" /\ grant = TRUE

\* Step 1: the conditional claim. A request whose claim fails is answered
\* from the stored outcome if the token was used, else "try again" or
\* "expired" (naming no decision), and is done.
Claim(r) ==
  /\ pc[r] = "idle"
  /\ IF Authorized /\ ~consumed /\ ~expired /\ (claimed = NULL \/ claimed = choice[r])
       THEN /\ claimed' = choice[r] /\ pc' = [pc EXCEPT ![r] = "claimed"]
            /\ UNCHANGED said
       ELSE /\ UNCHANGED claimed /\ pc' = [pc EXCEPT ![r] = "done"]
            /\ said' = [said EXCEPT ![r] = IF Authorized /\ consumed THEN outcomeWon ELSE NULL]
  /\ UNCHANGED <<consumed, expired, approval, approvalBy, applies, choice, outcomeWon, registration>>

\* Step 2: the port. Same clientRequestId (the token's) replays; another
\* caller after a decision is stale. Either way the request then consumes.
DecideAndConsume(r) ==
  /\ pc[r] = "claimed"
  /\ LET won == IF approval = "pending" THEN choice[r] ELSE approval IN
       /\ IF approval = "pending"
            THEN /\ approval' = choice[r] /\ approvalBy' = "token" /\ applies' = applies + 1
            ELSE UNCHANGED <<approval, approvalBy, applies>>
       /\ outcomeWon' = won
       /\ said' = [said EXCEPT ![r] = won]
  /\ consumed' = TRUE
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<claimed, expired, choice, registration>>

\* The gateway crashes after the claim, before consume: the request is lost,
\* the claim stays, and a later request with the same decision may retry.
CrashAfterClaim(r) ==
  /\ pc[r] = "claimed"
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<claimed, consumed, expired, approval, approvalBy, applies, choice, outcomeWon, said, registration>>

\* A crash after the port applied but before consume.
CrashAfterDecide(r) ==
  /\ pc[r] = "claimed"
  /\ approval = "pending"
  /\ approval' = choice[r] /\ approvalBy' = "token" /\ applies' = applies + 1
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<claimed, consumed, expired, choice, outcomeWon, said, registration>>

InAppDecide(d) ==
  /\ approval = "pending"
  /\ approval' = d /\ approvalBy' = "app" /\ applies' = applies + 1
  /\ UNCHANGED <<claimed, consumed, expired, pc, choice, outcomeWon, said, registration>>

Expire ==
  /\ ~expired /\ expired' = TRUE
  /\ UNCHANGED <<claimed, consumed, approval, approvalBy, applies, pc, choice, outcomeWon, said, registration>>

ChangeDelivery ==
  /\ \/ (delivery = "issued" /\ delivery' \in {"removed", "replacement"})
     \/ (delivery = "removed" /\ delivery' = "replacement")
  /\ grant' = FALSE
  /\ UNCHANGED <<claimed, consumed, expired, approval, approvalBy, applies, pc, choice, outcomeWon, said>>

ChangeGrant ==
  /\ delivery # "removed"
  /\ grant' = ~grant
  /\ UNCHANGED <<claimed, consumed, expired, approval, approvalBy, applies, pc, choice, outcomeWon, said, delivery>>

\* Every request answered and nothing left to happen: the run is over.
Terminated ==
  /\ \A r \in Requests : pc[r] = "done"
  /\ UNCHANGED vars

Next ==
  \/ \E r \in Requests : Claim(r) \/ DecideAndConsume(r) \/ CrashAfterClaim(r) \/ CrashAfterDecide(r)
  \/ \E d \in Decisions : InAppDecide(d)
  \/ Expire
  \/ ChangeDelivery \/ ChangeGrant
  \/ Terminated

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
\* The approval is applied exactly once at most, whatever the interleaving.
AppliedAtMostOnce == applies <= 1

\* Once a decision claims the token, the claim never changes: Approve and
\* Deny cannot both win on one token.
ClaimIsStable == [][claimed # NULL => claimed' = claimed]_vars

\* Revocation is serialized with the claim. An already claimed request may
\* complete afterward, but a stale request cannot start or read a prior outcome.
ClaimRequiresIssuingRegistration == [][\A r \in Requests :
  (pc[r] = "idle" /\ (pc'[r] = "claimed" \/ said'[r] # NULL)) => Authorized]_vars

\* What the token applied is what it claimed: a token never applies a
\* decision other than the one that won its claim.
TokenAppliesItsClaim == (approvalBy = "token") => (approval = claimed)

\* Every answer that names a decision names the one the approval really
\* has: a retry never reports the claim when another surface won.
HonestAnswers == \A r \in Requests : said[r] # NULL => said[r] = approval

\* A consumed token was claimed first.
ConsumedImpliesClaimed == consumed => claimed # NULL
=============================================================================

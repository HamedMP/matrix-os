---------------------------- MODULE InviteSeats ----------------------------
(***************************************************************************)
(* Spec 2789 (WS-11, ENG-767) layers A2/A3: one invite link with a use cap *)
(* in an organization with limited room, accepted concurrently by several  *)
(* people, with Clerk failures and lost answers, a retry sweeper, admin    *)
(* approval, revoke with a one-time undo, and revoke racing a Clerk call.  *)
(*                                                                         *)
(* Mirrors packages/platform/src/team/join.ts, invites.ts and              *)
(* clerk-cleanups.ts:                                                      *)
(*  - Accept (`reserve`) takes the invite seat and the redemption in ONE   *)
(*    transaction under the org seat lock, and only while the organization *)
(*    has room. A failed join may accept again: a new try with a fresh     *)
(*    attempt budget and its own first claim.                              *)
(*  - A Clerk attempt is claimed first (Claim). The first claim of a try   *)
(*    records whether the projection showed no active member (`fresh`);    *)
(*    later claims keep it.                                                *)
(*  - The call runs outside any transaction. Clerk says whether the call   *)
(*    created the membership or it already existed (ClerkOk), fails        *)
(*    (ClerkFail), or creates it while the answer never arrives, or the    *)
(*    process stops before the completion transaction (ClerkLost).         *)
(*  - Finish (`finishJoin`) is one transaction that reads the invite under *)
(*    the lock revoke takes. Not revoked: joined. Revoked: failed, seat    *)
(*    returned, and the membership is owed for removal: for sure when this *)
(*    call created it, otherwise to be checked.                            *)
(*  - The sweeper fails a join after MaxAttempts, or on a revoked invite,  *)
(*    only while no claimed call is open, returns the seat, and owes a     *)
(*    check when the join had claimed an attempt.                          *)
(*  - A check is owed only if `fresh`. Cleanup then removes the membership *)
(*    only if Clerk dates it at or after the try's first claim (`since`).  *)
(*    No new join of that person starts while a removal is owed.           *)
(*  - Deny returns the seat; approve moves to awaiting_upstream.           *)
(*  - Revoke applies to a pending or used-up invite and denies the people  *)
(*    still waiting for approval. Undo restores it once, only while unused *)
(*    and at the revision the revoke returned.                             *)
(*                                                                         *)
(* Assumed: the projection may miss a Clerk member but never shows a       *)
(* non-member as one; Clerk's creation time and the platform clock agree;  *)
(* nobody else adds these people to the organization during the join.      *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  People,
  PreMembers,       \* people who were Clerk members before any join (must never be removed)
  MaxUses,
  MaxAttempts,
  OrgRoom,          \* places left in the organization (TEAM_MAX_MEMBERS minus members and pending email invites)
  RequireApproval

VARIABLES
  state,        \* the invite: "pending" | "exhausted" | "revoked"
  useCount,     \* organization_invites.use_count
  revision,     \* organization_invites.revision
  revokedAt,    \* the revision the last revoke returned (0: none to undo)
  red,          \* person -> "none" | "awaiting_approval" | "awaiting_upstream" | "joined" | "denied" | "failed"
  attempts,     \* person -> claimed Clerk attempts in the current try
  approved,     \* person -> TRUE once an admin approved them (decided_by)
  call,         \* person -> "idle" | "open" | "created" | "existed" (a claimed Clerk call and its answer)
  member,       \* person -> TRUE while Clerk has their membership
  claimed,      \* person -> TRUE once the current try claimed an attempt (first_claimed_at is set)
  fresh,        \* person -> the projection showed no active member at the try's first claim (NOT member_at_first_claim)
  replaced,     \* person -> their membership is no longer the one a removal was queued for: Clerk gave a new id
  since,        \* person -> Clerk dates the membership at or after the try's first claim (created_at >= first_claimed_at)
  owed          \* person -> "no" | "sure" | "check": a membership removal queued in organization_clerk_cleanups

vars == <<state, useCount, revision, revokedAt, red, attempts, approved, call, member, claimed, fresh, replaced, since, owed>>

Holding == {"awaiting_approval", "awaiting_upstream", "joined"}
SeatsHeld == Cardinality({p \in People : red[p] \in Holding})

Init ==
  /\ state = "pending"
  /\ useCount = 0
  /\ revision = 1
  /\ revokedAt = 0
  /\ red = [p \in People |-> "none"]
  /\ attempts = [p \in People |-> 0]
  /\ approved = [p \in People |-> FALSE]
  /\ call = [p \in People |-> "idle"]
  /\ member = [p \in People |-> p \in PreMembers]
  /\ claimed = [p \in People |-> FALSE]
  /\ fresh = [p \in People |-> FALSE]
  /\ replaced = [p \in People |-> FALSE]
  /\ since = [p \in People |-> FALSE]
  /\ owed = [p \in People |-> "no"]

(* reserve(): seat and redemption, both or neither, under the org seat lock. A new try. *)
Accept(p) ==
  /\ red[p] \in {"none", "failed"}
  /\ state = "pending"
  /\ useCount < MaxUses
  /\ SeatsHeld < OrgRoom
  /\ owed[p] = "no"
  /\ red' = [red EXCEPT ![p] = IF RequireApproval /\ ~approved[p] THEN "awaiting_approval" ELSE "awaiting_upstream"]
  /\ attempts' = [attempts EXCEPT ![p] = 0]
  /\ claimed' = [claimed EXCEPT ![p] = FALSE]
  /\ useCount' = useCount + 1
  /\ state' = IF useCount + 1 >= MaxUses THEN "exhausted" ELSE state
  /\ revision' = revision + 1
  /\ UNCHANGED <<revokedAt, approved, call, member, fresh, replaced, since, owed>>

(* completeUpstream(): claim one attempt; refused on a revoked invite or while a removal is owed. *)
(* The first claim of a try records `fresh`; a membership that exists then predates the claim.   *)
Claim(p) ==
  /\ red[p] = "awaiting_upstream"
  /\ call[p] = "idle"
  /\ attempts[p] < MaxAttempts
  /\ state # "revoked"
  /\ owed[p] = "no"
  /\ call' = [call EXCEPT ![p] = "open"]
  /\ attempts' = [attempts EXCEPT ![p] = attempts[p] + 1]
  /\ claimed' = [claimed EXCEPT ![p] = TRUE]
  /\ \E seen \in (IF member[p] THEN BOOLEAN ELSE {TRUE}) :
       fresh' = [fresh EXCEPT ![p] = IF claimed[p] THEN fresh[p] ELSE seen]
  /\ since' = [since EXCEPT ![p] = IF claimed[p] THEN since[p] ELSE FALSE]
  /\ UNCHANGED <<state, useCount, revision, revokedAt, red, approved, member, replaced, owed>>

(* Clerk createMembership answers outside any transaction: created, or it already existed. *)
ClerkOk(p) ==
  /\ call[p] = "open"
  /\ call' = [call EXCEPT ![p] = IF member[p] THEN "existed" ELSE "created"]
  /\ member' = [member EXCEPT ![p] = TRUE]
  /\ since' = [since EXCEPT ![p] = since[p] \/ ~member[p]]
  /\ UNCHANGED <<state, useCount, revision, revokedAt, red, attempts, approved, claimed, fresh, replaced, owed>>

ClerkFail(p) ==
  /\ call[p] = "open"
  /\ call' = [call EXCEPT ![p] = "idle"]
  /\ UNCHANGED <<state, useCount, revision, revokedAt, red, attempts, approved, member, claimed, fresh, replaced, since, owed>>

(* Clerk has the membership, but the join never learns it: the answer was lost, or the process *)
(* stopped before finishJoin(). The redemption just stays awaiting_upstream.                   *)
ClerkLost(p) ==
  /\ call[p] = "open"
  /\ call' = [call EXCEPT ![p] = "idle"]
  /\ member' = [member EXCEPT ![p] = TRUE]
  /\ since' = [since EXCEPT ![p] = since[p] \/ ~member[p]]
  /\ UNCHANGED <<state, useCount, revision, revokedAt, red, attempts, approved, claimed, fresh, replaced, owed>>

(* finishJoin(): one transaction after Clerk answered. *)
Finish(p) ==
  /\ call[p] \in {"created", "existed"}
  /\ call' = [call EXCEPT ![p] = "idle"]
  /\ IF state # "revoked"
       THEN /\ red' = [red EXCEPT ![p] = IF owed[p] = "no" THEN "joined" ELSE red[p]]
            /\ UNCHANGED <<useCount, revision, owed>>
       ELSE /\ red' = [red EXCEPT ![p] = "failed"]
            /\ useCount' = useCount - 1
            /\ revision' = revision + 1
            /\ owed' = [owed EXCEPT ![p] = IF call[p] = "created" THEN "sure" ELSE IF fresh[p] THEN "check" ELSE "no"]
  /\ UNCHANGED <<state, revokedAt, attempts, approved, member, claimed, fresh, replaced, since>>

(* The membership a sure removal is queued for is removed and the person is admitted again another *)
(* way before the cleanup runs: same person, a new Clerk membership id.                             *)
Replace(p) ==
  /\ owed[p] = "sure"
  /\ member[p]
  /\ replaced' = [replaced EXCEPT ![p] = TRUE]
  /\ UNCHANGED <<state, useCount, revision, revokedAt, red, attempts, approved, call, member, claimed, fresh, since, owed>>

(* The cleanup queue. A sure removal names one membership id and removes only that one, never a  *)
(* replacement; a check removes only a membership made since the first claim.                    *)
Cleanup(p) ==
  /\ owed[p] # "no"
  /\ member' = [member EXCEPT ![p] = IF (owed[p] = "sure" /\ ~replaced[p]) \/ (owed[p] = "check" /\ since[p]) THEN FALSE ELSE member[p]]
  /\ owed' = [owed EXCEPT ![p] = "no"]
  /\ UNCHANGED <<state, useCount, revision, revokedAt, red, attempts, approved, call, claimed, fresh, replaced, since>>

ReturnSeat ==
  /\ useCount' = useCount - 1
  /\ state' = IF state = "exhausted" THEN "pending" ELSE state
  /\ revision' = revision + 1

(* Sweeper: out of attempts, or the invite was revoked; never while a claimed call is open. *)
(* A join that claimed an attempt does not know what Clerk did, so a check is owed.         *)
SweepFail(p) ==
  /\ red[p] = "awaiting_upstream"
  /\ call[p] = "idle"
  /\ attempts[p] >= MaxAttempts \/ state = "revoked"
  /\ red' = [red EXCEPT ![p] = "failed"]
  /\ owed' = [owed EXCEPT ![p] = IF claimed[p] /\ fresh[p] THEN "check" ELSE owed[p]]
  /\ ReturnSeat
  /\ UNCHANGED <<revokedAt, attempts, approved, call, member, claimed, fresh, replaced, since>>

Approve(p) ==
  /\ red[p] = "awaiting_approval"
  /\ red' = [red EXCEPT ![p] = "awaiting_upstream"]
  /\ approved' = [approved EXCEPT ![p] = TRUE]
  /\ UNCHANGED <<state, useCount, revision, revokedAt, attempts, call, member, claimed, fresh, replaced, since, owed>>

Deny(p) ==
  /\ red[p] = "awaiting_approval"
  /\ red' = [red EXCEPT ![p] = "denied"]
  /\ ReturnSeat
  /\ UNCHANGED <<revokedAt, attempts, approved, call, member, claimed, fresh, replaced, since, owed>>

(* Revoke: at once; people waiting for approval end denied (their seats stay counted, so no undo). *)
Revoke ==
  /\ state \in {"pending", "exhausted"}
  /\ state' = "revoked"
  /\ revision' = revision + 1
  /\ revokedAt' = revision + 1
  /\ red' = [p \in People |-> IF red[p] = "awaiting_approval" THEN "denied" ELSE red[p]]
  /\ UNCHANGED <<useCount, attempts, approved, call, member, claimed, fresh, replaced, since, owed>>

(* Undo carries the revision the revoke returned; it applies only at that revision and only while unused. *)
Undo ==
  /\ state = "revoked"
  /\ revokedAt # 0
  /\ revision = revokedAt
  /\ useCount = 0
  /\ state' = "pending"
  /\ revision' = revision + 1
  /\ revokedAt' = 0
  /\ UNCHANGED <<useCount, red, attempts, approved, call, member, claimed, fresh, replaced, since, owed>>

Step(p) == Claim(p) \/ ClerkOk(p) \/ ClerkFail(p) \/ ClerkLost(p) \/ Finish(p) \/ SweepFail(p)

Next ==
  \/ \E p \in People : Accept(p) \/ Step(p) \/ Cleanup(p) \/ Replace(p) \/ Approve(p) \/ Deny(p)
  \/ Revoke
  \/ Undo

Spec == Init /\ [][Next]_vars /\ \A p \in People : WF_vars(Step(p)) /\ WF_vars(Cleanup(p))

(* Revoke/undo and fail/retry can repeat forever; bound the revision so the state space is finite. *)
StateBound == revision <= 9

(*************************** Safety properties ****************************)
TypeOK ==
  /\ state \in {"pending", "exhausted", "revoked"}
  /\ useCount \in 0..MaxUses
  /\ red \in [People -> {"none", "awaiting_approval", "awaiting_upstream", "joined", "denied", "failed"}]
  /\ call \in [People -> {"idle", "open", "created", "existed"}]
  /\ owed \in [People -> {"no", "sure", "check"}]
  /\ \A p \in People : attempts[p] \in 0..MaxAttempts

(* The seat count covers everyone holding a seat, exactly so while the invite is not revoked. *)
SeatsMatch == useCount >= SeatsHeld /\ (state # "revoked" => useCount = SeatsHeld)
NeverOverCap == SeatsHeld <= MaxUses

(* Links never admit more people than the organization has room for (review #4128 P1-2). *)
NeverOverOrgRoom == SeatsHeld <= OrgRoom

(* A used-up invite is exactly one whose seats are all held. *)
ExhaustedMeansFull == state = "exhausted" => useCount = MaxUses

(* Whoever is recorded as joined has the Clerk membership, and no removal of it is owed. *)
JoinedAreMembers == \A p \in People : red[p] = "joined" => member[p] /\ owed[p] = "no"

(* P0-2: a membership a join made is kept only while that join is joined or still waiting on   *)
(* Clerk; otherwise its removal is owed. No membership outlives a refused join, also when the  *)
(* answer that reported it was lost.                                                           *)
NoStrayMembership ==
  \A p \in People \ PreMembers : member[p] => red[p] \in {"joined", "awaiting_upstream"} \/ owed[p] # "no" \/ replaced[p]

(* r2 P0-3: a queued removal never deletes the membership that replaced the one it was queued for. *)
ReplacementKept == [][\A p \in People : (replaced[p] /\ member[p]) => member'[p]]_vars

(* P0-2: a membership that existed before is never removed, and a sure removal is never owed for it. *)
PreMembersKept == \A p \in PreMembers : member[p] /\ owed[p] # "sure"

(* A claimed call is only ever open for a join that is waiting on Clerk. *)
CallsBelongToWaiting == \A p \in People : call[p] # "idle" => red[p] = "awaiting_upstream"

(* P0-2: nobody becomes joined on a revoked invite, whatever Clerk answered. *)
RevokedAdmitsNobody ==
  [][state = "revoked" => \A p \in People : red'[p] = "joined" => red[p] = "joined"]_vars

(* Undo never restores an invite someone used: a revoked invite with a seat taken stays revoked. *)
RevokedUsedStaysRevoked == [][(state = "revoked" /\ useCount > 0) => state' = "revoked"]_vars

(*************************** Liveness *************************************)
(* Every join waiting on Clerk ends joined or failed (no silent stall). *)
UpstreamSettles == \A p \in People : (red[p] = "awaiting_upstream") ~> (red[p] \in {"joined", "failed"})
(* Every owed removal or check is carried out. *)
RemovalsHappen == \A p \in People : (owed[p] # "no") ~> (owed[p] = "no")
=============================================================================

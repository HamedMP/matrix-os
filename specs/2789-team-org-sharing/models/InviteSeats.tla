---------------------------- MODULE InviteSeats ----------------------------
(***************************************************************************)
(* Spec 2789 (WS-11, ENG-767) layers A2/A3: one invite link with a use cap *)
(* in an organization with limited room, accepted concurrently by several  *)
(* people, with Clerk failures, a retry sweeper, admin approval, revoke    *)
(* with a one-time undo, and revoke racing an open Clerk call.             *)
(*                                                                         *)
(* Mirrors packages/platform/src/team/join.ts, invites.ts and              *)
(* clerk-cleanups.ts:                                                      *)
(*  - Accept (`reserve`) takes the invite seat and the redemption in ONE   *)
(*    transaction under the org seat lock, and only while the organization *)
(*    has room. A failed join may accept again with a fresh attempt budget.*)
(*  - A Clerk attempt is claimed first (Claim), runs outside any           *)
(*    transaction (ClerkOk / ClerkFail), and Clerk says whether the call   *)
(*    created the membership or it already existed.                        *)
(*  - Finish (`finishJoin`) is one transaction that reads the invite under *)
(*    the lock revoke takes. Not revoked: joined. Revoked: failed, seat    *)
(*    returned, and a membership this call created is owed for removal.    *)
(*  - Cleanup removes an owed membership; no new join of that person       *)
(*    starts while a removal is owed.                                      *)
(*  - The sweeper fails a join after MaxAttempts, or on a revoked invite,  *)
(*    only while no claimed call is open, and returns the seat.            *)
(*  - Deny returns the seat; approve moves to awaiting_upstream.           *)
(*  - Revoke applies to a pending or used-up invite and denies the people  *)
(*    still waiting for approval. Undo restores it once, only while unused *)
(*    and at the revision the revoke returned.                             *)
(*                                                                         *)
(* Assumed, not modelled: every claimed Clerk call reports its outcome. A  *)
(* call that timed out locally but succeeded at Clerk, or a crash between  *)
(* Clerk's answer and Finish, is outside this model.                       *)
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
  attempts,     \* person -> claimed Clerk attempts in the current budget
  approved,     \* person -> TRUE once an admin approved them (decided_by)
  call,         \* person -> "idle" | "open" | "created" | "existed" (a claimed Clerk call and its answer)
  member,       \* person -> TRUE while Clerk has their membership
  owed          \* person -> TRUE while a membership removal is queued

vars == <<state, useCount, revision, revokedAt, red, attempts, approved, call, member, owed>>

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
  /\ owed = [p \in People |-> FALSE]

(* reserve(): seat and redemption, both or neither, under the org seat lock. *)
Accept(p) ==
  /\ red[p] \in {"none", "failed"}
  /\ state = "pending"
  /\ useCount < MaxUses
  /\ SeatsHeld < OrgRoom
  /\ ~owed[p]
  /\ red' = [red EXCEPT ![p] = IF RequireApproval /\ ~approved[p] THEN "awaiting_approval" ELSE "awaiting_upstream"]
  /\ attempts' = [attempts EXCEPT ![p] = 0]
  /\ useCount' = useCount + 1
  /\ state' = IF useCount + 1 >= MaxUses THEN "exhausted" ELSE state
  /\ revision' = revision + 1
  /\ UNCHANGED <<revokedAt, approved, call, member, owed>>

(* completeUpstream(): claim one attempt; refused on a revoked invite or while a removal is owed. *)
Claim(p) ==
  /\ red[p] = "awaiting_upstream"
  /\ call[p] = "idle"
  /\ attempts[p] < MaxAttempts
  /\ state # "revoked"
  /\ ~owed[p]
  /\ call' = [call EXCEPT ![p] = "open"]
  /\ attempts' = [attempts EXCEPT ![p] = attempts[p] + 1]
  /\ UNCHANGED <<state, useCount, revision, revokedAt, red, approved, member, owed>>

(* Clerk createMembership answers outside any transaction: created, or it already existed. *)
ClerkOk(p) ==
  /\ call[p] = "open"
  /\ call' = [call EXCEPT ![p] = IF member[p] THEN "existed" ELSE "created"]
  /\ member' = [member EXCEPT ![p] = TRUE]
  /\ UNCHANGED <<state, useCount, revision, revokedAt, red, attempts, approved, owed>>

ClerkFail(p) ==
  /\ call[p] = "open"
  /\ call' = [call EXCEPT ![p] = "idle"]
  /\ UNCHANGED <<state, useCount, revision, revokedAt, red, attempts, approved, member, owed>>

(* finishJoin(): one transaction after Clerk answered. *)
Finish(p) ==
  /\ call[p] \in {"created", "existed"}
  /\ call' = [call EXCEPT ![p] = "idle"]
  /\ IF state # "revoked"
       THEN /\ red' = [red EXCEPT ![p] = IF owed[p] THEN red[p] ELSE "joined"]
            /\ UNCHANGED <<useCount, revision, owed>>
       ELSE /\ red' = [red EXCEPT ![p] = "failed"]
            /\ useCount' = useCount - 1
            /\ revision' = revision + 1
            /\ owed' = [owed EXCEPT ![p] = (call[p] = "created")]
  /\ UNCHANGED <<state, revokedAt, attempts, approved, member>>

(* The cleanup queue removes a membership a refused join created. *)
Cleanup(p) ==
  /\ owed[p]
  /\ member' = [member EXCEPT ![p] = FALSE]
  /\ owed' = [owed EXCEPT ![p] = FALSE]
  /\ UNCHANGED <<state, useCount, revision, revokedAt, red, attempts, approved, call>>

ReturnSeat ==
  /\ useCount' = useCount - 1
  /\ state' = IF state = "exhausted" THEN "pending" ELSE state
  /\ revision' = revision + 1

(* Sweeper: out of attempts, or the invite was revoked; never while a claimed call is open. *)
SweepFail(p) ==
  /\ red[p] = "awaiting_upstream"
  /\ call[p] = "idle"
  /\ attempts[p] >= MaxAttempts \/ state = "revoked"
  /\ red' = [red EXCEPT ![p] = "failed"]
  /\ ReturnSeat
  /\ UNCHANGED <<revokedAt, attempts, approved, call, member, owed>>

Approve(p) ==
  /\ red[p] = "awaiting_approval"
  /\ red' = [red EXCEPT ![p] = "awaiting_upstream"]
  /\ approved' = [approved EXCEPT ![p] = TRUE]
  /\ UNCHANGED <<state, useCount, revision, revokedAt, attempts, call, member, owed>>

Deny(p) ==
  /\ red[p] = "awaiting_approval"
  /\ red' = [red EXCEPT ![p] = "denied"]
  /\ ReturnSeat
  /\ UNCHANGED <<revokedAt, attempts, approved, call, member, owed>>

(* Revoke: at once; people waiting for approval end denied (their seats stay counted, so no undo). *)
Revoke ==
  /\ state \in {"pending", "exhausted"}
  /\ state' = "revoked"
  /\ revision' = revision + 1
  /\ revokedAt' = revision + 1
  /\ red' = [p \in People |-> IF red[p] = "awaiting_approval" THEN "denied" ELSE red[p]]
  /\ UNCHANGED <<useCount, attempts, approved, call, member, owed>>

(* Undo carries the revision the revoke returned; it applies only at that revision and only while unused. *)
Undo ==
  /\ state = "revoked"
  /\ revokedAt # 0
  /\ revision = revokedAt
  /\ useCount = 0
  /\ state' = "pending"
  /\ revision' = revision + 1
  /\ revokedAt' = 0
  /\ UNCHANGED <<useCount, red, attempts, approved, call, member, owed>>

Step(p) == Claim(p) \/ ClerkOk(p) \/ ClerkFail(p) \/ Finish(p) \/ SweepFail(p)

Next ==
  \/ \E p \in People : Accept(p) \/ Step(p) \/ Cleanup(p) \/ Approve(p) \/ Deny(p)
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
  /\ \A p \in People : attempts[p] \in 0..MaxAttempts

(* The seat count covers everyone holding a seat, exactly so while the invite is not revoked. *)
SeatsMatch == useCount >= SeatsHeld /\ (state # "revoked" => useCount = SeatsHeld)
NeverOverCap == SeatsHeld <= MaxUses

(* Links never admit more people than the organization has room for (review #4128 P1-2). *)
NeverOverOrgRoom == SeatsHeld <= OrgRoom

(* A used-up invite is exactly one whose seats are all held. *)
ExhaustedMeansFull == state = "exhausted" => useCount = MaxUses

(* Whoever is recorded as joined has the Clerk membership. *)
JoinedAreMembers == \A p \in People : red[p] = "joined" => member[p] /\ ~owed[p]

(* P0-2: a membership a join created is kept only by a joined person; otherwise its removal is  *)
(* owed or the join's own transaction has not run yet. No membership outlives a refused join.   *)
NoStrayMembership ==
  \A p \in People \ PreMembers : member[p] => red[p] = "joined" \/ owed[p] \/ call[p] \in {"created", "existed"}

(* P0-2: a membership that existed before is never removed or queued for removal. *)
PreMembersKept == \A p \in PreMembers : member[p] /\ ~owed[p]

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
(* Every owed removal is carried out. *)
RemovalsHappen == \A p \in People : owed[p] ~> ~owed[p]
=============================================================================

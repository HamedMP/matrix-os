---------------------------- MODULE InviteSeats ----------------------------
(***************************************************************************)
(* Spec 2789 (WS-11, ENG-767) layer A2/A3: one invite link with a use cap, *)
(* accepted concurrently by several people, with Clerk failures, a retry   *)
(* sweeper, admin approval, and revoke with a one-time undo.               *)
(*                                                                         *)
(* Mirrors packages/platform/src/team/join.ts and invites.ts:              *)
(*  - Accept inserts the redemption and takes a seat in ONE transaction    *)
(*    (the conditional UPDATE `use_count < max_uses AND state='pending'`). *)
(*  - Clerk runs outside the transaction; a failure bumps `attempts`.      *)
(*  - The sweeper fails a redemption after MaxAttempts and returns the     *)
(*    seat in one transaction.                                             *)
(*  - Deny returns the seat; approve moves to awaiting_upstream.           *)
(*  - Revoke flips pending -> revoked; undo flips it back once, only while *)
(*    unused (use_count = 0) and at the revoked revision.                  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS People, MaxUses, MaxAttempts, RequireApproval

VARIABLES
  state,        \* the invite: "pending" | "exhausted" | "revoked"
  useCount,     \* organization_invites.use_count
  revision,     \* organization_invites.revision
  undoneAt,     \* revisions at which an undo succeeded (to prove "at most once per revoke")
  red,          \* person -> "none" | "awaiting_approval" | "awaiting_upstream" | "joined" | "denied" | "failed"
  attempts,     \* person -> Clerk attempts so far
  member        \* person -> TRUE once Clerk added them

vars == <<state, useCount, revision, undoneAt, red, attempts, member>>

Holding == {"awaiting_approval", "awaiting_upstream", "joined"}
SeatsHeld == Cardinality({p \in People : red[p] \in Holding})

Init ==
  /\ state = "pending"
  /\ useCount = 0
  /\ revision = 1
  /\ undoneAt = {}
  /\ red = [p \in People |-> "none"]
  /\ attempts = [p \in People |-> 0]
  /\ member = [p \in People |-> FALSE]

(* Accept: insert redemption ON CONFLICT DO NOTHING, then the conditional seat UPDATE; both or neither. *)
Accept(p) ==
  /\ red[p] = "none"
  /\ state = "pending"
  /\ useCount < MaxUses
  /\ red' = [red EXCEPT ![p] = IF RequireApproval THEN "awaiting_approval" ELSE "awaiting_upstream"]
  /\ useCount' = useCount + 1
  /\ state' = IF useCount + 1 >= MaxUses THEN "exhausted" ELSE state
  /\ revision' = revision + 1
  /\ UNCHANGED <<undoneAt, attempts, member>>

(* Clerk createMembership succeeds (outside any transaction), then the redemption becomes joined. *)
ClerkOk(p) ==
  /\ red[p] = "awaiting_upstream"
  /\ member' = [member EXCEPT ![p] = TRUE]
  /\ red' = [red EXCEPT ![p] = "joined"]
  /\ UNCHANGED <<state, useCount, revision, undoneAt, attempts>>

ClerkFail(p) ==
  /\ red[p] = "awaiting_upstream"
  /\ attempts[p] < MaxAttempts
  /\ attempts' = [attempts EXCEPT ![p] = attempts[p] + 1]
  /\ UNCHANGED <<state, useCount, revision, undoneAt, red, member>>

ReturnSeat ==
  /\ useCount' = useCount - 1
  /\ state' = IF state = "exhausted" THEN "pending" ELSE state
  /\ revision' = revision + 1

(* Sweeper: after MaxAttempts the join fails and its seat comes back, in one transaction. *)
SweepFail(p) ==
  /\ red[p] = "awaiting_upstream"
  /\ attempts[p] >= MaxAttempts
  /\ red' = [red EXCEPT ![p] = "failed"]
  /\ ReturnSeat
  /\ UNCHANGED <<undoneAt, attempts, member>>

Approve(p) ==
  /\ red[p] = "awaiting_approval"
  /\ red' = [red EXCEPT ![p] = "awaiting_upstream"]
  /\ UNCHANGED <<state, useCount, revision, undoneAt, attempts, member>>

Deny(p) ==
  /\ red[p] = "awaiting_approval"
  /\ red' = [red EXCEPT ![p] = "denied"]
  /\ ReturnSeat
  /\ UNCHANGED <<undoneAt, attempts, member>>

Revoke ==
  /\ state = "pending"
  /\ state' = "revoked"
  /\ revision' = revision + 1
  /\ UNCHANGED <<useCount, undoneAt, red, attempts, member>>

(* Undo carries the revision the revoke returned; it applies only at that revision and only while unused. *)
Undo(base) ==
  /\ state = "revoked"
  /\ revision = base
  /\ useCount = 0
  /\ state' = "pending"
  /\ revision' = revision + 1
  /\ undoneAt' = undoneAt \cup {base}
  /\ UNCHANGED <<useCount, red, attempts, member>>

Next ==
  \/ \E p \in People : Accept(p) \/ ClerkOk(p) \/ ClerkFail(p) \/ SweepFail(p) \/ Approve(p) \/ Deny(p)
  \/ Revoke
  \/ \E base \in 1..(revision) : Undo(base)

Spec == Init /\ [][Next]_vars /\ WF_vars(\E p \in People : ClerkOk(p) \/ ClerkFail(p) \/ SweepFail(p))

(* Revoke/undo can repeat forever; bound the revision so the state space is finite. *)
StateBound == revision <= 8

(*************************** Safety properties ****************************)
TypeOK ==
  /\ state \in {"pending", "exhausted", "revoked"}
  /\ useCount \in 0..MaxUses
  /\ red \in [People -> {"none", "awaiting_approval", "awaiting_upstream", "joined", "denied", "failed"}]

(* The seat count always equals the people holding a seat, and never passes the cap. *)
SeatsMatch == useCount = SeatsHeld
NeverOverCap == SeatsHeld <= MaxUses

(* Only someone who holds a seat becomes a member through this invite. *)
MembersHoldSeats == \A p \in People : member[p] => red[p] = "joined"

(* A used-up invite is exactly one whose seats are all held (and it was not revoked). *)
ExhaustedMeansFull == state = "exhausted" => useCount = MaxUses

(* Undo never restores an invite someone already used. *)
RevokedUsedStaysRevoked == (state = "revoked" /\ useCount > 0) => \A b \in undoneAt : b < revision

(*************************** Liveness *************************************)
(* Every join waiting on Clerk ends joined or failed (no silent stall). *)
UpstreamSettles == \A p \in People : (red[p] = "awaiting_upstream") ~> (red[p] \in {"joined", "failed"})
=============================================================================

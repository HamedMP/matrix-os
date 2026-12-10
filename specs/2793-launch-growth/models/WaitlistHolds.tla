---- MODULE WaitlistHolds ----
\* Spec 2793 R-WL-5..7 (ENG-772): region capacity with holds, as implemented in
\* packages/platform/src/growth/{holds-repository,capacity-port}.ts. Invite, claim,
\* admission and expiry are each one transaction under the capacity advisory lock,
\* so they are atomic actions here. A hold counts against the cap until its owner
\* is admitted or it is released; admission excludes the caller's own hold.
EXTENDS Naturals, FiniteSets

CONSTANTS Owners, Cap

VARIABLES waiting, held, claimed, admitted, expired

vars == <<waiting, held, claimed, admitted, expired>>

Holds == held \cup (claimed \ admitted)
Occupied(excl) == Cardinality(admitted) + Cardinality(Holds \ {excl})

Init == waiting = {} /\ held = {} /\ claimed = {} /\ admitted = {} /\ expired = {}

Join(o) == o \notin waiting \cup held \cup claimed \cup admitted /\ waiting' = waiting \cup {o}
  /\ expired' = expired \ {o} /\ UNCHANGED <<held, claimed, admitted>>

\* inviteNext: only into free room (cap - admitted - holds).
Invite(o) == o \in waiting /\ Occupied(o) + 1 <= Cap
  /\ waiting' = waiting \ {o} /\ held' = held \cup {o} /\ UNCHANGED <<claimed, admitted, expired>>

\* The guarded UPDATE: at most one claim per hold.
Claim(o) == o \in held /\ held' = held \ {o} /\ claimed' = claimed \cup {o} /\ UNCHANGED <<waiting, admitted, expired>>

\* Free admission through FreeCapacityPort.admit: room counted without the caller's own hold.
Admit(o) == o \notin admitted /\ Occupied(o) < Cap
  /\ admitted' = admitted \cup {o} /\ held' = held \ {o} /\ UNCHANGED <<waiting, claimed, expired>>

\* Sweeper: an unclaimed hold past its grace is released.
Expire(o) == o \in held /\ held' = held \ {o} /\ expired' = expired \cup {o} /\ UNCHANGED <<waiting, claimed, admitted>>

\* An admitted owner's free computer is deleted or upgraded away; its place frees up.
Leave(o) == o \in admitted /\ admitted' = admitted \ {o} /\ claimed' = claimed \ {o} /\ UNCHANGED <<waiting, held, expired>>

Next == \E o \in Owners : Join(o) \/ Invite(o) \/ Claim(o) \/ Admit(o) \/ Expire(o) \/ Leave(o)
Spec == Init /\ [][Next]_vars

\* Never more computers promised than the region has.
CapRespected == Cardinality(admitted) + Cardinality(Holds) <= Cap
\* "You're in" never turns into "busy": every claimed hold can still be admitted.
ClaimedCanAdmit == \A o \in claimed \ admitted : Occupied(o) < Cap
====

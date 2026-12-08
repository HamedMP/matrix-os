------------------------------- MODULE WaitGraph -------------------------------
(***************************************************************************)
(* Spec 2782 LIV-3/LIV-4, quality bar §9: the agent wait graph.            *)
(*                                                                           *)
(* Agents (and rabbits, approvals, decision gates) wait on each other. Each  *)
(* wait is its own edge waiter -> target with its own lease, which the       *)
(* waiter renews on every poll; two waits on one pair hold two edges and end *)
(* independently. A new edge is checked for a cycle against the live         *)
(* (unexpired) edges and inserted under the owner's wait-graph advisory lock *)
(* (wait-graph.ts `register`), so two concurrent registrations A->B and B->A *)
(* cannot both pass the check. An expired lease cannot be renewed (`renew`): *)
(* the check no longer counted that edge, so a conflicting wait may have     *)
(* been admitted since.                                                      *)
(*                                                                           *)
(* Red halves of the red/green proof (run by hand, see the .cfg.disabled     *)
(* files): UseLock = FALSE splits the check from the insert; RenewExpired =  *)
(* TRUE lets an expired edge be renewed. TLC finds a cycle in both.         *)
(* Checked with UseLock = TRUE, RenewExpired = FALSE:                        *)
(*   - the live graph never holds a cycle (deadlock freedom by construction);*)
(*   - every live edge has a live owner (no orphan owner);                  *)
(*   - every wait ends: a dead waiter's edges expire and are swept.         *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Agents, Leases, UseLock, RenewExpired

VARIABLES
  edges,      \* set of <<waiter, target, lease>> triples currently stored
  pending,    \* registrations that passed the check but have not inserted (only without the lock)
  alive,      \* agents still running
  leased      \* edges whose lease has not expired (the waiter polls)

vars == <<edges, pending, alive, leased>>

Triples == Agents \X Agents \X Leases

\* Reachability over live edges (what the cycle check reads), bounded by the number of agents.
RECURSIVE Reach(_, _, _)
Reach(from, to, n) ==
  \/ \E l \in Leases : <<from, to, l>> \in leased
  \/ (n > 0 /\ \E mid \in Agents : (\E l \in Leases : <<from, mid, l>> \in leased) /\ Reach(mid, to, n - 1))

HasCycle == \E a \in Agents : Reach(a, a, Cardinality(Agents))

TypeOK ==
  /\ edges \subseteq Triples
  /\ pending \subseteq Triples
  /\ alive \subseteq Agents
  /\ leased \subseteq edges

Init == edges = {} /\ pending = {} /\ alive = Agents /\ leased = {}

\* With the lock: check and insert in one atomic step; a cycle is rejected (409 wait_cycle).
\* A second wait on the same pair takes another lease.
RegisterLocked(w, t, l) ==
  /\ UseLock /\ w # t /\ w \in alive /\ <<w, t, l>> \notin edges
  /\ ~Reach(t, w, Cardinality(Agents))
  /\ edges' = edges \cup {<<w, t, l>>} /\ leased' = leased \cup {<<w, t, l>>}
  /\ UNCHANGED <<pending, alive>>

\* Without the lock: the check passes now, the insert happens later.
CheckUnlocked(w, t, l) ==
  /\ ~UseLock /\ w # t /\ w \in alive /\ <<w, t, l>> \notin edges /\ <<w, t, l>> \notin pending
  /\ ~Reach(t, w, Cardinality(Agents))
  /\ pending' = pending \cup {<<w, t, l>>}
  /\ UNCHANGED <<edges, alive, leased>>

InsertUnlocked(e) ==
  /\ e \in pending
  /\ edges' = edges \cup {e} /\ leased' = leased \cup {e} /\ pending' = pending \ {e}
  /\ UNCHANGED alive

\* One wait ends normally (child finished, approval answered): only its own edge goes.
Release(e) ==
  /\ e \in edges
  /\ edges' = edges \ {e} /\ leased' = leased \ {e}
  /\ UNCHANGED <<pending, alive>>

\* A waiter polls too slowly: the lease runs out (TTL 180 s) before the sweep removes the row.
Expire(e) ==
  /\ e \in leased
  /\ leased' = leased \ {e}
  /\ UNCHANGED <<edges, pending, alive>>

\* The pre-fix renewal: an expired edge comes back to life without a cycle check.
\* (Renewing a live lease changes nothing here, so it is a stuttering step.)
RenewAfterExpiry(e) ==
  /\ RenewExpired /\ e \in edges /\ e \notin leased /\ e[1] \in alive
  /\ leased' = leased \cup {e}
  /\ UNCHANGED <<edges, pending, alive>>

\* An agent dies: it stops renewing its leases.
Die(a) ==
  /\ a \in alive
  /\ alive' = alive \ {a}
  /\ leased' = {e \in leased : e[1] # a}
  /\ UNCHANGED <<edges, pending>>

\* The sweep removes edges whose lease ran out.
Sweep(e) ==
  /\ e \in edges /\ e \notin leased
  /\ edges' = edges \ {e}
  /\ UNCHANGED <<pending, alive, leased>>

Next ==
  \/ \E w, t \in Agents, l \in Leases : RegisterLocked(w, t, l) \/ CheckUnlocked(w, t, l)
  \/ \E e \in pending : InsertUnlocked(e)
  \/ \E e \in edges : Release(e) \/ Expire(e) \/ RenewAfterExpiry(e) \/ Sweep(e)
  \/ \E a \in Agents : Die(a)
  \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars /\ \A e \in Triples : WF_vars(Sweep(e))

\* ---- Safety ----
NoCycle == ~HasCycle
\* Every live edge belongs to a live waiter; any other edge is about to be swept.
NoOrphanOwner == \A e \in leased : e[1] \in alive
Safety == TypeOK /\ NoCycle /\ NoOrphanOwner

\* ---- Liveness: a dead waiter's waits end ----
DeadWaitsEnd == \A a \in Agents : (a \notin alive) ~> (\A t \in Agents, l \in Leases : <<a, t, l>> \notin edges)
=============================================================================

------------------------------- MODULE WaitGraph -------------------------------
(***************************************************************************)
(* Spec 2782 LIV-3/LIV-4, quality bar §9: the agent wait graph.            *)
(*                                                                           *)
(* Agents (and rabbits, approvals, decision gates) wait on each other. Each  *)
(* wait is an edge waiter -> target with a lease the waiter renews on every  *)
(* poll. A new edge is checked for a cycle and inserted under the owner's    *)
(* wait-graph advisory lock (wait-graph.ts `register`), so two concurrent    *)
(* registrations A->B and B->A cannot both pass the check.                  *)
(*                                                                           *)
(* With UseLock = FALSE the check and the insert are separate steps (the     *)
(* pre-fix design); TLC then finds a cycle, which is the red half of the    *)
(* red/green proof. Checked with UseLock = TRUE:                            *)
(*   - the graph never holds a cycle (deadlock freedom by construction);    *)
(*   - every edge has a live owner or an unexpired lease (no orphan owner); *)
(*   - every wait ends: a dead waiter's edges expire (liveness).            *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Agents, UseLock

VARIABLES
  edges,      \* set of <<waiter, target>> pairs currently stored
  pending,    \* registrations that passed the check but have not inserted (only without the lock)
  alive,      \* agents still running
  leased      \* edges whose lease is still being renewed (the waiter polls)

vars == <<edges, pending, alive, leased>>

Pairs == Agents \X Agents

\* Reachability over stored edges, bounded by the number of agents.
RECURSIVE Reach(_, _, _)
Reach(from, to, n) ==
  \/ <<from, to>> \in edges
  \/ (n > 0 /\ \E mid \in Agents : <<from, mid>> \in edges /\ Reach(mid, to, n - 1))

HasCycle == \E a \in Agents : Reach(a, a, Cardinality(Agents))

TypeOK ==
  /\ edges \subseteq Pairs
  /\ pending \subseteq Pairs
  /\ alive \subseteq Agents
  /\ leased \subseteq edges

Init == edges = {} /\ pending = {} /\ alive = Agents /\ leased = {}

\* With the lock: check and insert in one atomic step; a cycle is rejected (409 wait_cycle).
RegisterLocked(w, t) ==
  /\ UseLock /\ w # t /\ w \in alive /\ <<w, t>> \notin edges
  /\ ~Reach(t, w, Cardinality(Agents))
  /\ edges' = edges \cup {<<w, t>>} /\ leased' = leased \cup {<<w, t>>}
  /\ UNCHANGED <<pending, alive>>

\* Without the lock: the check passes now, the insert happens later.
CheckUnlocked(w, t) ==
  /\ ~UseLock /\ w # t /\ w \in alive /\ <<w, t>> \notin edges /\ <<w, t>> \notin pending
  /\ ~Reach(t, w, Cardinality(Agents))
  /\ pending' = pending \cup {<<w, t>>}
  /\ UNCHANGED <<edges, alive, leased>>

InsertUnlocked(e) ==
  /\ e \in pending
  /\ edges' = edges \cup {e} /\ leased' = leased \cup {e} /\ pending' = pending \ {e}
  /\ UNCHANGED alive

\* The wait ends normally (child finished, approval answered).
Release(e) ==
  /\ e \in edges
  /\ edges' = edges \ {e} /\ leased' = leased \ {e}
  /\ UNCHANGED <<pending, alive>>

\* An agent dies: it stops renewing its leases.
Die(a) ==
  /\ a \in alive
  /\ alive' = alive \ {a}
  /\ leased' = {e \in leased : e[1] # a}
  /\ UNCHANGED <<edges, pending>>

\* The sweep removes edges whose lease ran out (TTL 180 s).
Sweep(e) ==
  /\ e \in edges /\ e \notin leased
  /\ edges' = edges \ {e}
  /\ UNCHANGED <<pending, alive, leased>>

Next ==
  \/ \E w, t \in Agents : RegisterLocked(w, t) \/ CheckUnlocked(w, t)
  \/ \E e \in pending : InsertUnlocked(e)
  \/ \E e \in edges : Release(e) \/ Sweep(e)
  \/ \E a \in Agents : Die(a)
  \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars /\ \A e \in Pairs : WF_vars(Sweep(e))

\* ---- Safety ----
NoCycle == ~HasCycle
\* Every stored edge either belongs to a live waiter renewing it, or is about to be swept.
NoOrphanOwner == \A e \in edges : (e[1] \in alive /\ e \in leased) \/ e \notin leased
Safety == TypeOK /\ NoCycle /\ NoOrphanOwner

\* ---- Liveness: a dead waiter's waits end ----
DeadWaitsEnd == \A a \in Agents : (a \notin alive) ~> (\A t \in Agents : <<a, t>> \notin edges)
=============================================================================

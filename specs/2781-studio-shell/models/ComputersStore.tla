---------------------------- MODULE ComputersStore ----------------------------
(***************************************************************************)
(* Spec 2781 B1/B2, quality bar §9 (linearizable per-computer state).     *)
(* Model of packages/ui/src/studio/computers/create-computers-store.ts:   *)
(* every summary request carries (computer, loader generation, auth        *)
(* generation, server revision); a response lands only when both           *)
(* generations are current and the computer is still listed, and an older *)
(* revision never replaces a newer one. Responses arrive in any order.     *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Computers, MaxRev, MaxGen, MaxAuth

VARIABLES auth, signedIn, present, gen, serverRev, shown, inflight

vars == <<auth, signedIn, present, gen, serverRev, shown, inflight>>

None == 0  \* shown = 0 means "no summary"; real revisions start at 1.

Req == [c: Computers, g: 1..MaxGen, a: 0..MaxAuth, rev: 1..MaxRev]

Init ==
  /\ auth = 0
  /\ signedIn = TRUE
  /\ present = [c \in Computers |-> TRUE]
  /\ gen = [c \in Computers |-> 0]
  /\ serverRev = [c \in Computers |-> 1]
  /\ shown = [c \in Computers |-> None]
  /\ inflight = {}

(* The store asks one computer for its summary (store.refreshComputer / pump). *)
Load(c) ==
  /\ signedIn /\ present[c] /\ gen[c] < MaxGen
  /\ gen' = [gen EXCEPT ![c] = @ + 1]
  /\ inflight' = inflight \cup {[c |-> c, g |-> gen[c] + 1, a |-> auth, rev |-> serverRev[c]]}
  /\ UNCHANGED <<auth, signedIn, present, serverRev, shown>>

(* The computer's own state moves on (a later summary has a higher revision). *)
Advance(c) ==
  /\ serverRev[c] < MaxRev
  /\ serverRev' = [serverRev EXCEPT ![c] = @ + 1]
  /\ UNCHANGED <<auth, signedIn, present, gen, shown, inflight>>

Fresh(r) == r.a = auth /\ r.g = gen[r.c] /\ present[r.c]

(* A response arrives, in any order. Mirrors loadSummary's fresh() and revision check. *)
Deliver(r) ==
  /\ r \in inflight
  /\ inflight' = inflight \ {r}
  /\ shown' = IF Fresh(r) /\ r.rev >= shown[r.c] THEN [shown EXCEPT ![r.c] = r.rev] ELSE shown
  /\ UNCHANGED <<auth, signedIn, present, gen, serverRev>>

(* A response that times out or fails is dropped without changing what is shown. *)
Fail(r) ==
  /\ r \in inflight
  /\ inflight' = inflight \ {r}
  /\ UNCHANGED <<auth, signedIn, present, gen, serverRev, shown>>

SignOut ==
  /\ signedIn /\ auth < MaxAuth
  /\ auth' = auth + 1
  /\ signedIn' = FALSE
  /\ present' = [c \in Computers |-> FALSE]
  /\ shown' = [c \in Computers |-> None]
  /\ gen' = [c \in Computers |-> 0]
  /\ UNCHANGED <<serverRev, inflight>>

SignIn ==
  /\ ~signedIn
  /\ signedIn' = TRUE
  /\ present' = [c \in Computers |-> TRUE]
  /\ UNCHANGED <<auth, gen, serverRev, shown, inflight>>

(* The computer leaves the inventory: one eviction clears its entry and generation. *)
Evict(c) ==
  /\ present[c]
  /\ present' = [present EXCEPT ![c] = FALSE]
  /\ shown' = [shown EXCEPT ![c] = None]
  /\ gen' = [gen EXCEPT ![c] = 0]
  /\ UNCHANGED <<auth, signedIn, serverRev, inflight>>

Next ==
  \/ \E c \in Computers: Load(c) \/ Advance(c) \/ Evict(c)
  \/ \E r \in inflight: Deliver(r) \/ Fail(r)
  \/ SignOut \/ SignIn

Spec == Init /\ [][Next]_vars

(* State constraint for model checking: at most 3 requests in flight at once. *)
SmallInflight == Cardinality(inflight) <= 3

-----------------------------------------------------------------------------
TypeOK ==
  /\ auth \in 0..MaxAuth
  /\ present \in [Computers -> BOOLEAN]
  /\ gen \in [Computers -> 0..MaxGen]
  /\ shown \in [Computers -> 0..MaxRev]
  /\ inflight \subseteq Req

(* Nothing is shown for a computer that is not listed (sign-out, eviction). *)
NothingShownWhenAbsent == \A c \in Computers: ~present[c] => shown[c] = None

(* What is shown is a revision the computer really produced. *)
ShownIsReal == \A c \in Computers: shown[c] <= serverRev[c]

(* Per computer, while it stays listed, the shown revision never goes back. *)
Monotonic == [][\A c \in Computers: (present[c] /\ present'[c]) => shown'[c] >= shown[c]]_vars

(* A response from before a sign-out never lands after it. *)
NoLandingAcrossAuth == [][\A c \in Computers: (shown'[c] # shown[c] /\ shown'[c] # None) => \E r \in inflight: r.c = c /\ r.a = auth /\ r.rev = shown'[c]]_vars
=============================================================================

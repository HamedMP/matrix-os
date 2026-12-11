---- MODULE CampaignClaims ----
\* Spec 2793 R-CR-1, R-CR-2, R-REF-2/R-REF-4 (ENG-772): promotion campaign claims as
\* implemented in packages/platform/src/growth/campaign-claim.ts. Each claim is a
\* process that runs the implementation's steps as separate atomic actions:
\*   reserve  : guarded counter UPDATE (state active, count < Max, spent + Amt <= Budget)
\*   grant    : ledger insert, idempotent on the entry id (campaign, owner, reason)
\*   record   : claim row insert ON CONFLICT DO NOTHING; on conflict, give the
\*              reserved count back (compensate) in the same transaction
\* Owner locks are deliberately NOT modelled, so the invariants hold even if two
\* requests for one key interleave freely. A refused or crashed process rolls back
\* everything it wrote (one transaction).
EXTENDS Naturals, FiniteSets

CONSTANTS Keys,      \* (owner, reason) keys; a referral reward's reason is the referee
          Procs,     \* concurrent requests
          Amt, Budget, Max

VARIABLES pc, key, count, spent, ledger, claims, state

vars == <<pc, key, count, spent, ledger, claims, state>>

Init ==
  /\ pc = [p \in Procs |-> "idle"]
  /\ key \in [Procs -> Keys]
  /\ count = 0 /\ spent = 0
  /\ ledger = {}        \* keys with a ledger entry (entry id is a function of the key)
  /\ claims = {}        \* keys with a claim row
  /\ state \in {"active", "paused"}

Start(p) == pc[p] = "idle" /\ pc' = [pc EXCEPT ![p] = "check"] /\ UNCHANGED <<key, count, spent, ledger, claims, state>>

\* An existing claim row answers already_claimed.
Check(p) == pc[p] = "check" /\
  IF key[p] \in claims THEN pc' = [pc EXCEPT ![p] = "done"] /\ UNCHANGED <<key, count, spent, ledger, claims, state>>
  ELSE pc' = [pc EXCEPT ![p] = "reserve"] /\ UNCHANGED <<key, count, spent, ledger, claims, state>>

Reserve(p) == pc[p] = "reserve" /\
  IF state = "active" /\ count < Max /\ spent + Amt <= Budget
  THEN /\ count' = count + 1 /\ spent' = spent + Amt
       /\ pc' = [pc EXCEPT ![p] = "grant"] /\ UNCHANGED <<key, ledger, claims, state>>
  ELSE /\ pc' = [pc EXCEPT ![p] = "done"] /\ UNCHANGED <<key, count, spent, ledger, claims, state>>

Grant(p) == pc[p] = "grant" /\ ledger' = ledger \cup {key[p]}
  /\ pc' = [pc EXCEPT ![p] = "record"] /\ UNCHANGED <<key, count, spent, claims, state>>

Record(p) == pc[p] = "record" /\
  IF key[p] \in claims
  THEN /\ count' = count - 1 /\ spent' = spent - Amt   \* compensate: a concurrent claim won
       /\ pc' = [pc EXCEPT ![p] = "done"] /\ UNCHANGED <<key, ledger, claims, state>>
  ELSE /\ claims' = claims \cup {key[p]}
       /\ pc' = [pc EXCEPT ![p] = "done"] /\ UNCHANGED <<key, count, spent, ledger, state>>

Pause == state' = (IF state = "active" THEN "paused" ELSE "active") /\ UNCHANGED <<pc, key, count, spent, ledger, claims>>

Next == \/ \E p \in Procs : Start(p) \/ Check(p) \/ Reserve(p) \/ Grant(p) \/ Record(p)
        \/ Pause

Spec == Init /\ [][Next]_vars

InFlight == {p \in Procs : pc[p] \in {"grant", "record"}}

\* Never more claims or money than the campaign allows, at any step.
BudgetNeverExceeded == spent <= Budget /\ count <= Max
\* The counters equal the claim rows plus reservations still in flight.
CountersTrue == count = Cardinality(claims) + Cardinality(InFlight) /\ spent = Amt * count
\* Every recorded claim has exactly one ledger entry; ledger entries are per key, so
\* one owner (or one referee for a referral) is granted at most once.
OneGrantPerKey == claims \subseteq ledger
\* A ledger entry without a claim row exists only while its claim is in flight.
NoOrphanGrant == \A k \in ledger : k \in claims \/ \E p \in InFlight : key[p] = k
\* When nothing is in flight, the books balance exactly.
Quiescent == InFlight = {} => (count = Cardinality(claims) /\ ledger = claims)
TypeOK == count \in 0..Max /\ spent \in 0..Budget
====

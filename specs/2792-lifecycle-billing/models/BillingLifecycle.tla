---------------------------- MODULE BillingLifecycle ----------------------------
(***************************************************************************)
(* Free -> asleep -> wake -> paid (Keep it always on) -> cancel, for one     *)
(* owner and their free computer (spec 2792 LC-6, LC-7, quality bar §9).     *)
(*                                                                         *)
(* Properties:                                                             *)
(*  - NoDoubleCharge: a checkout attempt key is charged at most once, and  *)
(*    a subscription period has at most one charged attempt (retry reuses  *)
(*    the key; a second checkout is refused while one is pending).         *)
(*  - SleepNeverDeletesData: sleep, wake, payment and cancellation never   *)
(*    remove owner data.                                                   *)
(*  - NoStarterActiveEarly: "Starter active" (81.7) is shown only after   *)
(*    the payment is confirmed and the sleep exemption is committed.       *)
(*  - ExemptNeverSleeps: the sleeper never suspends an exempt computer.    *)
(*  - Liveness: a confirmed payment is eventually exempt (60 s reconciler);*)
(*    an asleep computer the owner wakes eventually runs.                  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Keys          \* checkout attempt keys available in the model

VARIABLES
  vm,          \* "running" | "asleep"
  idle,        \* no owner activity for the idle threshold
  plan,        \* "free" | "paid"
  checkout,    \* "none" | "open" | "charged"
  key,         \* the current attempt key, or 0 when none
  usedKeys,    \* keys ever issued (an old key is never reused)
  charges,     \* charges per key (Stripe, idempotent on the key)
  periodCharges, \* charged attempts in the current subscription period
  confirmed,   \* webhook committed the paid entitlement
  exempt,      \* sleep exemption committed (Keep-on reconciler)
  cancelling,  \* cancelled, effective at period end
  wakeWanted,  \* owner clicked Wake
  shownActive, \* UI showed "Starter active"
  data         \* "present" | "deleted"

vars == <<vm, idle, plan, checkout, key, usedKeys, charges, periodCharges,
          confirmed, exempt, cancelling, wakeWanted, shownActive, data>>

Init ==
  /\ vm = "running" /\ idle = FALSE /\ plan = "free"
  /\ checkout = "none" /\ key = 0 /\ usedKeys = {}
  /\ charges = [k \in Keys |-> 0] /\ periodCharges = 0
  /\ confirmed = FALSE /\ exempt = FALSE /\ cancelling = FALSE
  /\ wakeWanted = FALSE /\ shownActive = FALSE /\ data = "present"

GoIdle   == idle = FALSE /\ idle' = TRUE /\ UNCHANGED <<vm, plan, checkout, key, usedKeys, charges, periodCharges, confirmed, exempt, cancelling, wakeWanted, shownActive, data>>
Activity == vm = "running" /\ idle = TRUE /\ idle' = FALSE /\ UNCHANGED <<vm, plan, checkout, key, usedKeys, charges, periodCharges, confirmed, exempt, cancelling, wakeWanted, shownActive, data>>

\* The sleeper: only a free, idle, non-exempt computer (metal-sleeper.ts).
Sleep ==
  /\ vm = "running" /\ idle /\ ~exempt /\ plan = "free"
  /\ vm' = "asleep"
  /\ UNCHANGED <<idle, plan, checkout, key, usedKeys, charges, periodCharges, confirmed, exempt, cancelling, wakeWanted, shownActive, data>>

ClickWake == vm = "asleep" /\ ~wakeWanted /\ wakeWanted' = TRUE /\ UNCHANGED <<vm, idle, plan, checkout, key, usedKeys, charges, periodCharges, confirmed, exempt, cancelling, shownActive, data>>
Wake ==
  /\ vm = "asleep" /\ (wakeWanted \/ exempt)
  /\ vm' = "running" /\ idle' = FALSE /\ wakeWanted' = FALSE
  /\ UNCHANGED <<plan, checkout, key, usedKeys, charges, periodCharges, confirmed, exempt, cancelling, shownActive, data>>

\* "Keep it always on" opens Starter checkout; refused while one is pending or paid.
StartCheckout ==
  /\ plan = "free" /\ checkout = "none"
  /\ \E k \in Keys \ usedKeys :
       /\ key' = k /\ usedKeys' = usedKeys \cup {k}
  /\ checkout' = "open"
  /\ UNCHANGED <<vm, idle, plan, charges, periodCharges, confirmed, exempt, cancelling, wakeWanted, shownActive, data>>

\* Pay, or a client retry of it, with the same attempt key: Stripe charges once.
Pay ==
  /\ checkout \in {"open", "charged"} /\ key # 0
  /\ charges' = [charges EXCEPT ![key] = IF @ = 0 THEN 1 ELSE @]
  /\ periodCharges' = IF charges[key] = 0 THEN periodCharges + 1 ELSE periodCharges
  /\ checkout' = "charged"
  /\ UNCHANGED <<vm, idle, plan, key, usedKeys, confirmed, exempt, cancelling, wakeWanted, shownActive, data>>

\* The checkout expires unpaid: the key is spent, a new checkout gets a new one.
Abandon ==
  /\ checkout = "open"
  /\ checkout' = "none" /\ key' = 0
  /\ UNCHANGED <<vm, idle, plan, usedKeys, charges, periodCharges, confirmed, exempt, cancelling, wakeWanted, shownActive, data>>

Webhook ==
  /\ checkout = "charged" /\ ~confirmed
  /\ confirmed' = TRUE /\ plan' = "paid"
  /\ UNCHANGED <<vm, idle, checkout, key, usedKeys, charges, periodCharges, exempt, cancelling, wakeWanted, shownActive, data>>

\* The Keep-on reconciler: commits the exemption and wakes the computer.
Reconcile ==
  /\ confirmed /\ ~exempt
  /\ exempt' = TRUE
  /\ vm' = "running" /\ idle' = FALSE
  /\ UNCHANGED <<plan, checkout, key, usedKeys, charges, periodCharges, confirmed, cancelling, wakeWanted, shownActive, data>>

ShowStarterActive ==
  /\ confirmed /\ exempt /\ ~shownActive
  /\ shownActive' = TRUE
  /\ UNCHANGED <<vm, idle, plan, checkout, key, usedKeys, charges, periodCharges, confirmed, exempt, cancelling, wakeWanted, data>>

Cancel == plan = "paid" /\ ~cancelling /\ cancelling' = TRUE /\ UNCHANGED <<vm, idle, plan, checkout, key, usedKeys, charges, periodCharges, confirmed, exempt, wakeWanted, shownActive, data>>

\* Period end after cancelling: back to free, data untouched, sleep allowed again.
PeriodEnd ==
  /\ cancelling
  /\ plan' = "free" /\ cancelling' = FALSE /\ confirmed' = FALSE /\ exempt' = FALSE
  /\ checkout' = "none" /\ key' = 0 /\ periodCharges' = 0 /\ shownActive' = FALSE
  /\ UNCHANGED <<vm, idle, usedKeys, charges, wakeWanted, data>>

Next ==
  \/ GoIdle \/ Activity \/ Sleep \/ ClickWake \/ Wake
  \/ StartCheckout \/ Pay \/ Abandon \/ Webhook \/ Reconcile
  \/ ShowStarterActive \/ Cancel \/ PeriodEnd

Spec == Init /\ [][Next]_vars /\ WF_vars(Reconcile) /\ WF_vars(Wake) /\ WF_vars(Webhook)

TypeOK ==
  /\ vm \in {"running", "asleep"} /\ plan \in {"free", "paid"}
  /\ checkout \in {"none", "open", "charged"} /\ key \in Keys \cup {0}
  /\ data \in {"present", "deleted"}

NoDoubleCharge == (\A k \in Keys : charges[k] <= 1) /\ periodCharges <= 1
SleepNeverDeletesData == data = "present"
NoStarterActiveEarly == shownActive => (confirmed /\ exempt)
PaidOnlyAfterCharge == plan = "paid" => checkout = "charged"

\* Action property: the sleeper never suspends an exempt computer.
ExemptNeverSleeps == [][exempt /\ vm = "running" => vm' = "running" \/ ~exempt']_vars

ConfirmedBecomesExempt == confirmed ~> (exempt \/ ~confirmed)
WakeIsAnswered == (vm = "asleep" /\ wakeWanted) ~> vm = "running"
=============================================================================

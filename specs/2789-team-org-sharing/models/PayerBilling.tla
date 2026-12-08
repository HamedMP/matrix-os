---------------------------- MODULE PayerBilling ----------------------------
(***************************************************************************)
(* Spec 2789 (WS-11, ENG-767) layers D5 + D7: who pays for a customer's    *)
(* computers ("customer pays" or "<FDE org> pays and re-bills"), together  *)
(* with the org billing accounts that the payer port and Provision read.   *)
(* One customer org and one FDE org, each with a billing account fed by    *)
(* Stripe webhooks.                                                        *)
(*                                                                         *)
(* D5, packages/platform/src/fde-fleet/payer.ts (OrganizationPayers):      *)
(*  - FdeRequest / AdminChange = requestChange(): one revision-checked     *)
(*    UPDATE that needs no pending change, or a lapsed one. An FDE's       *)
(*    request waits 7 days; a customer admin's own change is claimed       *)
(*    ('applying') at once.                                                *)
(*  - Approve = decide("approve"): claims a live request that is waiting,  *)
(*    or whose claim is older than APPLY_LEASE_MS (LeaseLapse), with a     *)
(*    revision-checked UPDATE. Deny = decide("deny"): waiting and live.    *)
(*  - Billing / Apply / Undo = applyClaim(): the port is called outside    *)
(*    any transaction; then the payer changes only WHERE revision = the    *)
(*    claim's AND pending_state = 'applying'. On a refusal or an outage an *)
(*    approval goes back to waiting and an admin's own change is cleared.  *)
(*    An admin whose claim is gone changes nothing and is answered         *)
(*    "Changed elsewhere".                                                 *)
(*  - Crash: the process dies between the claim and Apply/Undo (or the     *)
(*    Undo write fails), leaving the row 'applying'.                       *)
(*                                                                         *)
(* D7, packages/platform/src/org-billing/accounts.ts:                      *)
(*  - The port (payerBilling) is requireActive(paying org): a read of the  *)
(*    stored account state, no Stripe call.                                *)
(*  - SyncStart / SyncReadStripe / SyncWrite = syncFromStripe(): read the  *)
(*    row, read Stripe's current state, write WHERE revision = base. A     *)
(*    lost write reads the row and Stripe again before the next attempt.   *)
(*    Webhooks carry no state, so their order does not matter.             *)
(*  - Left out: the Stripe customer id (claimCustomer), and setup_pending  *)
(*    and closing, which never count as active.                            *)
(*                                                                         *)
(* Provision, packages/platform/src/fde-fleet/quotes-batches.ts createBatch *)
(* with requirePayerReady from team/wiring.ts: read the payer and that     *)
(* org's account (one step here), then commit the batch in its own         *)
(* transaction.                                                            *)
(*                                                                         *)
(* Two guards are constants because the properties depend on them. The     *)
(* configs set both TRUE, and the model then mirrors the code: payer.ts    *)
(* and accounts.ts have both guards. FALSE is the protocol without the     *)
(* guard (the code before this model found the two bugs), kept so that the *)
(* violation can be reproduced; TLC then finds it:                         *)
(*  - SyncRetryRereadsStripe (the retry loop in syncFromStripe): after a   *)
(*    lost account write, read Stripe again before the next attempt. FALSE *)
(*    reuses the earlier Stripe read against the new revision and can      *)
(*    overwrite a newer state (AccountWriteNeverGoesBack).                 *)
(*  - ReplaceAbandonedClaim (the WHERE of requestChange): a claim left     *)
(*    'applying' past both its lease and the request's 7 days counts as    *)
(*    lapsed, so a new request replaces it. FALSE leaves the org with a    *)
(*    request nobody can decide or replace (NoDeadPayerRequest).           *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS
  Admins,                  \* customer admins: approve, deny, or change the payer themselves
  Syncers,                 \* concurrent org-billing webhook handlers
  InitCustomerAccount,     \* the customer org's billing state at the start (Stripe and stored)
  InitFdeAccount,          \* the FDE org's billing state at the start (Stripe and stored)
  Volatile,                \* the orgs whose Stripe state changes during the run
  MaxRev,                  \* no request or decision starts at or past this payer revision
  MaxStripeChanges,        \* Stripe state changes
  MaxFaults,               \* billing outages + crashes
  MaxBatches,              \* batches Provision may commit
  SyncRetryRereadsStripe,  \* see the header
  ReplaceAbandonedClaim    \* see the header

Kinds == {"customer", "fde_org"}          \* payer kind; also names the org that pays
Other(k) == IF k = "customer" THEN "fde_org" ELSE "customer"
AccountStates == {"none", "active", "past_due"}

VARIABLES
  \* organization_payers (one row: the customer org)
  payer,        \* payer_kind
  pending,      \* pending_kind, or "none"
  pstate,       \* pending_state: "none" | "waiting" | "applying"
  expired,      \* now >= pending_expires_at
  leaseOut,     \* applying_since < now - APPLY_LEASE_MS
  rev,          \* revision
  \* a customer admin inside applyClaim
  apc,          \* admin -> "idle" | "billing" | "accepted" | "failed"
  claimRev,     \* admin -> the revision its claim wrote (0 when idle)
  claimTarget,  \* admin -> the payer it is applying
  claimMode,    \* admin -> on failure: "release" (an approval) | "clear" (its own change)
  \* Stripe and organization_billing_accounts (one row per org)
  stripeLog,    \* org -> every state Stripe has had; the last one is current
  event,        \* org -> a webhook is waiting to be delivered
  account,      \* org -> stored state
  accRev,       \* org -> stored revision
  accVer,       \* org -> which Stripe state (index in stripeLog) the stored state was read from
  \* a webhook handler inside syncFromStripe
  spc,          \* syncer -> "idle" | "stripe" | "write"
  sOrg, sBase, sSnap, sVer,
  \* Provision (createBatch)
  ppc,          \* "idle" | "checked"
  batches,      \* committed batches
  \* bookkeeping for the properties and bounds
  lapsed,       \* the pending request's 7 days passed while it waited
  openCount,    \* requests created and not yet applied, denied, cleared or lapsed
  faults

payerRow == <<payer, pending, pstate, expired, leaseOut, rev, lapsed, openCount>>
adminVars == <<apc, claimRev, claimTarget, claimMode>>
billingVars == <<stripeLog, event, account, accRev, accVer>>
syncVars == <<spc, sOrg, sBase, sSnap, sVer>>
provisionVars == <<ppc, batches>>
vars == <<payerRow, adminVars, billingVars, syncVars, provisionVars, faults>>

Stripe(o) == stripeLog[o][Len(stripeLog[o])]
StripeChanges == Len(stripeLog["customer"]) + Len(stripeLog["fde_org"]) - 2
InitAccount(o) == IF o = "customer" THEN InitCustomerAccount ELSE InitFdeAccount

Init ==
  /\ payer = "customer"
  /\ pending = "none" /\ pstate = "none" /\ expired = FALSE /\ leaseOut = FALSE
  /\ rev = 1
  /\ lapsed = FALSE /\ openCount = 0
  /\ apc = [a \in Admins |-> "idle"]
  /\ claimRev = [a \in Admins |-> 0]
  /\ claimTarget = [a \in Admins |-> "none"]
  /\ claimMode = [a \in Admins |-> "none"]
  /\ stripeLog = [o \in Kinds |-> <<InitAccount(o)>>]
  /\ event = [o \in Kinds |-> o \in Volatile]   \* a late or duplicate delivery may be in flight
  /\ account = [o \in Kinds |-> InitAccount(o)]
  /\ accRev = [o \in Kinds |-> 1]
  /\ accVer = [o \in Kinds |-> 1]
  /\ spc = [w \in Syncers |-> "idle"]
  /\ sOrg = [w \in Syncers |-> "none"]
  /\ sBase = [w \in Syncers |-> 0]
  /\ sSnap = [w \in Syncers |-> "none"]
  /\ sVer = [w \in Syncers |-> 0]
  /\ ppc = "idle" /\ batches = 0
  /\ faults = 0

-----------------------------------------------------------------------------
\* The WHERE clauses of payer.ts.

Live == pending # "none" /\ ~expired                                               \* pending_expires_at > now
Claimable == Live /\ (pstate = "waiting" \/ (pstate = "applying" /\ leaseOut))     \* decide("approve")
Deniable == Live /\ pstate = "waiting"                                             \* decide("deny")
Lapsed ==
  /\ pending # "none" /\ expired
  /\ pstate = "waiting" \/ (ReplaceAbandonedClaim /\ pstate = "applying" /\ leaseOut)
Replaceable == pending = "none" \/ Lapsed                                          \* requestChange()
HoldsClaim(a) == rev = claimRev[a] /\ pstate = "applying"                          \* applyClaim()

\* The pending request ends: applied, denied or cleared.
ClosePending ==
  /\ pending' = "none" /\ pstate' = "none" /\ expired' = FALSE /\ leaseOut' = FALSE
  /\ lapsed' = FALSE
  /\ openCount' = IF lapsed THEN openCount ELSE openCount - 1
  /\ rev' = rev + 1

Claim(a, target, mode) ==
  /\ apc' = [apc EXCEPT ![a] = "billing"]
  /\ claimRev' = [claimRev EXCEPT ![a] = rev + 1]
  /\ claimTarget' = [claimTarget EXCEPT ![a] = target]
  /\ claimMode' = [claimMode EXCEPT ![a] = mode]

Done(a) ==
  /\ apc' = [apc EXCEPT ![a] = "idle"]
  /\ claimRev' = [claimRev EXCEPT ![a] = 0]
  /\ claimTarget' = [claimTarget EXCEPT ![a] = "none"]
  /\ claimMode' = [claimMode EXCEPT ![a] = "none"]

\* requestChange(): the target is the payer that is not the current one ("Already the payer" otherwise).
\* An abandoned claim it replaces lapses at this moment.
OpenRequest(state) ==
  /\ rev < MaxRev
  /\ Replaceable
  /\ pending' = Other(payer)
  /\ pstate' = state
  /\ expired' = FALSE
  /\ leaseOut' = FALSE
  /\ rev' = rev + 1
  /\ lapsed' = FALSE
  /\ openCount' = IF pending # "none" /\ ~lapsed /\ Lapsed THEN openCount ELSE openCount + 1
  /\ UNCHANGED payer

\* An FDE asks; the request waits for a customer admin.
FdeRequest ==
  /\ OpenRequest("waiting")
  /\ UNCHANGED <<adminVars, billingVars, syncVars, provisionVars, faults>>

\* A customer admin changes the payer: the request is created already claimed.
AdminChange(a) ==
  /\ apc[a] = "idle"
  /\ OpenRequest("applying")
  /\ Claim(a, Other(payer), "clear")
  /\ UNCHANGED <<billingVars, syncVars, provisionVars, faults>>

Approve(a) ==
  /\ apc[a] = "idle"
  /\ rev < MaxRev
  /\ Claimable
  /\ pstate' = "applying"
  /\ leaseOut' = FALSE
  /\ rev' = rev + 1
  /\ Claim(a, pending, "release")
  /\ UNCHANGED <<payer, pending, expired, lapsed, openCount, billingVars, syncVars, provisionVars, faults>>

Deny ==
  /\ rev < MaxRev
  /\ Deniable
  /\ ClosePending
  /\ UNCHANGED <<payer, adminVars, billingVars, syncVars, provisionVars, faults>>

\* The port: requireActive(paying org) on the stored account, or an outage.
Billing(a) ==
  /\ apc[a] = "billing"
  /\ \/ /\ apc' = [apc EXCEPT ![a] = IF account[claimTarget[a]] = "active" THEN "accepted" ELSE "failed"]
        /\ UNCHANGED faults
     \/ /\ faults < MaxFaults
        /\ faults' = faults + 1
        /\ apc' = [apc EXCEPT ![a] = "failed"]
  /\ UNCHANGED <<payerRow, claimRev, claimTarget, claimMode, billingVars, syncVars, provisionVars>>

\* Billing accepted: the payer changes only if this admin still holds the claim.
Apply(a) ==
  /\ apc[a] = "accepted"
  /\ IF HoldsClaim(a)
       THEN payer' = claimTarget[a] /\ ClosePending
       ELSE UNCHANGED payerRow
  /\ Done(a)
  /\ UNCHANGED <<billingVars, syncVars, provisionVars, faults>>

\* Billing refused or failed: an approval goes back to waiting, an admin's own change is cleared.
Undo(a) ==
  /\ apc[a] = "failed"
  /\ IF HoldsClaim(a)
       THEN IF claimMode[a] = "release"
              THEN /\ pstate' = "waiting"
                   /\ leaseOut' = FALSE
                   /\ rev' = rev + 1
                   /\ lapsed' = (lapsed \/ expired)
                   /\ openCount' = IF expired /\ ~lapsed THEN openCount - 1 ELSE openCount
                   /\ UNCHANGED <<pending, expired>>
              ELSE ClosePending
       ELSE UNCHANGED <<pending, pstate, expired, leaseOut, rev, lapsed, openCount>>
  /\ Done(a)
  /\ UNCHANGED <<payer, billingVars, syncVars, provisionVars, faults>>

\* The process dies inside applyClaim (or its Undo write fails): the row stays 'applying'.
Crash(a) ==
  /\ apc[a] # "idle"
  /\ faults < MaxFaults
  /\ faults' = faults + 1
  /\ Done(a)
  /\ UNCHANGED <<payerRow, billingVars, syncVars, provisionVars>>

\* Time: the request's 7 days pass; a claim's lease passes while its holder may still be in the billing call.
Expire ==
  /\ pending # "none"
  /\ ~expired
  /\ expired' = TRUE
  /\ lapsed' = (pstate = "waiting")
  /\ openCount' = IF pstate = "waiting" THEN openCount - 1 ELSE openCount
  /\ UNCHANGED <<payer, pending, pstate, leaseOut, rev, adminVars, billingVars, syncVars, provisionVars, faults>>

LeaseLapse ==
  /\ pstate = "applying"
  /\ ~leaseOut
  /\ leaseOut' = TRUE
  /\ UNCHANGED <<payer, pending, pstate, expired, rev, lapsed, openCount, adminVars, billingVars, syncVars, provisionVars, faults>>

-----------------------------------------------------------------------------
\* Stripe and the stored account (accounts.ts syncFromStripe).

\* A card is added or removed, an invoice fails or is paid. Stripe sends a webhook.
StripeChange(o, s) ==
  /\ StripeChanges < MaxStripeChanges
  /\ s # Stripe(o)
  /\ stripeLog' = [stripeLog EXCEPT ![o] = Append(@, s)]
  /\ event' = [event EXCEPT ![o] = TRUE]
  /\ UNCHANGED <<account, accRev, accVer, payerRow, adminVars, syncVars, provisionVars, faults>>

\* A webhook is delivered: the handler reads the account row.
SyncStart(w, o) ==
  /\ spc[w] = "idle"
  /\ event[o]
  /\ event' = [event EXCEPT ![o] = FALSE]
  /\ spc' = [spc EXCEPT ![w] = "stripe"]
  /\ sOrg' = [sOrg EXCEPT ![w] = o]
  /\ sBase' = [sBase EXCEPT ![w] = accRev[o]]
  /\ UNCHANGED <<sSnap, sVer, stripeLog, account, accRev, accVer, payerRow, adminVars, provisionVars, faults>>

\* ... then Stripe's current state, outside any transaction.
SyncReadStripe(w) ==
  /\ spc[w] = "stripe"
  /\ sSnap' = [sSnap EXCEPT ![w] = Stripe(sOrg[w])]
  /\ sVer' = [sVer EXCEPT ![w] = Len(stripeLog[sOrg[w]])]
  /\ spc' = [spc EXCEPT ![w] = "write"]
  /\ UNCHANGED <<sOrg, sBase, billingVars, payerRow, adminVars, provisionVars, faults>>

\* ... then writes WHERE revision = base. A lost write reads the row again (and Stripe, see the header).
SyncWrite(w) ==
  /\ spc[w] = "write"
  /\ IF accRev[sOrg[w]] = sBase[w]
       THEN /\ account' = [account EXCEPT ![sOrg[w]] = sSnap[w]]
            /\ accVer' = [accVer EXCEPT ![sOrg[w]] = sVer[w]]
            /\ accRev' = [accRev EXCEPT ![sOrg[w]] = @ + 1]
            /\ spc' = [spc EXCEPT ![w] = "idle"]
            /\ sOrg' = [sOrg EXCEPT ![w] = "none"]
            /\ sBase' = [sBase EXCEPT ![w] = 0]
            /\ sSnap' = [sSnap EXCEPT ![w] = "none"]
            /\ sVer' = [sVer EXCEPT ![w] = 0]
       ELSE /\ sBase' = [sBase EXCEPT ![w] = accRev[sOrg[w]]]
            /\ spc' = [spc EXCEPT ![w] = IF SyncRetryRereadsStripe THEN "stripe" ELSE "write"]
            /\ UNCHANGED <<account, accVer, accRev, sOrg, sSnap, sVer>>
  /\ UNCHANGED <<stripeLog, event, payerRow, adminVars, provisionVars, faults>>

SyncStep(w) == (\E o \in Kinds : SyncStart(w, o)) \/ SyncReadStripe(w) \/ SyncWrite(w)

-----------------------------------------------------------------------------
\* Provision (createBatch). requirePayerReady reads the stored payer and that org's account; a refusal
\* ("Add a card for <org> first" / "Update the card for <org>") changes nothing, so only a pass is a step.

ProvisionCheck ==
  /\ ppc = "idle"
  /\ batches < MaxBatches
  /\ account[payer] = "active"
  /\ ppc' = "checked"
  /\ UNCHANGED <<batches, payerRow, adminVars, billingVars, syncVars, faults>>

ProvisionCommit ==
  /\ ppc = "checked"
  /\ batches' = batches + 1
  /\ ppc' = "idle"
  /\ UNCHANGED <<payerRow, adminVars, billingVars, syncVars, faults>>

-----------------------------------------------------------------------------
AdminStep(a) == Billing(a) \/ Apply(a) \/ Undo(a)

Next ==
  \/ FdeRequest
  \/ Deny
  \/ \E a \in Admins : AdminChange(a) \/ Approve(a) \/ AdminStep(a) \/ Crash(a)
  \/ Expire
  \/ LeaseLapse
  \/ \E o \in Volatile, s \in AccountStates : StripeChange(o, s)
  \/ \E w \in Syncers : SyncStep(w)
  \/ ProvisionCheck
  \/ ProvisionCommit

\* Fair: time passes, a running request finishes, a webhook is delivered and handled. People need not act.
Spec ==
  /\ Init /\ [][Next]_vars
  /\ WF_vars(Expire)
  /\ \A a \in Admins : WF_vars(AdminStep(a))
  /\ \A w \in Syncers : WF_vars(SyncStep(w))

\* Requests and decisions stop at MaxRev and each is followed by at most one more revision, so this
\* never cuts a reachable state (and cannot distort fairness); it documents the bound.
StateBound == rev <= MaxRev + 1

-----------------------------------------------------------------------------
\* Safety: invariants.

TypeOK ==
  /\ payer \in Kinds
  /\ pending \in Kinds \cup {"none"}
  /\ pstate \in {"none", "waiting", "applying"}
  /\ (pending = "none") = (pstate = "none")
  /\ pending # payer
  /\ expired \in BOOLEAN /\ leaseOut \in BOOLEAN /\ lapsed \in BOOLEAN
  /\ rev \in 1..(MaxRev + 1)
  /\ apc \in [Admins -> {"idle", "billing", "accepted", "failed"}]
  /\ claimRev \in [Admins -> 0..(MaxRev + 1)]
  /\ claimTarget \in [Admins -> Kinds \cup {"none"}]
  /\ claimMode \in [Admins -> {"none", "release", "clear"}]
  /\ account \in [Kinds -> AccountStates]
  /\ \A o \in Kinds : accVer[o] \in 1..Len(stripeLog[o])
  /\ spc \in [Syncers -> {"idle", "stripe", "write"}]
  /\ ppc \in {"idle", "checked"}
  /\ batches \in 0..MaxBatches
  /\ faults \in 0..MaxFaults

\* One open payer change per org: a new request never sits beside one that is still live or being applied.
AtMostOneOpenPayerChange ==
  /\ openCount <= 1
  /\ openCount = IF pending # "none" /\ ~lapsed THEN 1 ELSE 0

\* One winner per revision: two admins inside applyClaim never hold the same claim.
OneWinnerPerRevision ==
  \A a, b \in Admins : (a # b /\ apc[a] # "idle" /\ apc[b] # "idle") => claimRev[a] # claimRev[b]

\* A request that lapsed (its 7 days passed while it waited) is never claimed, so it is never applied.
LapsedRequestNeverApplied == lapsed => pstate = "waiting"

\* A pending change can always move again: someone holds it, an admin can decide it, a new request can
\* replace it, or its claim's lease is still running.
HeldNow == \E a \in Admins : apc[a] # "idle" /\ claimRev[a] = rev
NoDeadPayerRequest ==
  pending # "none" => (HeldNow \/ Claimable \/ Deniable \/ Lapsed \/ (pstate = "applying" /\ ~leaseOut))

\* The stored account state is a state Stripe really had: the one at the read that produced the write.
AccountStateIsItsStripeRead == \A o \in Kinds : account[o] = stripeLog[o][accVer[o]]

\* Once every webhook for an org is handled, the stored state is Stripe's current state.
SettledAccountMatchesStripe ==
  \A o \in Kinds : (~event[o] /\ \A w \in Syncers : sOrg[w] # o) => account[o] = Stripe(o)

-----------------------------------------------------------------------------
\* Safety: properties of single steps.

\* The stored payer changes only through an admin who holds the current claim and whose port call found
\* the paying org's account active when it checked.
PayerChangesOnlyAfterActivePortCheck ==
  [][/\ payer' # payer => \E a \in Admins : apc[a] = "accepted" /\ claimRev[a] = rev /\ payer' = claimTarget[a]
     /\ \A a \in Admins : (apc[a] # "accepted" /\ apc'[a] = "accepted") => account[claimTarget[a]] = "active"]_vars

\* No decision applies twice: a claimed request ends only through the admin who holds its current claim,
\* and a payer change uses up the request it applies in the same step.
NoDecisionAppliesTwice ==
  [][/\ (pstate = "applying" /\ pstate' = "none") =>
          \E a \in Admins : apc[a] # "idle" /\ claimRev[a] = rev /\ apc'[a] = "idle"
     /\ payer' # payer => (pstate = "applying" /\ payer' = pending /\ pending' = "none")]_vars

\* Provision commits only after its own check found the stored payer's account active at that moment,
\* whatever an earlier payer decision or quote saw. (The batch insert follows in its own transaction;
\* the state can change after any check.)
ProvisionCommitsOnlyAfterActiveCheck ==
  [][/\ batches' # batches => ppc = "checked"
     /\ (ppc = "idle" /\ ppc' = "checked") => account[payer] = "active"]_vars

\* No stale overwrite: an account write never replaces a newer Stripe read with an older one.
AccountWriteNeverGoesBack == [][\A o \in Kinds : accVer'[o] >= accVer[o]]_vars

-----------------------------------------------------------------------------
\* Liveness.

\* A live waiting request does not wait forever: it is decided, or its 7 days pass.
WaitingRequestLeaves == (pstate = "waiting" /\ ~expired) ~> ~(pstate = "waiting" /\ ~expired)

\* An admin inside applyClaim always comes out (applied, released, cleared, or lost the claim).
ClaimHolderFinishes == \A a \in Admins : (apc[a] # "idle") ~> (apc[a] = "idle")

\* Stripe stops changing, and then the stored accounts match it for good.
AccountsSettle == <>[](\A o \in Kinds : account[o] = Stripe(o))

=============================================================================

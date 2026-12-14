# Metal guest update attempt state machine

[ENG-791](https://linear.app/matrix-os/issue/ENG-791) · [Rollout spec](spec.md)

This is the implementation contract for managed customer metal applies. A request
is the desired release. An attempt is one execution with an immutable ID and pin.
A retry creates a new attempt. A superseding request can replace the desired
release while the previous attempt is still running or recovering.

An operator-requested downgrade runs through the same apply states with explicit
rollback authority. Restoration is the automatic recovery of this attempt's own
pre-update snapshot. It can only restore that snapshot.

## States and transitions

Platform states are durable in Postgres. Guest phases after admission use a
root-owned journal. The platform records the terminal outcome from authenticated
evidence. Phases such as `Installing` can advance locally between platform calls.

| From → to | Trigger and durable effect |
| --- | --- |
| New request → **Queued** | Record the intent and generation. Resolve an explicit version or channel to a registered version, SHA-256, source commit, and size. Resolve a subscription on the first eligible wake and persist its pin once. A duplicate preserves request ID, pin, and retry time. A suspended guest waits for its ordinary wake. |
| Queued → **Reserved** | On a runnable generation, lock host then machine. Recheck the request, retry time, and mutually exclusive suspend claim. Insert the immutable attempt and acquire the machine claim, suspend fence, and host slot in one transaction. |
| Reserved → **Dispatched** | Check fresh thin-pool free bytes, data, and metadata against size and configured limits while the slot is held. Check the current guest supports the protocol and that the pin is eligible. Persist dispatch eligibility and proof issuance before sending the bounded gateway POST. A 202 acknowledges staging. A lost response leaves admission open until the platform closes it. |
| Reserved or Dispatched → **Settled** | On preflight rejection, definitive delivery rejection, expiry, cancellation, or supersession, close admission under the machine lock. If no admission committed, record `not_admitted` plus the reason and release both reservations in that transaction. If admission won the race, follow the admitted cancellation path. |
| Dispatched → **Admitted** | Under the guest updater lock, durably mark the envelope as presented before the single admission call. The platform atomically validates the claim and consumes the proof to admit this attempt. Persist the confirmed admission in the guest journal before staging work. |
| Admitted → **Prepared** | Revalidate version ordering against installed and running versions. Verify manifest, digest, packaged build and protocol. Stage the candidate and seal the baseline snapshot before touching live services. Rejection cleans only attempt staging. |
| Prepared → **Stopping** → **Installing** | Persist stop intent and the baseline service set before the first stop. Confirm affected services have stopped before replacing artifacts. After that, every stop, phase-write, install, or health failure goes through verified restoration. |
| Installing → **Ready** | Candidate runs for local health verification while the attempt stays fenced. Keep candidate traffic gated until commit and quarantine it again if recovery cannot verify service state. Verify candidate app, helpers, required services, running version and source commit. Seal staged metadata and a durable record of readiness before asking to commit. An already-current target may take Admitted → Ready after verifying installed and running identity and required finalization under the same lock. |
| Ready → **Commit decided** | A platform transaction records the irrevocable commit decision only for the live admitted attempt with valid readiness and no cancellation. From this point recovery completes the candidate. A lost decision response is resolved by reading the attempt. |
| Commit decided → **Finalizing** → **Report pending** | Persist the commit decision locally and publish candidate `release.json` atomically. Retry any failed required finalization and recheck installed and running evidence. Seal a terminal `installed` receipt after all required work and staging cleanup. |
| Admitted through Ready → **Cancelling** → **Restoring** | A failure, deadline, or supersession may win the platform cancellation decision before commit. With stop intent, quiesce the candidate and restore the sealed baseline. Before stop intent, discard staging and verify the baseline stayed intact. An abandoned admission with no staging seals a no-mutation receipt. |
| Restoring → **Report pending** | Verify restored artifacts first, then restore and verify service state. Seal a terminal `restored` or `unchanged` receipt with the failure reason and result. A failed restore or receipt write stays in recovery. |
| Report pending → **Settled** | Platform accepts the terminal receipt and atomically records the outcome and releases the machine claim, suspend fence, and host slot. Guest retires its authoritative journal and receipt after an acknowledgment or readback of that same outcome. |

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Reserved: runnable and claims acquired
    Reserved --> Dispatched: preflight and proof issued
    Reserved --> Settled: admission closed before dispatch
    Dispatched --> Settled: admission closed without a winner
    Dispatched --> Admitted: proof consumed
    Admitted --> Prepared: pin verified and baseline sealed
    Prepared --> Stopping: stop intent persisted
    Stopping --> Installing: services stopped
    Installing --> Ready: candidate verified
    Admitted --> Ready: already current and verified
    Ready --> CommitDecided: commit wins
    CommitDecided --> Finalizing: publish release metadata
    Finalizing --> Finalizing: retry required work
    Finalizing --> ReportPending: installed receipt
    Admitted --> Cancelling: failure or cancellation wins
    Prepared --> Cancelling: failure or cancellation wins
    Stopping --> Cancelling: failure or cancellation wins
    Installing --> Cancelling: failure or cancellation wins
    Ready --> Cancelling: cancellation wins
    Cancelling --> Restoring
    Restoring --> Restoring: retry and verify
    Restoring --> ReportPending: unchanged or restored receipt
    ReportPending --> ReportPending: retry delivery
    ReportPending --> Settled: record outcome and release both claims
    Settled --> [*]
```

## Durable records and writers

All platform writes compare machine ID, metal host and VM IDs, generation,
request ID, and attempt ID against the active claim as applicable. When a write
needs multiple locks the order is host → machine → attempt. A transaction that
only needs machine → attempt must never take a host lock later. Network calls
run outside those transactions. The machine lifecycle uses the same generation
and fence checks for suspend, replacement and any competing lifecycle action.

| Record | Owner and authorized writer | Transaction or lock |
| --- | --- | --- |
| Desired intent and pin on machine row | Platform. The authenticated deploy handler queues or supersedes intent. The worker resolves an unpinned subscription. | Machine-row lock or conditional update for the current request and generation. Supersession updates intent and decides cancellation of any undecided old attempt in the same transaction. |
| Active machine claim | Platform. The worker reserves or settles it. It points to the immutable attempt, independently of the desired request. | Reservation and settlement transactions lock host and machine. A compare-and-set on the exact claim prevents stale pollers from clearing a successor. |
| Attempt row | Platform. Worker creates it and records deadline observations. Authenticated agent calls drive admission, readiness, and receipt handling. | Machine and attempt locks serialize admission, revocation, commit, and cancellation. Terminalization also locks the host. Store the immutable pin, original request, generation, host/VM IDs, decision, reason, timestamps and terminal evidence. Once written, the terminal outcome is immutable. |
| Dispatch and rollback proof | Platform mints the envelope. Only the authenticated privileged guest executor can redeem it. The attempt row holds nonce, expiry and issuance/consumption/revocation state. | Issue in a committed transaction before dispatch. Consume or revoke under machine and attempt locks. Gateway verification is read-only. Signature keys stay on the platform. |
| Host slot | Platform worker owns the logical single slot on the metal host. | Host-row lock on acquire and release. The exact attempt owns it until terminalization. Capacity is sampled after acquire and before dispatch. Failure closes admission through the same settlement path. |
| Suspend fence | Platform owns the fence on the generation's active machine claim. Worker acquires/releases it and the sleeper checks it. | Reservation and settlement transactions update it with the slot. The sleeper's guarded claim uses the same machine row. A suspend claim can yield only after suspend reconciliation proves the VM runnable and no suspend can still execute. |
| Guest request file | Gateway writes the bounded dispatch envelope. The privileged guest executor ingests it and may retire it. The file is a transport mailbox. | Serialized staging, exclusive create or atomic publication, attempt-keyed handoff. The executor rereads and validates under the local updater lock. Retirement by attempt ID leaves successor files alone. |
| Guest journal, snapshot and receipt | Privileged executor and recovery runner own and write these records. The gateway and ordinary runtime have no write authority. | One guest updater lock shared by managed, manual, passive and recovery paths, including child writers. Each journal boundary uses a same-filesystem temp write, sync, rename and directory sync. Seal the snapshot before stop. Preserve critical receipts until platform acknowledgment. |
| `/opt/matrix/release.json` | Privileged updater publishes installed-artifact provenance. Recovery restores exact baseline bytes or confirmed absence on cancellation. | Local updater lock. Publish atomically after durable commit decision. Sync before reporting completion. Keep attempt identity and progress in the journal so same-version metadata is unambiguous. |

Gateway idle, a missing mailbox file, a version string, and a process exit code
are observations. All finalization paths use an exact attempt decision and
receipt or a platform transaction that proves admission never committed.

## Authority and recovery wiring

| Boundary | Authority |
| --- | --- |
| `POST /vps/deploy` | Existing platform operator authorization. A downgrade grant requires a single customer handle, exact registered version, and explicit `allowRollback: true`. Preview artifacts, wildcard rollback, and channel/subscription downgrade grants are rejected. |
| Platform → gateway pinned dispatch | Verified TLS, current VM and generation, and a platform-authenticated dispatch envelope. Bind its purpose, machine/host/VM identity, generation, request and attempt IDs, version/digest/build, expiry, and rollback decision to the signature. Gateway preflight checks the live issued attempt. |
| Executor → platform admission, decision and terminal receipt | A purpose-scoped, generation-bound machine identity available only to the privileged updater. Inject it into root-only configuration per VM generation during bootstrap, outside the golden image. Use authenticated TLS to platform independently of the gateway. Admission also requires the signed envelope. Decision and receipt calls validate the exact active attempt and the allowed state transition. |
| Local automatic restoration | The sealed snapshot identifies the only authorized restoration target. The privileged runner enforces existing protected-runtime and funded-host recovery checks. |

Gateway startup accepts staging only after the managed protocol is ready. The
guest runner replays its journal before enabling update triggers and gates normal
service startup on recovery whenever it may find a partially restored or installed
runtime. The runner and recovery entry point must survive replacement of the
app, gateway, and candidate helpers. They send durable receipts directly to
platform, including during a gateway outage. Both the installed guest and the
candidate must support compatible journal recovery and settlement before stop.
Legacy guests wait for a separately qualified bootstrap.
On migration, keep existing unresolved claims fenced. Pause managed admission
for those generations until verified recovery or host fencing accounts for each
legacy claim and its slot.

Validate strict bounded payloads and allowed state transitions at every boundary.
Use a 4 KiB control body limit and fixed route/file names derived from validated
IDs. Verify signatures in constant time and keep machine credentials and signing
keys out of mailboxes, URLs and logs. Return generic client errors and record
structured attempt IDs and reason codes server-side. Retain one unresolved
snapshot and bounded staging per guest, including an outbox receipt while it is
unacknowledged. Reclaim
temporary artifacts only when no recovery or protected repair references them.
Terminal history and retired attempt IDs follow the platform audit retention
policy. Absent and retired attempts can never authorize an admission.

### Single-use admission, including failed consumption

1. Gateway can verify and stage the same envelope idempotently. Only the
   privileged executor can present it. It first fsyncs a one-way local
   `presented` marker keyed by generation and attempt ID. If this write fails,
   the executor stops before calling admission and requests revocation when
   reachable. Fail closed while durable journal storage is unavailable.
2. The platform revalidates the signed envelope, live claim, actor and expiry in
   the admission transaction. It transitions `issued → consumed` with
   `Dispatched → Admitted`. The executor does not retry the consuming call.
   Duplicate verifier or status calls grant no execution authority.
3. On rejection, DB error, or response loss, mark admission abandoned and
   request a cancellation/revocation. The durable `presented` marker is enough
   to force abandonment if the process dies before writing that result.
   Keep the marker through restart and until the old attempt is durably closed.
   A pre-commit DB error may leave an issued proof in Postgres, but the only
   authorized redeemer has fenced it out locally. The platform revoke CAS or
   admission expiry closes that residual window. If admission committed and
   its acknowledgment was lost, settle using the executor's no-mutation
   receipt. Readback of admitted status never resumes an abandoned admission.
4. A retry requires a settled predecessor, a fresh attempt ID and fresh proof.
   The platform may issue another rollback proof only from a still-current,
   authorized exact request. An owner sync JWT, proxied owner credentials, and
   a copied request file confer no authority to redeem, commit or settle.

## Failure, restart and release rules

The platform's commit/cancel decision is a compare-and-set from undecided under
the same attempt lock. A commit can win only while the attempt is live, before
the persisted deadline and after durable readiness. The cancel winner revokes
admission and closes commit. From commit decision onward, recovery moves forward.
The local commit and platform decision are separate durable writes. The guest
journals `ready` before sending the commit call and may publish metadata only
after obtaining the durable decision. An ambiguous decision leaves the candidate
fenced. The runner reads the same attempt or requests cancellation and follows
the returned winner before it publishes or restores.

| Failure or exit | Runtime and recorded result | Reservation handling |
| --- | --- | --- |
| Capacity, incompatible guest, expired dispatch, stage/write failure or rejected/lost POST | Preserve baseline. A dispatch error can be ambiguous. The platform closes admission and records `not_admitted` with cause if consume never committed. | Release in the same transaction only if admission closed unconsumed. If consumed, wait for a no-mutation or restoration receipt. |
| Failed or unconfirmed consume | Persist abandonment as above. Submit the no-mutation evidence when platform is reachable. | Never redispatch this proof. Settle once the platform proves unconsumed revocation or accepts the admitted attempt's receipt. |
| Before stop intent, including manifest, digest, legacy candidate, or snapshot failure | Keep the baseline app and its running state. Remove attempt staging and record `unchanged` with cause. A crash after stop intent follows restoration even if the first stop never ran. | Retain until receipt settlement. |
| After stop intent, including partial stop, phase write, swap, helper/unit installation, prerequisite, runtime health, or pre-decision metadata staging failure | Stop candidate services and restore app and version marker, prior metadata, privileged helpers, systemd units/drop-ins and enablement, terminal generation and reversible migration, protected config, and previous service/HTTPS state. Remove candidate-only artifacts. Restore from the sealed manifest, including recorded absent paths. Preserve owner data and use only guarded inverses for migrations. | Hold during restoration and verification, then settle `restored` with the original error. |
| Restore step or restored-service verification fails | Retain snapshot, journal and failed phase. Keep affected services stopped or gated until every artifact verifies. Then reload units, restore actual active/inactive state and verify expected local health before recording `restored`. Repeat safely after any failed step. | Keep both claims and alert when recovery exceeds the deadline. No terminal receipt or new apply while restoration is partial. |
| Crash during or after commit decision, or metadata publication fails | Read or reuse the durably confirmed commit decision. Finish the candidate and retry metadata publication. A crash between rename and journal advance revalidates the candidate and exact metadata before continuing. | Keep both claims until finalization and receipt. |
| Post-commit required step fails | Persist retryable `Finalizing` with failing step and candidate identity. Retry required Symphony retirement, durable Hermes scheduling, legacy credential removal, protected repair retirement and attempt cleanup. Browser/Hermes background work may proceed separately once its required handoff is durable. Verify candidate state again before `installed`. | Keep both claims while required work remains. Record attempts to finalize without converting the committed apply into a pre-commit failure. |
| Agent crash, process kill or guest reboot | Recovery holds the same local lock. Abandon uncertain admission, restore an undecided interrupted apply after cancellation, or finish a committed apply. With stop intent, hold the service start gate until the correct artifacts verify. Retransmit sealed receipts, including after ack loss. | Retain the claims until the exact attempt settles. A platform crash leaves the transaction either committed or rolled back and the next worker reads that state. |
| Gateway outage | The root recovery path and platform receipt channel continue. Local service failure enters cancellation/restoration or committed finalization according to the decision. | A dead gateway alone releases neither claim. A valid receipt settles even while gateway ingress is unavailable. |
| Platform or DB outage | No new admit or commit. Before a commit could have been sent, the runner may locally latch abandonment and restore from its snapshot. If commit may have been sent, wait for the durable decision. With a known decision, finish recovery or finalization locally and retain the outbox. | Reconcile on reconnect. Keep reservations during ambiguity. |
| Deadline and late success | Persist a deadline observation even for a busy or unreachable guest. If undecided, atomically cancel. A late commit request then fails. If commit already won, record the deadline observation and accept a later verified `installed` receipt for this same attempt. Keep the deadline history. | Release on proven unconsumed revocation or terminal receipt, according to the winner. A late probe or receipt cannot rewrite a terminal outcome. |
| Superseding target | Store the new request separately. Cancel the previous attempt if undecided. If committed, let it finish. Preserve its pin and outcome, even if its old target subsequently appears installed. | The old attempt releases its own claims. Only change the request/backoff when the desired request ID still matches that attempt. Admit the new target afterward. |

If the guest cannot recover or return a receipt, the attempt remains fenced and
requires operator recovery. Unreachable or elapsed time provides no proof that a
VM cannot resume. Any separately authorized generation retirement must first
prove at the host that the old executor and disk writers are stopped and cannot
resume. Only then can platform terminalize the old attempt with that evidence,
release the host slot and tombstone its suspend fence without making the retired
generation eligible for suspend or wake.

### Exactly-once settlement and timeout budgets

Settlement locks host, machine and attempt, checks the exact claim, checks for
a compatible terminal receipt, proof that admission closed unconsumed, or the
verified host retirement evidence above. It inserts the terminal outcome,
clears the claim/fence/slot, and conditionally updates
desired intent or backoff in the same commit. A receipt seals the decision,
attempt identity, resulting evidence and absence of further live runtime writes
by that attempt. An identical retry returns the saved outcome. Conflicting
receipts are rejected and logged. Retaining a receipt or a sealed backup after
settlement conveys no write authority. Reap only after acknowledgment or exact
outcome readback.

- Dispatch and admission use the existing 60-second proof window. Use platform
  time at consume. Expiry closes unused admission, and consumed attempts
  continue under their stored decision.
- Bound probe calls at 5 seconds and dispatch/control calls at 10 seconds. Bound
  each download, health check, service operation and lock wait. A timed-out call
  may trigger reconciliation or a cancellation request. The remote outcome
  remains unknown until verified.
- A 2-minute poll lease only schedules reconciliation and can change hands.
  Persist the 2-hour deadline at reservation. When due, record the observation
  and decide cancellation if undecided, regardless of gateway reachability.
  Apply a 15-minute backoff after retryable terminal failure and only against
  the matching desired request.
  None of these clocks permits clearing an admitted attempt without evidence.

## Invariants and proving tests

Exercise production routes, worker and sleeper with PostgreSQL transactions and
shipping guest updater/recovery scripts with fault injection. Keep assertions
on durable state and service readback. The deadline-release regression must
first reproduce the unsafe behavior on the current implementation.

| ID | Invariant | Test that proves it |
| --- | --- | --- |
| I1 | Queued intent survives sleep and duplicates. The pin and retry time survive channel movement. | Queue a suspended guest, change the subscription before wake, resolve once on wake, then repeat the deploy and move the channel after a failed apply. Assert no pre-wake dispatch and identical request, pin and backoff after duplicate. |
| I2 | Only eligible releases can install. Target version, digest and running build must agree. | Drive newer-on-wake and unordered versions through worker and guest. Serve conflicting digest, build, and legacy-protocol archives through real parsers, including an authorized legacy rollback. Assert no service stop and no success on matching version alone. |
| I3 | One slot per host, mutually exclusive with suspend for its guest, with fresh capacity checks. | Race two worker connections and the real sleeper against production SQL. Change headroom after an earlier sample, assert admission is blocked, then accept once capacity recovers. Verify a 202 or probe outage retains the fence. |
| I4 | Rollback grant is scoped and proof is single-use across DB rollback, replay and crash. | Reject owner JWT/proxy and wrong identity, pin, expiry or decision. Race consumes on PostgreSQL. Force a DB error before consume commit, a lost reply after commit, and a kill between local presentation and consumption. Replay through gateway and a fresh executor using the same disk. Assert zero second admissions, no unconfirmed mutation, and a fresh authorized attempt can proceed after settlement. |
| I5 | Exactly one decision wins and a timeout cannot free a live writer. | Race cancel versus ready-to-commit at deadline in both orders, with gateway unreachable and busy. Lose the commit response and restart the agent. Assert cancellation prevents metadata commit and commit retains claims through delayed completion. Replay late evidence after settlement and verify the outcome and timeout observation are immutable. |
| I6 | Every post-stop failure restores the entire baseline before restarting it. | Fault partial stop, phase write, app swap, helper/unit/prerequisite changes, health and interrupted restoration. Fail one artifact restore after the old app has returned. Assert no gateway start while mixed, then retry after restart and verify artifact bytes, absence, enablement, active set, health, protected config, and untouched owner data. |
| I7 | A committed candidate stays in retryable finalization until required work succeeds. | Kill between the commit decision, metadata rename and journal update, including a same-version case. Inject each required finalization fault, especially Symphony retirement. Assert candidate retained, no failure settlement or second apply, then verify every required step and installed evidence before success. |
| I8 | Terminal evidence outlives gateway and platform outages. Settlement clears the exact reservations once. | Start from an admitted production dispatch, stop gateway ingress, interrupt platform before and after the settlement commit and restart the runner/worker. Prove the sealed receipt survives and is accepted through the direct channel. Verify one immutable outcome, one fence/slot release, renewed idle suspension and admission of a second guest. Assert stale or forged evidence changes nothing. |
| I9 | Supersession cannot erase the old attempt's failure or overwrite the new request. | Supersede during admission, after stop, while cancellation is pending, and after commit. Verify original pin and terminal evidence remain attached to the old attempt and its deadline survives. Verify old settlement cannot clear the new target, backoff, or claim. |
| I10 | Qualification does not infer a safe outcome from legacy state. | Migrate a database and disk fixture with an in-flight legacy claim. Prove the new worker neither releases nor re-dispatches on gateway idle/probe timeout. Reconcile via verified recovery or host fencing. Qualify request through terminal receipt on a disposable metal guest with the shipping services and verify support SSH on both the restored and updated runtime. |

## Review findings covered by this contract

These rows identify the implementation and regression work required to resolve the
findings in [review i][i] and retain earlier review protections.

| Review finding | State or invariant that addresses it |
| --- | --- |
| i.1 · Failed admission leaves a signed proof live | Dispatched → Admitted and abandoned admission. Durable presentation, no consuming retry, revocation CAS and fresh authority. I4. |
| i.2 · Timeout releases a live apply, late success erases timeout, supersession suppresses failure | Ready → Commit decided or Cancelling, then exact-attempt settlement. Preserve deadline and terminal outcome even when intent changes. I5, I8, I9. |
| i.3 · Partial restoration starts a mixed runtime | Restoring is retryable. Artifact readback gates restart, and service readback gates the receipt. I6, I8. |
| i.4 · Post-commit cleanup failure looks like apply failure | Commit decided → Finalizing. Retry required steps with the candidate installed and fence held. I7. |
| [h][h] · Replay after mailbox retirement, post-stop write failure strands settlement | One-shot admission and local recovery receipt independent of gateway or mailbox state. I4, I6, I8. |
| [e][e] · Owner credentials can authorize rollback, legacy targets strand reservation | Operator-only authority, executor-only consumption, and compatibility checks before stop. I2, I4, I8. |
| [b][b] · Downgrade on wake, suspend race, missing digest, duplicate subscription intent, host over-admission | Immutable target and version-order check, claim transaction, installed/running evidence, separate intent, and fresh capacity under the slot. I1–I3. |

[b]: https://github.com/HamedMP/matrix-os/pull/4316#issuecomment-7700122319
[e]: https://github.com/HamedMP/matrix-os/pull/4316#issuecomment-7711295170
[h]: https://github.com/HamedMP/matrix-os/pull/4316#issuecomment-7713057016
[i]: https://github.com/HamedMP/matrix-os/pull/4316#issuecomment-7716242341

Deliver implementation with red/green regression evidence and a separate
documentation PR in `FinnaAI/matrix-os-site` under `content/docs/` covering
hosted metal update and rollback behavior. Platform operations and support
should review this contract before implementation.

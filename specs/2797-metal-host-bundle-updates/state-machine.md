# Metal guest update attempt state machine

[ENG-791](https://linear.app/matrix-os/issue/ENG-791) · [Rollout spec](spec.md)

A request is the desired release. An attempt is one execution with an immutable
ID and release pin. A retry creates a new attempt. A superseding request can
replace the desired release while an earlier attempt is still recovering.
An operator grant authorizes one downgrade attempt. Automatic restoration can
only recover the attempt's own sealed baseline.

## States and transitions

Postgres owns the admission, decision and terminal states. The root-owned guest
journal records local phases and the evidence needed to recover or settle.

| From → to | Trigger and durable effect |
| --- | --- |
| New request → **Queued** | Record intent and generation. Resolve explicit versions or channels to a registered version, SHA-256, source commit and size. Resolve a subscription on the first eligible wake and persist its pin once. A duplicate preserves request ID, pin and retry time. A suspended guest waits for its ordinary wake. |
| Queued → **Reserved** | On a runnable generation, lock host then machine. Recheck intent, retry time and mutually exclusive suspend claim. Insert the immutable attempt and acquire the machine claim, suspend fence and host slot in one transaction. |
| Reserved → **Dispatched** | With the slot held, check fresh thin-pool bytes, data and metadata, release eligibility and guest protocol readiness. Issue the signed proof for the registered updater process. For a downgrade, spend the operator grant in the same transaction. Commit before the gateway POST. A 202 acknowledges staging. |
| Reserved or Dispatched → **Settled** | On rejection, dispatch expiry, cancellation or supersession, close admission under lock. If no admission committed, record `not_admitted` and release the reservations together. If admission won, follow admitted cancellation. |
| Dispatched → **Admitted** | The live root updater spends its local presentation opportunity and fsyncs `presented` before its sole consume call. Platform validates the proof and changes `issued → consumed` with admission. Guest durably records confirmed admission before touching staging. |
| Admitted → **Prepared** | Revalidate version ordering against installed and running versions. Verify manifest, digest, packaged build and protocol. Stage candidate artifacts and seal the baseline snapshot. |
| Prepared → **Stopping** → **Installing** | Persist stop intent and baseline service state. Close the boot/start gate, stop affected units and their writers, and verify quiescence. Stage or install reversible artifacts with live activation blocked. |
| Installing → **Verifying** → **Ready** | Exercise candidate entry points and verify build, app and helpers in the isolated verification service. Seal staged metadata and fsync `Ready` before sending readiness. The same gate and decision apply to an already-current target. |
| Ready → **Commit decided** | Atomically decide commit for the live admitted attempt with valid readiness before the deadline, while undecided. The runner persists the returned decision before enabling candidate effects. |
| Commit decided → **Finalizing** → **Report pending** | Publish metadata, finish required post-commit steps and verify installed and running identity. Seal an `installed` receipt after required work and staging cleanup. A failed step stays in `Finalizing`. |
| Admitted through Ready → **Cancelling** → **Restoring** | A failure, deadline, supersession or operator cancellation can win before commit. With stop intent, quiesce verification and restore the sealed baseline. Before stop intent, discard staging and verify the baseline. Unconfirmed admission follows the no-mutation path. |
| Restoring → **Report pending** | Verify restored artifacts, then restore and verify the baseline service set. Seal `restored` or `unchanged` with the cause. Partial restore or failed receipt write stays in recovery. |
| Report pending → **Settled** | Record terminal outcome and release the attempt's claim, suspend fence and slot atomically. Retire the local journal only after exact terminal acknowledgment. |
| Live generation → **Retiring** → **Retired** | An authorized operator starts durable host fencing. A verified host tombstone permits terminal settlement for any still-held claim. Earlier receipt settlement remains authoritative. |

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Reserved
    Reserved --> Dispatched: issue
    Reserved --> Settled: close unused admission
    Dispatched --> Settled: close unused admission
    Dispatched --> Admitted: consume
    Admitted --> Prepared
    Prepared --> Stopping
    Stopping --> Installing
    Installing --> Verifying
    Verifying --> Ready
    Ready --> CommitDecided: commit wins
    CommitDecided --> Finalizing
    Finalizing --> Finalizing: retry required work
    Finalizing --> ReportPending: installed
    Admitted --> Cancelling: cancel wins
    Prepared --> Cancelling: cancel wins
    Stopping --> Cancelling: cancel wins
    Installing --> Cancelling: cancel wins
    Verifying --> Cancelling: cancel wins
    Ready --> Cancelling: cancel wins
    Cancelling --> Restoring
    Restoring --> Restoring: retry and verify
    Restoring --> ReportPending: restored or unchanged
    ReportPending --> ReportPending: replay receipt
    ReportPending --> Settled: record outcome and release reservations
    Settled --> [*]
```

## Durable records and writers

For writes, compare the machine, metal host and VM IDs, generation, request and
attempt against the relevant live claim. Take locks in host → machine → attempt
order. Transactions that start at machine may omit the host lock. Network
operations run outside those transactions. Suspend and replacement use the
same generation and fence checks. Gateway idle, a mailbox's absence, a version
string and a process exit code are observations.

| Record | Authority and write rule |
| --- | --- |
| Desired intent and pin | Platform deploy handler queues or supersedes under the machine lock. The worker resolves an unpinned subscription. Supersession updates intent and decides cancellation of any undecided old attempt in one transaction. |
| Attempt | Platform owns immutable identity and pin, proof state, deadline history, decision and terminal evidence. Machine and attempt locks serialize consumption, revocation and decision. Terminal rows are immutable. |
| Rollback grant | Platform operator authentication creates a grant against the exact targeted request and generation, with actor, decision ID and timestamp. Issuance spends it against one attempt. Preserve the spent row with the audit history. |
| Machine claim, suspend fence and host slot | Platform owns these independently of intent. Reserve and clear all three in one transaction with the host and machine locked. The sleeper guards the same machine row. A suspend claim yields only after reconciliation proves the VM runnable and its suspend can no longer execute. |
| Updater registration | Platform stores the enrolled generation identity, revocation state and current process epoch. The root updater registers a freshly generated epoch with a CAS on the observed registration revision. Issuance snapshots that epoch under the machine lock. |
| Dispatch mailbox | Gateway stages a bounded envelope idempotently by attempt ID. The root updater rereads and verifies it under its lock. Keep at most an old entry awaiting cleanup and one successor. Return retryable busy at the cap. |
| Journal, snapshot and receipt | The root updater writes these under one lock also used by manual, passive and recovery paths, including child writers. Durable boundaries sync a same-filesystem temp file, rename and sync its directory. Keep one unresolved snapshot and bounded staging. |
| `/opt/matrix/release.json` | Root updater publishes installed-artifact provenance atomically after commit. Restoration verifies the exact baseline bytes or confirmed absence. The journal binds metadata to the attempt, even for the same version. |

## Authority and recovery wiring

The unprivileged `matrix-sync-agent.service` keeps running as `matrix`. Its
managed-update trigger sends a fixed, argument-free wake message to
`/run/matrix-update-control/wake.sock`. The socket uses peer credentials and
allows one queued wake. The root `matrix-update-control.service` runs
`/usr/local/libexec/matrix-update-control` and selects the mailbox entry itself.
A wake can only prompt validation of a signed envelope. It supplies no paths,
commands, credentials or authorization. The controller makes direct TLS calls
to platform, including when gateway ingress is unavailable.

Install the controller, verifier and gate helpers in
`/usr/local/libexec/matrix-update*`, trusted units and gate drop-ins under
`/etc/systemd/system`, and the platform endpoint, trust and generation credential
under `/etc/matrix/update-control/` (root-only, credential mode `0600`).
Keep the lock and ephemeral gate in root-owned `/run/matrix-update-control/`
and journal, outbox and snapshot in root-only `/var/lib/matrix-update-control/`.
Swap and restore manifests exclude this control path. Candidate bundles cannot
replace its files, drop-ins or credentials. Verify installed and candidate
protocol compatibility before stop.

At boot, `matrix-update-recover.service` reads and validates the journal after
local filesystems and before the normal runtime or update triggers. It permits
startup only for a verified baseline or finalized candidate, including when
a sealed receipt is awaiting acknowledgment. Missing or corrupt state for an
initialized controller fails closed. The root controller starts after local
classification, before `matrix-sync-agent.service`, and reconciles directly
with platform when online. Recovery classification never waits for gateway
or for services ordered after it. The controller explicitly starts the chosen
units after recovery permits them and can remain available while those units
are stopped.

### Enrollment and revocation

- New VM generation: platform creates a pending, one-use bootstrap enrollment
  for the host, VM, machine and generation. Provisioning installs the trusted
  bootstrap and delivers the expiring enrollment secret via the root-only
  cloud-init seed. First boot exchanges it directly with platform for a
  purpose-scoped, revocable generation bearer. Platform stores its verifier,
  activates the generation only after root recovery is qualified, and the host
  detaches and retires the seed. Golden images contain the bootstrap and gates.
- Existing generation: platform operations run the reviewed, signed bootstrap
  through the authenticated host-managed support SSH path. Reconcile any
  unresolved legacy claim first. Install and verify the same root files and boot
  gates, then deliver a fresh single-use enrollment through that root session
  and run the same exchange and readiness checks. Keep managed admission paused
  until enrollment and capability are verified. A failed or ambiguous enrollment
  is revoked and reissued through bootstrap before retry.
- Replacement or retirement revokes the old generation credential, enrollment
  and any unused proof under the machine lock before enabling a replacement.
  Rotation revokes the previous credential and invalidates unused proofs without
  dropping an admitted attempt. Check revocation and generation on every call,
  including readback. A replacement gets new credentials and may never inherit
  a credential from a seed, disk clone or memory snapshot.

### Control routes

All routes below are private and use verified TLS. Guest control paths use
`/internal/metal-updates` on platform. Attempt routes are under
`/attempts/{attemptId}` within that prefix. Authenticate before looking up rows.
Generation identity binds machine, host, VM and generation on every call.
Attempt routes select the exact row. Mutations also compare the supplied
request ID with the immutable request on that row.

| Route | Caller and authority | Bounded request and transition |
| --- | --- | --- |
| `POST /vps/deploy` | Platform deploy operator. | Existing bounded deploy schema. A downgrade requires one exact customer handle, exact registered version, `allowRollback: true` and a unique operator decision ID. Replays of that decision return the same request/grant. Preview, wildcard and channel downgrade grants are rejected. |
| `POST /api/system/update/pinned` | Platform dispatch role, scoped ingress bearer and signed envelope. | Envelope binds purpose, machine/host/VM/generation, request/attempt, updater epoch, pin, nonce, expiry and downgrade flag. Stage only after successful read-only verification. |
| `POST /verify-dispatch` | Gateway verifier bearer scoped to that generation. | Exact envelope. Verify signature, epoch and live issued proof without consuming it. |
| `POST /enroll` | Root bootstrap with one-use enrollment secret. | Exact generation tuple and enrollment ID. Consume pending enrollment and issue generation bearer atomically. |
| `GET /session` | Root generation bearer, including during enrollment qualification. | No body or query. Read the registration revision for the session CAS. |
| `POST /session` | Generation bearer, root updater only. | Fresh random epoch, observed registration revision and supported protocol version. Register the epoch and report qualification only after boot checks. A stale registration CAS cannot overwrite a newer epoch. |
| `POST /admit` | Generation bearer and matching signed proof. | Exact envelope. Only a live issued proof bound to the current epoch may be consumed. |
| `POST /commit` | Generation bearer for live admitted attempt. | Exact request ID, verified pin, readiness record digest and verification protocol version. Apply commit CAS. A committed retry returns the saved decision for that attempt. |
| `POST /cancel` | Generation bearer for its attempt, or platform worker/operator for that exact generation and attempt. | Exact request ID and enumerated reason. Race on the decision lock and return the winner. Close unused admission atomically when possible. |
| `POST /receipt` | Generation bearer for the exact attempt. | Typed sealed receipt with request ID, decision, outcome, reason and installed/restored evidence. First delivery checks the live claim. Terminal replay follows the read-only rule below. |
| `GET /attempts/{attemptId}` | Generation bearer for the same generation. | No body or query. Read exact row's request ID, admission, decision and terminal outcome/receipt digest. This route does not use or change the live claim. |
| `POST /retirements` | Operator with generation-retirement role. | Exact generation tuple, expected claim or none, unique operation ID and enumerated reason. Freeze the generation and record intent. |
| Hostd `PUT /v1/vms/{vmId}/retirements/{operationId}` | Platform host-control bearer scoped to that host. | Machine ID and generation. Idempotently fence the VM and return operation- and generation-bound host evidence on the same authenticated channel. |

Use strict Zod schemas and a 4 KiB body limit before parsing every control POST
or PUT. Use UUIDs for request, attempt and operation IDs, bounded platform IDs
and release versions (up to 128 characters each), positive safe integers for
generation, size, revision and expiry, 64 hex characters for SHA-256 digests,
nonces and epochs, and allowlisted values for protocol, decisions, reasons and receipt
variants. Receipt evidence carries digests and bounded identity fields. Caller
strings do not select filesystem paths. Verify signatures and secrets with
constant-time primitives. Keep credentials and proofs out of URLs and logs.
Return generic errors and log structured attempt IDs and reason codes.
Keep receipts until acknowledged and reap attempt staging only when no recovery
reference remains. Retain terminal evidence for the audit period and preserve
the minimal exact-attempt acknowledgment for the lifetime of the generation.
Missing or expired history never authorizes reuse.

### Single-use operator grant and transport proof

1. An authenticated operator decision creates one grant bound to the request,
   generation and exact release pin. The platform atomically changes
   `available → spent(attemptId)` when recording `issued`, before transmission.
   No rejection, expiry, cancellation, receipt or rollback of a later DB
   transaction refunds a spent grant. Duplicate operator requests and duplicate
   issuance cannot mint a second proof. A rollback retry waits for a settled
   predecessor and a new authenticated operator action with a fresh decision
   ID, grant, attempt and proof. Worker retries cannot create operator decisions.
2. A proof is bound to the random process epoch that created the updater's local
   presentation authority. Every root controller start chooses a new epoch in
   memory. The runner never adopts an epoch from disk, a mailbox or a platform
   response. Within an epoch, the runner spends its one opportunity for that
   proof in memory under the updater lock before writing `presented`. Retain
   that latch until the platform proves the attempt closed. Keep at most one
   latch, and leave any successor staged while the old attempt is unresolved.
3. If writing `presented` fails, send no consume call and request revocation
   when reachable. Even if revocation fails too, the same process refuses the
   proof by its spent latch, and any restarted process refuses it by epoch
   mismatch before calling admission. An old gateway POST or staged envelope
   cannot be rebound to a new epoch. Registration failure leaves new admission
   disabled. Ordinary suspend captures only an unfenced generation with no
   active attempt. Hostd may restore only its current authorized suspend
   snapshot, never an older image carrying a previous updater process.
4. After fsync of `presented`, send consume once. On rejection, DB error,
   missing reply or restart before durable admission confirmation, abandon
   and request cancel/revoke. Persist abandonment when storage is available.
   A surviving `presented` marker without confirmation has the same effect.
   Readback of admitted status permits only a no-mutation receipt.
   When consume never committed, revocation or expiry
   closes the proof. A consumed attempt with lost confirmation settles on the
   no-mutation receipt. No new proof is derived from the abandoned envelope.

## Verification, decision and restart

Normal activation depends on `matrix-update-recover.service` and a stable
`ExecCondition=/usr/local/libexec/matrix-update-gate normal` on affected
services. Gate their sockets, paths and timers with the same root-owned runtime
permit and stop all activation sources and writer cgroups before installation.
The gated set includes gateway, shell, sync-agent update triggers, terminal
runtime, bridges, jobs, integration workers and owner-data writers. During
`Stopping` through an unresolved `Ready`, only support access, root control
and the isolated verifier are available for recovery. The normal permit lives
under `/run`, starts absent on reboot and is recreated only after journal and
artifact validation. Candidate units may not remove the stable gate or add an
ungated activation path. [systemd service activation](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html#ExecCondition=)

Use stable `matrix-update-verify.service` to run the candidate gateway/shell
and helper checks with `MATRIX_RUNTIME_MODE=verify`. In this mode, startup
registers only fixture-backed health/build probes and leaves migrations,
scheduler/queue consumers, sync and channel handlers, outbound integrations
and owner-data write paths disabled. Run under a separate unprivileged identity,
with read-only candidate artifacts, bounded scratch fixtures, a private
network namespace and no live home, database, host sockets or production
credentials. The root controller verifies the local result. A stable unit
setting selects `normal` for the live runtime only through the normal permit.
Unknown or unsupported modes fail startup. Pre-commit root operations are
limited to manifest-checked, reversible runtime changes and disposable staging.
Candidate installation and production startup hooks wait for commit.
[systemd execution isolation](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#PrivateNetwork=)

Commit and cancel compare-and-set the same undecided row. Cancel revokes unused
admission and closes commit. Durable `Ready` means the commit request may have
been sent, including a kill immediately after fsync. Recovery resolves that
exact decision through readback or a cancel CAS. While unknown it keeps the
runtime gated and neither restores nor publishes. If the last durable phase
precedes `Ready`, the runner can latch abandonment under its lock and restore
locally when offline. Report only after platform confirms cancel. A known
commit always recovers forward.

| Failure or exit | Runtime and recorded result |
| --- | --- |
| Before stop intent | Keep baseline running. Discard attempt staging and record `unchanged` after verification and cancellation. A crash after stop intent follows restoration, even if the first stop did not run. |
| After stop intent, before commit | Under the closed gate, stop verification and restore app/version, prior metadata, privileged helpers, units/drop-ins and enablement, terminal generation, protected config and prior service/HTTPS state. Enforce existing protected-runtime and funded-host recovery checks. Verify bytes and recorded absent paths before starting any baseline unit. Recheck actual active/inactive set and local health before recording `restored`. A partial restore, including a failed phase write, retries under the gate with the snapshot and claims held. |
| After commit, before or during metadata publication | Persist the platform decision and candidate identity locally. A crash between rename and journal advance revalidates exact metadata and artifacts and retries the step. |
| Post-commit required step fails | Run production migrations, owner-data effects, prerequisite mutations, Symphony retirement, durable Hermes scheduling, legacy credential removal, protected repair retirement and staging cleanup only after durable commit. Journal each step by attempt and step ID. Use transactional migrations with recorded revisions, readback for completed host mutations, and idempotent downstream handoffs with durable keys. Verify completion before releasing dependent services and normal ingress. Reconcile a lost step acknowledgment before resubmission. An effect that cannot be safely reconciled requires operator recovery or retirement. Keep `Finalizing` and both fences until required steps and installed/running evidence verify. Background browser/Hermes work may continue after its durable handoff. |
| Gateway outage, reboot or platform/DB outage | Root recovery and outbox run independently of gateway. On boot recover only the exact attempt and rebuild permits from durable evidence. Across platform outages preserve ambiguity and the outbox. Once a decision is known, complete local work even if settlement is temporarily unavailable. |

## Settlement and journal retirement

Authenticate the generation, then select the immutable attempt by ID and
verify the complete row binding before inspecting the live claim. A GET is
read-only for the exact row. If a receipt arrives for a terminal row, compare
its canonical digest and outcome with the saved receipt. A match returns the
saved acknowledgment read-only, even while a successor owns the claim.
A conflicting receipt is rejected and audited. An old receipt for a row settled
by host evidence cannot replace that outcome.

For first settlement lock host, machine and attempt and recheck terminal
state before checking the exact live claim. Record compatible terminal evidence
and clear the exact claim, fence and slot in one commit. A receipt seals the
outcome and the end of that attempt's runtime writes. Update desired intent or
backoff only if the request ID still matches. Supersession preserves the old
pin, deadline and outcome and derives no result for the new request.

Under the guest updater lock, match the acknowledgment or GET against the
journal identity, decision, outcome and receipt digest. Fsync a durable
acknowledged phase before reaping attempt-scoped files and retire the journal
last with directory sync. Restart resumes this cleanup without touching the
runtime. A successor can reserve and stage while the old outbox is pending.
Leave its mailbox alone and defer presentation until the old journal retires.
If the successor proof expires meanwhile, platform closes that unused admission
and applies the normal retry policy. Replay never touches the successor's
fence, mailbox, backoff or outcome.

- Keep the 60-second proof window, measured by platform at consume. Probe calls
  are bounded at 5 seconds and dispatch/control calls at 10 seconds. Bound
  downloads, health, service operations and lock waits.
- A 2-minute poll lease only schedules reconciliation. Persist a 2-hour deadline
  at reservation. When due, record the observation and cancel if undecided.
  A commit winner may still return verified success with deadline history
  intact. Apply a 15-minute backoff to retryable terminal failures for the
  matching request. A spent downgrade grant still requires a new decision.
  Clock expiry and gateway unreachability alone release no admitted claim.

## Generation retirement

1. A platform operations operator with retirement authority requests retirement
   for an exact generation and expected claim (including a legacy claim).
   Platform locks host → machine → attempt, records the operation and marks
   `Retiring`. Compare the expected claim before freezing. An already-settled
   expected claim can proceed if no successor holds the claim. A different live
   claim requires a new operator decision. Freeze dispatch, suspend, wake and
   replacement for that generation and decide cancel if the attempt is
   undecided. During `Retiring`, allow same-generation receipt settlement and
   readback. A timeout or unreachable host leaves the generation fenced.
2. Hostd serializes `fenceGeneration` with VM lifecycle operations. Persist a
   per-generation `fencing` tombstone in the host registry outside guest disks
   and snapshots before stopping anything. Boot reconciliation and all start,
   resume, snapshot restore, clone and writable attachment paths enforce it
   before operating. Stop and verify absence of the Cloud Hypervisor VMM,
   restart units and writer cgroups. Remove ingress, disable autoactivation and
   deactivate the guest LVM thin LV after verifying no writers or mappings
   remain. Quarantine memory snapshots and preserve the disk for owner recovery
   with writable attachment denied. Only then persist `fenced` and return
   evidence bound to host, VM, generation and retirement operation. Hostd
   restarts resume incomplete fencing and returns durable evidence on retry.
3. Platform validates host evidence and rechecks the retirement operation under
   host → machine → attempt locks. If a valid receipt already won, preserve
   its outcome and skip claim release. Otherwise settle an outstanding attempt
   as `retired_uncommitted` (including a cancel winner), `retired_committed`
   (commit retained, completion unverified), or `retired_legacy_unknown`.
   Persist evidence and the generation tombstone, revoke credentials and
   unused proofs, clear the matching claim and release its slot in the same
   transaction. The retired generation stays ineligible for suspend, wake,
   restore and writes. Late evidence cannot change settlement. A replacement
   may proceed only after this transaction, with a new generation and disk
   identity. Crash recovery retrieves the same host evidence and reruns the
   transaction. Neither race order can release a successor's slot.

## Invariants and proving tests

Exercise production routes, worker and sleeper with real PostgreSQL transactions.
Use shipping guest systemd services, updater and hostd in fault-injection tests.
Keep assertions on durable state, actual effects and service readback. Reproduce
the deadline-release regression and each injected fault before implementing the
fix, then record passing evidence from the same boundary.

| ID | Invariant | Test that proves it |
| --- | --- | --- |
| I1 | Queued intent survives sleep and duplicates. | Queue a suspended guest, move its subscription before wake, resolve once, then duplicate deploy and move the channel after a failed apply. Assert no pre-wake dispatch and identical request, pin and backoff. |
| I2 | Only eligible releases install. Target version, digest and running build agree. | Drive newer-on-wake and unordered versions through worker and guest. Serve conflicting digest, build and legacy-protocol archives, including an authorized legacy rollback. Assert no stop and no success on matching version alone. |
| I3 | One slot per host, mutually exclusive with suspend, with fresh capacity checks. | Race worker connections and sleeper against production SQL. Change headroom after an earlier sample and assert admission waits for capacity. A 202 or probe outage retains the fence. |
| I4 | Rollback grant is spent at issue and proof is single-use, even across a failed first write and restart. | Race issuance and consumes in PostgreSQL. Inject issue rollback, consume DB error, lost consume reply and kill after `presented`. Fault the first `presented` write, disconnect revocation, restart inside expiry and replay through gateway and the preserved mailbox. Assert zero admissions from that envelope, zero additional proofs from the spent grant, and no mutations. A fresh operator decision after settlement may proceed. Reject forged pin, role, epoch and expiry. |
| I5 | Exactly one decision wins. Durable Ready may already have reached platform. | Hold and race commit against cancel at deadline in both orders. Kill the updater just after `Ready` fsync and again after commit but before decision delivery. Reboot with platform initially unreachable and assert no restore or effects before the exact decision. A committed winner retains claims through delayed completion. |
| I6 | Verification is effect-free and restoration never starts a mixed runtime. | Cancel after verification startup with and without reboot. Exercise real unit/timer activation and app startup, and assert no owner-data or schema changes, jobs, sync or outbound traffic. Kill during partial stop, swap, helper/unit replacement and restoration. Fault one artifact restore after the old app has returned. Verify no mixed startup, then restored bytes, absent paths, enablement, active set, HTTPS, protected config and owner data. |
| I7 | A committed candidate retries required work before success. | Kill between commit, metadata rename and journal update, including same-version installs. Fail each required step, including migration completion, Symphony retirement and Hermes handoff. Lose an acknowledgment after an effect. Assert one effect per durable step, no premature success or second apply, then verify installed and running evidence. |
| I8 | Exact terminal evidence survives outages, successor reservation and host fencing. | With gateway down, lose settlement before and after the DB commit and restart control. In the committed case reserve and stage a successor on the same guest. Run once with old receipt replay and once with exact GET as the acknowledgment. Assert old journal retires and successor fence, slot, mailbox, backoff and outcome remain intact. Deny conflicting receipts. In retirement tests race compatible late receipt and host-evidence settlement in both orders. Assert one immutable outcome and one slot release. |
| I9 | Supersession preserves independent attempt history. | Supersede during admission, after stop, while cancellation is pending and after commit. Assert preservation of the old pin, deadline and terminal outcome. Stale settlement or observation cannot change the new request, backoff or claim. |
| I10 | Bootstrap and host retirement qualify on the real topology. | Enroll a new guest and upgrade an existing guest. Stage with real gateway and drive root control via the shipping sync-agent wake with gateway offline. Verify boot gating, direct decisions/receipts, and denials for owner JWT/proxy, old-generation identity, and copied proof. Migrate an in-flight legacy claim and assert probe idle/timeout cannot release or redispatch it. Crash after the host tombstone, then after fencing before DB settlement. Reconcile with queued resume, snapshot restore, writable attach and replacement races, and reboot hostd. Verify retained read-only owner recovery, revoked old identity, persistent tombstone and each retirement disposition. Verify support SSH on restored and updated disposable guests. |

## Review findings

| Review finding | Contract and proving tests |
| --- | --- |
| [j][j].1 · Grant reuse and lost presentation marker | Durable grant spend and process-bound proof with an in-memory latch before the first write. I4. |
| j.2 · Effects before the commit CAS | Stable startup gate, isolated verification, and post-commit step receipts. I5–I7. |
| j.3 · Replay after successor reservation | Read terminal row before live claim. Reap only the acknowledged attempt. I8–I9. |
| j.4 · Missing deployable control path | Root bootstrap and scoped routes, boot ordering, and ambiguous durable `Ready`. I4–I5, I8, I10. |
| j.5 · Unspecified host retirement | Operator intent, durable host fence and receipt race. I8, I10. |
| [i][i] and [h][h] · Admission replay, timeout, mixed restoration, cleanup and settlement | One-shot admission, fenced recovery, immutable decisions and direct receipts. I4–I9. |
| [e][e] and [b][b] · Unauthorized rollback, legacy targets, downgrade, digest, deduplication, suspend and headroom | Operator-only authority, compatibility checks, immutable pin, exact claim and fresh capacity. I1–I4, I8. |

[b]: https://github.com/HamedMP/matrix-os/pull/4316#issuecomment-7700122319
[e]: https://github.com/HamedMP/matrix-os/pull/4316#issuecomment-7711295170
[h]: https://github.com/HamedMP/matrix-os/pull/4316#issuecomment-7713057016
[i]: https://github.com/HamedMP/matrix-os/pull/4316#issuecomment-7716242341
[j]: https://github.com/HamedMP/matrix-os/pull/4316#pullrequestreview-6341054087

## Delivery

Use a five-layer [GitHub native stack](../../docs/dev/stacked-prs.md) targeting
`main`. Keep each layer within 50 files and 3,000 additions. Link each PR and the
stack to ENG-791 and link them back from the ticket.

1. State machine, invariants, proving tests and qualification plan.
2. Shared update contracts and additive Postgres/Kysely attempt, grant and claim schema with migration and transaction tests.
3. Privileged guest recovery and bootstrap, gateway dispatch and platform control routes with boundary and fault tests.
4. Platform rollout selection, worker and sleeper wiring with gated production dispatch and real Postgres concurrency and settlement tests.
5. Golden build and smoke, hostd readiness and generation fencing, provisioning selection and release workflow integration.

Require layer 4 qualification and layer 5 golden checks before activating
production dispatch. Record red/green regression evidence and provide a separate
documentation PR in `FinnaAI/matrix-os-site` under `content/docs/` for hosted
metal update and rollback behavior. Platform operations and support should
review the contract before implementation.

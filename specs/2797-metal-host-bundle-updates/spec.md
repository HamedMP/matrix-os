# Metal guest host bundle updates

[ENG-791](https://linear.app/matrix-os/issue/ENG-791). Builds on [metal previews](../2712-metal-previews/spec.md).

A fleet release rollout schedules customer metal guests alongside Hetzner VPSes. A targeted rollout can queue one customer metal guest on its current generation. Running guests use the in-guest updater. Suspended guests keep their disk and memory snapshot until the existing owner, scheduled, or billing wake makes them runnable, then the platform worker applies the queued release. Preview pinning and existing preview-only exact deploys continue.

The [apply attempt state machine](state-machine.md) defines admission, recovery, and settlement for customer metal guests.

## Wiring and security

| Boundary | Authority and scope |
| --- | --- |
| `POST /vps/deploy` | Existing platform bearer and request body limit. A supplied version or channel resolves to one registered release. An omitted target follows each guest's update subscription. Only an explicit handle can narrow a customer rollout to one machine. An operator must supply that handle, an exact version, and `allowRollback: true` to queue a rollback. |
| Platform to gateway | Existing verified TLS host ingress with VM ID/generation fence and platform verification bearer for the handle. Fixed `GET /api/system/info` and `POST /api/system/update/pinned` paths. |
| Managed apply control | The gateway preflights a short-lived platform proof. A privileged, generation-bound guest identity admits the exact attempt once, requests the commit decision, and reports the terminal receipt through a direct platform channel. The [state machine](state-machine.md#authority-and-recovery-wiring) defines the claims and validation. |
| Host release timer | Root-owned systemd service reads a bounded public HTTPS stable manifest and passes its version and SHA-256 to the existing builder. |
| `GET /v1/capacity` | Existing hostd bearer and TLS. Reports thin-pool headroom and the identity of the last smoke-qualified golden. Platform verifies the digest against the registered release before using it. |

Postgres stores the request intent and the pinned version and SHA-256 separately. A repeated subscription deploy keeps its request ID, pin, and retry time after the worker resolves the subscription. Worker writes and ingress traffic are fenced to the current guest generation.

Before dispatch, the worker compares the target with the installed and running versions. A forward update requires a known forward or equal release. The guest checks ordering again and compares the SHA-256 pin with the trusted immutable release manifest before downloading. Before stopping services, the updater verifies compatible journal recovery and settlement in the verified candidate. Older guests require a separately qualified bootstrap to gain the pinned update protocol.

The update reservation and idle suspend claim are mutually exclusive. The worker reserves one current-generation apply per metal host and checks fresh thin-pool headroom before dispatch. The platform serializes cancellation against the guest's commit decision. A cancelled guest verifies restoration before reporting completion. A committed guest retries required finalization and verifies installed metadata and running build. The two-hour deadline records an observation and cancels an undecided attempt. The platform releases both reservations atomically with the terminal outcome after proving admission never committed or accepting durable terminal evidence.

The timer builds and smoke-tests one golden at a time. It atomically publishes the version and digest after success and retains the previous ready disk on failure. Provisioning couples the host's candidate identity to cloud-init, the DB registration pin, and hostd clone. A host without published evidence can still use the configured bootstrap pin. The build, smoke, and deployment use bounded time and capacity checks. Pool usage and old golden retention remain operator-managed.

## Acceptance

- Fleet and scoped metal deploys queue the exact registered version. Preview and Hetzner behavior remains covered.
- A suspended VM receives no update traffic until wake. Test admission, cancellation, recovery, and successful settlement against the state machine. A completed request clears only after installed and running evidence both match.
- Failed build or smoke leaves the old image active. Provisioning clones the new image only after its release digest and host readiness agree.
- The host smoke signs in as matrix-support on a disposable guest. The first customer rollout also verifies guest disk headroom and support SSH before expanding.

Platform operations and support should review the release and rollback sequence before production activation. Check the private docs site for any published hosted-runtime pinning claim that needs correction.

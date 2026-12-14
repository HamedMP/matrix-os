# Metal guest host bundle updates

[ENG-791](https://linear.app/matrix-os/issue/ENG-791). Builds on [metal previews](../2712-metal-previews/spec.md).

A fleet release rollout schedules customer metal guests alongside Hetzner VPSes. A targeted rollout can queue one customer metal guest on its current generation. Running guests use the in-guest updater. Suspended guests keep their disk and memory snapshot until the existing owner, scheduled, or billing wake makes them runnable, then the platform worker applies the queued release. Preview pinning and existing preview-only exact deploys continue.

## Wiring and security

| Boundary | Authority and scope |
| --- | --- |
| `POST /vps/deploy` | Existing platform bearer and request body limit. A supplied version or channel resolves to one registered release. An omitted target follows each guest's update subscription. Only an explicit handle can narrow a customer rollout to one machine. An operator must supply that handle, an exact version, and `allowRollback: true` to queue a rollback. |
| Platform to gateway | Existing verified TLS host ingress with VM ID/generation fence and platform verification bearer for the handle. Fixed `GET /api/system/info` and `POST /api/system/update/pinned` paths. |
| `POST /vps/managed-update/rollback/{verify,consume}` | Handle-scoped runtime bearer, bounded JSON, and a short-lived platform signature over the apply attempt, active claim, VM generation, version, digest, and rollback decision. The gateway checks the pending attempt. At admission the sync agent asks the platform to validate and consume it under a machine-row lock. A retry gets a fresh attempt ID. |
| Host release timer | Root-owned systemd service reads a bounded public HTTPS stable manifest and passes its version and SHA-256 to the existing builder. |
| `GET /v1/capacity` | Existing hostd bearer and TLS. Reports thin-pool headroom and the identity of the last smoke-qualified golden. Platform verifies the digest against the registered release before using it. |

Postgres stores the request intent and the pinned version and SHA-256 separately. A repeated subscription deploy keeps its request ID, pin, and retry time after the worker resolves the subscription. Worker writes and ingress traffic are fenced to the current guest generation.

Before dispatch, the worker compares the target with the installed and running versions. A channel or subscription update requires a known forward or equal release. The guest checks ordering again and compares the SHA-256 pin with the trusted immutable release manifest before downloading. Before replacing the runtime, the sync agent requires the verified archive to declare `managedUpdateSettlement: true` in its packaged release metadata. A rejected archive leaves the current gateway able to report idle so the worker can release the reservation. Older guests require a separately qualified bootstrap to gain the pinned update protocol.

The update reservation and idle suspend lease are mutually exclusive. The worker reserves one current-generation apply per metal host and checks fresh thin-pool headroom before dispatch. After service stop, the updater uses its transaction snapshot to recover from failed phases and restart the previous services. The worker polls for settlement. If it still cannot verify guest state at the persisted two-hour deadline, it releases the reservation and records a settlement failure with retry backoff. A guest that confirms an active apply retains the reservation. Completion requires the registered digest in installed metadata and the target version and source commit from the running gateway.

The timer builds and smoke-tests one golden at a time. It atomically publishes the version and digest after success and retains the previous ready disk on failure. Provisioning couples the host's candidate identity to cloud-init, the DB registration pin, and hostd clone. A host without published evidence can still use the configured bootstrap pin. The build, smoke, and deployment use bounded time and capacity checks. Pool usage and old golden retention remain operator-managed.

## Acceptance

- Fleet and scoped metal deploys queue the exact registered version. Preview and Hetzner behavior remains covered.
- A suspended VM receives no update traffic until wake. Acknowledge, busy, failure, and success states exercise suspension exclusion and host admission. A request clears only after installed and running evidence both match.
- Failed build or smoke leaves the old image active. Provisioning clones the new image only after its release digest and host readiness agree.
- The host smoke signs in as matrix-support on a disposable guest. The first customer rollout also verifies guest disk headroom and support SSH before expanding.

Platform operations and support should review the release and rollback sequence before production activation. Check the private docs site for any published hosted-runtime pinning claim that needs correction.

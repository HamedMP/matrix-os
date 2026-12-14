# Metal guest host bundle updates

[ENG-791](https://linear.app/matrix-os/issue/ENG-791). Builds on [metal previews](../2712-metal-previews/spec.md).

A fleet release rollout schedules customer metal guests alongside Hetzner VPSes. A targeted rollout can queue one customer metal guest on its current generation. Running guests use the in-guest updater. Suspended guests keep their disk and memory snapshot until the existing owner, scheduled, or billing wake makes them runnable, then the platform worker applies the queued release. Preview pinning and existing preview-only exact deploys continue.

## Wiring and security

| Boundary | Authority and scope |
| --- | --- |
| `POST /vps/deploy` | Existing platform bearer and request body limit. A supplied version or channel resolves to one registered release. An omitted target follows each guest's update subscription. Only an explicit handle can narrow a customer rollout to one machine. |
| Platform to gateway | Existing verified TLS host ingress with VM ID/generation fence and platform verification bearer for the handle. Fixed system info and update paths. |
| Host release timer | Root-owned systemd service reads a bounded public HTTPS stable manifest and passes its version and SHA-256 to the existing builder. |
| `GET /v1/capacity` | Existing hostd bearer and TLS. Reports the identity of the last smoke-qualified golden. Platform verifies the digest against the registered release before using it. |

The platform DB holds a pending update against the VM generation. A request using the guest subscription is pinned to an exact release on its first dispatch. A worker pass only selects running customer metal rows and claims each attempt atomically. The updater does its normal space checks, bundle verification, service restart and rollback. Observe the target from the running gateway before clearing the durable request. A later update or replacement defeats a stale worker write.

The timer builds and smoke-tests one golden at a time. It atomically publishes the version and digest after success and retains the previous ready disk on failure. Provisioning couples the host's candidate identity to cloud-init, the DB registration pin, and hostd clone. A host without published evidence can still use the configured bootstrap pin. The build, smoke, and deployment use bounded time and capacity checks. Pool usage and old golden retention remain operator-managed.

## Acceptance

- Fleet and scoped metal deploys queue the exact registered version. Preview and Hetzner behavior remains covered.
- A suspended VM receives no update traffic until wake. The worker retries incomplete updates and clears only a healthy, matching running version.
- Failed build or smoke leaves the old image active. Provisioning clones the new image only after its release digest and host readiness agree.
- The host smoke signs in as matrix-support on a disposable guest. The first customer rollout also verifies guest disk headroom and support SSH before expanding.

Platform operations and support should review the release and rollback sequence before production activation. Check the private docs site for any published hosted-runtime pinning claim that needs correction.

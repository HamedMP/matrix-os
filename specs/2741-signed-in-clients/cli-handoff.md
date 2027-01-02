# Keep a computer connection across a CLI credential change

[ENG-696](https://linear.app/matrix-os/issue/ENG-696) · [Approved design, 3 December](https://github.com/HamedMP/matrix-os/blob/7a9563cfbaadbc4f9b00c1e69eeaac2306df9b46/specs/2741-signed-in-clients/spec.md) · [Connection lifetime rules](https://github.com/HamedMP/matrix-os/pull/4002)

## Decision and scope

Retain the approved device-key design. A longer bearer would extend the useful life of a copied credential without providing per-device sign-out. Rotate access credentials using fresh signed challenges. Replace the device key at a new approved login. A lost reply must not consume the only way to reconnect.

The CLI uses one device approval per installation and profile. Enrollment requires the Platform capability `MATRIX_CLI_DEVICE_SESSIONS=true`, the `cli-device-sessions` PostHog flag and `matrix login --renewable`. The anonymous flow checks a fixed Platform subject at code creation and again during consumption. Missing configuration and unknown flags disable enrollment. Keep both controls off outside isolated tests pending owner review. An older or disabled Platform returns the original fixed login. Existing logins retain 24 hours. No bearer can enroll retroactively.

The CLI reads its profile before selection, each new port-forward connection, daemon HTTP calls and sync reconnects. Within five minutes of expiry it requests a new access token. It can do this after days offline. On a successful response it briefly locks the file and checks the session again before atomic replacement. A simultaneous logout removes the key under the same lock. The signed proof is scoped to the configured Platform origin, session and slot. Access tokens never substitute for the proof.

## Reproduction on 1d2ab38378fe

- Device approval issues the default 24-hour sign-in in `packages/platform/src/auth-routes.ts` and `sync-jwt.ts`. CLI polling persists it in the selected profile through `auth/oauth.ts` and `auth/token-store.ts`. There is no renewal grant.
- With 61 seconds left the second computer connects. At 60 seconds inventory still succeeds, but `computer-routes.ts` refuses selection. At expiry `mcp/profile-context.ts` stops before inventory. An existing listener in `cli/port-forward.ts` keeps using its first bearer for new WebSockets.
- Run `bun run test tests/platform/cli-session-boundary.test.ts tests/cli/port-forward-real-ws.test.ts`. The first uses synthetic machines, fixture Clerk verification, in-process routing and a controlled clock. Run with a dedicated native PostgreSQL fixture to exercise the default driver’s string decoding of BIGINT timestamps. The Platform must send numeric millisecond deadlines. The second moves bytes through loopback TCP, real WS, the Gateway verifier and tunnel hub. An independent second grant substitutes for renewal. The Platform test also checks both ends of a hosted upgrade with test transports. Verify active socket closure separately against a running Gateway.

## Connection contract

- Read the original named profile on each new connection. Require the same platform, gateway, account, device session, handle and slot. A replacement approval must never authorize the previous listener. An explicit `matrix sync` checks local identity and restarts a daemon pinned to the old approval without renewing credentials during the probe. Reject missing or expired credentials. Explicit bearer and gateway overrides stay fixed. Bound lookups by the connection cap and ten seconds. Cancel on close. Never replay buffered writes on a different connection.
- A caller that selected another computer must reselect it using the parent profile, verify the same computer identity and return its current connection token. A failed selection never redirects traffic to the primary computer. External adapters that cache a string or exit on file changes must adopt this contract.
- An inherited CLI tunnel and a client's own device login are distinct. Both need the same Platform protocol. Keep private keys, signatures and bearer values out of renderers, command output, telemetry and URLs.

## Device session protocol

| Endpoint | Authority | Public |
| --- | --- | --- |
| POST /api/auth/device/code and /token | Existing approved device flow, opt-in public key | Yes, code and poll only |
| POST /api/auth/session/challenge | Opaque nonce bound to session, uniform unknown response | Yes |
| POST /api/auth/session/renew | Live session plus one-use Ed25519 proof of origin, session, nonce and slot | No |
| GET /api/auth/sessions and DELETE /api/auth/sessions/:id | Verified owner, scoped to own records | No |

Validate strict schemas, rate-limit by source and session, cap challenge and renewal bodies at 1 and 4 KiB. Use 60-second nonces, at most five per session. Record the session with approval consumption in Postgres. Recheck Clerk status with a timeout, lock the row, verify access and both deadlines, consume the challenge and update idle expiry atomically. Deny revoked sessions. Bound sessions to 20 per account and purge ended rows after 30 days.

- Access lasts at most one hour, capped by seven days idle and 30 days absolute. Active background sync counts as use. A legacy client retains its fixed lifetime. A legacy login needs one new approval to enroll. Neither a bearer nor a connection token can renew the parent. Preserve the existing WS, editor, runtime and sensitive action boundaries.
- Share renewal per session in a process. Independent forwarders serialize the exchange per profile and re-read the grant after waiting. Logout and login use a separate commit lock so a slow network cannot block them. Across restarts use the protected per-profile key (CLI mode 0600, Desktop main OS encryption). Serialize publish with logout and replacement, check the session again and atomically replace the file. A late response must never restore a cleared profile. Bind future listener updates to the same session ID.
- Renew before the selection margin, on wake and on reconnect. Retry transient failures with bounded backoff starting at five seconds, and request another challenge if it expired. Preserve offline state. Session storage failures return a server error so callers can retry. Only authentication refusals indicate an ended session. Stop access at expiry. On session end, offer one sign-in and retain computer choices. Logout removes local credentials first and attempts remote revocation with a shared five-second deadline. Explain if offline logout could not terminate remote access.
- Settings must list devices and support remote sign-out. Stop renewal immediately on revoke and end open connections within the approved one-hour bound. Verify session status on every Platform verifier. Roll out Platform and Gateway before enabling clients. Roll back by disabling enrollment first, preserving revocation and existing deadlines, then reverting clients.

## Rollout and limits

- Apply the additive `client-sessions` migration after core. It has its own revision because another Preview already recorded a different core generation 42. Startup preserves that marker and fails closed on conflicting device schema fingerprints. Consumers without a session store fail closed on session tokens. An older verifier might ignore the new claim, so update all readers and Gateways before enabling enrollment.
- Each renewable grant expires in at most one hour. Platform checks the live record without caching. A direct Gateway validates the signed expiry locally and closes main and forwarding sockets at the signed parent deadline. For hosted upgrades the Platform exchanges the bearer for runtime credentials and closes both ends of the relay at the same deadline. Remote revocation can therefore take the remainder of that hour. Existing browser and legacy socket behavior stays unchanged.
- Device lists and remote sign-out are available through the owner API. The Settings UI, Desktop cookies, other socket families and native app sign-ins remain separate acceptance work. An unavailable slot preserves the key and retries the original slot. This version does not switch to a different machine or implement an inventory-only primary fallback.
- An offline logout removes the local key but cannot invalidate a copied key. Revoke from an online owner session. Losing the initial poll reply can leave an unused session until idle expiry. A lost renewal reply leaves the key usable.
- Turn off `cli-device-sessions` to pause new enrollments. Existing sessions may still renew or be revoked. To roll back, revoke enrolled sessions while the routes remain up, allow signed deadlines to elapse, then disable the server capability and remove client opt-in. Retain the additive tables and revocation-aware readers through the drain.

## Preview qualification before shortening access

| Consumer | Dependency and required check |
| --- | --- |
| CLI, daemon and remote tunnels | Re-read at reconnect and per HTTP call. Test parallel clients, process restart, offline wake, account and computer switches, logout races and remote revoke. |
| Desktop and embedded apps | `auth-service.ts` expires early. Preserve auth generation and active transfers. `session-cookies.ts` advertises 12 hours while `embeds/app-session.ts` schedules from cookie expiry. Align these and check for refresh loops. |
| Browser and editor | Verify browser partition cookies, app-session exchange, code-server navigation, retained unsaved state and capped child expiry. |
| Gateway connections | Check both explicit and default routing, reconnect before expiry, bounded closure, no privilege gain and unaffected browser sockets. |
| Remote clients | Test imported tunnels separately from built-in sign-in on matching client builds. Repeat beyond the first day and after revocation on isolated machines. |

Record each build, route and result separately. Request Platform, Desktop and integration owner review before rollout. Update public sign-in, devices and recovery documentation separately in `FinnaAI/matrix-os-site/content/docs`.

# Keep a computer connection across a CLI credential change

[ENG-696](https://linear.app/matrix-os/issue/ENG-696) · [Approved design, 3 December](https://github.com/HamedMP/matrix-os/blob/7a9563cfbaadbc4f9b00c1e69eeaac2306df9b46/specs/2741-signed-in-clients/spec.md) · [Connection lifetime rules](https://github.com/HamedMP/matrix-os/pull/4002)

## Decision and scope

Retain the approved device-key design. A longer bearer would extend the useful life of a copied credential without providing per-device sign-out. Rotate access credentials using fresh signed challenges. Replace the device key at a new approved login. A lost reply must not consume the only way to reconnect.

This first change keeps a CLI port listener usable when a valid replacement is already available. It changes no issuance, expiry or approval policy. Shortening access lifetimes requires a successful Preview handoff first. A failing consumer goes back to the owner for review.

## Reproduction on 1d2ab38378fe

- Device approval issues the default 24-hour sign-in in `packages/platform/src/auth-routes.ts` and `sync-jwt.ts`. CLI polling persists it in the selected profile through `auth/oauth.ts` and `auth/token-store.ts`. There is no renewal grant.
- With 61 seconds left the second computer connects. At 60 seconds inventory still succeeds, but `computer-routes.ts` refuses selection. At expiry `mcp/profile-context.ts` stops before inventory. An existing listener in `cli/port-forward.ts` keeps using its first bearer for new WebSockets.
- Run `bun run test tests/platform/cli-session-boundary.test.ts tests/cli/port-session-handoff.test.ts`. The first uses synthetic machines, fixture Clerk verification, in-process routing and a controlled clock. The second moves bytes through loopback TCP, real WS, the Gateway verifier and tunnel hub. An independent second grant substitutes for renewal. Existing open sockets and server revocation require separate checks.

## Connection contract

- Read the original named profile on each new connection. Require the same platform, gateway, account, handle and slot. Reject missing or expired credentials. Explicit bearer and gateway overrides stay fixed. Bound lookups by the connection cap and ten seconds. Cancel on close. Never replay buffered writes on a different connection.
- A caller that selected another computer must reselect it using the parent profile, verify the same computer identity and return its current connection token. A failed selection never redirects traffic to the primary computer. External adapters that cache a string or exit on file changes must adopt this contract.
- An inherited CLI tunnel and a client's own device login are distinct. Both need the same Platform protocol. Keep private keys, signatures and bearer values out of renderers, command output, telemetry and URLs.

## Remaining approved work

| Endpoint | Authority | Public |
| --- | --- | --- |
| POST /api/auth/device/code and /token | Existing approved device flow, opt-in public key | Yes, code and poll only |
| POST /api/auth/session/challenge | Opaque nonce bound to session, uniform unknown response | Yes |
| POST /api/auth/session/renew | Live session plus one-use Ed25519 proof of origin, session, nonce and slot | No |
| GET /api/auth/sessions and DELETE /api/auth/sessions/:id | Verified owner, scoped to own records | No |

Validate strict schemas, rate-limit by source and session, cap challenge and renewal bodies at 1 and 4 KiB. Use 60-second nonces, at most five per session. Record the session with approval consumption in Postgres. Recheck Clerk status with a timeout, lock the row, verify access and both deadlines, consume the challenge and update idle expiry atomically. Deny revoked sessions. Bound sessions to 20 per account and purge ended rows after 30 days.

- Access lasts at most one hour, capped by seven days idle and 30 days absolute. Active background sync counts as use. A legacy client retains its fixed lifetime. A legacy login needs one new approval to enroll. Neither a bearer nor a connection token can renew the parent. Preserve the existing WS, editor, runtime and sensitive action boundaries.
- Share renewal per session in a process. Across restarts use the protected per-profile key (CLI mode 0600, Desktop main OS encryption). Serialize publish with logout and replacement, check the session again and atomically replace the file. A late response must never restore a cleared profile. Bind future listener updates to the same session ID.
- Renew before the selection margin, on wake and on reconnect. Retry transient failures with bounded backoff starting at five seconds, and request another challenge if it expired. Preserve offline state. Stop access at expiry. On session end, offer one sign-in and retain computer choices. Logout attempts remote revoke for five seconds then clears local state. Explain if offline logout could not terminate remote access.
- Settings must list devices and support remote sign-out. Stop renewal immediately on revoke and end open connections within the approved one-hour bound. Verify session status on every Platform verifier. Roll out Platform and Gateway before enabling clients. Roll back by disabling enrollment first, preserving revocation and existing deadlines, then reverting clients.

## Preview qualification before shortening access

| Consumer | Dependency and required check |
| --- | --- |
| CLI, daemon and remote tunnels | Re-read at reconnect and per HTTP call. Test parallel clients, process restart, offline wake, account and computer switches, logout races and remote revoke. |
| Desktop and embedded apps | `auth-service.ts` expires early. Preserve auth generation and active transfers. `session-cookies.ts` advertises 12 hours while `embeds/app-session.ts` schedules from cookie expiry. Align these and check for refresh loops. |
| Browser and editor | Verify browser partition cookies, app-session exchange, code-server navigation, retained unsaved state and capped child expiry. |
| Gateway connections | Check both explicit and default routing, reconnect before expiry, bounded closure, no privilege gain and unaffected browser sockets. |
| Remote clients | Test imported tunnels separately from built-in sign-in on matching client builds. Repeat beyond the first day and after revocation on isolated machines. |

Record each build, route and result separately. Request Platform, Desktop and integration owner review before rollout. Update public sign-in, devices and recovery documentation separately in `FinnaAI/matrix-os-site/content/docs`.

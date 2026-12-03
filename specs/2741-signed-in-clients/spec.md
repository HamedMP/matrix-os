# 2741 · Stay signed in on desktop and CLI

Status: draft, waiting for Hamed's approval. Linear: [ENG-696](https://linear.app/matrix-os/issue/ENG-696).
Depends on [ENG-697](https://linear.app/matrix-os/issue/ENG-697).

## Goal

People who use the desktop app or the CLI stay signed in. They can see every signed-in app and
sign any of them out from another device.

## Decisions (Hamed, 2026-12-03)

1. **Device key:** the app keeps a private key and signs a one-time challenge to renew.
2. Sign in again after **7 days unused**, or **30 days** after signing in, whichever is first.
3. **Desktop and CLI together**, in one stack.
4. A **devices list in Settings** with a Sign out button for each app.
5. A remote sign-out also **closes open connections within the hour**.
6. The native macOS (Swift) app is retired and removed separately. It is not covered.

## Today

- Device sign-in issues one 24-hour token (`packages/platform/src/sync-jwt.ts`). Nothing renews it.
- The platform keeps no record of signed-in apps, so one cannot be ended remotely.
- `computer-routes.ts` issues tokens for another computer, for the remaining lifetime only.
- Anything issued from a token ends with that token (ENG-697). Renewal is the one place that may
  issue a later one, and only for a live recorded session.

## Design

### Session record

Platform tables (Kysely, Postgres):

- `client_sessions`: `id` (UUID, the token's new `sid` claim), `clerk_user_id`, `kind`
  (`desktop`/`cli`), `label`, `public_key` (Ed25519), `created_at`, `last_renewed_at`,
  `idle_expires_at`, `max_expires_at`, `revoked_at`, `revoked_reason`.
- `client_session_challenges`: hash of a random nonce, `session_id`, `expires_at` (60 seconds).
  Deleted when used. At most 5 live ones per session; the oldest goes first.

At most 20 live sessions per person; a new sign-in ends the least recently renewed one. Ended rows
are deleted after 30 days by the platform's periodic cleanup. Account deletion and export include
both tables.

### Sign-in

- The client makes a new key for each sign-in and sends its public key, kind and label (at most
  64 characters) with `renewable: true`.
- The session row is written in the transaction that consumes the approved device code.
- The client gets a **1-hour** token with `sid`, the session id, and both expiry times.
- A client that does not send `renewable` gets today's 24-hour token, unchanged.

### Renewal

1. `POST /api/auth/session/challenge` with the session id returns a nonce. An unknown id gets a
   nonce of the same shape, so ids cannot be probed.
2. The app signs `matrix-session-renew-v1`, the platform origin, session id, nonce and computer
   slot. It sends the signature to `POST /api/auth/session/renew`.
3. One transaction locks the session, deletes the challenge, and checks the signature, both expiry
   times and `revoked_at`. The person must still have access to that computer, still pass the pilot
   cohort check, and still be active in Clerk. The Clerk call happens before the transaction.
4. It extends `idle_expires_at` and returns a token that ends at the earliest of 1 hour,
   `idle_expires_at` and `max_expires_at`.

A stopped or sleeping computer counts as accessible, so its owner can renew and wake it.

| Answer | Client does |
| --- | --- |
| 200 | uses the new token |
| 401 `session_ended` | signs out and shows sign-in |
| 400 `challenge_expired` | asks for a new challenge |
| 404 `computer_unavailable` | stays signed in and renews for `primary` without changing the selected computer; if that fails too, keeps the session and retries |
| 429, 5xx, timeout, offline | keeps everything and retries with backoff, 5 seconds at first |

Nothing the client holds is used up by a renewal. A lost reply, a sleep, a crash or two renewals at
once cannot sign anyone out.

### Desktop

- Electron main renews at half the token's life, on wake, and before a request when less than
  5 minutes remain. Concurrent callers share one renewal.
- The key is in its own file, encrypted by `safeStorage`, so switching computers cannot restore an
  old one. Without OS encryption the app stays signed in until it quits, and says so.
- **Renewal is the same sign-in.** It does not change `authGeneration`, emit `auth:changed` or
  clear caches. Code that compares the bearer compares the session instead:
  `chatgpt-plan/service.ts`, `files/file-download-service.ts`,
  `files/organization-drive-transfer.ts` and `embeds/native-app-bridge.ts`.
- Renewal and switching computers go through one queue.
- A 401 triggers one renewal and one retry. Only `session_ended` signs the person out, which fixes
  today's sign-out on any single 401.
- Preview-pair apps keep their fixed lifetime and never renew.

### CLI

- `auth.json` gains optional `sessionId` and `privateKey`, mode 0600 as today. The unused
  `refreshToken` field is not used.
- One helper, `getFreshAuth()`, is used by the CLI and its background sync. Two processes may renew
  at once; both tokens work and the last write wins. No lock is needed.
- Before writing, it reads the file again and writes only if the same session is still there, so a
  renewal cannot undo a logout.
- The background sync reads the token through this helper for every HTTP call and reconnect,
  instead of once at start.
- `matrix logout` ends the session (5-second limit), then deletes the file even if that fails.
  Desktop Sign out does the same.

### Cookies and connections

- Session cookies get a `Max-Age` equal to their token's remaining life, not a fixed 12 hours.
  Electron schedules its refresh from that, so embedded apps survive a renewal.
- Tokens issued from a session carry its `sid` and a `session_token_exp` claim: when the token
  they came from ends.
- The gateway closes a connection 60 seconds after that time. The app reconnects with a new token
  shortly before, at a random point, so people do not see a break. Browser sockets without the
  claim behave as today.
- Computers without the new gateway do not close connections. They still refuse new ones.

### Devices in Settings

- `GET /api/auth/sessions` lists the person's live sessions: id, kind, label, created, last used,
  and whether it is the one asking. `DELETE /api/auth/sessions/:id` ends one.
- A new **Devices** section, from one shared component, on Web Canvas, Web Desktop and Electron
  Desktop. Rows show the name, "Desktop app" or "CLI", and "Last used". Signing out another
  device asks first: "Sign out <name>? It can take up to an hour."
- "This device" has no button; it uses the normal Sign out. Empty, loading and error states are
  included. Self-hosted computers without the platform hide the section.
- Web Mobile shows the same page. Native Mobile signs in through Clerk, so it is not listed.

## Security

| Route | Auth | Limits |
| --- | --- | --- |
| `POST /api/auth/device/code`, `/token` | public, as today | existing limits; strict schema for the new fields |
| `POST /api/auth/session/challenge` | public | `bodyLimit` 1 KB; per address and per session |
| `POST /api/auth/session/renew` | a signature over a live challenge | `bodyLimit` 4 KB; per address and per session |
| `GET /api/auth/sessions` | Clerk session or a verified sync token; own rows only | per person |
| `DELETE /api/auth/sessions/:id` | same; another person's id gives 404 | `bodyLimit`; UUID checked |

- Every platform route that accepts a token with a `sid` refuses an ended session. One shared
  helper checks it, with a capped cache that lasts 30 seconds.
- Computers verify tokens themselves, so a remote sign-out stops renewal at once and takes full
  effect within 1 hour.
- Renewed tokens keep the `clerk-device` provenance, so integration grants behave as today. The
  session row is the proof of the original approval. Connection tokens never carry it. Reviewers
  should check this call closely.
- **A copied key cannot be noticed.** Someone who can read the encrypted store or `auth.json` can
  renew until the session is ended or 30 days pass. The devices list and those limits bound it.
- Keys, nonces and signatures are never logged. Errors are fixed codes.

## Failure modes

- **Platform or Clerk down:** the app works until its token ends (at most 1 hour) and keeps
  retrying. It shows the existing connection notice, not sign-in.
- **Wrong clock on the computer:** renewal counts from when the token arrived. The server decides.
- **Two app copies on one profile:** the existing single-instance lock prevents it.
- **Crash while saving:** the key is written before the sign-in is reported as done.

## Tests (written first)

- Platform: signature, wrong key, replayed and expired challenge, both time limits, ended session,
  21st session, parallel renewals, lost access, a sleeping computer, a banned account, another
  person's session, old clients unchanged, ended `sid` refused on every verifier.
- Desktop: renewal keeps `authGeneration` and running downloads; one renewal for many callers; lost
  reply; sleep past expiry; a 401 followed by a successful retry; switching computers during a
  renewal; no OS encryption.
- CLI: two processes at once, logout during a renewal, logout offline, an older `auth.json`, sync
  across an expiry.
- Gateway: a connection closes after its session's token ends; a browser socket does not.
- Settings: list, confirm, failure and this-device states on each surface.
- By hand: a desktop app left open for 25 hours stays signed in, and remote sign-out ends it
  within the hour.

## Delivery

One native stack, at most 3000 additions and 50 files each:

1. Platform: tables, sign-in fields, challenge and renewal, ended sessions refused.
2. Platform and gateway: cookie lifetimes and closing connections.
3. Desktop renewal.
4. CLI renewal.
5. Devices: list routes and Settings.

Public docs follow as a separate PR in `FinnaAI/matrix-os-site`. The platform deploys before any
client that uses it, and that deploy is Hamed's decision. Clients opt in, so no flag is needed. An
older platform ignores `renewable` and returns a 24-hour token; the client then behaves as today.

## First task: check before building

The 1-hour token is the riskiest part. The first task lists everything that depends on the token's
life (embedded apps, code-server, Browser, connections) and proves on a preview, with a short token,
that each survives a renewal. If one cannot, the spec comes back with the evidence before
the token is shortened.

## My calls

1-hour token, 20 sessions, 30-day cleanup, a separate Devices section (the Security section is
hidden today), background sync counting as use, the 30-second cache, and reconnecting early.

## Approaches considered

- **Device key (chosen):** nothing is used up by a renewal, so it cannot sign an honest person out.
  A copied key is not noticed.
- **Rotating renewal code (first choice, replaced on 2026-12-03):** a review found ways to sign
  honest people out and ways for a thief to go unnoticed.
- **Longer token:** one line, but a stolen token works for weeks and cannot be cancelled.

## Not included

Native Mobile and browser sign-in (both Clerk), the retired Swift app, cancelling a token
before its hour ends, and alerts about new sign-ins.

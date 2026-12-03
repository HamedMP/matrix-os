# 2741 · Stay signed in on desktop and CLI

Status: draft, waiting for Hamed's approval. Linear: [ENG-696](https://linear.app/matrix-os/issue/ENG-696).

## Goal

People who use the desktop app or the CLI stay signed in. They can see every signed-in app and
sign any of them out from another device.

## Decisions (Hamed, 2026-12-03)

1. A **renewable session**: the platform records each signed-in app.
2. Sign in again after **7 days unused**, or **30 days** after signing in, whichever is first.
3. **Desktop and CLI together**, in one stack.
4. A **devices list in Settings** with a Sign out button for each app.

## Today

- Device sign-in issues one 24-hour token (`packages/platform/src/sync-jwt.ts`). Nothing renews it.
- The platform keeps no record of signed-in apps, so one cannot be ended remotely.
- `computer-routes.ts` issues tokens for another computer, for the remaining lifetime only.
- `session-routing-identity.ts` says JWT-derived authority "must not outlive its original signed
  session". This spec replaces that rule; see Security.

## Design

### Session record

One platform table, `client_sessions` (Kysely, Postgres):

| Column | Meaning |
| --- | --- |
| `id` | UUID, also the token's new `sid` claim |
| `clerk_user_id`, `kind` (`desktop`/`cli`), `label` | owner and what the list shows |
| `secret_hash`, `previous_hash` | SHA-256 of the current and last renewal secret |
| `created_at`, `last_renewed_at` | shown in the list |
| `idle_expires_at`, `max_expires_at` | 7 days from the last renewal, 30 days from sign-in |
| `revoked_at`, `revoked_reason` | `user`, `sign_out`, `reused_secret`, `limit`, `account_deleted` |

At most 20 live sessions per person; a new sign-in ends the least recently renewed one. Ended and
expired rows are deleted after 30 days by the platform's periodic cleanup. Account deletion and
export include the table.

### Sign-in

- The client sends `renewable: true`, its kind, a label (at most 64 characters) and the hash of
  a secret it generated (32 random bytes). The secret itself is not sent at sign-in.
- The session row is written in the same transaction that consumes the approved device code.
- The client gets a **1-hour** token with `sid`, plus the session id and both expiry times.
- A client that does not send `renewable` gets today's 24-hour token, unchanged.

### Renewal

`POST /api/auth/session/renew` with `{ sessionId, secret, nextSecretHash, slot }`.

1. One transaction locks the row and checks: not revoked, not past either expiry, secret matches.
2. The person still has access to that computer, by the same check as runtime selection, and
   still passes the pilot cohort check.
3. It stores `nextSecretHash`, moves the old hash to `previous_hash`, and extends
   `idle_expires_at`, never past `max_expires_at`.
4. It returns a token that ends at the earliest of 1 hour, `idle_expires_at` and
   `max_expires_at`.

| Answer | Client does |
| --- | --- |
| 200 | saves the new secret and token |
| 401 `session_ended` | signs out and shows sign-in |
| 401 `secret_unknown` | tries its other saved secret once, then signs out |
| 404 `computer_unavailable` | stays signed in; asks again with the `primary` slot |
| 429, 5xx, timeout, offline | keeps everything and retries with backoff, 30 seconds at first |

**A lost reply never signs anyone out.** The client saves the next secret as `pending` before
sending. If no answer arrives, it tries the pending secret first and then the old one. A
`previous_hash` match means someone reused an old secret: the session is revoked. An unknown
secret changes nothing. The 30-second wait is longer than the server's 10-second limit, so a late
commit cannot turn an honest retry into reuse.

### Desktop

- Electron main renews at half the token's life, on wake, and before a request when less than
  5 minutes remain. Concurrent callers share one renewal.
- The secrets are stored with the token in `credential.bin`, encrypted by `safeStorage`. If the OS
  cannot encrypt, the app stays signed in until it quits and says it could not save the sign-in.
- **Renewal is the same sign-in.** It does not change `authGeneration`, emit `auth:changed` or
  clear caches. Code that compares the bearer itself (`chatgpt-plan/service.ts`) compares the
  session instead.
- A 401 from a gateway or the platform triggers one renewal and one retry. Only `session_ended`
  signs the person out, which fixes today's sign-out on any single 401.
- Switching computers keeps the session and its `sid`.
- Preview-pair apps keep their fixed lifetime and never renew.
- Open sockets continue; a reconnect uses the current token.

### CLI

- `auth.json` gains optional `sessionId`, `secret` and `pendingSecret`, mode 0600 as today.
  The unused `refreshToken` field is not used.
- One helper, `getFreshAuth()`, replaces direct reads in the CLI and its background sync.
  It takes `auth.json.lock` (exclusive create, stale after 30 seconds), reads the file
  again, and renews only if another process has not already.
- `matrix logout` revokes the session (5-second limit), then deletes the file even if that fails.
  Desktop Sign out does the same.

### Devices in Settings

- `GET /api/auth/sessions` lists the person's live sessions: id, kind, label, created, last used,
  and whether it is the one asking. `DELETE /api/auth/sessions/:id` ends one.
- A new **Devices** section, from one shared component, on Web Canvas, Web Desktop and Electron
  Desktop. Rows show the name, "Desktop app" or "CLI", and "Last used". Signing out another
  device asks first: "Sign out <name>? It can take up to an hour."
- "This device" has no button; it uses the normal Sign out. Empty, loading and error states are
  included. Self-hosted computers without the platform hide the section.
- Web Mobile shows the same page. Native Mobile: checked in the plan; it signs in through Clerk.

## Security

| Route | Auth | Limits |
| --- | --- | --- |
| `POST /api/auth/device/code`, `/token` | public, as today | existing limits; strict schema for the new fields |
| `POST /api/auth/session/renew` | the renewal secret | `bodyLimit` 4 KB; per address and per session |
| `GET /api/auth/sessions` | Clerk session or a verified sync token; own rows only | per person |
| `DELETE /api/auth/sessions/:id` | same; another person's id gives 404 | `bodyLimit`; UUID checked |

- **New lifetime rule:** a token never outlives its own expiry, and only a live recorded session
  can issue the next one, never past 30 days. `renewedUserSessionLifetime` keeps capping cookies
  at the token's expiry. The comment there is updated to say this.
- Renewed tokens keep the `clerk-device` provenance, so integration grants behave as today.
  The session row is the proof of the original approval. Reviewers should check this call closely.
- Computers verify the token themselves, so a remote sign-out stops renewal at once and takes
  full effect within 1 hour.
- Secrets are compared as hashes in constant time and never logged. Errors are fixed codes.
- Reuse revokes only that one session. Server logs record the session id, never the secret.

## Failure modes

- **Platform down:** the app works until its token ends (at most 1 hour) and keeps retrying. It
  shows the existing connection notice, not sign-in.
- **Wrong clock on the computer:** renewal uses the token's lifetime from when it arrived, not the
  wall clock. The server decides expiry.
- **Two app copies on one profile:** the existing single-instance lock prevents it.
- **Crash between steps:** covered by `pending`.
- **Restored backup or a copied `auth.json`:** looks like reuse, so the session ends and the
  person signs in again.

## Tests (written first)

- Platform: rotation, reuse, unknown secret, both limits, revoked, 21st session, two renewals at
  once, lost computer access, another person's session, old clients unchanged.
- Desktop: renewal keeps `authGeneration`; one renewal for many callers; lost reply before and
  after the commit; sleep past expiry; a 401 followed by a successful retry; no keychain.
- CLI: two processes at once, a stale lock, logout offline, an older `auth.json`.
- Settings: list, confirm, failure and this-device states on each surface.
- By hand: a desktop app left open for 25 hours stays signed in, and remote sign-out ends it
  within the hour.

## Delivery

One native stack, at most 3000 additions and 50 files each:

1. Platform: table, sign-in fields, renewal.
2. Desktop renewal.
3. CLI renewal and lock.
4. Devices: list routes and Settings.

Public docs follow as a separate PR in `FinnaAI/matrix-os-site`. The platform deploys before any
client that uses it, and that deploy is Hamed's decision. Clients opt in, so no flag is needed. An
older platform ignores `renewable` and returns a 24-hour token; the client then behaves as today.

## First task: check before building

The 1-hour token is the riskiest part. Embedded apps, code-server, Browser and WebSocket sessions
take their expiry from the token. The first task lists each one and proves, on a preview with a
short-lived token, that it survives a renewal. If one cannot, the spec comes back with the
evidence before the token is shortened.

## My calls

1-hour token, 20 sessions, 30-day cleanup, the client choosing its secrets, a separate Devices
section (the Security section is hidden today), 60 minutes as the remote sign-out delay, and
background sync counting as use.

## Approaches considered

- **Renewable session (chosen):** standard, revocable, and covers desktop and CLI.
- **Device key like Mac Pairing:** no reusable secret is sent, but more work to build and review.
- **Longer token:** one line, but a stolen token works for weeks and cannot be cancelled.

## Not included

Native Mobile and browser sign-in (both Clerk), cancelling a token before its hour ends, and
alerts about new sign-ins.

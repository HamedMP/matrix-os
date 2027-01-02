# Spec 2803: Matrix Make stays signed in for a month

**Status**: Draft. **Surfaces**: platform sign-in pages, platform routing, gateway request check, account menu in Web Canvas and Web Desktop. The CLI, the desktop app and the phone app keep their sign-in as it is.

## Goal

Matrix Make shows a person's Matrix computers and chats. Today the person says yes in the browser once a day, on a page that calls it "Matrix CLI". With this change they say yes once a month, on a page that says "Matrix Make", and the yes covers computers and chats only.

## Journey

1. In Matrix Make the person chooses to sign in. It shows a code and opens the browser.
2. The page names Matrix Make, shows the same code to compare, says what Matrix Make will be able to do and that it lasts 30 days. The person chooses "Allow for 30 days".
3. Matrix Make works for 30 days. It renews its short-lived access on its own, also after the computer slept.
4. The person ends it by signing out in Matrix Make, or under "Connected apps" in their Matrix account menu. It stops at once; an open connection closes within about 10 seconds.
5. After 30 days, Matrix Make asks again. Using it does not extend the 30 days.

Released versions of Matrix Make and the CLI don't ask for the month, so they get the same page and the same one-day sign-in as before. Newer versions of Matrix Make fall back to the one-day sign-in when the answer to the code request has no `scope`.

## What the sign-in reaches

Only the person's own computers; not previews others shared with them. The list lives in `packages/contracts/src/device-app-access.ts`, and both the platform and the gateway on the computer check it.

| Where | Routes |
| --- | --- |
| Platform | `GET /api/auth/computers` |
| On a computer, for computers | `POST /api/terminal/run`, WebSocket `/ws/forward` |
| On a computer, for chats | `GET /api/chat-navigation`, `GET /api/chats`, `GET /api/workspace/projects`, `GET /api/chats/:id`, `POST /api/chats/:id/turns`, `POST /api/chats/:id/runs/:runId/cancel` |

Running commands and forwarding connections are what the computers part needs, and the page says so in words: "see your computers, open them and run commands on them".

## Endpoints

| Route | Who may call | Input | Answer |
| --- | --- | --- | --- |
| `POST /api/auth/device/code` | Anybody | as before, plus optional `scope: "computers-and-chats"` with `clientId: "matrix-make"` | as before, plus `scope` when it was given |
| `POST /api/auth/device/token` | Holder of the device code | as before | as before, plus `renewalToken`, `grantExpiresAt`, `scope` |
| `POST /api/auth/device/renew` | Holder of the renewal token | `renewalToken`, `nextRenewalToken` | `accessToken`, `expiresAt`, `grantExpiresAt`, `scope`; 401 `sign_in_ended` |
| `POST /api/auth/device/sign-out` | Holder of the renewal token | `renewalToken` | `signedOut` |
| `GET /api/auth/device/apps` | The person, Clerk bearer | none | their signed-in apps |
| `DELETE /api/auth/device/apps/:id` | The person, Clerk bearer | id | `ended` |
| `GET /auth/device/apps` | Anybody; data loads after sign-in | none | the "Connected apps" page |

All share the device sign-in's limit of 100 requests a minute per address. Bodies are at most 1 KB and validated with Zod. Errors are fixed codes; details are only logged.

## How it works

- The record in `device_app_grants` is the sign-in. Every request looks it up, so deleting the row ends it. Renewal tokens are stored as hashes only. At most 20 per person; the one unused longest gives way.
- The access token lasts 15 minutes and has an audience of its own, so every other route on the platform and the computers refuses it. It counts only in the `Authorization` header. The computer never receives it: the platform sends its own proof, as for every request, and adds `x-matrix-app-scope`.
- The app names its next renewal token and keeps both until the answer arrives. If the answer got lost, it asks again with the same pair. Any other use of a replaced token ends the sign-in.
- The identity has no session provenance, so nothing that needs a person in the browser accepts it.

## When the account changes

Somebody who signs out their other devices or changes their password expects this sign-in to end too. Clerk reports both to the existing webhook `POST /webhooks/clerk/users`:

| What the person does | What Clerk sends | Matrix Make's sign-in |
| --- | --- | --- |
| Signs out another device in the account, or support does | `session.revoked` | Ends, whichever session said yes |
| Changes, resets or first sets the password | `user.updated` with a newer `password_last_updated_at` | Ends if it is older than the change |
| Signs out of Matrix OS on this device | `session.ended`, and `session.revoked` because the platform revokes the session itself | Goes on |
| Does nothing, and the browser session runs out | Nothing the platform acts on | Goes on, until its 30 days are over |

`session.revoked` alone does not say who ended the session. The platform records every session it signs out itself before it asks Clerk to revoke it (`public_site_clerk_session_terminations`), so a revoked session that is not recorded was ended elsewhere. An approval Matrix Make has not picked up yet is taken back too. A sign-in newer than the event stays, so a late event does no harm.

**What does not end it**: signing out of Matrix OS, a browser session that runs out, a new email address or second factor, and signing out other devices when there are none. Connected apps says what ends it, and ends it directly.

Without `ACCOUNT_DELETION_SECRET` the platform keeps no record of its own sign-outs, so it does not act on `session.revoked`. Without the webhook's signing secret or the account deletion service, none of these events is taken.

**Before a release**, somebody with access to Clerk checks that the endpoint `/webhooks/clerk/users` has `session.revoked` and `user.updated` switched on, and with a test account that a password change arrives with `password_last_updated_at`. The field is in Clerk's SDK types; no real event was looked at for this change. Until then, Connected apps is the only way that is sure to work, and the sentence there about passwords and other devices must not go out.

## Failure cases

| Case | Result |
| --- | --- |
| Account deletion is running, account deleted, banned or locked | The sign-in ends and no new one starts |
| The answer to a renewal got lost | The same pair gets a new access token |
| The database cannot be asked | Requests fail; open connections close and the app connects again |
| The computer has an older version | It ignores the new header; the platform's check holds |
| Platform rolled back | Month sign-ins are refused; Matrix Make asks for a one-day sign-in |

## Acceptance

`tests/platform/device-app-sign-in.test.ts` covers the journey on the real routes and database, every allowed route, refused ones, renewal, sign-out, ending by the person, account end, and the open connection. `tests/platform/device-app-account-safety.test.ts` sends signed, made-up Clerk events through the real webhook. `tests/gateway/auth.test.ts` covers the check on the computer.

## Not in this change

Other apps, more than one scope, naming the device in "Connected apps", and Electron Desktop's own account page.

# Gmail restricted-scope verification (ENG-638)

Public-safe checklist for spec 2793 R-GM-3. It lists the evidence Google asks for when an app uses restricted Gmail scopes, what is missing, the step that checks it, and who owns it. No credentials, project ids or customer data belong here.

## Why

- Matrix OS reads Gmail on the owner's behalf. Google treats `gmail.readonly`, `gmail.compose` and `gmail.modify` as restricted scopes.
- Until verification is approved, an unverified app is capped at 100 users. The platform counter stops new grants at 90 (`GMAIL_GRANT_CAP`), and non-pilot owners see "Gmail is in limited beta" while `gmail-public-access` is off.
- Restricted scopes also need an annual third-party security assessment (CASA).

## Scope plan (R-GM-4, Q19)

| Step | Scope | When it is asked for |
|---|---|---|
| First grant | `gmail.readonly` | When Chat needs to read or summarise mail |
| Second grant | `gmail.compose` (drafts) and, if sending ships, `gmail.send` | When the owner asks Matrix to draft or send |

- This replaces the single `gmail.modify` grant used today. The split is implemented in the Gmail integration (WS-10) and reviewed by its owner.

## Evidence checklist

| # | Evidence | Status | Checked by | Owner |
|---|---|---|---|---|
| 1 | Verified domain for the app's homepage and redirect URIs | To confirm | Google Cloud consent screen review | Hamed |
| 2 | Public homepage that describes what the app does with Gmail | Missing Gmail section | Consent screen review | Site owner (matrix-os-site) |
| 3 | Privacy policy with the Google API Services User Data Policy "Limited Use" disclosure, in plain words | Missing the Limited Use paragraph | Consent screen review | Site owner, wording reviewed by Hamed |
| 4 | Consent screen branding (name, logo, support email) matching the homepage | To confirm | Consent screen review | Hamed |
| 5 | Justification for each restricted scope, tied to a user-facing feature | Draft from the scope plan above | Restricted-scope review | WS-16 drafts, Hamed submits |
| 6 | Demo video: sign-in, the consent screen with the requested scopes, and each scope in use (read and summarise; draft after the second grant) | Not recorded | Restricted-scope review | WS-16 records on a preview computer; Hamed reviews |
| 7 | Data handling statement: Gmail content stays on the owner's computer, is not sent to analytics or the platform, and is not used to train models | Draft from spec 2793 privacy rules | Restricted-scope review and CASA | WS-16 drafts, WS-10 confirms |
| 8 | Annual security assessment (CASA) by an authorized assessor | Not started | CASA assessor | **Hamed only**: choosing and paying the assessor (Q12) |
| 9 | Scope split shipped (read-only first, compose on a second grant) | Not shipped | Code review plus a live check | WS-10 |
| 10 | Submission sent from the Google Cloud project | Not sent | Google | Hamed |

## After approval

- Set the platform's verification config to approved. Only then does 81.14 show "Matrix OS passed Google's restricted-scope verification" (`deriveGmailAccess().verifiedLine`).
- Turn on `gmail-public-access` in PostHog. The 90-grant counter keeps failing closed until the cap is lifted in platform config, after approval.
- Re-run the CASA assessment every year. Its owner is Hamed.

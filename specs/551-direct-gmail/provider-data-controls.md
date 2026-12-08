---
status: active
issue: ENG-355
---
# Gmail data controls with provider choice

Shared ticket: https://linear.app/matrix-os/issue/ENG-355/prepare-gmail-oauth-verification-and-casa-evidence

Hamed authorized implementation for Matrix-managed and user-provided providers. This extends verification-readiness.md and supersedes the private managed-only proposal. Provider choice is preserved; approval is about an actual processing route and account, never a provider label or who pays for the key. This plan does not approve any provider account or attest Google compliance.

## Requirements and authority

- Bind Google-data processing to the server-resolved provider/account, credential generation, endpoint, model constraints, harness and onward recipients. Version the evidence and controls. No approval based on client/model flags, generic bearer tokens or a BYO key alone.
- Use the same policy for native and Pipedream Gmail. Existing bot grants, selected account and individual write approvals remain necessary. Connection consent and recipient/purpose consent are distinct.
- Show actual recipients, data kinds, purpose and retention/deletion behavior immediately before affirmative consent. Switching recipients or purposes requires renewed consent. Owner inspection, deliberate export and deletion remain available.
- Revalidate before collection, result release, every upstream dispatch/retry, resume, saved-context readback and onward transfer. Unknown, expired, changed or revoked evidence denies Google transfer without silently selecting another provider.
- Persist Google provenance conservatively on conversations, tool results, attachments, imports and derivatives. Retention has an explicit owner choice and bounded deletion jobs. Disconnect and retained-copy deletion have separate outcomes.
- Arbitrary native sessions, custom endpoints, local models and routers require a transport/harness adapter that can prove the same guarantees. A provider-neutral contract must not imply an unimplemented adapter works. Keep new handling disabled until its whole path is qualified.
- No provider account is pre-approved by source code. Actual commercial/consumer terms, training controls, retention, regions and onward recipients need evidence; local routes still need telemetry/egress qualification. No universal ZDR mandate is assumed.

## Implementation units

### P1 — Versioned profiles and owner consent authority

Goal: one reusable provider-neutral decision using trusted route identity and durable PostgreSQL state.
Files: new `packages/gateway/src/google-data/` contracts, repository and authority; focused `tests/gateway/google-data/`. Existing database/startup wiring belongs to P2.
Approach: operator-reviewed profiles bind route/account/harness/credential fingerprint and evidence revision/expiry. Support both managed and owner-supplied credential kinds with identical checks. Consent binds owner, Google account, purpose, profile revision and disclosure/retention version. Never store credentials/content in this registry. Atomic revision-conditional consent changes; no in-memory approval cache. New tables have caps and explicit revocation/retention lifecycle.
Execution note: tests first. Follow Kysely transactions, parameterized SQL and existing integration/owner admission patterns. Exercise actual PostgreSQL, not only mocked queries.
Test scenarios: managed/BYO exact match; wrong owner/account/route/endpoint/harness/model; malformed/expired/revoked profile or consent; credential rotation; client-forged evidence; concurrent revision changes; no content or secrets in safe projections.
Verification: focused tests, real-Postgres races and gateway types. This unit alone is not runtime enforcement.

### P2 — Runtime and Gmail collection/egress binding

Goal: make P1 authoritative in the live operation chain.
Files: managed Pi admission/route, runtime registry, integration capability launch/gateway, integration routes/read-call/client and broker inference. New focused composition helpers rather than adding behavior to oversized files.
Approach: trusted composition selects the profile from actual resolved transport identity. Bind owner/run/generation and profile revision in durable run authority and server-issued capability. Use broker-only isolated execution for qualified adapters; deny unbound legacy/native paths for new Google processing. Revalidate before collection and after awaits, before result release and inference sends. Gate Jev independently. Keep ordinary non-Google flows unchanged.
Execution note: tests first. Resolve integration seams from source and validate SDK assumptions with synthetic interception before use.
Test scenarios: forged request/header; stale run/generation; native/Pipedream parity; revocation during queue/credential wait; changed route; no fallback; no unqualified onward egress; shutdown/timeout.
Verification: composed end-to-end server test with transport interception; no real mailbox data or provider token.

For the first-party Mail app, the reviewed binding uses the active native Gmail OAuth client ID's SHA-256 digest, the `oauth-client` credential generation, the `matrix-app-capabilities` harness at revision `1`, and the `none` model. A different OAuth client ID or harness revision requires a matching reviewed profile and owner consent. The gateway checks the local app grant before signing and again before returning the result to the app. The signed claim names the gateway process (`grantSource`) and that process's revision of the app's resolved grant (`grantRevision`). The platform stores the newest revision per owner, app, and source, and refuses a claim at admission and again before each provider request, after token lookup, unless its revision is still the newest. A claim whose revision row is missing is refused as well. That last check is one database statement that reads the grant revision, the owner's consent and the active account together, and nothing durable is awaited between it and the provider request. While a signed call is in flight the gateway re-reads the grant every 100 ms and reports a change to the platform over the same machine-authenticated route, so a withdrawn grant stops the call's remaining Gmail requests. The report is one idempotent statement. It takes no account-deletion owner lock, so it commits while the call it stops still holds that lock, it skips the gateway's paced call queue, and it is tried up to three times. The platform admits reports under a separate budget of four in flight, with its own rate limits, that ordinary calls cannot spend. If every attempt fails, the gateway cancels the signed call, and the platform checks that cancellation before each provider request. Launcher visibility (`hidden`) is not part of the app's identity: a hidden first-party app is admitted under an explicit owner grant, and only a visible one inherits integrations without a grant. Three windows remain: a request already at Gmail completes, a change is seen up to about 100 ms plus one platform round trip late, and a network partition can stop both the report and the cancellation from arriving. In each case the gateway still withholds the result: a generic denial for reads or a content-free receipt for completed writes. The platform checks the active account and durable consent before each provider request and before releasing the result to the gateway.

Mail passes the draft's `message.id` from when editing started or from its last successful save as `expectedMessageId` on update, send, and delete. The process that calls Gmail (the platform in production) takes a 60-second lease row for the owner, account, and draft in the integration database, so every instance serializes these operations from the metadata check through the last provider call. The lease holds no database connection. Each of the up to four provider calls inside it is bounded at 10 seconds, and a mutation that could outlive the lease is refused. A stale version, a draft whose message is already in Trash, or a draft another mutation still holds after 10 seconds, receives HTTP 412 with `code: "conflict"` before any provider write.

Gmail has no conditional write and can replace a draft's message under the same draft ID at any moment, so no Mail mutation consumes or overwrites the stored draft. Neither transport allows `drafts.send`, `drafts.update` or `drafts.delete`.

- **Send** builds the MIME from the reviewed content and calls `messages.send` (with `threadId` for a reply). It then re-reads the draft: if its message ID is still the reviewed one, that message goes to Trash with `messages.trash`; if it changed, the draft stays. The reply is the sent message plus `sent: true` and `draftKept`. `messages.send` does not consume the draft, so each send is first recorded in `gmail_send_attempts` under a hash of the account, draft ID and reviewed message ID. A repeat of a confirmed send answers `sent: true, alreadySent: true` and finishes the tidy-up. A repeat of a send that was dispatched and got no reply answers HTTP 409 with `code: "send_uncertain"`, as does the uncertain call itself. Neither sends again. A send that never left, or that Gmail refused with a 4xx, drops its record so the owner can retry.
- **Update** saves the content as a new draft with `drafts.create` (same thread), then re-reads the old draft the same way. The reply is the new draft (`id`, `message.id`) plus `competingDraft`. Mail continues with the new draft ID and message ID.
- **Discard** calls `messages.trash` on the observed message ID. A draft edited in Gmail has a new message ID, so the request finds nothing and the newer draft is untouched.

`draftKept` and `competingDraft` are also `true` when the re-read or the trash request fails: the content is already sent or saved, so the call still succeeds and the old draft stays in Drafts. Every trashed version stays recoverable from Trash. The lease table (`gmail_draft_locks`) and the grant-revision table (`google_app_grant_revisions`) are bounded on an idle deployment: the request ledger's recurring cleanup removes rows stale for an hour by an indexed age, at most 1,000 of each per pass; each table holds at most 10,000 rows and one owner at most 256 grant revisions; at a cap a new row is refused while existing rows still update. The cleanup tests a row's age again on the row it deletes, so one renewed while the delete waited stays. A new row is counted and inserted under a transaction-scoped advisory lock per table, so concurrent instances cannot pass a cap; an existing row updates without that lock. Send attempts are bounded the same way (100,000 rows, 2,000 per owner) and expire after 24 hours; a row holds the hash, the platform user ID and a state, and no mailbox content. Owner deletion erases the owner's grant revisions and send attempts with the other Google metadata. It also takes a per-owner advisory lock and leaves a digest of the owner ID in `google_erased_owners` for an hour. Creating a grant row takes that lock shared and reads the tombstone, so a report already past authentication cannot write the erased owner's row back. Lease rows carry only a hash. [Gmail draft API](https://developers.google.com/workspace/gmail/api/guides/drafts)

### P3 — Provenance, retention, resume and deletion

Goal: saved Google-derived data cannot silently escape the original handling controls.
Files: new Google provenance/deletion modules plus focused refresh, attachment and chat history/context/checkpoint adapters.
Approach: mark derived contexts conservatively; reject incompatible resume/reference/provider change before context assembly. Persist owner/account/source/retention lineage for managed copies. Deletion jobs remove only matching owned copies, preserve owner-modified files with an explicit unresolved receipt, and verify caches/backups/processor exceptions separately. Stop/revalidate active work during deletion.
Execution note: tests first; multi-write changes in one transaction, path validation and recurring bounded cleanup.
Test scenarios: saved conversation provider switch; stale resume; mixed context; copied attachment/import; exact account purge; modified file; crash/retry/idempotent deletion; no false completion from disconnect.
Verification: persisted lifecycle and concurrency tests, exact owner export/delete behavior, documented residual infrastructure/processor evidence.

### P4 — Consent and provider selection across surfaces

Goal: users can keep managed/BYO provider choice with accurate contextual notice.
Files: shared contracts/UI and Web Canvas, Web Desktop, Electron Desktop, Web Mobile and Native Mobile adapters; owner-only consent APIs. Separate site PR updates privacy/help.
Approach: server supplies disclosure and available qualified route choices; affirmative consent immediately precedes collection. Cancellation/back navigation never consents. Show safe actionable unavailable states and renew consent for changed recipients/purpose. No implementation details in product copy.
Execution note: tests first; shared primitives with separate surface tests and live captures.
Test scenarios: choose managed/BYO; consent/cancel/revoke/expiry/change; ineligible route; retained-copy deletion; same-account reconnect; no false-success or cross-runtime updates.
Verification: types/builds, focused tests and exact-build screenshots/recordings on all five surfaces.

### P5 — Operational qualification and audit package

Goal: finish the restricted staff pilot and reviewable Google/CASA package before assessor quotes.
Files: PR/ticket evidence, private processing-account and infrastructure records, public disclosures and deployment configuration.
Approach: verify provider account controls, raw-data encryption/storage inventory, callback log exclusions and no-leak, scoped Pipedream hosted compatibility/credential denial, adversarial cases and deletion receipts. Deploy only the exact reviewed candidate to an isolated staff runtime. Record real OAuth and visible synthetic workflows; get exact send approval when required. Keep Google submission/publication and assessor engagement as separately reviewable actions.
Verification: current-head review/CI; no open material control gap; source/target/build provenance and full live evidence; prepared scope justification/video/control inventory and separately priced CASA/full-audit brief.

## Endpoint authority design

| Boundary | Required authority | Public |
| --- | --- | --- |
| Owner processing disclosure/consent/delete APIs (P4) | Verified owner + exact account; server-selected current profile/disclosure revision; bounded schemas/body limits | No |
| Internal Google collection assertion (P2) | Server-issued owner/run/generation/profile/account binding; existing runtime/platform authentication; exact expiry and replay semantics | No |
| Existing Gmail consent callback | Existing state/PKCE/browser proof; no recipient-policy approval inferred | Existing exact callback only |
| Profile review/configuration | Operator-controlled composition/registry, never client self-approval | No user API |

No new endpoint is introduced by P1. P2/P4 must add their exact route names and composed authority tests before introducing endpoints. Unknown route identity is unavailable, not a guessed match. No content-bearing policy logs. A flag or passing unit test does not establish real provider/infrastructure compliance.

## Open evidence, not implementation permissions

Actual provider/account/DPA/settings, processor retention exceptions and infrastructure log/backup/deletion controls are unverified. Complete independent implementation and synthetic testing while obtaining that evidence; never manufacture approval or claim a full audit has occurred. Existing unqualified Gmail data cannot be retroactively made safe by a fresh-read gate.

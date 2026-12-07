# Gmail in Chat across harnesses and routes

Tracking: [ENG-355](https://linear.app/matrix-os/issue/ENG-355/prepare-gmail-oauth-verification-and-casa-evidence).

## Problem

Native (Matrix-connected) Gmail reads from Chat fail with `503 Integration service
unavailable` on every harness except Matrix AI (managed Pi). Repro: Claude Code with
a Claude subscription lists the account, then `get_profile`/`search` fail. The Claude,
Kernel, Codex and Hermes tool path (`call_service` → `/api/integrations/call` →
`proxyIntegrationRequest`) never prepares a processing claim, so platform admission
(`admitGoogleCollection`) refuses the call and `integrationActionFailure` maps the
refusal to 503. Only `managed-pi-owner-tools.ts` reaches the consent flow.

## Decisions (Hamed, 2026-12-01)

- Every selectable route may qualify, including subscription and harness-owned
  routes. Qualification still requires one operator-reviewed processing profile
  that exactly matches the observed route, plus current owner consent.
- The Claude Code harness on an owner Anthropic API key is in scope.
- Live verification uses Hamed's production runtime.
- Subprocess harnesses become eligible only with transcript coverage: a gated chat of
  any harness gets a Google model-history birth record, and its harness-native session
  transcripts are purged on retention expiry, consent revocation and account deletion.
- Runtimes without the Gmail processing pilot get a clear "not enabled on this
  computer" outcome instead of a generic failure.

## Intended behavior

One server-owned entry point, `createGmailChatProcessingGate`, used by every
harness that can reach native Gmail:

1. The harness adapter registers the run's attested route at launch (owner, chat,
   run, driver, instance, access source, provider, model, endpoint, harness
   id/revision, credential kind and stable credential reference). Models never
   supply these facts. The managed Pi broker keeps its existing binding.
2. A native Gmail call through the run's tool capability calls the gate before
   any provider request. The gate resolves the registered route, asks the
   platform to authorize it against reviewed profiles, shows the existing owner
   consent card ("Allow this AI to use Gmail data?") in the same chat when
   consent is required, records consent with the platform approval proof, and
   returns a claim.
3. The proxy builds the exact request body with the canonical account and signs the
   envelope for those bytes. Platform admission, replay and release checks are
   unchanged.

Outcomes the agent and owner see:

| Situation | Result | Account state |
| --- | --- | --- |
| Approved route | Search completes | Connected |
| Route has no reviewed profile | `gmail_route_not_eligible`: names the current route, explains it is not approved for Gmail data, lists eligible routes and offers "Start a new chat with <route>" | Connected; no reconnect advice |
| Owner declines consent | `gmail_consent_declined`; nothing sent | Connected |
| Consent revoked / expired / changed route | `gmail_consent_required` on next read; prompt again | Connected |
| Model changed mid-chat | New run → new registered route → its own authorization and consent | Connected |
| Owner hasn't answered yet (tool deadline) | `gmail_consent_pending`: the card stays open; call again after the owner answers | Connected |
| Gmail processing not enabled on this computer | `gmail_processing_not_enabled` | Connected |
| Platform/policy unreachable | `gmail_processing_unavailable` (retryable) | Connected |

No route is switched automatically. A chat stays bound to its provider instance;
the switch offer uses the existing `start_new_chat` recovery with a suggested
instance, never an implicit model change.

## Route inventory

| Harness | Access sources | Gmail path after this change |
| --- | --- | --- |
| Matrix AI (`matrix_pi`) | `matrix_included`, `owner_anthropic_key`, `owner_openai_key`, `matrix_chatgpt_plan` | Existing broker path; plan route gains subscription identity |
| Claude Code (`claude_code`) | `owner_claude_profile`, `owner_anthropic_key` | Gate via `matrix-integrations` `call_service` |
| Kernel (`kernel`) | `owner_anthropic_key`, `owner_claude_profile`, `owner_anthropic_profile` | Gate via `matrix-os-ipc` `call_service` |
| Codex (`codex`) | Codex/ChatGPT plan, OpenAI key | Gate via `matrix-integrations` |
| Hermes (`hermes`) | Harness profiles | Gate via scoped integrations token |
| OpenClaw, Pi, OpenCode | Harness profiles | No Matrix integration tools today; stays unreachable, reported as a harness limitation |

## Security architecture

- **Auth matrix**: the gate accepts only gateway-registered run routes keyed by the
  run-scoped capability's `runId` and verified owner. Tool calls without a
  registered route get `gmail_route_not_eligible`, never a legacy fallback.
- **Route binding**: profile matching stays exact (provider, provider account,
  credential kind, credential reference/generation, endpoint, harness id, model,
  recipient chain). The harness revision is exact for every harness except the
  Claude Code CLI (see below). New credential kinds: `subscription` (stable vendor
  account reference, never a rotating token) and `harness_profile`.
- **Claude Code version family**: the route identity records the build the native
  child actually runs (`claude-code-<version>`): its `system/init` line, or, for a
  Gmail-bearing continuation, the build of the retained child that will serve the
  turn. A retained child can outlive an in-place CLI upgrade, so the executable probe
  (`claude --version`) only qualifies a launch; it never names a reused child's build.
  An unqualified or missing build never registers; a build change within a run ends a
  run that may hold Gmail data. A reviewed profile for
  `claude-code-cli` at revision `claude-code-2.1.N` covers that build and every later
  2.1 build (`2.1.M`, M ≥ N); it never covers an older build, another minor or major
  line, a pre-release suffix or a malformed version. Endpoint, model pin and
  credential binding stay exact. Qualification uses the shared policy in
  `packages/gateway/src/chat/claude-code-version.ts`: a 2.1 build at or above
  2.1.317, plus a live initialize handshake that ACKs the host hooks
  (`hooks_applied: true`). Builds probed live on 2026-12-02: 2.1.317 and
  2.1.325–2.1.334.
- **Refusal reasons**: platform authorize returns `403 route_not_approved` only when no
  reviewed profile covers the exact route; ambiguity and storage failures stay 503.
- **Consent timing**: harness tool calls have ~30 s deadlines, shorter than the
  10-minute owner wait. The gate runs consent as one background job per run and
  account; the call returns `gmail_consent_pending` and the next call completes.
- **Subprocess harnesses**: Matrix cannot intercept each inference request of an
  external CLI. Their identity is the attested launch configuration (pinned model,
  Matrix-set endpoint, credential source, no fallback model), rechecked at every
  Gmail send and release. This residual risk is recorded on each profile review.
- **Input validation**: account and action come from the catalog/inventory, never
  free-form; request bodies stay under the existing 64 KiB envelope bound.
- **Errors**: outcome codes and safe copy only; no provider, profile or credential
  details reach the model.

## Failure modes and resources

- Consent wait reuses the 10-minute owner bound; run cancellation aborts it.
- Route registry: per-run entries, capped at 256, evicted at run end, TTL sweep and
  shutdown clear.
- Platform policy calls keep the existing pacing and timeouts. No retry after an
  uncertain write.

## Acceptance checks

- Regression: Claude subscription run → `call_service` gmail search reaches the
  gate instead of an unsigned 503 (red before, green after).
- Per adapter: registered identity matches launch configuration; unregistered run
  denied.
- Denied, revoked and expired consent; model change; ineligible route with switch
  offer; Pipedream Gmail accounts keep their existing path.
- Live: one desktop chat Gmail search on Hamed's production runtime.

## Delivery

GitHub native stack sharing ENG-355: (1) route identity, profile schema and refusal
reasons, (2) shared gate, route registry and integrations proxy signing, (3) harness
transcript retention coverage, (4) Claude Code/Kernel/Codex/Hermes adapters,
(5) Chat outcome and switch UI across Web Canvas, Web Desktop and Electron Desktop.
Platform changes need a platform deploy; runtime changes need a host bundle.
Production deploys and profile reviews require Hamed.

## Route status (this change)

| Harness · access source | Outcome | Evidence |
| --- | --- | --- |
| Claude Code · Claude subscription | Eligible with reviewed profile, consent and transcript retention (pilot runtime) | Automated; live pending |
| Claude Code · owner Anthropic API key | Same as above | Automated; live pending |
| Matrix AI · managed / owner Anthropic key / owner OpenAI key | Unchanged broker path; missing profile now reports `route_not_approved` | Existing + updated automated tests |
| Matrix AI · ChatGPT plan | Policy accepts a reviewed subscription profile, but the broker does not observe a plan identity yet: not eligible | Automated (policy); blocked (broker identity) |
| Codex | Native Gmail is not exposed to its Core MCP surface | Blocked: harness tool surface |
| Hermes | No route registration or transcript purge yet: not eligible | Blocked: adapter + transcript store |
| Kernel (Agent SDK) | No run-scoped capability: not eligible | Blocked: run identity |
| OpenClaw, Pi, OpenCode | No Matrix integration tools | Blocked: harness tool surface |

Follow-up turns in a chat that holds Gmail data re-authorize every saved source for their own
pinned route before the CLI launches, without a prompt, and must resume the chat's already-recorded
native session. Claude transcript session ids are kept in a deletion-safe table, so purge still
erases them after the chat is deleted. A fresh session or canonical-history replay is refused with a
start-new-chat message.

Residual risks recorded for profile review: a Claude Code profile covers later 2.1
builds that were not individually reviewed, on the basis that the 2.1 line keeps the
same transport, endpoint and transcript behavior; a new minor line needs a new review.
Other residual risks: subprocess harnesses are attested at launch and on
each stream init line, not per inference request; a purge of a chat with an active Claude run
retries until the run ends.

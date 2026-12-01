# AWS Bedrock funded inference upstream

**Linear:** ENG-150, ENG-297

**Parent:** ENG-182

**Status:** implementation complete behind fail-closed configuration; live qualification pending

## Objective

Add AWS Bedrock as an operator-controlled Matrix AI inference upstream without
changing customer runtime placement, starter-credit economics, or the
authoritative Matrix policy and ledger. Bedrock is a transport and inference
provider behind the existing relay. It never receives authority to admit an
owner, choose a funded model, reserve credit, or settle a charge.

The route is absent by default. Merely deploying this code does not advertise
or enable a Bedrock model. Enablement requires a strict
`MATRIX_FUNDED_BEDROCK_ROUTE` object or `MATRIX_FUNDED_BEDROCK_ROUTES` list,
current reviewed prices, a successful authenticated readiness probe, and the
existing platform global/runtime model allowlists. Configure exactly one form.

The catalog recognizes Nova Pro, GPT-OSS 120B, Qwen3 Next 80B, and Nemotron 3
Super 120B by exact model ID. Each entry is independently eligible only after
Platform observes a healthy, priced route. GPT-OSS 120B uses a 118,000-token
relay input ceiling and a 32,768-token Matrix Pi context window to keep the
request and ordinary output budget inside its reviewed 128K provider window.

## Source of truth and invariants

- Platform PostgreSQL/Kysely remains authoritative for owner identity, model
  policy, monthly budget, credit grants, reservations, and the append-only
  ledger. AWS budgets and quotas are defense-in-depth controls only.
- A bounded, owner-scoped `cloudflare | aws_bedrock` preference is available
  only to the four immutable owner IDs in the operator-managed developer
  cohort. Its expiring configuration gates developer overrides. Missing,
  invalid, stale, unauthorized, or unhealthy Bedrock route state resolves to
  Cloudflare before dispatch.
- The global funded policy in PostgreSQL stores the default upstream and
  allowed models. Existing installations migrate with `cloudflare` as the
  default. Operators change the provider and allowed models together with an
  expected revision, and provider changes are audited in that transaction.
  The `funded-ai-bedrock-upstream` PostHog flag gates rollout by owner.
  Platform still requires exact model authorization, current reviewed pricing,
  and authenticated route readiness. Signed inherited Bedrock selections are
  bound to the global policy revision used at route selection.
  The developer cohort can override the default through its existing selector.
  Other customers receive the effective model catalog without preference data.
  A runtime must negotiate Bedrock routing evidence before advertising those
  models under the customer default. If no qualifying Bedrock route is ready,
  current Cloudflare policy and readiness determine availability. When
  operators publish the global model policy, its allowed `bedrock/` models
  are added to ordinary paid customer runtime policies. New paid runtimes
  inherit the same list. Explicitly restricted models and the separate free
  tier model rule stay under their existing model policies.
- Preference writes use optimistic revision checks and a bounded idempotency
  key, and persist the preference plus its content-free replay/audit event in
  one transaction. Renderers receive only the platform projection; they never
  derive cohort membership or readiness. Funding-summary reads, preference
  response projection, and relay policy checks use only bounded cached Bedrock
  health and fall back to Cloudflare on cache failure; they never start paid
  readiness probes. Only the authenticated readiness route may refresh that
  cache. Account deletion erases the owner's preference and its audit history
  inside the existing platform-data transaction.
- The relay route JSON is operator configuration. Each entry binds one client model ID
  to one canonical Matrix model, resolved Bedrock model/inference profile,
  region, context/output ceilings, and a time-bounded reviewed integer price
  table. The relay accepts up to eight entries with distinct route IDs and
  unambiguous model aliases. Unknown keys, endpoints, and embedded credentials are rejected.
- The existing $5 starter-credit campaign is unchanged. Authoritative campaign
  total caps, claim limits, and pause/revision controls are tracked separately
  in ENG-275 and are not inferred from this provider route.
- Authorization and an affordable atomic hold complete before the platform
  marks the reservation in flight; provider dispatch occurs only after that
  start transition. There is no automatic provider fallback after start.
- A complete Bedrock `ConverseStream` response must include consistent exact
  input, output, cache-read, and cache-write usage. Missing, malformed,
  truncated, cancelled, timed-out, or oversized usage stays unresolved and
  fail-closed under the existing usage-reservation barrier.
- Exact settlement stores only content-free evidence: upstream kind, route ID,
  resolved model, inference profile, region, pricing version, and provider
  request ID. Prompts, tool arguments, generated content, credentials, raw AWS
  errors, endpoints, account IDs, and response bodies are never stored as
  provenance or returned in client errors.
- Explicit Bedrock readiness accepts only the validated bounded Bedrock model
  list and fails closed without an exact configured route. Cloudflare health
  can never establish Bedrock readiness.
- A complete pre-stream zero-usage rejection carries the already-resolved
  content-free upstream evidence into exact settlement, so route-bound holds
  cannot be stranded by provenance validation.

## Auth matrix

| Route | Caller authentication | Additional authorization | Public |
|---|---|---|---|
| `POST /v1/chat/completions` | short-lived platform-issued funded credential | platform policy check, atomic usage reservation, model allowlists | No |
| `GET /ready?model=<configured-client-id>&upstream=aws_bedrock` | constant-time relay control bearer | exact configured route, current price review, bounded live inference probe with exact usage | No |
| `POST /internal/containers/:handle/ai/funding-summary?runtimeSlot=...` | exact runtime verification token | preference is returned only on an explicit opt-in and only for an entitled owner | No |
| `POST /internal/containers/:handle/ai/upstream-preference?runtimeSlot=...` | exact runtime verification token | immutable owner entitlement plus optimistic preference revision | No |
| `POST /internal/ai/funded/check` | constant-time relay control bearer | live owner/model policy; returns a short-lived HMAC-bound upstream selection | No |
| `POST /internal/ai/funded/authorize` | constant-time relay control bearer | re-verifies the same selection and binds it to the atomic reservation | No |
| `GET /health` | none | liveness only; exposes no provider state | Yes |

No public endpoint is introduced. Unentitled owners receive no preference field
and preference mutation returns the same generic not-found shape. Caller-supplied
identity, provider headers, route URLs, AWS account data, and display names are
never authority.

## Runtime wiring

1. The dedicated relay validates and reconstructs a bounded OpenAI-compatible
   request. Remote media and server-side fetching remain disallowed.
2. The configured client ID resolves to a canonical policy model and a single
   Bedrock inference profile. The platform checks owner/runtime policy, resolves
   the authoritative upstream before reservation, and signs a selection bound
   to owner, exact model, preference revision, and a maximum 30-second lifetime.
   Selection is capability-negotiated on the read-only policy check: legacy
   relays receive the original strict response and legacy platforms are retried
   with the original strict request. Either mixed-version path remains
   Cloudflare-only and omits new authorization fields.
   Current runtimes negotiate a readiness receipt that identifies exact healthy
   Bedrock model IDs inside the ready set. Gateway publishes those models through
   the dedicated Bedrock source in Provider V3. Developer preference remains a
   separately negotiated projection. Shared Chat and Settings consume the
   available model sources and require no local eligibility rules. Bedrock
   models are exposed through Matrix Pi's OpenAI-compatible route. The bundled
   descriptors for Nova Pro, Nemotron 3 Super 120B, and Qwen3 Next 80B appear only
   for their exact qualified model IDs in Platform policy and readiness.
   The Claude SDK instance and standalone Pi and OpenCode Anthropic launchers
   exclude
   those exact routes while Matrix AI still lists the models. Settings clients must
   opt in to the preference field and matching mutation together; legacy
   clients receive neither. Raw Provider V3 reads negotiate the same additive
   preference truth independently so older strict provider readers also keep
   their historical response shape.
   If route readiness refreshes Bedrock health after the concurrent funding
   summary was read, the gateway re-reads bounded platform truth and requires
   an exact effective Bedrock model match before exposing a custom model or
   choosing the OpenAI-compatible request protocol.
3. The relay calculates a conservative liability ceiling using the maximum
   configured input and requested output bounds plus a 20% margin. Pricing must
   be inside its reviewed time window.
4. Platform authorization verifies the selection again and atomically reserves
   only the affordable owner funds while retaining the full liability ceiling.
   Bedrock readiness supplies a fingerprint of the exact inference profile,
   region, token limits, and reviewed pricing, including cache rates. Platform
   signs the fingerprint and persists it in the reservation authorization.
   The relay must match the signed selection and the reservation receipt to its
   local route before calling `start`, which moves the row to `in_flight`.
5. The provider-neutral dispatch seam calls AWS SDK v3 `ConverseStream`. The
   SDK uses credentials supplied by the relay workload. On Cloud Run, the
   production relay obtains temporary AWS credentials through workload federation.
6. Bedrock events are translated to bounded OpenAI SSE. Downstream
   cancellation aborts the SDK request and returns its iterator.
7. Exact metadata usage is priced with the reservation's route-bound price
   version. Settlement and provenance are written in the existing owner-locked
   transaction with the reservation row locked. A conflicting replay is an
   idempotency conflict and cannot debit again.

## Transaction and orphan-state contract

- Platform authorization retains the existing owner advisory lock and database
  transaction for balance checks, reservation allocation, and ledger safety.
- The authorization idempotency hash and stored receipt bind the upstream and
  Bedrock route fingerprint. Exact settlement checks both under the existing
  reservation lock. A mismatch returns an idempotency conflict before charging.
- Settlement retains the owner advisory lock plus reservation `FOR UPDATE` row
  lock through source reconciliation, debit ledger writes, provenance write,
  hold release, and receipt persistence.
- Before `start`, failures release the untouched reservation. After `start`, an
  unknown provider result is an acceptable unresolved `in_flight` state: the
  hold remains and blocks another funded request for that owner until exact
  reconciliation. It must never be converted to free usage or a guessed zero.
- A provider charge can exist without a delivered client response after a
  network interruption. The bounded settlement retry queue and unresolved hold
  are the deliberate recovery mechanisms; automatic cross-provider retry is
  prohibited because it can duplicate spend or tool effects.

## AWS prerequisites and IAM

Production enablement requires operator review of the actual target account and
region. The deployment identity should use workload identity federation and an
assumable least-privilege role. A staged secret is permitted only as a temporary
operator-managed fallback; it must not be placed in the repository, route JSON,
customer VPS environment, logs, or client responses.

The production Cloud Run relay exchanges a Google metadata identity token
with the fixed audience `https://matrix-os.com/aws/bedrock/relay` for temporary
AWS STS credentials. The trust policy must bind the relay service account's
immutable subject, authorized party, and this audience. The release workflow
requires reviewed, numeric Secret Manager versions for the role ARN and the
route list together. Candidate promotion rechecks both references and requires
the `bedrock_qualification` evidence check. An unconfigured deployment still
uses the existing provider configuration.

The role needs only the resources selected during qualification:

- `bedrock:InvokeModel`
- `bedrock:InvokeModelWithResponseStream`
- `bedrock:GetInferenceProfile` when an inference profile is used

Model access, cross-region inference destinations, service quotas, price,
cache pricing/TTL semantics, and data-residency implications must be checked in
the live account. A profile name or prefix is not proof of residency; every
destination region returned by the profile must satisfy the approved policy.

## Bounds, errors, and privacy

- Route JSON: 16 KiB maximum and strict schema.
- Requests retain the relay's body, message, tool, JSON-depth, output-token,
  first-response, total-duration, and admission limits.
- Generated response: relay-configured cap, with a second 32 MiB adapter cap.
- Readiness response: 64 KiB capture and the shared 8-second upstream probe
  deadline.
- Tool registry per response: 256 entries maximum.
- AWS throttling maps to a generic 429; timeout/cancellation to a generic 504;
  other AWS rejection/transport/stream failures to a generic 502. Raw provider
  messages are logged only as coarse error classes and never returned.

## Rollout and rollback

Finish the Platform rollout and drain its older revisions before deploying the
pinned relay. Platform issues Bedrock approvals only
to relays that negotiate route pinning. Older readiness checks cannot qualify a
Bedrock route, and pre-rollout holds cannot start without a pin. Already-started
requests retain their existing settlement path. A relay receiving a fingerprint
from a differently configured revision rejects the request before dispatch.
For rollback, roll back the relay first and settle or drain pinned reservations
before rolling Platform back.

1. Configure the preference feature only with the reviewed immutable owner IDs,
   exact canonical Bedrock model IDs, an expiring validity timestamp, and a
   dedicated HMAC selection secret. Display names and runtime headers are not
   accepted as cohort authority. The bounded configuration is
   `AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED`,
   `AI_FUNDED_UPSTREAM_PREFERENCE_OWNER_IDS` (exactly four immutable owner
   IDs), `AI_FUNDED_BEDROCK_MODEL_IDS` (a JSON array of at most eight canonical
   model IDs), `AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH` (at most 30 days),
   and `AI_FUNDED_UPSTREAM_SELECTION_SECRET`.
   Platform production and PR Preview deployments source the non-secret enable,
   model and expiry values from their selected GitHub environment and bind owner
   IDs plus the selection proof from environment-specific Secret Manager
   resources. Missing or malformed configuration keeps the selector absent;
   Preview must never fall back to production cohort or proof secrets.
2. Confirm credits/expiry, target region and allowed residency destinations,
   model access, inference profile, service quotas, exact prices, and workload
   identity in the real AWS account.
3. Run one explicitly approved, bounded live smoke request and record only
   content-free evidence. Do not make a paid call without operator approval.
4. Deploy the route configuration with a short price-review window. Verify
   `/ready` before adding the canonical model to platform global/runtime
   allowlists.
5. Observe readiness failures, throttling, unresolved holds, exact settlement,
   Matrix-absorbed overruns, and provider request IDs. No prompt/content logging
   is allowed.
6. Roll back immediately by disabling the expiring preference cohort or removing
   the route and policy allowlist entry.
   Existing exact settlement retries remain valid because each queued task
   carries its pricing version and provenance. Unresolved holds require evidence
   reconciliation, not deletion.
7. After current-head Greptile reaches 5/5 and CI is green, create an explicitly
   approved preview VPS and pair it with the exact-head Platform Preview before
   verifying the full preference, routing, streaming, settlement, and fallback
   flow on real devices. A host-only Private Preview still uses the production
   Platform authority and therefore cannot qualify an unmerged preference or
   prove Bedrock dispatch.

## Verification

- Adapter tests cover strict config, OpenAI/Bedrock translation, tool streaming,
  usage/cache metadata, cancellation, response caps, and generic exception
  mapping.
- Relay integration tests cover policy-before-provider ordering, reservation and
  start ordering, current pricing, exact settlement/provenance, readiness,
  policy rejection, throttling, and no fallback.
- Contract/platform tests cover cohort hiding, optimistic transactional
  preference/audit persistence, cached short-path resolution, signed
  resolution, reservation binding, bounded provenance, idempotent replay,
  conflicting evidence, and legacy Jev/Cloudflare behavior. Gateway tests prove
  that healthy configured Bedrock models enter Provider V3 through the shared
  Matrix relay data policy instead of renderer-local inference. Route tests
  prove exact effective Bedrock models use OpenAI-compatible Matrix Pi while
  the Claude kernel path excludes them, and mixed-version Settings tests prove
  the preference field and mutation are negotiated atomically.
- Full repository typecheck, pattern checks, unit/integration tests, current-head
  Greptile 5/5, and CI are required before merge.

## Large-file extraction plan

ENG-297 establishes the following behavior-preserving extraction sequence
before any further funded-AI behavior is added to the three oversized files
touched by this feature:

1. Move funded control-plane startup assembly from `platform-startup.ts` into a
   focused `ai-funded-startup.ts` factory. The factory will accept the shared
   database and parsed environment, return the three route groups plus probe
   and preference services, and will not take ownership of the shared database.
   Startup remains responsible only for lifecycle composition and shutdown.
2. Move the post-reservation provider dispatch/finalization state machine from
   `funded-relay.ts` into a provider-neutral `funded-generation-dispatch.ts`.
   The extracted boundary will own start-before-dispatch ordering, exact versus
   unresolved settlement classification, route provenance, cancellation, and
   the prohibition on cross-provider retry; the Hono module will retain request
   validation, authentication, and admission composition.
3. Split `ai-funded-policy-routes.test.ts` into shared fixtures plus focused
   policy, readiness, and upstream-preference route suites. Every suite will
   create and destroy its own native Postgres fixture and retain the mixed-
   version, owner-policy re-read, and route-selection integration coverage.

The extraction is complete when each new module has one documented
responsibility, the affected composition files are below 1,000 lines (with
focused helpers aiming below 500), the full existing focused suites remain
green, and no route/auth/database ownership semantics change.

## Deferred deliverables

- ENG-275 owns authoritative starter-campaign aggregate caps and pause controls.
- Live AWS account qualification and the bounded paid smoke remain blocked on
  operator-supplied account/region/credit/model/quota/identity facts and explicit
  spend approval.
- A separate documentation PR in the private `FinnaAI/matrix-os-site`
  repository must document Bedrock prerequisites, configuration, readiness,
  observability, and rollback after live qualification. This public repository
  must not contain customer identifiers, account IDs, secrets, or private
  operator commands.

## Primary references

- AWS Bedrock Converse: <https://docs.aws.amazon.com/bedrock/latest/userguide/conversation-inference.html>
- ConverseStream metadata and token usage: <https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_ConverseStreamMetadataEvent.html>
- Model access: <https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html>
- Inference profiles: <https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-support.html>
- Runtime quotas: <https://docs.aws.amazon.com/en_en/bedrock/latest/userguide/quotas-runtime.html>
- Pricing: <https://aws.amazon.com/bedrock/pricing/>


## Owner-scoped production qualification

Operators can qualify the isolated production relay for one existing developer
owner. Set an exact candidate source and a pinned Secret Manager version for
the owner ID. The developer entitlement window, server flag and PostgreSQL
upstream policy must all allow the owner. During the pilot, all other owners
resolve through Cloudflare even if the flag matches them. The pilot allows
only the direct GPT-OSS 120B Bedrock model. Review the region, pricing and
candidate readiness before enabling it.

The existing authenticated runtime credential and route readiness endpoints
negotiate candidate support. Platform attaches the candidate source only to
interactive credentials for the selected owner's primary customer runtime.
The Gateway derives the tag from its configured production relay and uses it
only for the dedicated GPT-OSS 120B model. All Cloudflare models use the serving
relay. Bedrock readiness and dispatch use the same tag.
The relay still requires Platform's signed upstream selection and reservation
before dispatch. Disable the owner flag to stop new Bedrock admissions after flag propagation.
Remove the pilot configuration to restore the normal deployment path.

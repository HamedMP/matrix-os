# Provider Settings Parity

This document defines the product vocabulary, information architecture, and
cross-shell contract for provider settings. It is a delivery constraint for
new work, not a claim that every state described here is already implemented.
The implementation status and sequence remain in
[`specs/118-ai-gateway-provider-auth/plan.md`](../../specs/118-ai-gateway-provider-auth/plan.md).

## Canonical vocabulary

Use these terms consistently in contracts, code comments, tests, and user
copy:

| Term | Meaning | Examples |
|---|---|---|
| **Harness** | The executable agent runtime that plans and performs a turn. A harness can be installed, enabled, disabled, healthy, or unavailable. | Hermes, OpenClaw, Pi, OpenCode, Codex, Claude, Antigravity |
| **Model provider** | The inference service that serves a model. A model provider is not an agent runtime or managed gateway. | Anthropic, OpenAI, OpenRouter, Baseten |
| **Account** | An owner-scoped authenticated identity or API-key profile for a harness or model provider. More than one account may exist for the same provider. | Personal Anthropic, Work OpenRouter, Codex subscription |
| **Access source** | The exact credential and funding path selected for one run. It answers who supplies access and who is charged. | Matrix included credit, Matrix add-on credit, owner API key, owner subscription |

The V3 contract names `ProviderDriver` and `ProviderInstance` predate this UI
vocabulary. Treat them as the internal projections of a harness definition and
a runnable harness configuration. Do not label a Codex or OpenCode harness as a
model provider in new user-facing copy.

One run resolves this intersection explicitly:

```text
harness instance + account/access source + model provider + model
```

Matrix must not silently replace any explicitly selected member of that
intersection with a different account or funding source.

## Settings information architecture

### Agents & providers

This is the operational setup surface. It owns:

- harness installation, health, enable/disable, and instances;
- model-provider accounts, authentication, account selection, and logout;
- access-source and funding labels;
- model routing, capability-compatible controls, and model allowlists;
- truthful usage or credit displays when an authoritative source exists.

The left rail is labeled **Harness instances**. The add button creates another
harness instance; it does not create an inference vendor. Generic harnesses can
select a model provider and model. Model-specific harnesses expose only routes
that the harness contract proves they support.

### Identity & personality

This surface owns the Matrix assistant identity, profile, and `soul.md`-backed
personality. It must not own harness installation, provider credentials, model
routing, or usage.

### Custom agents (future)

This future surface owns named agent definitions from `~/agents/custom/`. A
custom agent can reference an available harness/route but does not duplicate
accounts, provider health, or model catalogs. Until this surface ships, do not
rename unrelated runtime settings to “Custom agents.”

## One state model across shells

`AiProviderSnapshotV3` is the sole credential, funding, and model-inventory
truth. Owner harness configuration is the bounded Provider Settings projection.
`GET /api/chat-providers` combines those sources with live runtime adapters and
is the sole executable Chat catalog. Legacy Settings and Chat shapes are
compatibility projections; they are not independent stores.

For Codex, V3 distinguishes a bounded local CLI observation from remote
readiness. A source-matched, fresh ChatGPT `login status` result can say
"Local login found; access not verified" in shared Settings and Chat copy;
it cannot set the account/source/instance to ready. An API-key result does not
authenticate the selected profile, and stale, mismatched, or failed checks
say only "Access not verified". Chat may still offer the existing native
route for a user-initiated attempt, while an explicit saved-off harness stays
off. `authStatus: unknown` in the compatibility catalog must not be rendered
as a remote authentication verdict; successful execution on the exact
selected source remains a separate release validation step.

Saved native Codex consent (`nativeAccountGeneration`) names the signed-in
account (type, email, account id, and the stable account identity in
`auth.json`), never the exact token bytes: Codex rewrites `auth.json` on every
token refresh. The exact bytes still prove that one observation is consistent.
Consent saved before this rule is upgraded only for the same, still-current
credential, by recording `system/ai-providers/codex-consent-alias.json`
(one saved-to-durable pair, nonsecret hashes). The saved row is never rewritten,
so session bindings and live native runners keep their identity; the alias is
inert once the row changes. A different account still needs an explicit
Reconnect. A saved login that needs
sign-in shows "Needs sign-in" with one primary reconnect action before verification starts.

When the selected computer reports an existing ChatGPT sign-in, Settings
offers **Use existing Codex account**. The v2 workflow exposes the native
OpenAI subscription option `openai_existing_codex` with method
`existing_codex`. The explicit start request sends the harness ID, option ID,
and idempotency key to the existing owner-scoped workflow endpoint.

The Gateway can use a fresh, source-matched local observation to offer this
action. Completion requires fresh private proof of the current ChatGPT
principal and the expected Settings revision. Success binds the owner source
without launching a login process. Missing or changed proof fails in Settings.
Only a verified ChatGPT subscription qualifies for binding. A rejected reuse
start or a failed or expired reuse receipt opens the qualified Settings sign-in
choices for new and saved connections. The choices survive **Check again** if
the same local sign-in hint is still reported. Use device code where qualified
and Terminal where both the runtime and the surface support it. Settings
starts a fallback only when the owner chooses it. It drops unavailable choices
on capability refresh and resets recovery when the account scope changes or
the binding is confirmed.

After device authorization captures the native account proof, the explicit
workflow defers automatic Codex recovery until its Settings binding resolves.
Passive Settings and Chat reads can still return a snapshot during the handoff.
The explicit workflow checks the captured revision and verifies the same
account before enabling the binding. Other owner writes retain the revision fence.

The Coding agents sign-in panel keeps connection choices, progress, and actions in
separate blocks. A single choice fills the available row. At narrow widths,
choices stack and device-code controls wrap within the panel.

Coding agents API-key forms keep credential labels with their inputs and group
the actions after the fields. Scope these layout rules to the Coding agents section.

On a transient workflow capability read failure, Settings keeps the last
confirmed capabilities for the same computer so an in-flight sign-in can
finish. Authorization failures, a computer switch, and a successful response
that withdraws a capability clear the stale choices.

Canvas, Web Desktop, and Electron must expose the same:

- harnesses, accounts, access sources, models, and readiness states;
- add-instance and add-account flows;
- login, logout, removal, re-authentication, and enable/disable actions;
- gateway credit, usage, model-policy, and error states when those features
  exist;
- draft preservation, active-Chat reassignment guards, and safe errors.

Prefer a shared feature component, pure derivation helpers, schemas, and action
client. A shell adapter may provide window chrome, navigation, or the terminal
launcher, but it must not reimplement product state or business rules. A
temporary shell-specific exception requires an issue, a documented capability
reason, and a disabled or explanatory state on the other shells; silent omission
is not acceptable.

Electron Desktop is the visual and interaction ground truth while the surfaces
converge. Canvas is the primary product surface and is validated first. The
required manual order for user-visible changes is:

1. Canvas on the browser shell;
2. Web Desktop on the same runtime;
3. Electron Desktop against the same V3 fixture.

Automated tests must exercise the shared derivations and actions. Each frontend
PR must also include current screenshot or recording evidence for all affected
surfaces.

Antigravity is a fixed-route harness: Google serves every model, the account
is the owner's own Google sign-in inside `agy`, and the access source is
labelled **Antigravity account**. It is not a model provider and has no
Matrix AI route.

### Antigravity Chat surface matrix

| Surface | UI | Behavior | Recovery | Automated tests |
|---|---|---|---|---|
| Web Canvas / Web Desktop | Canonical picker with `WebProviderDriverIcon` (white tile, hairline edge). | Same `/api/chat-providers?includeAntigravity=true` instance; supervised only; approvals use the generic canonical approval card. | Signed out or missing opens Agents & providers; off in Settings is `disabled_in_settings`. | `tests/shell/chat-provider-matrix-pi-icon.test.tsx`, `tests/gateway/chat-antigravity.test.ts` |
| Electron Desktop | `ProviderDriverGlyph` with the same tile. | Same catalog path through `canonicalChatProviderCatalogPath`. | Same. | `tests/desktop/provider-driver-glyph.test.tsx` |
| Web Mobile | Same responsive web Chat. | Same. | Same. | Web tests above |
| Native Mobile | `ProviderLogo` draws the colorful mark in its own colours. | `fetchChatProviderCatalog` sends `includeAntigravity=true`. | Settings management is on Web/Electron. | `apps/mobile/__tests__/model-choices.test.ts`, `apps/mobile/__tests__/ProviderLogo.test.tsx` |

## Generic catalog delivery surface matrix

This matrix records the surfaces affected by generic Pi/OpenCode catalog
discovery and the shared **Agents & providers** projection. A catalog failure
keeps each saved enabled generic route visible, disables execution, shows the
same safe retry state, and never exposes command output on every surface that
renders provider settings.

| Surface | UI | Behavior | Recovery | Automated tests | Evidence |
|---|---|---|---|---|---|
| Web Canvas | Shared `Settings` → `AgentSection` → `AgentsProvidersView`; Chat uses the canonical picker. | Reads Provider V3/settings and `/api/chat-providers`; unavailable Pi/OpenCode routes remain visible and disabled. | Retry refreshes authoritative settings; setup opens the visible `__terminal__` flow and preserves the draft. | `tests/ui/agents-providers-view.test.tsx`, `tests/ui/provider-settings-controller.test.tsx`, `tests/shell/agent-section.test.tsx`, `tests/shell/chat-app-provider-state.test.tsx` | Shared browser-shell state reference: `specs/118-ai-gateway-provider-auth/assets/phase2-provider-state-desktop.jpg`. Canvas and Web Desktop share the same feature component and controller; a release smoke must still exercise Canvas first. |
| Web Desktop | Same shared settings and Chat components as Web Canvas, with Desktop window chrome. | Same snapshot, route availability, disabled reasons, and mutations as Canvas. | Same Settings workflow and explicit advanced Terminal handoff; failed mutations retain confirmed state. | Canvas tests above plus `tests/shell/settings-panel.test.tsx` and `tests/shell/provider-settings-transport.test.ts` | `specs/118-ai-gateway-provider-auth/assets/phase2-provider-state-desktop.jpg`; browser-shell parity is structural because both presentations mount the same settings feature. |
| Electron Desktop | `SettingsView` mounts `AgentsProvidersAdapter`, which renders the shared `AgentsProvidersView`. | Uses the same strict contracts and derivations through the Electron transport adapter. | Retry reloads the snapshot; supported login stays in Settings. Installation and explicit advanced actions open the canonical Electron Terminal session. | `tests/desktop/agents-providers-adapter.test.tsx`, `tests/desktop/provider-settings-adapter.test.ts`, `tests/desktop/settings-view.test.tsx`, `tests/e2e/desktop/provider-auth-terminal.e2e.test.ts` | The automated Electron settings and Terminal E2E are the tracked interaction evidence. Current authenticated screenshot evidence remains a release gate because credentials cannot be committed. |
| Web Mobile | MobileShell mounts the same responsive `Settings` and shared `AgentSection`; the canonical Chat picker remains available. | Uses the same provider snapshot and fail-closed route state with touch-adapted chrome. | The same retry and supported Settings login workflows are available from the responsive settings sheet, with canonical Terminal installation actions. | Shared UI/controller tests above plus `tests/shell/settings-panel.test.tsx`; responsive state reference is covered by the shared component contract. | `specs/118-ai-gateway-provider-auth/assets/phase2-provider-state-mobile.jpg`. The image is a responsive Web Mobile reference; it is not physical-device evidence. |
| Native Mobile | **N/A for Agents & providers management UI:** Native Mobile currently exposes the canonical Chat model picker, but it does not expose the shared provider-management settings feature changed here. | Existing Chat catalog consumption remains unchanged; this PR adds no native settings behavior. | **N/A for this settings change:** provider management is completed in Web/Electron settings. Native setup workspace/Terminal support is an existing separate capability. | Existing `apps/mobile/__tests__/home-screen.test.tsx` guards the Chat surface; no native settings test applies because that surface does not exist. | **N/A:** no Native Mobile provider-settings screen exists to capture. Physical Native Mobile Chat validation remains a separate release gate and this matrix does not claim it occurred. |

The Native Mobile N/A entries describe an absent product surface rather than a
silent omission from an existing settings implementation. If Native Mobile
adds provider management, it must consume the same contracts, derivations,
actions, recovery semantics, tests, and current device evidence before release.

Canvas, Web Desktop, and Electron admit turns through the canonical Chat
orchestrator (`/api/chats` and `/api/chats/:id/turns`) and resolve picker choices
from `/api/chat-providers`. A shell must not pair the canonical picker with the
legacy `/api/message` execution path: that would display a harness selection
which does not bind or execute the selected instance. Availability labels and
exact runnable instance/model derivation live in `@matrix-os/ui` so every shell
renders the same disabled reason. The browser shell's Canvas and Desktop modes
consume the same `ChatApp` and canonical state adapter. That shared composer
submits the catalog's exact model options, interaction mode, and permission
mode; it must not silently collapse them to the first advertised value.
Canonical approvals are rendered as allowlisted actions in every browser-shell
mode. Browser shells refresh the Chat list and active detail after focus or
visibility returns in addition to polling an active run, and stale detail
responses cannot retarget a newly selected Chat.

## Authentication and account lifecycle

Authentication is guided from Settings through the advertised native adapter.
Settings owns transient code/key input, progress, cancellation and completion;
external provider consent may open a validated browser URL. Explicit supported
legacy actions remain inside Advanced configuration, and installation opens the
canonical `__terminal__` surface. The UI shows pending, succeeded, denied,
expired, failed and retry states without inferring success from file existence.

These actions are distinct:

- **Log out** revokes or disconnects the selected account session/credential.
  The account entry and harness configuration may remain so it can be signed in
  again. The harness is not uninstalled or disabled.
- **Remove account** deletes the owner credential/profile and account binding.
  If active or resumable Chats reference it, require explicit reassignment or
  confirmation. Removing an account never deletes Chat history.
- **Disable harness** prevents new selection/execution for that harness while
  preserving its installation, instances, accounts, and configuration. Existing
  Chats stay readable and require a compatible route before another turn.
- **Remove harness instance** is available only after that instance is disabled.
  It removes the owner Settings instance, not the installed binary, credentials,
  or existing Chat history. A later turn in an existing Chat still resolves its
  durable provider selection independently and must pass normal readiness checks.

Generic lifecycle mutations are admitted only for exact runtime support. Hermes
and OpenClaw reuse the bounded messaging-runtime controller. Pi and OpenCode must
be registered coding runtimes at gateway startup in addition to appearing in
binary inventory. Their binary probes establish installation only; owner
Terminal login is recognized only through bounded metadata at each CLI's fixed
owner-local auth file. Matrix never reads or returns credential bytes. An
explicit enabled Settings instance remains authoritative for a portable access
source, provider, and model route; without one, the CLI uses its own configured
default provider and model. Codex and Claude remain specialized model-specific drivers;
their existing login/logout commands are not routed through the generic
coordinator. Multiple account rows are a forward-compatible data shape, not a
claim that a CLI can run concurrent profiles today; generic runtimes do not
advertise standalone account/source selection until they own a real profile
switch.

Hermes exposes its own authenticated Codex subscription profile even when its
native default uses another provider. V3 reads the harness's native runtime source
directly so the messaging compatibility projection cannot discard profile evidence.
Each canonical catalog read renews native metadata instead of reusing an observation
near expiry; the five-second observation TTL and pre-prompt route checks remain intact.
Bounded inventory gives each provider model
slots before filling larger catalogs, and Codex model IDs retain the
`openai-codex:` namespace. This fresh local profile observation does not verify
funding or change the selected route. A legacy instance with no access source
requires the owner to select the Codex source explicitly. Execution checks the
exact native provider and model before each new or resumed turn; this check does
not disable fallback chains configured inside the native harness.

More than one configured instance of a harness kind is allowed. The add flow
therefore never disables Hermes, OpenClaw, Pi, OpenCode, Codex, or Claude merely
because one instance already exists. Each instance keeps its own display name,
route, access source, and account binding. Until an execution adapter supports
concurrent profiles for that harness, multiple enabled instances fail closed in
the Chat catalog with an explanatory state rather than choosing one silently.
Disabled instance removal and non-active disable remain local cleanup operations,
so an unavailable or uninstalled runtime cannot strand stale owner Settings rows.
Operations that enable, route, or switch an active runtime still fail closed.

Pi and OpenCode currently execute only supervised, read-only turns. Pi receives
only its non-mutating `read` tool; OpenCode receives an explicit deny-by-default
permission document with only read/search tools enabled, ignores project-local
configuration, and disables external plugins. Both run as bounded structured
child processes with cancellation, timeout, output, event, and active-process
limits. A request for workspace-write or full access is rejected rather than
run without confinement.

Long Pi and OpenCode first turns are dispatched only after the queued Chat is
durably visible. They never hold the global thread-state mutation queue while a
CLI runs; inspect, abort, another Chat, and shutdown retain bounded independent
progress. Provider output is finalized in a short race-safe mutation and late
output cannot resurrect an aborted or otherwise terminal Chat.

Each Pi or OpenCode turn first resolves an explicit enabled owner harness
instance and selected access source immediately before spawn. Only portable
credentials for that exact source are copied into the child environment. When
no Settings instance exists, a bounded metadata check may admit the CLI's own
fixed owner-local Terminal login; the child receives no Matrix credential and
uses its configured default provider and model. Matrix-included access and owner
Anthropic API keys are portable; a Claude OAuth profile is intentionally not
copied into another CLI. Missing binaries, duplicate enabled instances,
unavailable credentials, offline routes, unsupported model vendors, and stale
explicit models all remain non-runnable. Resume state retains only the provider
session ID and validated working directory; it never persists a credential.

Pi and OpenCode model choices come from bounded live CLI discovery
(`pi --list-models` and `opencode models`) rather than a copied static list.
Discovery runs with an allowlisted environment, a five-second timeout, a 256 KiB
output limit, provider/model caps, safe identifiers, and a one-minute cache.
Explicit Settings refresh bypasses the cache. One CLI failing or returning no
authenticated models does not erase the other CLI's catalog. A configured
harness whose catalog fails remains visible and offline so the owner can
refresh, disable, or repair it, even when its saved provider cannot be inserted
into the bounded selectable catalog. The projection marks that fail-closed
state as `routeAvailability: "catalog_unavailable"`; Chat and execution still
reject it.

The runnable-credential predicate is one shared contract. The add-harness UI
filters provider, model, and source choices with it, configuration mutations
revalidate it at the gateway boundary, and the Chat catalog plus child-process
credential resolver enforce it again. Renderer state can therefore never make
an otherwise unsupported owner subscription or model vendor executable.

Settings presents the route as `Harness → Model → Paid through`. The model
provider supplies the model; Matrix AI, an owner key, or a harness-owned profile
appears only under **Paid through**. Matrix AI must never be inserted into the
model-provider selector.

Multiple accounts are first-class. Account IDs are stable and owner-scoped;
labels are safe display metadata, not secret suffixes. Adding an account must
not overwrite another account, and every runnable instance identifies the
selected account or Matrix-funded access source explicitly.

## Setup presentation and failure behavior

All three desktop presentations use the shared compact, expandable agent list.
Matrix AI appears above that list even when configuration or funding is missing;
its card explains the missing state rather than disappearing. Show compatible
agent navigation when the selected agent cannot use the managed connection.
The explicit **Use Matrix AI** connection action saves an eligible route and
enables an installed agent atomically when supported. Ordinary model/route
edits never silently enable a disabled agent. A saved source ID alone is
not enough to label a route selected when its model is no longer allowed.
Generic managed routes are currently executable through Pi/OpenCode. Hermes
and OpenClaw system-runtime configuration does not yet apply that funding path;
both presentation and mutation validation must reject a Matrix AI selection
there rather than save a misleading access label.

The header **Add agent** action guides **Agent → Connect → Model**. Installation
and native profile management open the selected agent's server-advertised
command in a visible canonical Terminal. Surface adapters pin the target
computer and reject a computer switch before launch or navigation. Installed
agents are discovered; users should not recreate entries just to see them.

Connection actions precede collapsed **Advanced** customization. Unsupported
multi-account actions remain hidden: native CLI sign-in may replace the current
login and must not imply isolated concurrent accounts. Keep supported native
profile management reachable after authentication. Failed login remains
retryable within its original attempt expiry. Add, remove, and reassignment
dialogs retain drafts/errors until the server confirms success. Once the user
continues past Connect, refresh must not silently substitute a different funding
source. Operator-owned budgets and unavailable controls are readable values,
not inert form fields.

## Gateway readiness, credits, and usage

Matrix AI is a managed access source, not an Anthropic account. It is `ready`
only when both conditions are currently true:

1. Matrix policy says the owner/runtime is eligible for at least one allowed
   model; and
2. the Matrix relay reports bounded, fresh operational health.

A legacy platform key, local configuration, a Cloudflare gateway URL, or a
previous successful request is not sufficient readiness evidence. If policy or
relay health is missing, stale, disabled, or unavailable, fail closed and offer
an owner-funded route where possible.

Cloudflare AI Gateway provides Unified Billing and a coarse operator spend
fuse. It does not own Matrix user identity, per-user balances, model entitlement,
or add-on credit. Cloudflare spend rules are defense in depth because accounting
can be eventually consistent and rule counts are bounded. Matrix owns the
authoritative Kysely/Postgres ledger. In Cloudflare usage mode it atomically
holds the currently affordable amount before a funded call, allows only one
funded request in flight per owner, then reconciles the exact usage returned in
the provider response. The user's debit is capped at that hold; Matrix absorbs
any final in-flight overrun without creating debt or clawing back later credit.
Provider settings reads the
resulting promotional balance, add-on balance, held reservations, settled
monthly use, and remaining monthly budget through a machine-authenticated
platform summary. The response is identity-free and is never persisted on the
VPS. If the summary is unavailable, the card says usage is unavailable; it does
not reuse local configuration as a balance.

Budget and model-policy controls become operator-owned as soon as that platform
summary is configured. The gateway then omits `set_gateway_budget` and
`set_gateway_allowlist` from `supportedActions`; web and Electron render the
same values read-only and cannot write cosmetic owner JSON that the relay would
ignore. Operators use the authenticated platform policy routes with optimistic
revisions. Owner self-service may later narrow an operator ceiling, but it must
be a machine-authenticated platform mutation before either shell advertises it.

First-launch promotional credit is also platform-owned. It is disabled unless
an operator explicitly configures one bounded campaign ID and ISO expiry. The
amount defaults to $5 and may be set to $10 for a reviewed campaign. After live
policy eligibility succeeds, the first authenticated funding-summary read
claims it automatically. Grant creation derives identity from the running
handle and uses one `ON CONFLICT`-guarded ledger entry per owner/campaign across
runtimes. Retries and another computer cannot double-credit. Once remaining
promotional credit expires, new funded admission and usage summaries fail
closed; an expired local value is never treated as spendable credit.

`@cf/zai-org/glm-5.3-flash` is the new managed default for generic OpenAI-wire
harnesses such as Pi and OpenCode. The UI labels Cloudflare Workers AI as the
model provider and Matrix AI as **Paid through**. Native Claude remains on its
Anthropic-compatible route. Existing explicit Chat, harness, and own-account
selections are preserved rather than silently rewritten.

If a started usage-mode request ends without trustworthy final usage, its hold
remains unresolved and blocks another funded request for that owner until exact
operator reconciliation. Cleanup must not invent a charge or release that hold.

Usage displays must state their authority:

- Matrix credit shows exact used and spendable amounts only from the reconciled
  Matrix ledger; the spendable figure is the smaller of remaining credit and
  remaining monthly budget;
- metered owner APIs may show Matrix-observed usage and a provider balance only
  when a supported provider API returns it;
- subscriptions show provider-reported allowance/reset information, not an
  invented dollar balance;
- unknown or stale values are labeled unavailable or stale, never estimated as
  exact.

Add Credit is advertised only when the platform's authoritative checkout
configuration is complete. The browser cannot choose an owner, machine, USD
amount, Stripe Price, or ledger value: it sends one allowlisted package ID,
runtime slot, and UUID, while Clerk authentication and the active machine row
derive the exact owner/runtime. Web navigates to hosted Stripe Checkout and
Electron opens that same validated `https://checkout.stripe.com` URL in the
external browser. Both render the shared package picker and safe retry state.

Creation first persists an immutable, bounded checkout claim. Active attempts
are reused and each owner/runtime is durably limited to five new attempts per
hour. The signed Checkout lifecycle validates payment mode, USD currency, exact
pre-tax `amount_subtotal`, `amount_total >= amount_subtotal`, package/Price
metadata, and the owner/machine/runtime binding against that claim rather than
mutable environment configuration. Completed unpaid sessions wait for
`checkout.session.async_payment_succeeded`; failed or expired sessions add no
credit. The webhook receipt and non-expiring add-on ledger grant commit in one
database transaction. The ledger entry uses the Checkout Session ID with
`ON CONFLICT`, so duplicate delivery cannot add credit twice. Mismatches return
non-2xx so Stripe retries; valid unpaid, failed, and expired lifecycle events
are recorded as 2xx no-ops for credit.

Any positive refund reverses the full associated add-on grant. Available
unused credit is removed atomically; already consumed or reserved credit
becomes durable debt and freezes further funded authorization. A dispute does
the same while open or lost. A won dispute restores only the amount previously
removed, clears that claim's debt, and unfreezes the runtime when safe.
Cloudflare remains the upstream billing/spend fuse while Matrix Postgres remains
the user-credit authority.

`gatewayPolicy.topUpEnabled` and `add_credit` fail closed unless
`MATRIX_FUNDED_AI_ADDON_CHECKOUT_ENABLED=true`, Stripe signing is configured,
and every server-owned `$5/$10/$25` Price ID is valid. Local provider JSON can
never enable the button. Stripe Tax is off for add-on Checkout unless operators
set `MATRIX_AI_CREDIT_STRIPE_TAX_REGISTRATIONS_VERIFIED=true` after confirming
the required active tax registrations.

## Security and failure requirements

- Browser input never chooses owner identity, relay identity, secret references,
  provider base URLs, or billing authority.
- New mutations require authenticated owner scope, `bodyLimit`, bounded Zod
  schemas, safe errors, idempotency, and integration wiring tests.
- External calls use fixed or validated endpoints, redirects rejected, bounded
  bodies/streams, explicit timeouts, cancellation, and no raw provider errors.
- Account-attempt registries, health caches, and subscriber collections are
  capped, evicted, swept, and drained on shutdown.
- Secrets are never returned to renderers, logs, analytics, screenshots, or
  ordinary exports. Provider labels must not contain secret fragments.
- Logout/removal UI changes state only after the server confirms credential
  mutation. Partial failure preserves the prior visible state and offers retry.
- Cloudflare and relay observability is metadata-only; prompt, response, tool,
  file, and credential payload logging remains disabled.

## Delivery stack

### Setup interaction contract

- Agent artwork reuses the Terminal new-tab assets; do not replace recognizable
  coding-agent logos with text glyphs.
- Installed Pi/OpenCode instances offer **Use Matrix AI** and **Own account**
  before advanced routing fields. Matrix AI is still an access source, not a
  fabricated inference vendor.
- Explicit connection selection may send `set_route` with `enableHarness: true`.
  Validate the installed harness, exact credential source, account, model, and
  policy before persisting the route and enabled state together. A failed
  mutation changes neither. Ordinary route edits do not implicitly enable an
  agent, and an unready own-account connection must not claim funded readiness.
  Clients opt into `includeCapabilities=true` on Settings reads and actions;
  only a server-confirmed `atomicConnectSupported` flag permits this new field.
  Older runtimes retain plain route selection for enabled agents and show an
  update requirement for one-step connection of disabled agents. Default wire
  snapshots stay unchanged for older strict-schema clients.
- Supported first sign-in starts an explicit Settings workflow. Reopening
  Settings recovers the active scoped receipt without replaying a start.
  Explicit advanced legacy handoffs keep Continue as recovery when their
  window could not open and reject completion after a runtime switch.
- Provider-login named Terminal IDs can be 64 characters; route them through
  the canonical named-session protocol, not the legacy UUID attach protocol.
- Mounting Settings or Chat reads the existing catalog without forcing health
  refresh. Explicit Refresh and settings-change reconciliation can refresh it;
  this does not permit stale policy or credentials during run admission.
  Cold Settings inventory, funding summary, and model discovery overlap within
  the serialized read; do not queue independent checks behind CLI discovery or
  cache authorization to hide loading delays.
- Chat's Settings gear opens **Agents & providers** directly in Web Canvas,
  Web Desktop, and Electron Desktop, even while model choices are loading.
  Model selection has its own compact trigger. Shared picker colors use scoped
  CSS variables with both hosts' token fallbacks; sharing JSX alone is not
  visual parity. The Web settings inset matches Electron's content frame.
- Chat model selection is a bounded, searchable overlay, not a layout-pushing
  setup page. Unavailable agents belong under Manage agents. Preserve existing
  Chat instance binding and permission controls. Display the canonical
  `connectionLabel` beside the harness, so Pi/OpenCode funded through Matrix AI
  are distinguishable from their own-account routes. Never infer funding from
  a model ID or user-supplied account name. Updated clients request
  `includeConnectionLabels=true`; the default catalog response omits this
  additive field for older strict-schema clients. Admission uses the unchanged
  internal catalog regardless of this presentation opt-in.

Verification must distinguish catalog loading, Chat admission, and inference.
For Pi/OpenCode, failure to discover an owner's native model catalog must not
erase a saved Matrix route when the installed driver, exact canonical model,
authoritative current policy, and fresh ready Matrix source all remain valid.
Own-account catalog failures and revoked, missing, or stale funding remain
fail-closed. Preserve server rejection codes across Chat clients and map them
to shared local recovery copy; never display raw upstream error text.
A failed token-count preflight occurs after admission and does not, by itself,
explain a failed Chat-create request. A green gateway health indicator is not
evidence of a successful funded turn. Capture all three desktop surfaces and
verify a real bounded funded turn before declaring the preview usable.

OpenCode's Anthropic connection uses the AI SDK API-prefix convention: its
generated `provider.anthropic.options.baseURL` must end in `/v1`, since the SDK
appends `/messages`. Normalize only that OpenCode config value, preserving
proxy path prefixes and an existing `/v1`. Do not change the shared portable
`ANTHROPIC_BASE_URL` used by Anthropic SDK clients. Verify the actual relay
request path in preview; successful Chat admission alone is not inference
acceptance. See [AI SDK Anthropic configuration](https://v4.ai-sdk.dev/providers/ai-sdk-providers/anthropic).

Preview upgrades must also preserve Chat database compatibility. A computer
that previously ran collaboration-enabled Chat can retain a required
`chat_messages.purpose` column even when an older feature branch is deployed.
All message writers (admission, queue claim, steering, streaming, and final
output) must provide the stored purpose explicitly. Bootstrap may atomically
add/backfill the column for legacy databases, but must preserve existing
discussion purposes, actor attribution, and constraints. Do not drop owner
tables or weaken constraints to make an older preview run. Test both fresh
schemas and upgraded schemas without a column default; generic health checks
do not exercise this write contract.

Land this work in independently reviewable GitHub native stack layers, each with tests
first, applicable build/pattern gates, current visual evidence, and Greptile
5/5:

1. canonical V3 snapshot and compatibility projections;
2. shared read-only **Agents & providers** surface and cross-shell parity;
3. multi-account authentication and logout/remove/disable lifecycle;
4. policy-and-relay-gated Matrix-funded activation;
5. Matrix-owned allowances, metering, add-ons, and truthful credit UI;
6. additional model providers and harness adapters through the canonical
   contract.

Do not claim a later layer in UI copy or documentation before its source of
truth, security boundaries, tests, and all-shell behavior ship. Production
activation and public product documentation are separate reviewed deliverables.

## Reconstructed Settings delivery contract

The grouped page preserves compatible account/source/model/route actions and explicitly server-advertised Terminal fallback inside collapsed Advanced configuration. Normal supported login stays in Settings, with browser consent when required. No Enable switch is exposed: successful explicit Connect enables its exact current route, while refresh preserves saved Off.

Current Connected takes precedence over stale failed/expired receipts; active replacement remains Connecting. Change account and Disconnect stay disabled until replacement settles, while cancellation and supported recovery remain available. Private identity and quota resolve only from the selected native account/source, never an unrelated account. Confirmed Not installed is red; real OpenCode/Hermes/Pi/OpenClaw icons override design lettermarks. Remaining quota meters have rounded track/fill and fully used quota is empty.

Buy credit stays visible. Typed unavailable purchase guidance is contextual inside its dialog; policy-disabled purchases cannot be enabled by refreshing. Authoritative spendable microUSD excludes reservations and positive sub-cent balances remain nonzero without rounding up to a cent. Model capabilities and offered inventory are display-only and never grant admission. Loaded history and checkout settlement remain bound to the current owner/runtime/source/callback lifetime, including late response and error rejection.

System dark scrim/shadow tokens dim modal backgrounds without white glow. Disclosure motion is reversible and reduced-motion-aware, collapsed controls are inert, visited workflow drafts persist and async status updates preserve scroll. Cross-surface parity and exact-current Preview/Electron acceptance remain separate from synthetic fixture and historical screenshot evidence. See [Settings specification](../../specs/543-agents-providers-settings/spec.md).

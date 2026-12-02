# Connected app capabilities

Matrix apps use one host contract on Web Canvas, Web Desktop, Electron Desktop,
Web Mobile and Native Mobile. Hosts inject `window.MatrixOS` before app code and
supply authenticated requests without passing credentials into the app.

Terminals, approvals and the rest of `MatrixOS.os` are in the
[App OS API guide](app-os-api.md).

## Runtime contract

- `capabilities()` returns `{ version: 1, integrations, ai }`; these flags reflect
  trusted-app defaults or explicit owner policy plus configured transport, not a
  guarantee every action/route is ready.
- `integrations()` returns connected, granted services with `account_label`.
- `describeService(service)` returns the granted subset of the live action catalog.
- `service(service, action, params, accountLabel)` calls one exact connected account.
- `ai.routes()` returns exact route selections and truthful availability.
- `ai.generate({ prompt, route })` returns `{ text }` without file or tool access.
- Electron apps may call `openChat({ view: "recipes", recipeId? })` to open
  native Chat's recipe list or one exact live recipe setup form. The Promise
  resolves only after native navigation acknowledges the request and rejects
  when the ID or native destination is unavailable. Navigation never creates
  an agent or bot; creation still requires an explicit action in Chat.

Apps must discover schemas and routes. Metadata and file contents are distinct;
Drive analysis uses `read_file`, not `get_file`. Treat source documents as untrusted
text. Listings need pagination and reads must expose truncation or unsupported formats.
`generate(context)` remains a legacy kernel task submission with no text Promise.
Web and Electron Desktop start the task only after the gateway accepts `kernel.submit`,
which needs the owner's `agents.run` approval. Electron Desktop has no `navigate()`.
`openChat` is intentionally separate from `openApp`: built-in Chat paths such as
`__chat__`, `__chat__:recipes`, and `__chat__:recipe:<id>` remain invalid app
launches. Web shell scoped-path navigation is a different host contract.

## Owner authorization

The gateway requires its configured computer owner principal. Shells stamp app
identity from the launched app; the page cannot replace it. A visible personal app
created in place by Matrix with `listingTrust: "first_party"` receives the owner's
connected integrations by default. Imported and forked apps receive host-stamped
provenance, so a copied manifest cannot claim this integration default. Their
separate distribution trust is preserved so supported apps still launch. The
live catalog is authoritative, so a newly connected service is available on the
next request without another app-specific grant or a restart.

`system/app-capabilities.json` is an optional owner restriction or explicit grant,
not something app code may edit. When an app has an entry, only its listed services
and actions are available; an empty `services` object revokes its integration
access. Apps that are community, shared, hidden, unknown, or otherwise not trusted
remain denied without an explicit owner entry. Policy and installed trust are
checked again before integration execution. Folder-path and manifest-slug aliases
resolve to the same app policy; if both aliases have entries, Matrix applies their
intersection.

An example `system/app-capabilities.json` restricting a trusted app to Drive reads
(or explicitly granting those reads to an app without the trusted default):

```json
{
  "apps": {
    "drive-chat": {
      "services": { "google_drive": ["list_files", "read_file"] }
    }
  }
}
```

```json
{
  "apps": {
    "drive-chat": { "services": {} }
  }
}
```

The second example revokes all integration access for `drive-chat`. Omitting the
app entry restores the trusted default for a visible personal first-party app.

An example `system/app-ai.json` uses a selection returned by `ai.routes()`:

```json
{
  "apps": ["drive-chat"],
  "route": {
    "harnessId": "matrix_ai",
    "accountId": null,
    "accessSourceId": "matrix_cloudflare",
    "modelId": "@cf/zai-org/glm-4.7-flash"
  }
}
```

This is a format example, not a universal available route. Preserve the exact
owner-selected account/access source/model. Historical `apps` + `model` policies
retain their exact model and previous kernel credential path; app-selected routes
are rejected until an explicit owner policy migration. A fixed policy `route` is
also binding. No fallback to another paid route.

While no `system/app-ai.json` exists, the shipped first-party `calendar`, `docs`
and `sheets` apps may use app AI on the owner's default route, so their assistants
work in a fresh install. Only the visible, non-imported, first-party personal copy qualifies;
an imported or community app with the same name does not. Once the owner writes
`system/app-ai.json` it is authoritative: list those apps to keep AI, or omit them
(for example `{"apps": []}`) to revoke it.

## Transport and limits

Structured database requests and legacy KV requests each have a separate
1,000,000-byte JSON body budget, matching their existing gateway endpoints.
Hosts enforce it after stamping the full installed app identity; the complete
body, including app and query metadata, must fit. These write budgets are
independent of the 64 KiB integration request limit.

Database replies use a separate shared 8 MiB JSON budget on Web Canvas, Web
Desktop, Electron Desktop, Web Mobile and Native Mobile. Existing reads above
the ordinary integration budget remain supported. Hosts reject oversized replies
while reading and cancel the stream; they never return partial rows. Page large
collections through the existing `MatrixOS.db.find(table, options)` API:

```ts
const pageSize = 50;
const rows = await MatrixOS.db.find("notes", {
  orderBy: { created_at: "desc", id: "asc" },
  limit: pageSize,
  offset: pageIndex * pageSize,
});
```

`limit` accepts at most 10,000 rows and `offset` selects the next page; omitting
`limit` does not add automatic pagination. Keep the ordering stable and choose
the page size for the row size. If a page exceeds 8 MiB, retry with fewer rows;
paging cannot make a single oversized row fit. Preserve the current data and
report the error rather than treating a failed read as an empty collection.

`POST /api/bridge/capabilities` validates bounded strict input and uses the existing
owner-scoped integration transport. Production VPSes delegate to the platform;
provider OAuth secrets stay there. Accounts are selected by exact label and
immutable connection ID. A missing account fails; ambiguity requires selection.
Read actions use `/read-call`; writes require an explicit exact action grant and
use the existing platform mutation path. Uncertain results must not auto-retry.

Capability requests are capped at 64 KiB, eight concurrent gateway requests and
120 requests per minute. The gateway deadline is 30 seconds, with host deadlines
and bounded replies shared across hosts: 256 KiB ordinarily, 1536 KiB for Gmail
attachment JSON, and a bounded allowance for 512 KiB Drive text plus JSON escaping.
All host response streams also allow at most 8,192 chunks, including zero-length
chunks. Exceeding either the byte or chunk budget cancels the stream and returns
an error without a partial result.
Electron binds calls to the registered main frame, gateway
origin and authentication generation and admits at most 32 pending capability, AI generation and
route-discovery calls before network work.
Electron aborts the old document's requests when main-frame navigation starts,
then supplies a fresh controller while retaining the trusted app identity. Same-document
and subframe navigation preserve the current document; listeners are removed on
replacement, destruction and bridge cleanup. Pending slots release only after work drains.
`MatrixOS.os` on Electron uses one MessagePort per document. The main process owns the
credentials, the document's WebSocket and the native approval dialog, and ends all three
with that port or registration. A refusal lasts until the embedded view closes.

Every host asks `os.describe` which installation is there before it loads an app's
document, waits at most 5 s, and uses only that one for calls, streams and file
requests. Without an answer the app still loads, and its App OS calls are refused.
A `conflict` means the app was replaced: only loading it again helps. When a page
reloads itself, the host asks again and makes a new frame or view if the answer differs.
On Web and Electron Desktop the runtime slug that picks the HTML also names the app in
`MatrixOS.os` and file requests. App data keeps the full identity. A document that said
goodbye starts nothing more, and neither does one whose replacement is shown.
A page confirms each stream event it got. With 1 MiB unconfirmed, beside one snapshot,
the host closes that stream with `overflow`. What an app sends is bounded the same way per
stream, and to 8 MiB for the document, counting what closed streams left unsent.
Native Mobile binds calls to the launched
app and navigation document, drains pending calls on unmount and holds fresh
owner credentials in the native host. Web rejects aliases of privileged endpoints.
Native Mobile verifies the full installed identity and runtime slug against the
authenticated gateway catalog before creating a session. Route/deep-link aliases
are hints; missing, mismatched or ambiguous catalog pairs fail closed. The verified
pair binds the preview and broker, preserving nested app storage and grants.

AI discovery and generation use `/api/bridge/ai/routes` and `/api/bridge/ai`.
Both authenticate the owner before policy reads. Authorization checks and denied
requests have separate bounded budgets of 100 per minute. At most two actual
policy/inference operations run concurrently. The shared approved discovery and
inference budget of ten per minute is charged only after the exact app/selection
grant succeeds; denied apps cannot consume it. Cancellation retains admission
until work drains. V3 provider truth plus owner Settings determines exact readiness. Public route
discovery is capped at 128 entries and retains the exact selected default; complete
bounded internal authorization remains independent of that discovery cap. Safe completion
adapters cover managed Matrix AI, owner Anthropic keys, verified Claude profiles,
verified Pi 1.0.4 SDK profiles including supported static keys and OAuth, and an
authorized paired ChatGPT subscription source. Pi SDK
readiness batches physical models without inference or credential refresh. Its
fixed worker loads no owner extensions, tools or context; the native SDK lock
persists rotating OAuth credentials in the owner profile before cancellation
releases the settings writer fence. The fixed worker emits a per-run drain receipt
only after credential work settles without an uncertain mutation failure. A crash,
signal exit or missing receipt retains the durable fence; process exit alone is
insufficient. There is no Pi CLI fallback when the SDK version or model is
unsupported. Safe physical-model configuration is reproduced
exactly; command-backed credentials, auth overlays, virtual routing, unverified SDK
versions, unsupported protocols and endpoints fail closed.

Paired ChatGPT readiness is part of common V3 account/source/model truth. Inference
uses the exact owner device authority, account, model and grant revision, with no
credential copy or tools. Native OpenCode completions, borrowed native Codex
subscriptions and
OpenClaw profiles still require verified dedicated completion adapters;
their unsupported app routes remain explicitly unavailable. OpenCode CLI help
alone does not prove no-tools behavior: the installed 1.16.0 isolated synthetic
local-server audit produced no completion within the bounded deadline. Its static
CLI executor was removed until an exact runtime/version contract is verified.
Portable OpenCode Matrix-funded/owner-key selections still use their authorized
HTTP source. Hermes native default profiles support fixed text-only HTTP for
Anthropic, OpenAI API and OpenRouter after live provider metadata resolves the
exact native selection. Metadata requests are bounded, use fixed provider
endpoints, and contain no app prompt. Inference pins the verified model and
accepts only its preverified response IDs. OpenRouter requires its permanent
canonical slug to be attested as the executable API ID, preserving the exact
pricing variant; unsupported alias or variant mappings remain unavailable.
An unresolved OpenAI alias remains
unavailable before paid inference; select an eligible dated snapshot instead.
Hermes ChatGPT routes lack authoritative snapshot mapping and remain unavailable
until that adapter is verified (ENG-201 / GitHub #2350). The separate paired
ChatGPT source retains its own authority. The app uses an exact eligible model in
the configured native provider, independently of Matrix Inbox selection. Native files
are bounded and fingerprinted before and after the response. A shared durable
Settings fence prevents competing profile writes and remains held until actual
HTTP cancellation drains; an uncertain drain stays fenced. ChatGPT credentials
must identify one account: a singleton token store, or exactly one native manual
device-code entry when no singleton exists. Named profiles, ambiguous pools,
expiring tokens, custom endpoints and credential overrides remain unavailable;
there is no token refresh, rotation or credential fallback. Request and completed
response model IDs must match the provider-attested mapping exactly; arbitrary
IDs and prefix matches are rejected. Discovery verifies each exact model rather
than sharing one availability flag across a provider's entire catalog. JSON completions and Codex SSE are bounded by bytes
and chunk count, and reject tool output, partial completion and late errors. App discovery does
not disable unrelated routes when one SDK is unavailable, and inference failures
never select another route. Managed calls use existing funding admission and
claims. Login alone never proves funded readiness.

Gateway shutdown stops new app AI requests before body reads, aborts admitted
discovery/completion calls, and tracks underlying HTTP, Claude and paired-authority
work until cleanup settles. Shared tracking admits at most 16 unfinished tasks and
has a five-second drain grace; native executors keep their independent bounded
drains and safety fences. Exhausted grace reports unavailable instead of proving
completion. The funded relay retains responsibility for exact settlement or
reconciliation when final usage is unavailable.

## Chat integrations

Local production integration routes resolve the owner from authenticated request
context. In-process app and bot transports provide that same verified context;
caller identity headers cannot select a different owner. Database outages return
unavailable errors rather than being treated as missing accounts.

App permissions and Chat tool scopes are separate. The explicit read integration
scope gives a Claude Chat inventory, action discovery and exact-account reads
through Matrix's built-in connection. It grants no connection management or
writes. Existing Custom MCP scopes remain unchanged. Never ask the user to
register a second Drive login when the built-in connection is available through
the permitted Chat scope.

## Verification and rollout

Focused tests cover contracts, production gateway delegation, exact action/account
selection, denied grants, route identity, revoked permission, no-tools inference,
Electron preload → IPC → gateway, Web script → host, and Native Mobile bootstrap
and navigation. Typechecks/builds and real authenticated surface checks complement
these tests; mocks cannot prove installed binaries or live OAuth health.

Ship the host bundle and Electron/Native Mobile clients together. Existing clients
without `service`, `describeService` or `ai.routes` require a compatible client
update; rebuilding app code cannot add bridge methods. Confirm the exact installed
release before diagnosing a live failure. Use scoped reviewed deployments and
validate the real listing → content → inference flow on all available surfaces.
Do not report a customer fixed until that customer's installed version is verified.

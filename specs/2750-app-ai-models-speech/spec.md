# 2750: Apps use Chat models and speech-to-text

Ticket: [ENG-729](https://linear.app/matrix-os/issue/ENG-729/let-matrix-apps-use-chat-models-and-speech-to-text).
Follows the App OS foundation ([ENG-635](https://linear.app/matrix-os/issue/ENG-635/featapps-add-the-app-os-api-foundation-spec-2732),
`specs/2732-app-os-api/spec.md`, PRs #3948-#3957) and uses its registry,
scopes, eligibility and error codes. Where this spec is silent, spec 2732's
shared rules apply.

Status: draft for review. Implementation starts after the App OS foundation
merges.

## Goal

An owner-built Matrix app can:

1. List the models in the Chat picker and see which ones it can use.
2. Get a one-shot text reply from any usable model.
3. Turn speech into text, either recorded by Matrix or from audio the app
   records itself.

### Anti-goals (a failure even if it works)

- The app model list drifts from the Chat picker because each is built
  separately.
- An app hears the microphone without the owner knowing it can.
- An app sees provider names, credentials, raw provider errors or budgets.
- Each host wires AI or speech its own way.

## Decisions (Hamed, 2026-12-06)

- Ship as an App OS follow-on project, not as a change to the existing
  `ai.*` bridge alone.
- The list apps see is the Chat picker's list. Routes that cannot give a
  one-shot reply are listed as unavailable with a reason. Add one-shot
  support for Bedrock (Matrix AI). OpenCode is skipped and stays unavailable.
- Native Mobile ships with the rest, including app-recorded audio. Amin
  reviews the Native Mobile PR ([ENG-730](https://linear.app/matrix-os/issue/ENG-730/review-the-native-mobile-pr-for-app-ai-models-and-speech-to-text)).
- Speech: both a Matrix-owned recorder and audio the app records.
- Access: every eligible (owner-built) app may use these without a prompt,
  including the microphone. Imported and Gallery apps are refused until App OS
  project 6 (sharing).

## What exists today

Verified on `main` at `a5b28098c5`.

| Area | Today | Gap |
| --- | --- | --- |
| Model list | `MatrixOS.ai.routes()` from `projectAppAiAuthorizationRoutes` (`gateway/src/app-ai/connected-routes.ts`) | Separate from the Chat catalog (`GET /api/chat-providers`, `chat/provider-catalog.ts`) |
| One-shot reply | `MatrixOS.ai.generate({ prompt, route })`, 30 s, non-streaming (`gateway/src/app-ai/runtime.ts`) | Bedrock, OpenCode, Codex and OpenClaw are refused |
| Access | Hand-edited `system/app-ai.json`; without it only Calendar, Docs and Sheets | No scope or revoke |
| Speech | `/api/speech/transcriptions` for Chat dictation (owner only, 2 at once, 10 min, 20 MiB) | Not reachable from apps |
| Microphone | Main renderer only | App iframe sandbox has no `allow="microphone"`; Electron app views deny every permission |

## Operations

All are `target: "gateway"` unless noted, and available on every surface listed
under Surfaces.

| Operation | Kind | Scope | Input | Output |
| --- | --- | --- | --- | --- |
| `ai.models.list` | call | `ai.use` | `{}` | `{ models: AppModel[] (max 128), defaultModelId \| null }` |
| `ai.generate` | call | `ai.use` | `{ prompt (1-32,000 chars), modelId?, system? (max 8,000) }` | `{ text (max 64,000), modelId }` |
| `speech.capabilities` | call | `speech.transcribe` | `{}` | `{ available, maxDurationMs, maxBytes }` |
| `speech.record` | call, `target: "host"` | `speech.transcribe` | `{ prompt? (max 120 chars) }` | `{ text } \| { cancelled: true }` |
| `speech.transcribe` | call | `speech.transcribe` | WAV audio from the app (see Speech) | `{ text }` |

`AppModel` is a projection of a Chat catalog entry:

```ts
{ id: string,            // opaque, stable per route; never a provider key
  label: string,         // the Chat picker label
  group: string,         // the Chat picker group, e.g. "Matrix AI"
  available: boolean,
  reason?: "not_ready" | "disabled" | "one_shot_unsupported" }
```

- `id` maps to the exact Chat route (harness, account, access source, model)
  on the gateway. Apps cannot pick a route by its parts.
- `defaultModelId` is the owner's current Chat default when it is usable, and
  otherwise null. There is no silent fallback to another model.
- `system` is passed as the system prompt where the route supports one, and
  otherwise as a prefix.

### Existing methods

`MatrixOS.ai.routes()` and `ai.generate()` keep their signatures and shipped
behavior. Internally they read the same catalog projection, so both APIs
agree. `system/app-ai.json` keeps working as an extra allowlist for apps that
are not eligible for App OS, and for any owner who has written one. Removing it
is out of scope.

## Model list: one projection

- One gateway function projects the Chat catalog service into `AppModel[]`.
  The Chat picker and apps then read the same source. The app route builder in
  `connected-routes.ts` becomes a consumer of it rather than a second source.
- Each entry is marked usable only if a one-shot adapter exists for its route
  and `validateChatProviderSelection` accepts it now.
- One-shot adapters:

| Route | Today | This project |
| --- | --- | --- |
| Matrix AI (Cloudflare, included) | Yes | Unchanged |
| Matrix AI via Bedrock | Refused | **Add** through the same relay lease and funded admission |
| Own Anthropic key, Claude profile, ChatGPT plan | Yes | Unchanged |
| Hermes (anthropic, openai-api, openai-codex, openrouter) | Yes | Unchanged |
| Pi (SDK) | Yes | Unchanged |
| OpenCode, Codex, OpenClaw | Refused | Unchanged: `one_shot_unsupported` |

- A reply never runs tools, reads files or starts an agent session. Routes
  that can only answer through an agent stay unavailable.

## Speech

### Matrix-owned recorder (`speech.record`)

- The host shows its own recording control outside the app frame, reusing the
  Chat dictation recorder (`packages/ui/src/speech`). It shows the app's
  installed name, never text from the app, apart from the optional short
  `prompt` shown as a quoted line.
- The person starts and stops recording. Cancel or close returns
  `{ cancelled: true }`.
- The host sends the audio to the gateway, and the app receives only the text.
  The app never touches the microphone.
- One recorder at a time per host. A second request returns `busy`.

### App-recorded audio (`speech.transcribe`)

- The app sends audio it recorded: 16-bit PCM WAV, with the same limits as
  extended Chat dictation (10 min, 20 MiB).
- Audio does not fit the JSON call route, so the host uploads it to
  `POST /api/app-os/speech/transcriptions` (multipart, `bodyLimit` 21 MiB,
  same trust, declaration and installation checks as `/api/app-os/call`). The
  handler calls the existing speech service in process.
- To record, an app needs the microphone:
  - Web hosts add `allow="microphone"` to the app iframe only for eligible apps
    that declare `speech.microphone`. The decision is made before the document
    loads, from the installation the host already notes.
  - Electron app views grant `media` (audio only) to the same apps and keep
    denying everything else.
  - The browser's own microphone prompt is not enough: the shell origin has
    usually already granted the microphone for Chat dictation, so an app frame
    would get it silently.
- `speech.microphone` is Ordinary: no approval prompt (Hamed, 2026-12-06).
  Because it lets an app listen at any time, the host shows a recording
  indicator with the app's installed name while the app holds the microphone,
  and revoking the scope in Settings releases it.

## Scopes

| Scope | Tier | Covers |
| --- | --- | --- |
| `ai.use` | Ordinary | `ai.models.list`, `ai.generate`; spends the owner's AI credit or uses their own accounts |
| `speech.transcribe` | Ordinary | `speech.capabilities`, `speech.record`, `speech.transcribe` |
| `speech.microphone` | Ordinary | Microphone access in the app frame, with a recording indicator |

Eligibility, declaration in `matrix.json` `permissions`, revocation and
installation binding follow spec 2732. AI spend uses existing budgets and is
not a spending control, so it does not fall under "never available to apps".

## Security architecture

| Boundary | Authentication and authorization | Public |
| --- | --- | --- |
| App frame -> host | Exact registered frame and document; host stamps app identity (spec 2732) | No |
| `POST /api/app-os/call` (`ai.*`, `speech.capabilities`) | Owner principal; fresh trust, declaration, grant and installation check | No |
| `POST /api/app-os/speech/transcriptions` | Same as above; `bodyLimit`; WAV header and duration checked before forwarding | No |
| Host recorder -> `/api/speech/transcriptions` | Owner principal, existing route unchanged | No |
| Gateway -> platform speech | Existing HMAC path, unchanged | No |

- Neither new path is under `/api/bridge/`, and tests prove every host refuses
  them through `gatewayFetch` (spec 2732 rule).
- Input schemas are strict. `modelId` must be one the projection returned in
  this owner's current catalog; anything else is `invalid_request`.
- Errors use spec 2732 codes with generic messages. Provider names, budgets,
  quota details and raw upstream errors stay in server logs.
- Delegated run, Hermes, MCP and collaboration principals are refused.
- Prompts and transcripts are not logged. Logs record the app, operation,
  model id, duration and outcome only.

## Integration wiring

- Contracts: the operations and scopes are added to the App OS registry module.
  `AppModel` and the speech schemas live next to `app-ai.ts` and `speech.ts`.
- Gateway: handlers are bound in the App OS call route. The model projection
  is built from the catalog service already created in `server.ts`
  (`createGatewayChatProviderCatalog`). The app AI runtime takes the
  projection at construction, so a missing catalog fails at startup, not on a
  call.
- Hosts: typed helpers `MatrixOS.ai.models()` and `MatrixOS.speech.*` are
  generated from the registry. The recorder UI is one shared component in
  `packages/ui` used by the web host and Electron.
- Docs: `home/apps/_shared/matrix-os.d.ts`, `docs/dev/app-capabilities.md`,
  the `skills/matrix/app-builder` skill and `home/agents/knowledge/app-generation.md`.

## Failure modes

| Case | Result |
| --- | --- |
| Model removed or signed out between list and generate | `unavailable`; the app should list again |
| Owner budget exhausted or relay unhealthy | `unavailable` (generic) |
| Provider timeout (30 s for `ai.generate`, existing speech timeouts) | `unavailable`; the upstream request is aborted |
| More than 2 generates in flight per owner, or more than 10 per minute | `busy` |
| Speech disabled on this computer (`MATRIX_PLATFORM_SPEECH_ENABLED` off) | `speech.capabilities` returns `available: false`; the other speech calls return `unavailable` |
| Recorder already open, or more than 2 transcriptions at once | `busy` |
| App closed or replaced during a call | Request aborted; late results dropped; `conflict` for a replaced installation |
| Scope revoked during a recording | Recording stopped; the microphone is released within 5 s |

## Resource management

- Existing app AI limits stay: 2 in flight and 10 per minute per owner, 64 KB
  request body. Per-app counters are bounded maps with eviction.
- Speech: existing limit of 2 transcriptions per computer, 20 MiB and 10 min
  per clip. Uploaded audio is streamed to the speech service and never written
  to disk.
- The host recorder holds at most one clip in memory and frees it after the
  upload settles.
- App microphone grants end when the app document closes.

## Surfaces

| Surface | Models and reply | Matrix recorder | App-recorded audio |
| --- | --- | --- | --- |
| Web Canvas | Yes | Yes | Yes |
| Web Desktop | Yes | Yes | Yes |
| Electron Desktop | Yes | Yes | Yes |
| Web Mobile | Yes | Yes | Yes |
| Native Mobile | Yes | Yes | Yes: the app WebView grants the microphone only to apps that declare `speech.microphone` |

Each surface needs live evidence (screenshots and a recording) in the
implementing PRs.

## Delivery (one stack, at most 6 PRs)

| Layer | Scope |
| --- | --- |
| 1 | Contracts: operations, scopes, `AppModel`, speech schemas |
| 2 | Gateway: catalog projection, `ai.models.list` and `ai.generate` on the registry, existing `ai.*` moved onto the projection, Bedrock one-shot adapter |
| 3 | Gateway: speech operations and the upload route |
| 4 | Hosts: shared recorder, web host (including the microphone allow) and Electron |
| 5 | Native Mobile host: recorder and app microphone in the app WebView; reviewed by Amin (ENG-730) |
| 6 | Example app, `matrix-os.d.ts`, builder skill and docs |

## Acceptance checks

- An owner-built app lists the same models, in the same groups, as the Chat
  picker. OpenCode, Codex and OpenClaw show as unavailable with
  `one_shot_unsupported`.
- The app gets a reply from a Matrix AI model, a Bedrock model and an
  own-account model.
- `speech.record` returns the spoken text, and cancel returns `cancelled`.
- An app that declares `speech.microphone` records and transcribes its own
  audio. An app that does not declare it cannot open the microphone on any host.
- An imported app is refused on every operation.
- Existing `ai.routes()`/`ai.generate()` callers (Calendar, Docs, Sheets) keep
  working.

## Deferred

- Streaming replies and tool use for apps.
- Text-to-speech and live voice (`/ws/vocal`).
- Sharing to imported and Gallery apps (App OS project 6).
- Retiring `system/app-ai.json`.
- One-shot replies for OpenCode.

## Risks

- The Bedrock one-shot path may need new credentials handling. If it is not
  verified, it ships as unavailable with a reason instead of blocking the rest.
- App-recorded audio adds a privacy surface, and it needs no prompt. The
  recording indicator, the declaration in `matrix.json`, eligibility and
  revocation are the controls.

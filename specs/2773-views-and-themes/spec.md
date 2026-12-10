# 2773: One public Matrix API: SDK, OpenAPI, scoped tokens, MCP, CLI parity, views and themes

- Ticket: ENG-758 (Studio v2 WS-2), parent ENG-756. Folds in ENG-643 (MCP setup spec), ENG-645/646, ENG-323 (CLI chats), ENG-299 (CLI ready). Builds on ENG-635 / spec 2732 (App OS API, stack #3948-#3957).
- Status: approved 2026-12-07 (decisions 1-7 below); updated 2026-12-07 for Studio v2. Owner: Hamed.
- Flags: `studio_v2` plus `studio_v2_api` (PostHog, platform `ServerFeatureFlags`), and the host kill switches `MATRIX_PUBLIC_API=off` and `MATRIX_THIRD_PARTY_VIEWS=off`, all read through `featureGate` (F1).
- Figma: `USFVlYYFZ3WKJBAzFZSceC`, page "Studio · Orca core" (3026:2): sections 51 Views & themes (3128:74568), 53 Settings (3102:57488: 12.1, 3g.10, 3g.13, 3g.19, 17.6, 22.1-22.3), J3 Orchestrate (22.4), 57 CLI map (3152:113319), 74 Brain (B3). Frame inventory re-checked 2026-12-07 with `get_metadata`. Plan: [plan.md](./plan.md).

## Goal and users

Every Matrix surface, the `matrix` CLI, outside agents (Claude Code, Codex, Cursor, OpenCode) and installable views drive Matrix through one typed API with one permission model.

- **Developers** run Matrix from their own terminal or agent with a scoped token.
- **View builders** (first party, community, the Matrix agent) build a new shell on the same API.
- **Everyone** gets data-only themes and skins (XP Classic, Win11) on Web and Electron.

## Decisions (approved 2026-12-07; kept)

1. **One client API.** `@matrix-os/client` is generated from the Zod contracts, with an OpenAPI document from the same schemas. Platform-only features are capabilities (`localTerminals`, `embeds`, `routedBrowser`).
2. **First-party views import only** `@matrix-os/client`, `packages/ui` and `@matrix-os/brand`, enforced by a lint rule.
3. **Third-party views are sandboxed apps** with `contributes.views`, permissions granted at install, and every mutation audited with the view id. **The trusted in-process tier is DEFERRED** (program decision): no third-party code runs in process in v1, and frame 21.5 is not built.
4. **Open view registry:** string ids (`studio`, `desktop`, `canvas`, `view:<publisher>.<id>`), one bounded state slot per view, and shared product state in existing stores.
5. **Themes are data; skins are views.**
6. **Distribution** through the Matrix Store catalog (WS-8), Git sources, update with approval, and a kill list. "Build your own view" starts a Matrix agent chat.
7. **The same API from outside:** MCP and REST/OpenAPI, with scoped, expiring, revocable tokens and every external action attributed to its token.

**New decision (this update, needs no new approval):** there is one operation registry. It is the App OS registry from spec 2732 (`packages/contracts/src/app-os/operations.ts`, PR #3948). WS-2 extends it with transport bindings and adds no second registry. The code agrees with the gap reports that no OpenAPI, SDK or token table exists on `main`. The reports missed the App OS stack, which already has the registry, scopes, a `call`/`subscribe` channel (`/api/app-os/call`, `/ws/app-os`) and a route-coverage test (#3949).

## Today (verified on `origin/main`, 2026-12-07)

- `packages/contracts/src/os-view.ts:3`: `OS_VIEW_MODES = ["desktop","canvas"]` is closed, and `OsViewStatePatchSchema` (`:491`) is strict.
- The gateway serves about 242 literal `/api` and `/ws` routes. Renderers call `/api/` from 112 shell files, 84 Electron renderer files and 59 `packages/ui` files. Electron has 91 IPC channels (`desktop/src/shared/ipc-contract.ts`).
- The CLI is `@finnaai/matrix` 0.3.23 with 25 command groups plus the aliases `sh` and `forward` (`packages/sync-client/src/cli/index.ts:30-58`). `matrix mcp serve` registers **25** hand-written tools, `list_computers` to `get_chat` (`packages/sync-client/src/mcp/server.ts:111-386`).
- Hosted `/mcp` (`packages/platform/src/mcp-routes.ts:64`, `bodyLimit` 2 MB at `:63`) accepts only Clerk OAuth tokens with `matrix:computer`. It then mints **unscoped** sync JWTs of at most 60 s (`issueSyncJwt` at `mcp-runtime-context.ts:54`, lifetime cap `:26`), so every MCP client has full owner power. Its computer list skips owned computers and stops at 20 (`mcp-runtime-context.ts:28-38`).
- Gateway JWTs use audience `matrix-os-sync` (`packages/gateway/src/auth-jwt.ts:4`). There are no user API tokens and no per-token audit. Routes resolve the caller through `requireRequestPrincipal` (`packages/gateway/src/request-principal.ts:170`); `PrincipalSource` is `jwt | platform-verified | configured-container | dev-default` (`:10`).
- The XP/Win11 skins are a Web-only `style` union (`shell/src/hooks/useTheme.ts:20`, `DesignIdEnum` in `packages/gateway/src/app-runtime/manifest-schema.ts:10`, app filtering by `designs` at `apps.ts:235` and `app-gallery/owner-index.ts:69`), about 2,600 LOC of chrome in `shell/src/components/{taskbar,window,desktop,file-browser,os-session}`.
- Brand already has a three-layer theme model: chrome, terminal and editor (`packages/brand/src/themes/theme-types.ts:6,47,73`). `contrastRatio` is in `packages/brand/src/themes/customization.ts:40`.
- Appearance is already persisted: `system/theme.json` has an `appearance` object `{ mode: light|dark|system, themeId, fontId, monoFontId, customTheme }` (`packages/brand/src/themes/preferences.ts:3`, template `home/system/theme.json:4`). `normalizeAppearance` resets any id that `isThemeId` does not know to `matrix` (`preferences.ts:13`, `themes/index.ts:62`). Eleven built-in themes exist (`themes/index.ts:36-47`: matrix, operator, matrix-neon, true-black, one-dark, dracula, nord, gruvbox, rose-pine, kanagawa, vscode); Figma's Paper, Midnight, Forest and Sunset do not.
- The ENG-635 App OS stack is still open (#3948-#3957, base `main`). On #3948 the registry has 5 operations (`permissions.request`, `kernel.submit`, `terminal.tabs.list`, `terminal.events`, `terminal.tab.attach`), `target: "gateway" | "host"`, and 13 scopes in dot form (`terminal.control`, `agents.run`, `chats.approve`, …). `packages/contracts/src/app-os/` does not exist on `main`.

## Scope by Figma frame

| Frame (node) | Requirement |
|---|---|
| 21.6 View picker (3115:65316) | V1, V2, V4, V12 ("Build your own view…" and "Manage views" rows) |
| 21.2 Views & plugins · installed (3115:64000) | V3 (incl. "Default" badge, version, "up to date", permission count), V6, V8 (verified · signed label) |
| 21.3 Views & plugins · gallery (3115:64489) | V7 (incl. install counts) |
| 21.4 Install a view · sandboxed (3115:64766) | V5 |
| 21.5 Install a view · trusted tier (3115:64991) | **Deferred**, V8 |
| 21.7 Build your own view (3115:65592) | V9 |
| 21.8 Studio vs XP Classic (3115:66037) | V10, L1 |
| Pointer 21.1 (3181:123606) → 3g.13 Appearance (3050:12976) | T1-T6, V11 (Layout · Default view). Mode, Density, Text size, Reduce motion and Material: see T5 owner column. Terminal block is WS-1 |
| Pointer 3g.13 moved (3181:123622) | Pointer only; same requirements as 3g.13 |
| 12.1 MCP & connectors · Core MCP (3077:28359); pointer 3g.5 (3181:123618) | M5 |
| 3g.19 MCP server failed (3062:18339) | M6 |
| 3g.10 Settings · CLI (3049:14058) | C7 |
| 22.1 Connect your agent (3117:66816) | K1, M1 |
| 22.2 New scoped token (3117:67210) | K2, K3 |
| 22.3 External agent activity (3117:67662) | K5 |
| 22.4 Claude Code on this computer drives Matrix (3117:68039, in section J3) | M1-M3, K8 ("Opened by … · token …" provenance line) (journey E1) |
| 39.1 CLI · shipped (3152:111280) | C1 |
| 39.2 CLI · parity gaps (3152:111414) | C2, C3 |
| 39.3 `matrix agents race` (3152:111418) | C4 (ops from WS-4) |
| 39.4 `matrix browser open --via` (3152:111587) | C4 (ops from WS-9) |
| 39.5 CLI and MCP spawn verbs (3191:163818) | C5, M4 (ops from WS-4) |
| B3 Company brain · MCP and tokens (3160:128802) | K7. The B3 screen (endpoint card, config snippets, token table) is WS-7 UI (spec 2785 C-8, `packages/ui/src/company-brain/*`); WS-2 supplies org-audience tokens, `verifyScopedToken` and `createScopedMcpEndpoint` |
| 17.6 Plugins & hooks (3086:34247) | V3 lists plugins; panel, command and status-item contributions are post-launch (Q3); hooks are WS-4 |
| 12.2 Connector gallery (3077:29007) | Not WS-2 (WS-8 integrations) |
| 8.4 View switcher · Desktop / Canvas / Studio (3064:19635, section 50) | WS-3/WS-9 UI. It consumes `BUILTIN_VIEW_IDS` and `views.list` (V1); its shortcuts (⌃⌘1-3) are the V1 built-in order |
| 6.1 Studio is a third OS view (3068:22006, section 55) | Decision frame: V1 (built-in ids `desktop`, `canvas`, `studio`), V2 (choice kept per surface) |
| 19.1 Terminal · theme gallery (3113:57957) | WS-1. Consumes T1 `terminal` palettes through `themes.list({ has: "terminal" })` |
| L2.5 CLI device approval · `matrix login` (3182:121248, section 77) | WS-15 flow; its `CLI_MAP` row is `shipped` (C1) |

Section headers (3128:74569, 3152:113320) and the "Note /" frames (3131:81238, 3115:65212, 3115:64276, 3115:64765, 3131:81235, 3115:66036, 3115:66151, 3152:111283, 3152:111417, 3152:111586, 3152:111694, 3191:163821) carry no separate requirement. The 21.2 note lists a "trusted" tier; in v1 that tier is deferred (V8). Frames 80.1-80.7 are WS-4's UI; WS-2 owns their CLI/MCP projection (39.5).

## Requirements

**API and contracts (A)**
- A1. Each public operation lives once in `APP_OS_OPERATIONS`. WS-2 adds `PUBLIC_API_BINDINGS` (`packages/contracts/src/public-api/bindings.ts`) keyed by operation name: `{ title, stability: "stable"|"beta", grantableTo: ("app"|"view"|"token")[], http: true, cli?: { group, verb, positional?, aliases? }, cliExempt?: string, mcp?: { server: "core"|"agents"|"browser"|"memory", name? } }`. A contract test fails when a binding names an unknown operation, a `stable` operation lacks `cli` without a `cliExempt` reason, two bindings produce the same CLI command or MCP tool name, or an `mcp.name` breaks `^[a-z][a-z0-9_]{0,63}$`.
- A2. Add `target: "platform"` for platform operations (`computers.list`, `computers.get`, `tokens.*`).
- A3. REST: `POST /api/v1/<operation>` (call) on the gateway and the platform, and the existing `/ws/app-os` for `subscribe`. A generic adapter dispatches into the App OS dispatcher (`packages/gateway/src/app-os/dispatch.ts`), so validation and ownership keep one implementation.
- A4. OpenAPI 3.1 comes from the registry with `z.toJSONSchema`. Routes: `GET /api/v1/openapi.json` (gateway and platform). The merged artifact `packages/client/openapi/matrix-os.v1.json` is checked in. CI fails when it is stale or has zero paths. Streams appear as `x-matrix-stream`.
- A5. New scopes, added to `packages/contracts/src/app-os/scopes.ts`: `computers.read`, `agents.read`, `apps.read`, `usage.read`, `views.state`, `views.install`, `themes.write`, `tokens.manage`. `chats.approve`, `tokens.manage` and `views.install` are never grantable to apps or views. `chats.approve` is never grantable to tokens either: approvals stay human-only (39.5).
  - **One naming rule:** scopes are `<domain>.<verb>` in the registry. Other specs write colon forms (`agents:read|write|approve` in 2782, `chats:read|write` in 2783, `rabbits:read|write` in 2784, brain scopes in 2785); each maps 1:1 to the dot form and lands through the WS-2 contract PR. The UI shows the registry `title` ("See agents on all computers"), never the raw id.
  - Every `*.approve` scope (`chats.approve`, WS-4's `agents.approve`) is human-only: never grantable to tokens, apps or views. A test walks the scope list and fails when an `*.approve` scope is grantable.
- A6. `defineApiRoute(app, operationName, { method, path })` (`packages/gateway/src/public-api/define-route.ts`) mounts a first-party REST path (for example WS-4's `POST /api/agents/spawn`) onto the registry handler of that operation. The REST path and `/api/v1/<operation>` share the Zod input, the output projection, `bodyLimit`, the principal check and the audit. OpenAPI lists both. A route-coverage test fails when a `defineApiRoute` path has no operation.

**Flags (F)**
- F1. `featureGate(flag)` (`packages/gateway/src/public-api/feature-gate.ts`, platform twin in `packages/platform/src/public-api/feature-gate.ts`) is the one server-side flag reader for every Studio v2 workstream. Order: host kill switch env (`MATRIX_PUBLIC_API=off`, `MATRIX_THIRD_PARTY_VIEWS=off`, and per-workstream envs) → owner flag snapshot from the platform (`ServerFeatureFlags`, fetched through `PLATFORM_INTERNAL_URL` with the existing `UPGRADE_TOKEN`, 5 s timeout, cached 60 s, last-known-good on failure, **off** if never fetched) → `MATRIX_FLAGS` env for local dev. A disabled gate answers `unavailable` (503), never 404.
- F2. `client.flags.get(name)` reads the same snapshot from `system.describe`. Renderers never call PostHog for gating.

**SDK (S)**
- S1. `@matrix-os/client` (`packages/client`) exports `createMatrixClient({ platformUrl, auth, fetch?, WebSocket? })`. `client.computers.list()` returns a page. `client.computer(slot)` returns typed namespaces mapped from operation names (for example `.terminal.tabs.list()` and `.subscribe("terminal.tab.attach", …)`). Also `client.views`, `client.themes`, `client.tokens`, `client.describe()` and `client.capabilities`.
- S2. Three transports, all behind one `AppOsTransport` interface:
  - `httpTransport` for first-party renderers (session auth; Electron passes its runtime-bound `ApiClient` fetch);
  - `tokenTransport` for the CLI, MCP and REST (it exchanges `mtx_` for 5-minute access JWTs and refreshes them at 80% of their lifetime);
  - `bridgeTransport` over `window.MatrixOS.os` for sandboxed views.
- S3. Every call has a deadline (default 10 s, maximum 60 s) and an `AbortSignal`. Long waits (M2 `wait` up to 600 s) are the one exception: the SDK runs them as repeated long-poll calls of at most 55 s each, carrying the caller's overall deadline (≤ 600 s) and the same `AbortSignal`, so no single request passes 60 s, the overall wait is preserved, and aborting stops the loop. Errors are typed App OS codes plus `unauthorized` and `timeout`.
- S4. `client.connection` emits `connected | reconnecting | offline`. It reports `reconnecting` only after 800 ms without a heartbeat and `offline` after 5 s. Streams resume from the server cursor.
- S5. Cursor convention for every `subscribe` operation (WS-2 owns the convention; each domain owns its sequence): input takes `after?: cursor`; every event carries a monotonic per-owner `seq`; the server keeps a bounded replay window (≤ 10,000 events or 15 minutes per stream); a cursor older than the window gets one `resync_required` frame, and the client refetches the snapshot, then resumes. `client.computer(slot).subscribe(name, input)` resumes automatically. WS-4 `agent_events`, WS-6 `rabbits.events`, WS-7 `brain.events` and WS-2 `views.events`/`themes.events` all use it, so two surfaces never show contradictory states.
- S6. SDK errors carry a code and a fixed English message from one table (`packages/client/src/errors.ts`). UI components render only that table's text and fall back to "Something went wrong" for an unknown code. A server string never reaches the screen.
- S7. Domain namespaces are modules inside `packages/client/src/<domain>/` owned by their workstream (WS-1 terminals, WS-4 agents, WS-5 chat and memory, WS-6 rabbits, WS-7 brain). WS-2 owns the core, the transports, `index.ts`, `package.json` and the generated namespaces; a domain adds one export line.

**Lint boundary (L)**
- L1. Rule `view-import-boundary` in `scripts/review/check-view-imports.mjs`, wired as §10 of `check:patterns`. It is strict (zero baseline) for `packages/ui/src/{studio,views,view-picker,connect-agent,views-plugins}/**`, `desktop/src/renderer/src/features/studio/**` and `shell/src/components/studio/**`.
- L2. A ratchet (`scripts/review/view-import-baseline.json`, counts per file) covers `shell/src/components/{Desktop.tsx,canvas/**}`, `desktop/src/renderer/src/features/desktop-shell/**` and `packages/ui/src/**` `/api/` literals. A count may only fall, and the counts are reported per workstream.
- L3. The rule forbids, in those paths, `fetch(`/`WebSocket(` with `/api/` or `/ws/` literals, renderer stores, `ipc-contract`, and `window.matrixDesktop`/IPC.

**Tokens (K)**
- K1. Settings → Connect your agent (22.1) shows copyable config for Claude Code (`claude mcp add matrix -- matrix mcp`), Codex, Cursor and OpenCode (`matrix mcp` with `MATRIX_TOKEN` in `env`), a REST/OpenAPI link and the token list. A row reads "<bundle> · <computers> · expires in N days · used <ago>". Expired tokens stay listed, marked "expired <date>", until the owner removes them; they can never authenticate.
- K2. A new token (22.2) has a name (≤ 80), a scope bundle and a computer set:
  - Bundles: Read-only, Terminals, Chats and agents, Admin. "Advanced" shows the individual scopes.
  - Computers: ≥ 1, or "all".
  - Expiry: 1-365 days, default 30. No token is permanent.
  - The secret `mtx_live_<32 random bytes base32><crc32>` is shown once.
  - Computers include owned and local ones (22.2 labels the local computer "This computer" on macOS, Windows, and Linux). An owned computer (spec 2707) verifies `matrix-os-api` JWTs with the same platform key as a cloud one; one on an older host bundle answers `unavailable: update this computer`.
- K3. Only an interactive owner session (Clerk browser or device JWT) creates tokens. A token can never create or widen a token.
  - The gateway adds `PrincipalSource = "api-token"` to `request-principal.ts`, carrying `{ userId, tokenId, tokenName, scopes, computers }`. Only the `/api/v1/*` and `/ws/app-os` token middleware sets it. `requireRequestPrincipal` on any other route rejects it (401), so no existing route can be reached with a token.
- K4. Revocation applies to new exchanges at once and to live JWTs within 5 s through a platform push, with a 5-minute bound if the push fails. It closes that token's streams.
- K5. External agent activity (22.3) lists every call with time, token, operation, target summary, computer and result, including **denied**. It is filterable by token, and each row can revoke its token. It is paged at 50 rows.
- K6. `last used` is accurate to 1 minute.
- K7. Tokens carry `audience: "user" | "org"` and optional `constraints: { tools?, spaces? }` for the org brain endpoint `/mcp/org/:orgSlug` (B3). An org token runs as its owner and never sees more than that person can open. Org tokens expire in 1-90 days (2785 C-8; B3 shows "in 84 days"). WS-2 exports `verifyScopedToken(token, { audience, orgSlug })` and `createScopedMcpEndpoint({ audience, tools, rateLimit, audit })` from `packages/platform/src/api-tokens/`. WS-7 mounts `/mcp/org/:orgSlug` with them and registers the tools `search`, `ask`, `fetch_source`.
- K8. A resource created by a token (terminal tab, chat, agent run) records `createdBy: { kind: "token", tokenId, tokenName }`. The tab or chat header shows "Opened by <token name> · token “<token name>”" (22.4). WS-1, WS-4 and WS-5 render it; WS-2 supplies the principal on every dispatched call.

**MCP (M)**
- M1. `matrix mcp` (alias `serve`) authenticates with `MATRIX_TOKEN` or the CLI profile. It generates tools from the bindings: tool name = `mcp.name` when set, otherwise the operation name with `.`→`_`; title = operation name; input schema from Zod. Tools are filtered by the token's scopes when listed. The server is named `matrix`, so a client shows `matrix.spawn` (39.5) or the title `matrix · computers.list` for the tool `computers_list` (22.4).
- M2. Gateway operations take `computer` (a slot or label). `subscribe` operations are exposed as bounded tools (`*_read` tail ≤ 500 lines, `wait` ≤ 600 s).
- M3. Hosted `/mcp` accepts `mtx_` tokens as well as OAuth. The runtime JWTs it mints carry the token's scopes.
- M4. The spawn verbs from 39.5 become MCP tools once WS-4 registers its operations, with `mcp.name` set to the short verb: `spawn`, `children`, `send`, `read`, `wait`, `notes`, `stop`. `wait` returns on `done`, `blocked`, `exit` or `needs-you`, so an outside agent never blocks on an approval only a human can give. A call that needs approval returns `approval_required` with a Matrix link. There is no approve tool. (2782 CLI-2 is the same requirement; this spec owns the projection, WS-4 the operations.)
- M5. 12.1 lists the built-in servers (`matrix-core`, `matrix-agents`, `matrix-browser`, `matrix-memory`) with live status and tool counts (`mcp.servers.list`), and keeps the existing add-by-URL (with detection, for example "Context7 detected · 2 tools · no auth needed") and approval controls. The built-in servers are generated from bindings with `mcp.server` set, and the kernel gives them to every harness on every computer through `registerCoreMcpServers(deps)` (DI, no `globalThis`). WS-5 and WS-7 add their tools as bindings, not as new servers.
- M6. A server that exits is retried 3 times (1 s, 2 s, 4 s), then shows "<name> stopped after 3 tries" (3g.19). It expands to one sentence, the last 20 log lines with timestamps (secrets, tokens and home paths redacted by the shared scrubber), and Retry / Edit config / Copy log. Agents see its tools as unavailable.

**CLI (C)**
- C1. `CLI_MAP` (`packages/contracts/src/cli-map.ts`) records every 39.1/39.2 row: command, journey, frames, status (`shipped | partial | missing`, as in 39.1/39.2) with the Figma note for `partial` (for example "Rabbits and triggers are not covered"), and owning workstream. `tests/cli/cli-map-parity.test.ts` asserts that every `shipped` or `partial` row resolves to a citty command that runs `--help`, that every `missing` row names an owner and a blocking operation, and that no group has zero commands.
- C2. A registry-driven builder (`packages/sync-client/src/cli/api-commands/`) creates commands from `cli` bindings. Output is human-readable by default and the exact operation output with `--json`. Exit codes: 0 ok, 1 error, 2 usage, 3 auth, 4 not found, 5 denied or approval required, 6 unavailable or timeout.
- C3. The 15 missing groups (39.2) ship when their operations exist; the owner of each is in the plan:
  - `computers`, `chat`, `agents`, `rabbits`, `triggers`, `factory`, `apps`;
  - `files` (across computers), `browser`;
  - `usage`·`tokens`, `policy`·`secrets`, `views`·`theme`;
  - `team`, `fleet`, `discover`·`voice`.
  - `matrix chat` (39.2) is an alias of the existing `chats` group (`discover`, `import` stay), as `sh` is for `shell`. One group, one help page.
- C4. `matrix agents race "<task>" --agents a,b,c --on A,B[,C] [--pick <agent> --save-benchmark]` (39.3) and `matrix browser open <url> --via <computer>` plus `matrix browser ls` (39.4) produce the same race id, worktrees and tab the UI shows.
- C5. 39.5 verbs: `matrix spawn [--split right|below|--tab|--space <name>|--computer <c>] [--name <n>] [--label <l>]… [--cwd <dir>] [--background|--focus] [--end-with-parent] [--keep] [--pin-side] -- <cmd>`, `children [--tree]`, `send <child|--label l> <text>`, `read <child> --tail <n>`, `wait <child> --until done,blocked,exit,needs-you`, `notes append|show`, `stop <child>`. `--background` is the default.
- C6. `--json` output of a `stable` operation never changes incompatibly (schema snapshot test).
- C7. Settings · CLI (3g.10) shows:
  - "matrix CLI" with the install command `npm i -g @finnaai/matrix` and `matrix run -it -- claude`, each with Copy, taken from `CLI_MAP`;
  - an "Installed <version>" badge on Electron Desktop, from a local probe of `matrix --version` (main process, 2 s timeout). Web surfaces cannot probe the device and show no badge (parity exception);
  - Behaviour: "Open links from the CLI in Studio" (toggle; `matrix` opens `matrix://` links in the running app), "Shell integration · Adds status and cwd reporting to zsh and bash" (toggle; the shell hook is WS-1's), and "Signed-in profile" (the active CLI profile, opens profile selection).

**Views (V)**
- V1. `ViewIdSchema = ^(studio|desktop|canvas|view:[a-z0-9-]{1,32}\.[a-z0-9-]{1,48})$`. Built-ins come first in the picker (Studio "Projects, terminals and chats", Canvas "Free-form workspace", Desktop "Windows and dock"), then installed views with their publisher and a tier badge (built-in, first-party, sandboxed; UI copy "View · first-party", "View · sandboxed").
- V2. Switching views keeps chats, terminals and apps (shared stores, spec 119). The selected view stays per surface, as today.
- V3. `views.list` returns `{ id, title, icon, tier, publisher, publisherVerified, version, enabled, isDefault, permissions, state: ready|disabled|killed|crashed|update_available }`. Settings 21.2 shows that list: "Default" on the default view, "<publisher> · v<version> · up to date | N permissions | signed", enable/disable, and per-view permission revoke with each scope's title and id.
- V4. Each view has one state slot ≤ 256 KB (`views.state.get` and `views.state.patch`, revision-checked). The SDK debounces patches by 500 ms; on 409 it rebases and keeps the local state visible, never replacing it silently.
- V5. Installing a sandboxed view is two steps:
  - `views.install.preview({ source: { git, ref? } | { local: { appSlug } } })` validates and builds the view and returns a preview id (TTL 10 minutes). The build runs before any grant, so it is isolated: a separate unprivileged build user via `systemd-run` with `ProtectHome=yes`, `PrivateTmp=yes`, `NoNewPrivileges=yes`, an empty environment (no tokens, `host.env` or provider keys), the fetched source copied into a throwaway directory as the only writable path, and CPU, memory and 5 min time limits. It never uses the owner-context `BuildOrchestrator`; only the build output is copied back after the build exits. A local source is `~/apps/<appSlug>` resolved with `resolveWithinHome` and `SAFE_SLUG`.
  - `views.install.commit({ previewId, grants })` installs it pinned to a commit SHA.
  - The dialog (21.4) lists every declared scope with a toggle. Nothing is granted beyond what is left on. Risky scopes show their warning text from the registry.
- V6. A view that misses 2 heartbeats (5 s) or crashes is unloaded, and the picker falls back to Studio with a toast. Three crashes in 10 minutes set `crashed` (disabled, with Re-enable).
- V7. The gallery (21.3) shows Store listings of kind `view`/`theme` (WS-8) with publisher, tier and install count ("12k"), plus "Install from Git URL". It offers updates with a permission diff, and new scopes always need approval. The kill list is checked at every launch.
- V8. Verified publishers get a badge only. Every third-party view installs sandboxed. The 21.5 dialog is not shipped.
- V9. "Build your own view…" (21.7) opens a Matrix agent chat (WS-5 `chats.create`) seeded with the skill `skills/matrix/build-matrix-view`. The skill scaffolds `~/apps/<slug>` with the minimum scopes and opens the 21.4 dialog on a local preview.
- V10. XP Classic (`view:matrix.xp-classic`) and Win11 (`view:matrix.win11`) are first-party views in `packages/ui/src/views/*`. They run on Web and Electron and show the same chat and terminal ids as Studio.
  - XP Classic (21.8) opens the Chats and Terminals menus to the left of their respective desktop icons. The Start menu opens above the taskbar. These placements apply in both Studio hosts.
  - The host supplies the selected computer’s display name, the Studio status bar’s activity summary and the existing Agents and Files navigation handlers. XP Classic shows its clock when the activity summary is empty and disables unavailable destinations.
- V11. Appearance · Layout · Default view (3g.13) sets the view a surface opens with when it has no remembered choice. It lists the same ids as the picker. It writes the per-surface choice of V2; it does not add a second preference.
- V12. The picker ends with "Build your own view… · Describe it to the Matrix agent" (V9) and "Manage views · Settings → Views & plugins". Picker shortcuts follow 8.4: ⌃⌘1 Desktop, ⌃⌘2 Canvas, ⌃⌘3 Studio (6.1 shows ⌘⌥1-3; open question 9).

**Themes (T)**
- T1. `ThemeFileSchema` (`packages/contracts/src/theme-file.ts`):
  - `{ schemaVersion: 1, id, name ≤ 64, base: light|dark, canvas?, accent?, tokens?: Partial<ChromeColors>, terminal?: Partial<TerminalThemeColors>, editor?, background?: { image: <path in theme dir or system/wallpapers>, fit }, icons? }`;
  - colours are hex only, files ≤ 64 KB.
- T2. `canvas` and `accent` derive the full chrome, terminal and editor palette (brand `web-theme`).
- T3. Contrast:
  - Every required text pair must be ≥ 4.5:1: foreground/background, card, popover, primary, sidebar, muted text, and terminal fg/bg.
  - A failing theme is listed as **rejected**, with the failing pair and its ratio.
  - A theme with zero checked pairs is rejected.
- T4. `~/system/themes/*.json` and themes from apps (`contributes.themes`) appear in Appearance within 2 s (`themes.events`), with a "File" badge (3g.13 "Sunset · File"). The "Custom themes · Theme files" row has "Open folder": the system file manager for the local Electron computer, otherwise the Files app at `~/system/themes`. `themes.apply` writes `system/theme.json` `appearance.themeId` (the existing field, `preferences.ts:3`), revision-checked. File and app themes use ids `file:<slug>` and `app:<appSlug>.<id>`.
- T5. Appearance (3g.13, 3050:12976) blocks and owners:

  | Block | Content | Owner |
  |---|---|---|
  | Mode | Light, Dark, System (existing `appearance.mode`) | WS-2 (`themes.apply`); WS-3 renders dark tokens |
  | Themes | Real previews: Matrix, Paper, Midnight, Forest, Sunset, then file/app themes; rejected themes with their failing pair | WS-2 |
  | Custom themes | Theme files row, "Open folder" (T4) | WS-2 |
  | Accent | 7 swatches + "Custom…" (hex, contrast-checked); overrides the theme's accent | WS-2 |
  | Skins | XP Classic, Win11 (View · first-party), installed views tagged as skins (Agents-first, View · sandboxed), "Manage views" | WS-2 (V3, V10) |
  | Wallpaper | Calm, Dawn, Dusk, Night, Your image (uploads stay in `system/wallpapers`, protected path) | WS-2 reads/writes the existing wallpaper setting; WS-9 renders it |
  | Layout | Default view (V11), Density, Text size | V11 is WS-2; Density and Text size are WS-3 tokens |
  | Terminal | Follow app, pin, import from Ghostty/iTerm2/Terminal/file | WS-1 |
  | Material | "Rex material": translucent sidebar, macOS Electron only | Open question 8 |
  | Motion | Reduce motion | WS-3 (shared token); every WS-2 animation honours it |
  | Live preview | The current view with the pending theme, before apply | WS-2 |
- T6. File themes survive normalisation: `normalizeAppearance` (brand) accepts `file:`/`app:` ids that `themes.list` returns, and the 11 existing built-in ids stay valid (expand). A missing file theme falls back to `matrix` with a toast, never silently. An older host bundle that does not know a `file:` id shows Matrix, which is the safe failure.

## UX rules from the quality bar

- **Perceived latency:**
  - The picker and Views & plugins render from the cached `views.list` and revalidate. Skeletons appear only after 150 ms.
  - Hovering a picker row pre-warms that view's host (at most 2 warm hosts, LRU).
  - A new token's secret appears in place on the response frame.
- **Optimistic UI:**
  - Enable/disable, theme apply and token rename apply instantly and reconcile on revision.
  - On a conflict the user's choice stays visible with "Changed on another device · Use theirs".
  - Revoke and uninstall clear rows only after the server confirms.
- **Coyote time:**
  - Uninstalling a view has a 5 s Undo, and the commit happens after the window.
  - Revoke is immediate, behind a confirm dialog: an undo would leave a credential live.
  - The SDK uses the 800 ms / 5 s connection thresholds.
  - The picker popover (21.6) tolerates pointer overshoot: it stays open for 300 ms after the pointer leaves toward it, and hover pre-warm (below) waits 120 ms of hover intent.
- **Hitstop:** none, by decision. The quality bar limits it to approve, hatch, race winner and merge/ship; none of those is a WS-2 UI. `matrix agents race --pick` is terminal output; WS-4 owns the race-winner moment in the UI.
- **Keyboard-first:** every WS-2 action is a ⌘K command registered through WS-3's command registry: "Switch view…", "Switch to <view>", "Install view from Git URL…", "Apply theme…", "New access token…", "Revoke token…", "Open external agent activity", "Retry MCP server". Picker rows, token rows and theme tiles are reachable with arrow keys; focus order and rings follow the frames.
- **Accessibility:** theme contrast is checked (T3); every swatch, tile and toggle has a screen-reader label naming its value ("Accent: blue", "Theme: Paper, applied"); all WS-2 motion is skipped under Reduce motion.
- **Graceful degradation:**
  - Activity and Views fan out per computer with a 2 s budget each. An unreachable computer shows "build-server offline · last seen 3 min ago" and never blanks the page.
  - If the gallery is down, the installed list and Install from Git URL still work.
  - A rejected theme keeps the previous one.
  - A computer on an older host bundle answers `unavailable: update this computer`.
  - Views read `capabilities` and hide Electron-only features on Web.
- **Progressive disclosure:**
  - Token defaults: Read-only, one computer, 30 days. Scopes sit behind "Advanced".
  - The install dialog shows risky warnings inline and the manifest details behind "Details".
- **Information scent:**
  - Token rows: scopes · computers · expiry · last used.
  - Activity rows: operation, target, computer, result.
  - View rows: tier, publisher, version, permission count.
  - A label never hides an empty target: "0 permissions", "No installed views".
- **Liveness:**
  - Status dots carry `checkedAt`. Data older than 60 s is shown as stale.
  - Every install step has a timeout (clone 60 s, build 120 s) and a visible step.
  - View watchdogs follow V6.
- **Deadlock freedom:**
  - No network call (revocation push, catalog fetch, git clone, platform exchange) inside a transaction or file lock. Lock order: grant-store file lock, then the DB transaction, never the reverse.
  - An outside agent waiting on a child never waits on a human: `wait` returns `needs-you` (M4), and every MCP/CLI wait has a 600 s ceiling.
  - A sweep every 5 minutes marks `pending` audit rows older than 2 minutes as `unknown` ("result unknown"), so no row stays pending forever.
- **Linearizability:**
  - View slot, `system/theme.json` and token rows have single writers with `WHERE revision = :base`.
  - Revoke is `UPDATE … WHERE revoked_at IS NULL RETURNING`.
- **Vacuously true:**
  - Activity empty state: "No outside agent has used Matrix yet". It is never "All good".
  - A failed MCP server shows "unavailable", not "0 tools ready".
  - The OpenAPI, CLI-parity and contrast checks each assert at least one checked item.
  - The tool count on 12.1 reads "unavailable" when the server is down, and "0 tools" only for a running server that exposes none.

### Screen states (each from the frame; each has a component test)

| Screen | Loading | Empty | Error | Offline / stale |
|---|---|---|---|---|
| View picker (21.6) | cached list; skeleton after 150 ms | built-ins only, "No installed views" | built-ins stay usable; "Couldn't load installed views · Retry" | installed rows marked stale with `checkedAt` |
| Views & plugins (21.2/21.3) | cached list | "No installed views" + Install from Git URL | gallery down → installed list + Git URL only | per-computer row "offline · last seen …" |
| Install dialog (21.4) | step list (clone 60 s, build 120 s) | — | step-level fixed message + Retry; nothing installed | "Can't reach <computer>" |
| Appearance (3g.13) | current theme shown at once | "No custom themes · Drop a JSON into ~/system/themes" | rejected theme row with the failing pair | apply disabled with "Reconnect to change themes" |
| Connect your agent (22.1/22.2) | token list from cache | "No tokens yet" + New token | create failure keeps the dialog and the inputs | create disabled offline; list marked stale |
| Activity (22.3) | skeleton after 150 ms | "No outside agent has used Matrix yet" | per-computer error row, others render | per-computer stale row |
| MCP & connectors (12.1/3g.19) | last known status | "No servers added" (built-ins always listed) | 3g.19 card | status dots marked stale after 60 s |
| Settings · CLI (3g.10) | — | Web: no version badge | probe timeout → no badge | — |

## Data model (expand → migrate → contract)

| Store | Change | Phase |
|---|---|---|
| Platform `api_tokens` | `id tok_…`, `owner_clerk_id`, `name`, `audience`, `org_id?`, `secret_hash bytea UNIQUE` (SHA-256), `last4`, `scopes text[]`, `computers text[]` (null = all), `constraints jsonb ≤ 4 KB`, `created_at`, `expires_at NOT NULL`, `last_used_at`, `revoked_at`, `revoked_reason`, `created_via`, `revision`. Index `(owner_clerk_id) WHERE revoked_at IS NULL`. | Expand (new, `packages/platform/src/api-tokens/database.ts` bootstrap) |
| Platform `api_token_events` | created, exchanged (≤ 1 per minute per token), revoked, platform ops. 90-day retention. | Expand |
| Gateway `external_action_log` | `id bigserial`, `token_id`, `token_name`, `view_id?`, `operation`, `target_summary ≤ 200`, `result ok/denied/error/pending/unknown`, `error_code`, `at`. Index `(token_id, at DESC)`. 90 days or 100k rows. | Expand |
| Gateway `os_view_slots` | `(owner_id, view_id)` PK, `revision`, `document jsonb`, `bytes ≤ 262144 CHECK`, `updated_at`; at most 64 per owner, enforced in the insert statement under `pg_advisory_xact_lock(owner)` | Expand |
| `system/theme.json` | Reuses `appearance.themeId` and `appearance.mode`; adds `appearance.accent?` (hex) and a top-level `revision`. `style` is still read for one release and maps winxp/win11 to the default view. Written atomically (tmp + rename). | Expand, then contract in plan B4 |
| `matrix.json` | Adds `contributes.views` (≤ 4) and `contributes.themes` (≤ 16); `designs` stays accepted | Expand |
| JWT audience | New `matrix-os-api`, with `scp`, `tid` and `tname` claims. Older gateways reject it, which is the safe failure. | Expand |

All tables are owner-scoped. Token secrets are never stored in plain text. Repositories receive their pool by injection and never close it; the startup owner closes each pool on shutdown.

**Atomicity (each is one transaction or one statement):**
- Token create: the 20/day and 50-active caps are checked and the token row plus its `created` event are inserted in one transaction under `pg_advisory_xact_lock(hashtext(owner_clerk_id))`. No check-then-insert outside it.
- Revoke: `UPDATE api_tokens SET revoked_at = now(), revision = revision + 1 WHERE id = :id AND owner_clerk_id = :owner AND revoked_at IS NULL RETURNING id`, plus the `revoked` event, in one transaction. A second revoke returns the first result (idempotent), never a new tombstone.
- Exchange: the `last_used_at` update and the at-most-one-per-minute `exchanged` event are one statement (`UPDATE … WHERE last_used_at < now() - interval '1 minute'`).
- View slot patch: `INSERT … ON CONFLICT (owner_id, view_id) DO UPDATE … WHERE os_view_slots.revision = :base RETURNING revision`; no returned row means 409.
- Audit around a mutation: insert `pending` → dispatch → update result. The dispatch is not inside that transaction (no network call in a transaction).
- View install commit: (1) rename the built view into `~/apps/<slug>` (atomic rename), (2) write its grants to the 2732 grant store (`system/app-os-grants.json`, atomic write under its file lock), (3) mark the view installed. A failure at (2) or (3) removes the earlier steps through the grant store's `AppRemoval` path, so no view is ever installed without its grant record or the reverse.

## Contracts produced

- `@matrix-os/contracts/public-api`: `PUBLIC_API_BINDINGS`, `TOKEN_SCOPE_BUNDLES`, `ApiTokenSchema`, `CreateApiTokenRequestSchema`, `ApiTokenExchangeResponseSchema`, `ExternalActionSchema`.
- `@matrix-os/contracts/view-registry`: `ViewIdSchema`, `BUILTIN_VIEW_IDS`, `ViewSummarySchema`, `ViewContributionSchema`.
- `@matrix-os/contracts/theme-file`: `ThemeFileSchema`, `validateThemeContrast`.
- `@matrix-os/contracts/cli-map`: `CLI_MAP`.
- Operations: `computers.list|get`, `tokens.list|create|revoke|activity`, `views.list|state.get|state.patch|install.preview|install.commit|update|enable|disable|uninstall`, `views.events`, `themes.list|apply|active`, `themes.events`, `mcp.servers.list|retry`, `system.describe`.
- Internal route: `POST /api/internal/api-tokens/revoked`, platform → gateway, platform-verified.

## Interfaces for other workstreams (the names they must use)

Other specs were written before this one settled names. This table is the contract; a mismatch is fixed in the consuming spec, not by adding an alias here.

| Interface | Produced in | Consumers | Notes |
|---|---|---|---|
| `createMatrixClient`, `client.computers.list()`, `client.computer(slot)`, `client.computer(slot).connection` | A1, A2 | WS-1, WS-3, WS-4, WS-5, WS-6, WS-7, WS-17 | 2772 writes `client.forComputer(id)`; the name is `client.computer(slot)` |
| `featureGate(flag)`, `client.flags.get` (F1, F2) | A1 | all | replaces the env-only fallbacks in 2772, 2783, 2784 once merged |
| `PUBLIC_API_BINDINGS` line + `APP_OS_OPERATIONS` entry (via the WS-2 contract PR) | A1 | all | this is what 2782 calls `registerMcpTool` and 2784/2785 call "register with the OpenAPI registry" |
| `defineApiRoute(app, op, { method, path })` (A6) | A1 | WS-4, WS-5, WS-6, WS-7 | REST paths stay; validation and audit are shared |
| Subscribe cursor convention, `client.computer(slot).subscribe` (S5) | A2 | WS-1, WS-4, WS-6, WS-7 | 2784's `client.events.subscribe` becomes `subscribe("rabbits.events", { after })` |
| `packages/client/src/<domain>/` module slot (S7) | A1 | WS-1, WS-4, WS-5, WS-6, WS-7 | one export line each in `index.ts` |
| `view-import-boundary` (§10) + baseline | A2 | WS-3, WS-9, WS-17 | strict paths are listed in L1 |
| `api-token` principal, scope catalog (A5, K3) | A3 | WS-4, WS-5, WS-6 | dot-form scopes only |
| `verifyScopedToken`, `createScopedMcpEndpoint`, org tokens (K7) | A4 (verify), C6 (endpoint) | WS-7 (B3) | WS-7 mounts `/mcp/org/:orgSlug` |
| `registerCoreMcpServers` (M5) | A5 | WS-5, WS-7 | tools are bindings with `mcp.server` |
| `createdBy` token provenance (K8) | A3 | WS-1, WS-4, WS-5 | header line "Opened by …" |
| `ViewIdSchema`, `BUILTIN_VIEW_IDS`, `normalizeViewId`, `<ViewPicker>` | B1 | WS-3, WS-9 | WS-3 switches its stores |
| `themes.list({ has: "terminal" })`, `themes.active` (mode signal) | B2 | WS-1 | light/dark signal = `themes.active().mode` + `themes.events` |
| CLI generator + `CLI_MAP` rows | A6 | every WS with a 39.2 row | owners add operations; WS-2 adds the binding and flips the row |

## Security architecture

| Route | Owner session | `mtx_` token | Sandboxed view/app | Anonymous |
|---|---|---|---|---|
| `POST /api/v1/<op>` (gateway) | yes | if the scope and computer match | no (it uses `/api/app-os/call` + grant) | 401 |
| `/ws/app-os` | yes | if the scope matches | yes, with grant (2732) | 401 |
| `POST /api/v1/<op>` (platform) | yes | `computers.read`; `tokens.list/revoke` need `tokens.manage` | no | 401 |
| `POST /api/tokens`, `POST /api/v1/tokens.create` | interactive owner only | **never** | never | 401 |
| `POST /api/tokens/exchange` | n/a | the token itself | no | 401 |
| `GET /api/v1/openapi.json` | yes | yes | no | public on the platform (schema only) |
| `/mcp`, `/mcp/org/:orgSlug` | OAuth | yes (`org` audience for the org path) | no | 401 + `WWW-Authenticate` |
| `POST /api/internal/api-tokens/revoked` | no | no | no | platform-verified only |
| REST paths mounted with `defineApiRoute` (A6) | yes | **401** (tokens use `/api/v1/<op>`) | no | 401 |
| `views.install.*`, `views.uninstall` | yes | only with `views.install` (never in a bundle except Admin) | never | 401 |
| Every other gateway route | unchanged | **401**: the `matrix-os-api` audience is rejected outside `/api/v1` and `/ws/app-os` (deny by default) | unchanged | unchanged |

**Validation.**
- `bodyLimit`: 16 KB by default, 300 KB for `views.state.patch`, and 8 KB for the token routes, DELETE included.
- Inputs use strict Zod; outputs are projected.
- Path parameters use `SAFE_SLUG` and `ViewIdSchema`; computers use `MatrixComputerRuntimeSlotSchema` (at most 50).
- Git URLs are https on github.com, gitlab.com, codeberg.org or bitbucket.org only (exact host match, no userinfo, no port). The clone is shallow with no submodules, no LFS, `core.hooksPath=/dev/null`, `http.followRedirects=false` (a redirect off the allowlist is an SSRF path), `protocol.allow=never` with `protocol.https.allow=always`, and `GIT_TERMINAL_PROMPT=0`. It is killed at 60 s or 50 MB.
- Local install sources resolve with `resolveWithinHome` under `~/apps/` only; symlinks out of it are refused (`lstat`).
- Theme files are parsed with `ThemeFileSchema`. No strings reach CSS except validated hex. The watcher uses async `fs/promises` only and ignores symlinks out of `system/themes`.
- WebSocket frames on `/ws/app-os` from a token principal are validated with the 2732 frame schemas after JSON parsing, the same as app frames.
- CORS: `/api/v1` and `/api/tokens*` send no `Access-Control-Allow-Origin` except for the explicit Matrix origin allowlist; the platform's public `openapi.json` is the only cross-origin GET.

**Errors.**
- Fixed messages per code: 400 / 401 / 403 / 404 / 409 / 413 / 429 (`Retry-After`) / 503 / 504.
- Never leaked: Zod issues, paths, provider names or token prefixes beyond `last4`. Details are logged server-side.
- Errors map through one typed-error mapper per package (no raw `Response` thrown from helpers). A missing dependency (pool, platform URL, signing key) is 503, never 404.
- Client stores render only the S6 message table.

**Credentials.**
- `MATRIX_TOKEN` comes from the environment, never from argv.
- Each token embeds a CRC so secret scanners can detect it.
- Hashes are compared in constant time. Access JWTs live 5 minutes.

## Integration wiring

- **Gateway startup** (`server.ts`, one additive line each):
  - `createPublicApiRoutes({ dispatch, tokenAuth, auditLog })` is mounted before the global auth for `/api/v1/*` and the token path of `/ws/app-os`;
  - `ExternalActionLog.bootstrap()`, `OsViewSlotRepository.bootstrap()`;
  - `createThemeWatcher(homePath)` uses the existing `watcher.ts`;
  - `createFeatureGate({ env, platformInternalUrl, upgradeToken })` (F1), injected into every route factory that needs it;
  - `createRevokedTokenSet({ max: 10_000, ttlMs: 300_000 })`, `createViewWatchdog()`, `createInstallSweeper()` (15 min interval);
  - every new pool is added to the shutdown path.
- **Gateway shutdown, in order:** stop accepting `/api/v1` and token streams → send each token stream a `closing` frame and close it → clear the watchdog, sweeper, pruner and revocation-retry timers → close the theme watcher → destroy the pools WS-2 created.
- **Platform startup:** `ApiTokenRepository.bootstrap()`, `createApiTokenRoutes()`, `createPlatformPublicApiRoutes()`, and the `/mcp` verifier chain (OAuth, then `mtx_`). The revocation push is a `fetch` to each computer's gateway with `AbortSignal.timeout(5_000)`.
- **Config injection:** `MATRIX_PUBLIC_API`, `MATRIX_THIRD_PARTY_VIEWS`, `MATRIX_FLAGS`, `PLATFORM_INTERNAL_URL`, `UPGRADE_TOKEN` and the API JWT public key reach the gateway through `host.env`; the platform reads its signing key from its secret store. No placeholder defaults: a missing key makes the token routes answer 503.
- **Cross-package:**
  - Kernel and agents reach operations in process through `dispatchPublicOperation` (DI). There is no `globalThis`.
  - The CLI and MCP import `@matrix-os/client` only.
- **Consumes:**
  - from ENG-635: `APP_OS_OPERATIONS`, `AppOsTransport`, the grant store and `/ws/app-os`;
  - WS-1: `terminal.*` (herdr) operations;
  - WS-3: the per-computer store mounts `client.computer(slot)` and the picker;
  - WS-4: `agents.spawn|children|send|read|wait|stop`, `space.notes.*`, `agents.race.*`;
  - WS-5: `chats.*`;
  - WS-6: `rabbits.*`, `triggers.*`;
  - WS-7: brain MCP tools;
  - WS-8: `store.catalog.list({ kind })`, `store.catalog.killList()` (added to 2786 S-A1);
  - WS-9: `files.transfer`, `browser.tabs.open`;
  - WS-11: `factory.*`, `team.*`, `fleet.*`;
  - WS-15: `usage.summary` and the Settings nav slots;
  - WS-17: mobile mounts.

## Failure modes

- **Platform unreachable during exchange:** the client keeps its current JWT until it expires, then returns `unavailable`. Exchange times out at 5 s.
- **Revoke push fails:** retried 3 times with backoff; the 5-minute JWT TTL bounds it.
- **Audit write before a mutation fails:** the call is refused with `unavailable`. A row left `pending` after a crash shows as "result unknown".
- **Concurrent slot patches:** one wins; the other gets 409 with `latestRevision`, and the client rebases (as in `rebaseOsViewStatePatch`).
- **Install crash:** temporary clones live in `~/.cache/matrix/view-installs/<previewId>`. A symlink-safe sweeper runs every 15 minutes with a 10-minute TTL. The final move is an atomic rename.
- **Reconnect:** streams resume from their cursor. Token streams re-check scope and revocation on resume.
- **Offline CLI:** exit 6 with "Can't reach <computer>".
- **Flag snapshot unreachable:** the gateway keeps the last-known-good snapshot; a gateway that never fetched one treats every Studio v2 flag as off (F1).
- **Theme watcher error** (permissions, too many files): logged, the catalog keeps its last good list marked stale, and the watcher restarts with backoff (1 s → 60 s). `system/themes` holds at most 200 files; more are listed as "skipped: too many themes".
- **Catalog / kill list unreachable:** the gallery shows its degraded state; launch uses the cached kill list (≤ 24 h old); with no cache at all, sandboxed views still launch and the gap is logged (the env kill switch remains the emergency stop). This fail-open choice is open question 12.

## Resource management

- Token-path rate limits:
  - 120 calls per minute per token;
  - 10 open streams per token;
  - 30 exchanges per minute per token;
  - 20 token creations per day per owner;
  - 50 active tokens per owner.
- The gateway's revoked-id set holds at most 10k ids and evicts each after 5 minutes.
- Per-token rate-limit buckets live in a Map capped at 10k entries with LRU eviction and a 10-minute idle TTL. The token stream registry is capped at 10 per token and 1,000 total, and swept every 30 s by `lastTouched` (stale after 90 s without a heartbeat), not only on close.
- At most 2 warm view hosts. Views keep 64 slots and 256 KB each. The view watchdog registry is capped at the number of installed views (≤ 200).
- The flag snapshot cache holds one entry per owner on a gateway (one) and ≤ 10k on the platform (LRU).
- The audit log is pruned hourly to 90 days or 100k rows.
- `views.list` and `themes.list` return at most 200 each, and the activity log is paged at 50.
- MCP tool output is capped at 256 KB.
- **Third-party data flow:** installing from Git sends the computer's IP and the repo URL to that Git host. The Store gallery and kill list are fetched from the Matrix platform (WS-8). Nothing else leaves the computer; tokens and audit rows stay in Matrix-owned Postgres.

## Observability

- PostHog events (server-side where the action is server-side): `api_token_created {bundle, computerCount, expiryDays}`, `api_token_revoked {source: settings|activity|cli}`, `public_api_call` (sampled 1%, `{operation, result, transport: rest|mcp|cli}`), `public_api_denied` (unsampled), `view_switched {from, to, warm}`, `view_installed {tier, source}`, `view_crashed`, `theme_applied {source: builtin|file|app}`, `theme_rejected`, `mcp_server_failed {builtIn}`. No token names, URLs or paths in properties.
- SLO dashboard "WS-2 public API": exchange success ≥ 99.9%; `/api/v1` p95 adapter overhead; revocation propagation p99 ≤ 5 s; MCP server failure rate; view crash rate.

## Performance budgets (each a CI test that fails on regression)

| Budget | Measured by |
|---|---|
| SDK call overhead ≤ 2 ms p95 | `packages/client/bench/call.bench.ts` (vitest bench, ±20% gate) |
| `/api/v1` adapter overhead ≤ 3 ms p95 against a direct handler | `tests/public-api/adapter.bench.ts` against a real Hono app |
| Token exchange ≤ 150 ms p95 | `tests/platform/api-tokens.exchange.test.ts` (real Postgres, 200 runs) |
| MCP tool overhead ≤ 50 ms p95 | stdio harness `tests/mcp/overhead.test.ts` |
| `matrix computers ls --json` ≤ 400 ms without network; `--help` ≤ 150 ms | `tests/cli/startup-budget.test.ts` |
| View switch ≤ 100 ms warm (built-in and sandboxed); sandboxed cold ≤ 1.5 s; picker input-to-paint ≤ 50 ms | Playwright traces, Web Desktop and Electron |
| Theme file visible ≤ 2 s; apply ≤ 16 ms | e2e E7 + a performance mark |
| `@matrix-os/client` core ≤ 20 KB gz | size-limit check |
| 22.3 list at 60 fps with 10k rows | virtualised; Playwright FPS trace |
| Revocation visible on a live gateway ≤ 5 s p99 | `tests/public-api/revocation.test.ts` (real platform + gateway processes, 50 runs) |

All budgets run in a required `perf` CI lane on the dedicated `matrix-ci` runner (shared runners are too noisy for ms budgets). Each test fails on a budget miss and on zero samples. Playwright budgets run on Web Desktop and Electron Desktop.

## Surface matrix

| Capability | Web Canvas | Web Desktop | Electron Desktop | Web Mobile | Native Mobile |
|---|---|---|---|---|---|
| Connect your agent, tokens, activity (22.x) | pass | pass | pass | pass (shared component, WS-17 mount) | pass (WS-17, same contracts) |
| MCP & connectors (12.1, 3g.19) | pass | pass | pass | read-only status | read-only status |
| View picker, Views & plugins, sandboxed views, skins (51) | pass | pass | pass | **N/A** | **N/A** |
| Data themes, mode, accent (3g.13) | pass | pass | pass | pass | base, accent and light/dark only |
| Wallpaper (3g.13) | pass | pass | pass | **N/A** | **N/A** |
| Default view (3g.13 Layout) | pass | pass | pass | **N/A** | **N/A** |
| Material "Rex material" (3g.13) | **N/A** | **N/A** | macOS only (open question 8) | **N/A** | **N/A** |
| Settings · CLI (3g.10) | pass, no version badge | pass, no version badge | pass, with "Installed <version>" | **N/A** | **N/A** |
| ⌘K commands for WS-2 actions | pass | pass | pass | **N/A** (no ⌘K) | **N/A** (no ⌘K) |
| CLI / MCP / REST | terminal and agent clients; no surface |

**Recorded parity exceptions (each needs reviewer approval in the PR):**
- The mobile shells are single-pane launchers without window chrome, so views, skins, wallpaper and the default view have nothing to replace there (WS-17 owns mobile chrome).
- Native Mobile has no CSS token layer for full palettes.
- The routed browser is Electron-only (program decision); views read `capabilities.routedBrowser`.
- The CLI version badge needs a local process probe, which only Electron's main process can run.
- Mobile has no ⌘K palette; the same actions are reachable from Settings.
- Material is macOS Electron only by Figma copy ("Web and Windows stay flat").

## Acceptance: journey e2e tests

Each row names the actor and start state, the durable outcome, the failure/recovery it covers, the authority boundary, and the surfaces and lane (per `docs/dev/testing-effectiveness.md`). "PR" = deterministic e2e in PR qualification against a real gateway, platform and Postgres; "preview" = scoped lane on a preview VPS; "Mac" = Electron Desktop on the Mac runner. Every lane fails on zero executed tests.

| Test | Frames | Pass (durable outcome) | Failure / authority covered | Surfaces · lane |
|---|---|---|---|---|
| E1 External agent drives Matrix | 22.1-22.4 | Owner creates a Terminals + Chats-and-agents token on build-server. A scripted MCP client over `matrix mcp` lists computers, opens a terminal, starts an agent and reads output. 22.3 shows 4 rows under that token; the new tab shows "Opened by …" (K8). | After revoke the next call is 401 within 5 s and the open stream closes | Web Desktop, Electron Desktop · PR + Mac |
| E2 Scope and computer limits | 22.2, 22.3 | — | The same token on Main computer and `apps.write` are refused; denied rows persist and show in 22.3; a token-authenticated `tokens.create` is 403; the token on `/api/chats` is 401 | Web Desktop · PR |
| E3 Picker and switch | 21.6, 8.4 | Built-ins come first. Studio→Desktop→Studio keeps chat and terminal ids, within 100 ms warm, and the choice survives reload per surface | Reload mid-switch restores the last committed view | Web Desktop, Web Canvas, Electron Desktop · PR + Mac |
| E4 Sandboxed install | 21.3, 21.4 | Agents-first installs from a local Git fixture with `terminals.control` unticked, pinned to its SHA; it lists agents | A send is denied and audited with its view id; a redirecting Git URL is refused | Web Desktop, Electron Desktop · PR + Mac |
| E5 Manage views | 21.2 | Disable/enable persists across reload | Revoking a scope closes the stream within 5 s; uninstall then Undo restores it; a crash falls back to Studio with a toast; 3 crashes → `crashed` | Web Desktop, Electron Desktop · PR + Mac |
| E6 Same session, two views | 21.8 | XP Classic shows the same chat and terminal ids as Studio | §10 import boundary is clean on `packages/ui/src/views/xp-classic` | Web Desktop, Electron Desktop · PR + Mac |
| E7 Themes | 3g.13 | A dropped file appears within 2 s with "File"; apply survives reload and a gateway restart | A low-contrast file is rejected with its ratio; deleting the applied file falls back to Matrix with a toast; a symlink out of `system/themes` is ignored | Web Canvas, Web Desktop, Electron Desktop, Web Mobile · PR + Mac; Native Mobile (mode/accent) · WS-17 device lane |
| E8 Build your own view | 21.7 | Agent scaffold, then preview, then install | Cancel at the 21.4 dialog installs nothing | Web Desktop · haiku lane (cost-bounded) |
| E9 CLI parity | 39.1, 39.2, 3g.10 | Parity test, plus `computers ls`, `tokens create/ls/revoke`, `views ls/install`, `theme set` | Exit codes 3 (no profile), 4, 5, 6 (offline computer) | CLI · PR (real gateway) + preview |
| E10 Spawn verbs | 39.5 | spawn/children/send/read/wait/notes/stop over CLI and MCP produce the same children Studio shows | `wait` returns `needs-you` on an approval; there is no approve tool and a direct call is refused | CLI + MCP · PR |
| E11 Race and browser CLI | 39.3, 39.4 | Same race id and tab as Studio | `--pick` on a finished race only; `--via` an offline computer → exit 6 | CLI · preview (needs 2 computers) |
| E12 MCP status | 12.1, 3g.19 | Built-ins live with tool counts | A failing server retries 3 times, then shows the redacted log and Retry; its tools are unavailable to agents | Web Desktop, Electron Desktop · PR |
| E13 Org brain token | B3 | A space-limited token answers from its space | It cannot read other spaces; a user-audience token on `/mcp/org/:slug` is 401 (with WS-7) | MCP · PR |
| E14 Kill switch | — | Renderers keep working | With `MATRIX_PUBLIC_API=off` or the flag off, exchange and `/api/v1` answer 503, and Connect your agent shows its disabled state | Web Desktop, Electron Desktop · PR |
| E15 Old host bundle | — | — | A computer on the previous bundle answers `unavailable: update this computer`; the rest of the page renders | Web Desktop · preview |

## Dead code removed (evidence)

- `packages/gateway/src/server/route-inventory.ts`: on `main` its only importer is `tests/gateway/route-inventory.test.ts`. Superseded by the App OS route-coverage test (#3949). Delete after #3949 lands **and** after 2783 stops registering its route groups there (2783 spec, "Integration wiring", plans to add entries); until then it stays.
- `GET /api/theme` (`packages/gateway/src/server/home-utility-routes.ts:123-130`): uses sync `existsSync`/`readFileSync` in a handler, has an unguarded `JSON.parse`, and returns 404 for misconfiguration. No client caller (grep: tests only). Replaced by `themes.active`.
- `packages/cli/src/commands/app-publish.ts`: only its test imports it.
- `packages/cli/src/index.ts` `PUBLISHED_CLI_COMMANDS`: a hand-kept list that has drifted (it lacks `chats`, `agent`, `mcp`, `preview`, `upload`, `download`, `setup`, `core`). Replaced by the generated command list. The root `bin/matrixos.ts:18` imports `resolvePublishedCliRedirect` from it and switches to the generated list. `tests/cli/run.test.ts:17` and `tests/cli/unified-command-tree.test.ts:3` move to the generated list in the same PR (retained coverage, not deleted).
- `packages/sync-client/src/mcp/schemas.ts` and the 25 hand-written tool names: kept as aliases for one CLI minor release, then removed.
- `Theme.style` `winxp|win11` (`useTheme.ts:20`), `DesignPicker.tsx` (291 LOC) and the shell XP/Win11 chrome files, including `os-session/Win11LockScreen.tsx` (moved to `packages/ui/src/views/*`, then the shell copies are deleted).

## Risks and open questions for Hamed

1. **ENG-635 stack (#3948-#3957) is open.** WS-2 L1 needs #3948 (contracts) on `main`, and the gateway adapter needs #3950 and #3952. Recommendation: land #3948-#3953 first, in wave 0. Otherwise WS-2 forks the registry, which this spec forbids.
2. **Scope names.** Figma shows `agents:read`, `terminals:send`, `windows:open`. The registry uses 2732 names (`terminal.control`, `desktop.windows`). Proposal: registry names are canonical and Figma copy is illustrative. Figma's 22.3 rows show `computers.list`, `terminals.open`, `agents.start`, `terminals.read`, `apps.list`, `settings.update`; the built log shows registry names (`terminal.tabs.list`, …). Other specs' colon scope names map by A5.
3. **17.6 plugin contributions** (status items, panels, commands) are post-launch, WS-2 owner. Confirm.
4. **`matrix policy` / `matrix secrets`** (Figma 28.2, 29.1) have no owning workstream in the program table. Proposal: WS-4.
5. **2732 project 6** (imported-app approvals) is delivered by WS-2 for views only. General imported apps stay with WS-8.
6. **Admin tokens** can list and revoke tokens but never create them. Confirm that this matches "Admin · Apps, settings, members and tokens" in 22.2.
7. **Built-in theme list.** Figma shows Matrix, Paper, Midnight, Forest, Sunset; `main` ships 11 others (one-dark, dracula, nord, …). Proposal: add the 4 new ones as built-ins, keep the 11 valid (users who chose them keep them) under "More themes", and retire none in v1. Confirm, or name the ones to retire (retired ids fall back to Matrix, as `RETIRED_THEME_IDS` does today).
8. **"Rex material" (3g.13 Material block).** In 21.5 it is a third-party trusted view by Rexhaus; in 3g.13 it is an Appearance toggle, "macOS Electron only". With the trusted tier deferred, a sandboxed view cannot set window vibrancy. Proposal: ship it as a first-party Electron Desktop material setting (renamed "Translucent sidebar"), macOS only, owned by WS-3. Alternative: defer with the trusted tier.
9. **View shortcuts.** 8.4 shows ⌃⌘1-3 (Desktop, Canvas, Studio); 6.1 shows ⌘⌥1-3. Pick one; this spec uses 8.4.
10. **One spawn verb.** 2772 plans `matrix shell spawn`; 39.5 and 2782 CLI-1 use `matrix spawn`. Proposal: `matrix spawn` only, generated here from WS-4's operations; 2772 drops `shell spawn` or makes it an alias.
11. **CLI behaviour settings (3g.10).** "Open links from the CLI in Studio" and "Shell integration" are per device. Proposal: stored on the device (Electron preferences; the CLI profile file on Web), not in the owner's home. Confirm.
12. **Kill list when it cannot be fetched and nothing is cached.** Proposal: fail open (launch, log) because views are sandboxed and the env switch exists. Alternative: fail closed (no sandboxed view launches until the list is fetched once), safer but a platform outage then disables every installed view.


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Added to Produces:** platform streams `client.subscribe(name, { after })` with the S5 rules (A4; for WS-8 review/org delivery, WS-11 org events, WS-15 lifecycle and WS-16 waitlist; this answers 2786 Q15 without a 30 s poll); the `MatrixOS.features` bridge snapshot, a read-only projection of `client.flags` for sandboxed default apps (A2; WS-10 HOME-1); the program flag registry `STUDIO_V2_FLAGS` in `packages/contracts/src/public-api/flags.ts` (A1; one umbrella flag per workstream, listed in `interfaces.md`); the manifest field `availability: { flag }` in `manifest-schema.ts` (contract PR before WS-9 A4).
- **Renamed (consumed):** WS-8's `store.listings.list({kind})` and `store.killList` are `store.catalog.list({ kind })` and `store.catalog.killList()` (added to 2786 S-A1).
- **Ownership:** WS-2 owns all of `packages/sync-client/src/cli/**` (except WS-16's `local-chat-*`), `manifest-schema.ts`, `shell/src/lib/os-bridge.ts`, `home/apps/_shared/matrix-os.d.ts` and `sync-client/src/auth/oauth.ts`. Q10 answered: `matrix spawn` is the one verb; `matrix shell spawn` is a one-release alias. Coordination part of Q4 answered: `matrix policy` belongs to WS-4 (post-launch), `matrix secrets` to the WS-11 vault operations. The dev-build flag overrides (`MATRIX_FLAGS`) are WS-2's (2781 Q9).
- **Moved to Hamed:** Q1 (land ENG-635 in Wave 0), scope names are canonical in dot form (decided here, not a question), built-in themes, Rex material, view shortcuts, kill-list fail mode, admin tokens, 17.6 plugins.

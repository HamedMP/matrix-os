# 2773 plan: WS-2 public API, SDK, tokens, MCP, CLI parity, views and themes

- Spec: [spec.md](./spec.md). Ticket: ENG-758 (parent ENG-756). Every layer links ENG-758 and its native stack.
- Flags:
  - every layer is gated by `studio_v2` + `studio_v2_api`;
  - server kill switches: platform `ServerFeatureFlags` key `studio_v2_api` (token exchange and creation), host env `MATRIX_PUBLIC_API=off` (the gateway `/api/v1` answers 503) and host env `MATRIX_THIRD_PARTY_VIEWS=off` (no sandboxed view installs or launches; built-in and first-party views keep working). All are read through `featureGate` (spec F1).
- Rollback is a flag flip, and no layer changes an existing route's behaviour while the flag is off. One exception: the deny-by-default for the `matrix-os-api` audience is always on, because it only rejects a credential type that did not exist before.
- Worktree: `../matrix-os-ws2-public-api` (`git worktree add -b ws2/<layer> ../matrix-os-ws2-public-api origin/main`).
- Three native stacks, each ≤ 6 layers. Each PR stays within 50 files and 3,000 additions.

## Preconditions

1. **ENG-635 App OS stack:**
   - #3948 (contracts, registry, scopes) and #3949 (route coverage) are merged before A1;
   - #3950 (calls) and #3951 (approval end, terminal session; #3952's base) before A3; #3952/#3953 (streams, limits) before A3's stream-close test and A2's resume test;
   - #3954/#3955 (Web and Electron hosts) before B5. #3956 (Native Mobile hosts) and #3957 (example) are not WS-2 preconditions.
   - All of #3948-#3957 are open on 2026-12-07 (base `main` for #3948).
   - The coordinator owns this ordering. If the stack slips, A1 is still built on `main` after #3948. No layer copies the registry.
2. **WS-3 L1** (`packages/ui` tokens and primitives) before any WS-2 UI layer that uses new primitives. A layer that needs a missing primitive adds it to `packages/ui` first, inside WS-2 paths.

## Ownership

**Owned exclusively by WS-2:**
- `packages/client/{package.json,tsconfig.json,openapi/**,bench/**}` and `packages/client/src/*.ts` (core, transports, errors, connection, flags, computers, views, themes, tokens, generated namespaces). **Not** the domain subfolders `packages/client/src/{terminals,agents,chat,memory,rabbits,brain}/**`, which belong to WS-1, WS-4, WS-5, WS-6 and WS-7 (spec S7); each adds one export line to `src/index.ts` and `package.json`.
- `packages/contracts/src/public-api/**`, `packages/contracts/src/view-registry.ts`, `packages/contracts/src/theme-file.ts`, `packages/contracts/src/cli-map.ts`
- `packages/gateway/src/public-api/**`, `packages/gateway/src/views/**`, `packages/gateway/src/themes/**`
- `packages/platform/src/api-tokens/**`, `packages/platform/src/public-api/**`
- `packages/sync-client/src/mcp/**`, `packages/sync-client/src/cli/api-commands/**`, `packages/sync-client/src/cli/commands/{mcp,computers,tokens,views,theme,spawn}.ts`
- `packages/ui/src/{connect-agent,views-plugins,view-picker,theme-gallery,mcp-settings}/**`, `packages/ui/src/views/{xp-classic,win11}/**`
- `scripts/review/check-view-imports.mjs`, `scripts/review/view-import-baseline.json`, `scripts/gen-openapi.mjs`
- `examples/views/agents-first/**`, `skills/matrix/build-matrix-view/**`
- The shell skin files being moved or deleted: `shell/src/components/taskbar/{WindowsTaskbar,Win11Taskbar,taskbar-shared}.tsx`, `shell/src/components/window/{DesignCaptionButtons,DesignTitleBarChrome,title-bar-variant}.ts(x)`, `shell/src/components/file-browser/{XpExplorer,xp-icons}.tsx`, `shell/src/components/os-session/**` (`XpSessionOverlays`, `Win11LockScreen`, `OsBootScreen`, `OsSessionHost`, `os-session-store`, `os-session-utils`, `os-session.css`), `shell/src/components/desktop/XpDesktopIcons.tsx`, `shell/src/components/settings/DesignPicker.tsx`, `shell/src/hooks/useTheme.ts`
- `packages/cli/**` (deleted or replaced in A6) and its importers `bin/matrixos.ts`, `tests/cli/{run,unified-command-tree,app-publish}.test.ts`
- `packages/gateway/src/public-api/{feature-gate,define-route}.ts`, `packages/platform/src/public-api/feature-gate.ts`
- Tests: `tests/client/**`, `tests/public-api/**`, `tests/platform/{api-tokens,mcp-token-auth,org-mcp-tokens,public-api-computers}*`, `tests/views/**`, `tests/themes/**`, `tests/mcp/**`, `tests/review/view-import-boundary*`, `tests/ui/{connect-agent,activity-log,mcp-failure-card,view-picker,views-plugins,theme-gallery,cli-settings,xp-classic-view,win11-view}*`, `tests/cli/{api-commands,cli-map-parity,startup-budget,json-snapshot}*`, `tests/e2e/studio-v2/ws2-*.spec.ts`

**Shared files, additive edits only:**
- `packages/contracts/src/index.ts` and `packages/contracts/package.json` (subpath exports);
- `packages/contracts/src/app-os/{scopes,operations,protocol}.ts`: additive scopes, operations and `target: "platform"`, as WS-2 contract PRs coordinated with the ENG-635 owner;
- `packages/gateway/src/server.ts` (mount lines), `packages/gateway/src/app-runtime/manifest-schema.ts` (`contributes`);
- `packages/platform/src/platform-startup.ts`, `packages/platform/src/mcp-routes.ts` (verifier chain), `packages/platform/src/mcp-runtime-context.ts` (scope claim);
- `packages/sync-client/src/cli/index.ts` (subcommand entries);
- `scripts/review/check-patterns.sh` (§10 line);
- Settings registries: `shell/src/components/Settings.tsx` section list, `desktop/src/renderer/src/features/settings/SettingsView.tsx` (WS-15 owns the nav; WS-2 adds sections);
- `shell/src/components/Desktop.tsx` and `canvas/CanvasWindow.tsx`: replace `winxp/win11` branches with a view-host call. Coordinate with WS-9.
- WS-3 owns `shell/src/stores/desktop-mode.ts` and `desktop/src/renderer/src/stores/native-desktop-mode.ts`. WS-2 provides `ViewIdSchema` and `normalizeViewId`; WS-3 switches the stores.
- `packages/brand/src/themes/{preferences,index}.ts`: additive only (B2: `normalizeAppearance` accepts `file:`/`app:` ids, the four new built-ins, `accent`). Coordinate with WS-3 (dark tokens).
- `packages/gateway/src/request-principal.ts`: one additive `PrincipalSource` (`"api-token"`) and its guard (A3).
- `packages/kernel/**` MCP wiring: one `registerCoreMcpServers(deps)` call site (A5), coordinated with WS-5.
- WS-3's ⌘K command registry: one registration per WS-2 command (spec "Keyboard-first").

**Cross-workstream conflicts this plan resolves (recorded for the coordinator):**
- 39.5 / 39.3 CLI and MCP: 2782 CLI-1..3 and this plan's C2 describe the same commands. WS-4 owns the operations and their behaviour; WS-2 owns the generated commands and tools (C2). WS-4 does not add CLI files.
- 2772 `matrix shell spawn` duplicates `matrix spawn` (spec open question 10).
- 2783 plans entries in `route-inventory.ts`, which C6 would delete; C6 waits for 2783 to move to the route-coverage test.
- `/mcp/org/:orgSlug`: WS-7 owns the route (`packages/platform/src/brain-mcp/route.ts`); WS-2 owns only `createScopedMcpEndpoint` and the org tokens (C6).

## Stack A: `ws2-api` (wave 0 → 1)

### A1 · feat(api): public operation bindings, OpenAPI and the `@matrix-os/client` core (wave 0)
- **Files:**
  - `packages/contracts/src/public-api/{bindings,index}.ts`; additive `system.describe` and `target: "platform"` in `app-os/operations.ts`;
  - `packages/gateway/src/public-api/{routes,adapter,openapi,errors,define-route,feature-gate}.ts`, plus the mount in `server.ts`; `packages/platform/src/public-api/feature-gate.ts`;
  - `packages/client/{package.json,tsconfig.json,src/{index,client,transport-http,errors,namespaces,connection,flags}.ts,openapi/matrix-os.v1.json,bench/call.bench.ts}`;
  - `scripts/gen-openapi.mjs`;
  - `packages/sync-client/src/cli/commands/api.ts` (`matrix api describe|openapi`).
- **Failing tests first:**
  - `tests/public-api/bindings.test.ts`: every binding names a real operation; a `stable` operation without `cli` needs `cliExempt`; duplicate CLI/MCP names fail; there is at least one binding;
  - `tests/public-api/openapi.test.ts`: the generated paths equal the bindings plus `defineApiRoute` paths and are > 0; the checked-in artifact is not stale; no `.passthrough` schema;
  - `tests/public-api/adapter.test.ts`: real Hono app; strict input rejected 400 with a fixed message (no Zod issues in the body); output projected (an extra internal field never leaks); `bodyLimit` 413 on POST and DELETE; a missing dependency is 503, not 404;
  - `tests/public-api/define-route.test.ts`: a `defineApiRoute` REST path and `/api/v1/<op>` reject the same bad input with the same code and write the same audit row;
  - `tests/public-api/feature-gate.test.ts`: env kill switch beats the platform snapshot; platform timeout keeps last-known-good; never fetched → off; off → 503 `unavailable`;
  - `tests/client/http-transport.test.ts`: real adapter in process; deadline → `timeout`; abort cancels; an unknown server error code renders the generic S6 message;
  - `tests/client/connection.test.ts`: no `reconnecting` before 800 ms, `offline` at 5 s.
- **Acceptance:** `matrix api describe --json` against a local gateway lists operations and flags. The OpenAPI artifact validates with an OpenAPI 3.1 validator. Benchmark budgets: SDK ≤ 2 ms, adapter ≤ 3 ms (perf lane).
- **Figma:** none (foundation; the slice is `matrix api describe` end to end). **Depends on:** ENG-635 #3948. **Produces:** `createMatrixClient`, `featureGate`, `client.flags`, `defineApiRoute`, the binding format and the `packages/client/src/<domain>/` slot (spec "Interfaces").

### A2 · feat(api): computers on the client and the view import boundary (wave 0)
- **Files:**
  - `platform` operations `computers.list|get` in `packages/platform/src/public-api/{routes,computers}.ts` (projecting `projectComputer` from `computer-routes.ts`);
  - `packages/client/src/{computers,computer-client,subscribe}.ts` (S5 cursor resume and `resync_required`);
  - `packages/sync-client/src/cli/commands/computers.ts` (`ls|open`; `add|rm` call the existing 2707 enrollment routes);
  - `scripts/review/check-view-imports.mjs`, `view-import-baseline.json` (generated from current `main`), and the `check-patterns.sh` §10 line.
- **Failing tests first:**
  - `tests/review/view-import-boundary.test.ts`: real script on fixture trees. A store import, `fetch("/api/…")` and `ipc-contract` in strict paths fail; a ratchet count increase fails and a decrease passes; an empty strict set fails (vacuous pass).
  - `tests/client/subscribe-resume.test.ts`: real `/ws/app-os` from #3952 in process; drop the socket mid-stream, resume from the cursor with no gap and no duplicate; a cursor older than the window gets `resync_required` and one snapshot refetch.
  - `tests/platform/public-api-computers.test.ts`: real Postgres. An owner sees only their computers; at most 50; cursor paging.
  - `tests/cli/api-commands/computers.test.ts`: `--json` equals the operation output; exit code 3 without a profile.
- **Acceptance:** `bun run check:patterns` runs §10. `matrix computers ls` lists cloud, owned and This computer rows with `kind` and status. `client.computer(slot)` routes to that computer's gateway.
- **Figma:** 39.2 row "matrix computers" (3152:111414). **Produces for WS-3:** `client.computers.list`, `client.computer(slot)`, `client.capabilities`, the S5 subscribe convention. **Depends on:** A1; #3952/#3953 for the resume test (until they land, the test runs against the #3950 call path and the resume case is marked pending in the PR, never skipped silently).

### A3 · feat(tokens): scoped, expiring tokens with deny-by-default gateway auth (wave 1)
- **Files:**
  - `packages/contracts/src/public-api/tokens.ts` (`ApiTokenSchema`, `TOKEN_SCOPE_BUNDLES`) and additive scopes in `app-os/scopes.ts`;
  - `packages/platform/src/api-tokens/{database,repository,routes,exchange,secret}.ts` and startup mount;
  - `packages/gateway/src/public-api/{token-auth,external-action-log,rate-limit}.ts`, the `api-token` principal source in `request-principal.ts`, and the `server.ts` mount;
  - `createdBy` token provenance on dispatched calls (K8; WS-1/WS-4/WS-5 render it);
  - `packages/client/src/transport-token.ts`;
  - `packages/ui/src/connect-agent/{ConnectAgentSection,TokenList,NewTokenDialog,AgentConfigSnippets}.tsx` and Settings section entries (shell and desktop);
  - `packages/sync-client/src/cli/commands/tokens.ts`.
- **Failing tests first:**
  - `tests/platform/api-tokens.test.ts` (independent PG connections): creation needs an interactive session, and a token-authenticated create returns 403; expiry 1-365; 51 concurrent creates leave exactly 50 active (no TOCTOU); the hash is stored, never plain text; concurrent revokes give one winner and one event row;
  - `tests/platform/api-tokens.exchange.test.ts`: the JWT has `aud=matrix-os-api`, `scp` and `tid`; revoked or expired → 401; p95 ≤ 150 ms;
  - `tests/public-api/token-auth.test.ts`: an api-audience JWT on `/api/chats` → 401 (deny by default, through the real `requireRequestPrincipal`); a wrong computer → `denied`; a missing scope → `denied` and audited; every `*.approve` scope is never granted; the rate-limit Map stays ≤ its cap under 20k distinct token ids;
  - `tests/ui/connect-agent.test.tsx`: real component with the real derivation; the secret is shown once; defaults Read-only, 1 computer, 30 days; an expired row reads "expired <date>"; a failed create keeps the inputs.
- **Acceptance:** create a token in Settings (Web Desktop, Web Canvas, Electron) and call `/api/v1/terminal.tabs.list` with curl. A call out of scope is refused and logged.
- **Figma:** 22.1 (3117:66816), 22.2 (3117:67210). **Depends on:** ENG-635 #3950.

### A4 · feat(tokens): external agent activity, revocation push and tokens on hosted MCP (wave 1)
- **Files:**
  - `packages/gateway/src/public-api/{activity-routes,revocation}.ts` (internal `POST /api/internal/api-tokens/revoked`, revoked-id set capped at 10k with TTL, stream close);
  - `packages/platform/src/api-tokens/revocation-push.ts`;
  - `packages/platform/src/mcp-routes.ts` verifier chain and `mcp-runtime-context.ts` scope claim (replacing the unscoped `issueSyncJwt` at `:54`);
  - `packages/platform/src/api-tokens/verify.ts` (`verifyScopedToken`, consumed by WS-7);
  - `packages/ui/src/connect-agent/ActivityLog.tsx` (virtualised);
  - `tokens.activity` fan-out in `packages/client/src/tokens.ts`.
- **Failing tests first:**
  - `tests/public-api/revocation.test.ts`: real platform and gateway processes; after a push, the next call is 401 and the open `/ws/app-os` stream closes within 5 s (p99 over 50 runs, perf lane); with the push dropped, 401 after TTL (fake clock); the push `fetch` aborts at 5 s; shutdown drains token streams with a `closing` frame;
  - `tests/platform/mcp-token-auth.test.ts`: `/mcp` with `mtx_` works, and the minted runtime JWT carries `scp` (it was unscoped before; regression red/green recorded);
  - `tests/ui/activity-log.test.tsx`: denied rows render; the empty state never says "all good"; an offline computer shows a stale row without blanking.
- **Acceptance:** E2 passes. 22.3 shows ok and denied rows across 2 computers on a preview VPS.
- **Figma:** 22.3 (3117:67662).

### A5 · feat(mcp): `matrix mcp` generated from the registry, plus Core MCP status (wave 1)
- **Files:**
  - `packages/sync-client/src/mcp/{server,tools-from-registry,bounded-streams,legacy-aliases}.ts` (the rewrite);
  - `cli/commands/mcp.ts` (default subcommand, `MATRIX_TOKEN`);
  - gateway `mcp.servers.list|retry` in `packages/gateway/src/public-api/mcp-servers.ts`, reading existing custom-MCP state, with the 3-try backoff (M6);
  - `registerCoreMcpServers(deps)` (built-in servers from `mcp.server` bindings) and its one kernel call site;
  - `packages/ui/src/mcp-settings/{CoreMcpServers,McpServerFailureCard}.tsx`, reusing `packages/ui/src/McpServerDiagnostics.tsx` and the desktop `features/plugins/McpServersSection.tsx` mount.
- **Failing tests first:**
  - `tests/mcp/registry-tools.test.ts`: a real MCP SDK client over stdio; tools are filtered by scope; names map `.`→`_` unless `mcp.name` is set; `wait` is capped at 600 s; output ≤ 256 KB; the 25 legacy names (`list_computers` … `get_chat`) still work as aliases;
  - `tests/mcp/overhead.test.ts`: p95 ≤ 50 ms;
  - `tests/ui/mcp-failure-card.test.tsx`: redacted log lines (a planted `sk-…` and `/home/…` path never render); a failed server shows "unavailable", not "0 tools"; Retry calls `mcp.servers.retry`.
- **Acceptance:** E1 (22.4) passes with a scripted client. E12 passes.
- **Figma:** 22.4 (3117:68039), 12.1 (3077:28359), 3g.19 (3062:18339).

### A6 · feat(cli): registry-driven commands and the CLI map parity test (wave 1)
- **Files:**
  - `packages/contracts/src/cli-map.ts` (every 39.1/39.2 row with frames, status and owner);
  - `packages/sync-client/src/cli/api-commands/{builder,output,exit-codes}.ts`;
  - `packages/sync-client/src/cli/index.ts` entries;
  - delete `packages/cli/**` and point `bin/matrixos.ts:18` at the generated command list; move `tests/cli/{run,unified-command-tree}.test.ts` to the generated list (retained coverage) and delete `tests/cli/app-publish.test.ts` with the module it tests (its only importer; the gateway `app-publish` path keeps `tests/gateway/app-publish.test.ts`);
  - `packages/ui/src/connect-agent/CliSettings.tsx` (3g.10: install and run commands, Behaviour toggles, signed-in profile) and the Electron main-process `matrix --version` probe (2 s timeout).
- **Failing tests first:**
  - `tests/cli/cli-map-parity.test.ts`: every `shipped`/`partial` row resolves and `--help` exits 0; every `missing` row has an owner and a blocking operation; ≥ 1 command per shipped group; zero rows fails;
  - `tests/cli/startup-budget.test.ts`: `--help` ≤ 150 ms; `computers ls --json` ≤ 400 ms against a fake server;
  - `tests/cli/json-snapshot.test.ts`: the `stable` output schema is unchanged;
  - `tests/ui/cli-settings.test.tsx`: Electron shows "Installed <version>"; Web shows no badge; a probe timeout shows no badge, never an error.
- **Acceptance:** E9 (partial: computers, tokens). 3g.10 matches the frame on Web Desktop and Electron Desktop.
- **Figma:** 39.1 (3152:111280), 39.2 (3152:111414), 3g.10 (3049:14058).
- **Dead code:** `packages/cli/src/index.ts`, `packages/cli/src/commands/app-publish.ts` and its test.

## Stack B: `ws2-views-themes` (wave 1 → 2)

### B1 · feat(views): open view registry, state slots and the view picker (wave 1)
- **Files:**
  - `packages/contracts/src/view-registry.ts` and operations `views.list|state.get|state.patch|enable|disable` plus `views.events`;
  - `packages/gateway/src/views/{registry,slot-repository,routes}.ts`;
  - `packages/client/src/views.ts`;
  - `packages/ui/src/view-picker/{ViewPicker,ViewPickerRow}.tsx`;
  - `packages/ui/src/views-plugins/InstalledViews.tsx` (built-ins only);
  - `packages/sync-client/src/cli/commands/views.ts` (`ls`).
- **Failing tests first:**
  - `tests/views/slot-repository.test.ts`: two PG connections; a stale revision → 409 (enforced in the `ON CONFLICT … WHERE revision` statement); > 256 KB → 413; 65 concurrent inserts leave 64 slots;
  - `tests/views/registry.test.ts`: built-ins first; a manifest with a malformed `contributes` is excluded with a reason;
  - `tests/ui/view-picker.test.tsx`: no skeleton before 150 ms; tier badges; keyboard order; hover pre-warm after 120 ms intent with ≤ 2 warm hosts; overshoot keeps the popover open for 300 ms; "Build your own view…" and "Manage views" rows;
  - Playwright `ws2-view-switch.spec.ts`: Studio↔Desktop keeps chat and terminal ids within ≤ 100 ms warm; picker input-to-paint ≤ 50 ms (Web Desktop, Web Canvas and Electron).
- **Acceptance:** E3. ⌘K "Switch view…" works on all three desktop surfaces.
- **Figma:** 21.6 (3115:65316), 21.2 (3115:64000), 8.4 (3064:19635) shortcuts.
- **Produces for WS-3:** `ViewIdSchema`, `normalizeViewId`, `<ViewPicker>`, `client.views.*`.

### B2 · feat(themes): themes as data with contrast checks and live discovery (wave 1)
- **Files:**
  - `packages/contracts/src/theme-file.ts`;
  - `packages/gateway/src/themes/{catalog,watcher,routes,apply}.ts`;
  - `packages/client/src/themes.ts`;
  - `packages/ui/src/theme-gallery/{ThemeGallery,ThemeTile,RejectedThemeRow}.tsx`;
  - the Appearance blocks WS-2 owns (spec T5: Mode, Themes, Custom themes, Accent, Wallpaper wiring, Live preview);
  - `packages/brand/src/themes/{preferences,index}.ts` additive: `file:`/`app:` ids pass `normalizeAppearance`, Paper/Midnight/Forest/Sunset added, `accent`;
  - `shell/src/hooks/useTheme.ts` reads through the SDK;
  - `cli/commands/theme.ts`;
  - delete `GET /api/theme` (`home-utility-routes.ts:123-130`).
- **Failing tests first:**
  - `tests/themes/theme-file.test.ts`: `url(`, non-hex values and a 65 KB file are rejected; the zero-pairs case is rejected; the 4.49:1 boundary is rejected;
  - `tests/themes/watcher.test.ts`: a real file drop is listed within 2 s; deletion removes it; a symlink out of `system/themes` is ignored;
  - `tests/themes/apply.test.ts`: revision-checked atomic write to `system/theme.json`; an old file with `style` still loads (backward compatibility with the previous bundle); an applied `file:` id survives `normalizeAppearance` (red today: `preferences.ts:13` resets it to `matrix`); a deleted applied theme falls back to Matrix with a toast; each of the 11 existing ids still applies;
  - `tests/e2e/api/settings-persistence.e2e.test.ts` (`:59`, `:70`) is moved off `/api/theme` to `themes.active`, keeping its two assertions.
- **Acceptance:** E7 on Web Canvas, Web Desktop, Electron and Web Mobile; Native Mobile mode/accent through WS-17.
- **Figma:** 3g.13 (3050:12976), pointer 21.1 (3181:123606), pointer 3g.13 moved (3181:123622).

### B3 · refactor(views): XP Classic as a first-party view on Web and Electron (wave 2)
- **Files:** move the XP chrome into `packages/ui/src/views/xp-classic/**` (taskbar, title bar, caption buttons, explorer, icons, session overlays, boot screen), using only `@matrix-os/client`, `packages/ui` and `brand`. Register `view:matrix.xp-classic`, and add the view-host branch in `Desktop.tsx`, `CanvasWindow.tsx` and the Electron view host.
- **Failing tests first:**
  - the §10 boundary check on `packages/ui/src/views/xp-classic` must stay at zero;
  - `tests/ui/xp-classic-view.test.tsx`: the real view with an SDK fake transport validated by the real contract schemas renders chats and terminals by id;
  - Playwright `ws2-same-session.spec.ts` (Web Desktop and Electron).
- **Acceptance:** E6 (21.8).
- **Figma:** 21.8 (3115:66037).

### B4 · refactor(views): Win11 view and retiring the `style` union (wave 2)
- **Files:**
  - `packages/ui/src/views/win11/**` (taskbar, caption buttons, `Win11LockScreen`);
  - keep `shell/src/components/settings/DesignPicker.tsx`, the shell XP/Win11 originals (`os-session/**` included) and `Theme.style` winxp/win11 as the flag-off path; they are deleted in C6, only after `studio_v2` and `studio_v2_api` default on (flag rollback must still restore the old skin and picker);
  - map `designs` (`manifest-schema.ts:57`) to view ids in `apps.ts:235` and `app-gallery/owner-index.ts:69`;
  - Appearance Skins row and Layout · Default view (V11).
- **Failing tests first:**
  - `tests/views/design-migration.test.ts`: `theme.json` with `style: "winxp"` opens XP Classic once, then the view choice persists and `style` is no longer written; with `studio_v2` or `studio_v2_api` off, an existing XP or Win11 choice still renders the old skin and `DesignPicker` works;
  - an app with `designs: ["win11"]` stays visible under the Win11 view;
  - `tests/ui/win11-view.test.tsx`: the real view on an SDK fake transport validated by the contract schemas renders chats and terminals by id.
- **Acceptance:** 3g.13 Skins row and Default view switch XP Classic and Win11 on Web and Electron.
- **Figma:** 3g.13 Skins and Layout blocks (3050:12976).
- **Contract step:** the `style` read path is removed one host-bundle release after B4 ships (expand → migrate → contract), in C6.

### B5 · feat(views): sandboxed views installed from Git with permission grants (wave 2)
- **Files:**
  - `packages/gateway/src/views/{install-preview,install-commit,git-fetch,isolated-build,install-sweeper,watchdog}.ts`;
  - `contributes` in `manifest-schema.ts`;
  - view host wiring on top of the ENG-635 Web/Electron app hosts;
  - `packages/ui/src/views-plugins/{InstallViewDialog,ViewPermissions}.tsx`;
  - `examples/views/agents-first/**`;
  - `cli views install|enable|disable|uninstall`.
- **Failing tests first:**
  - `tests/views/git-fetch.test.ts`: a non-allowlisted host is refused; a 301 to another host is refused (`http.followRedirects=false`); hooks are disabled; > 50 MB is aborted; 60 s timeout; a `local` source outside `~/apps` or via a symlink is refused;
  - `tests/views/isolated-build.test.ts`: a hostile build script that reads `~/.ssh`, `~/matrixos` and `/opt/matrix/env/host.env`, writes into the owner home and prints its environment gets permission errors and an empty environment, leaves owner files unchanged, and is killed at the time limit;
  - `tests/views/install.test.ts`: the preview TTL; commit with toggled-off scopes grants only what was left on; the SHA is pinned; a grant-store failure after the rename leaves no installed view; the sweeper skips symlinks and its timer is cleared on shutdown;
  - `tests/views/kill-switch.test.ts`: `MATRIX_THIRD_PARTY_VIEWS=off` refuses install and launch of sandboxed views; built-ins and first-party views keep working;
  - `tests/views/watchdog.test.ts`: 2 missed heartbeats unload the view and fall back to Studio; 3 crashes in 10 minutes → `crashed`;
  - Playwright `ws2-sandboxed-install.spec.ts` with a local git fixture.
- **Acceptance:** E4, E5.
- **Figma:** 21.4 (3115:64766), 21.2 permissions panel.
- **Depends on:** ENG-635 #3954, #3955; 2732 project 6 rules for views.

### B6 · feat(views): gallery, updates, kill list and Build your own view (wave 2)
- **Files:**
  - `packages/ui/src/views-plugins/{ViewGallery,UpdateDiffDialog}.tsx`;
  - `packages/gateway/src/views/{catalog-client,kill-list}.ts` (1 h cache);
  - `skills/matrix/build-matrix-view/SKILL.md` and its sync entry in the installers;
  - picker entry "Build your own view…" (WS-5 `chats.create`).
- **Failing tests first:**
  - `tests/views/kill-list.test.ts`: a killed view is refused at launch with a reason;
  - `tests/views/update.test.ts`: a new scope requires approval and is never applied silently;
  - the `tests/platform/matrix-agent-skills-sync.test.ts` entry;
  - the E8 haiku lane.
- **Acceptance:** E8. The gallery degrades to installed + Git URL when WS-8 is down. No trusted-tier dialog exists.
- **Figma:** 21.3 (3115:64489), 21.7 (3115:65592), 21.5 recorded as deferred.
- **Depends on:** WS-8 `store.catalog.list({ kind })`, `store.catalog.killList()` (2786 S-A1); WS-5 `chats.create`. WS-8 is itself wave 2, so B6 is the last wave-2 layer: it starts when WS-8's listings layer merges. If WS-8 slips, B6 ships Build your own view and Install from Git URL, and the gallery tab shows its degraded state; the kill list then reads a platform-hosted static list (1 h cache) until `store.killList` exists.

## Stack C: `ws2-cli-parity` (wave 2 → 3)

Each layer adds `cli` and `mcp` bindings for operations that the owning workstream has already merged, flips its `CLI_MAP` rows to `shipped`, and adds a CLI journey test against real gateway handlers.

| Layer | Commands (Figma) | Consumes | Wave |
|---|---|---|---|
| C1 · feat(cli): chats and usage | `matrix chat new\|send\|ls\|open\|fork --on` (alias of `chats`; 39.2 3152:111414, 3b.2), `matrix usage` (3g.2 3077:27602) | WS-5 `chats.*`, WS-15 `usage.summary` | 2 |
| C2 · feat(cli,mcp): spawn verbs and agent races | `spawn`, `children`, `send`, `read`, `wait`, `notes`, `stop` with all 39.5 flags (3191:163818); `matrix agents ls\|race\|stop\|logs` with `--agents/--on/--pick/--save-benchmark` (39.3 3152:111418) | WS-4 `agents.spawn\|children\|send\|read\|wait\|stop`, `space.notes.*`, `agents.race.*` (2782 CLI-1..3 are satisfied here) | 2 |
| C3 · feat(cli): apps, files across computers, routed browser | `matrix apps …` (A.1-A.3), `matrix files ls\|cp\|mv` (36.4-36.5), `matrix browser open --via\|ls` (39.4 3152:111587) | WS-8 apps/store, WS-9 `files.transfer`, `browser.tabs.open` | 3 |
| C4 · feat(cli): rabbits, triggers, factory, policy and secrets | `matrix rabbits …`, `triggers ls\|add\|test`, `factory ls\|dispatch\|merge`, `policy show`, `secrets ls\|rotate` | WS-6, WS-11, policy owner (open question 4) | 3 |
| C5 · feat(cli): team, fleet, discover and voice | `matrix team ls\|assign`, `fleet provision`, `discover`, `voice` | WS-11, WS-12, WS-14. Rows whose operations are not merged stay `missing` with owner and reason, never stubs. | 3 |
| C6 · feat(mcp): org-audience tokens and contract cleanup | `createScopedMcpEndpoint` and org tokens with `constraints` (1-90 days) for WS-7's `/mcp/org/:orgSlug` (B3 3160:128802); remove legacy MCP aliases and `mcp/schemas.ts`; remove the `style` read path and delete `DesignPicker.tsx` and the shell XP/Win11 originals (B4 contract step, only after `studio_v2` and `studio_v2_api` default on); delete `route-inventory.ts` and its test once 2783 no longer writes to it | WS-7 brain tools and route | 3 |

Failing tests per C layer:
- `tests/cli/api-commands/<group>.test.ts`: `--json` equals the operation output, exit codes are mapped, and approval returns exit 5 (C2);
- `tests/mcp/registry-tools.test.ts` cases for the new tools;
- C6: `tests/platform/org-mcp-tokens.test.ts`. A space-limited token cannot fetch another space's source (E13). An org token on `/mcp` (user audience) → 401. An org token with expiry > 90 days is rejected at create.
- Every C layer's journey test runs the generated command against the real gateway handler of the owning workstream, not a stub of it. A row is flipped to `shipped` only in the PR whose test exercises it.

## Wave and dependency summary

- **Wave 0:** A1, A2 (program "WS-2 L1-L2"). The critical path is A2 → WS-3 per-computer store. A1 also unblocks every workstream's flag reads (`featureGate`) and its `packages/client/src/<domain>/` module.
- **Wave 1:** A3-A6, B1, B2.
- **Wave 2:** B3-B5, C1 (after WS-5 `chats.*` and WS-15 `usage.summary`), C2 (after WS-4's spawn and race operations), then B6 (after WS-8 listings).
- **Wave 3:** C3-C6, the program's "full CLI parity (WS-2)".
- **Quality week after each wave:** run E1-E15 on a preview VPS (Web) and on the Mac (Electron), and record a walkthrough on every surface in the matrix.

| Stack | Layers | Waves | Max layers |
|---|---|---|---|
| A `ws2-api` | A1-A6 | 0-1 | 6 |
| B `ws2-views-themes` | B1-B6 | 1-2 | 6 |
| C `ws2-cli-parity` | C1-C6 | 2-3 | 6 |

A layer that would pass 50 files or 3,000 additions splits along the gateway / client / UI line into a **new** stack after the current one merges; it never becomes a 7th layer.

## Per-layer gate (from the program)

- Failing tests first, then implementation. Each test names the fault it catches and runs production code at the boundary that fails (real Postgres for caps and races, real Hono app for routes, real MCP client over stdio, real component plus derivation for UI). Bug fixes record red/green;
- `bun run typecheck`, `check:patterns` (including §10), `bun run test`, the `perf` lane for any layer that owns a budget, react-doctor for UI layers;
- `build:shell:production` when `shell/` changes;
- Figma side-by-side for the named frame ids, checked by an agent then by a human; every screen state in the spec's "Screen states" table that the layer touches;
- ⌘K entries and screen-reader labels for every new action (UI layers);
- PostHog events from the spec's "Observability" list for the layer's actions;
- live evidence per surface in the spec's surface matrix, with N/A rows carrying their recorded exception;
- Greptile 5/5; Hamed approves the merge;
- zero-bug policy: WS-2 starts no new layer while it has an open high bug from the dev build (fix within 2 days high, 7 days low).

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering the public API and OpenAPI reference, the `@matrix-os/client` SDK, scoped tokens, the MCP server, the CLI parity commands, and installing views and themes (including design tokens). Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-2 builder (ENG-758), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_api` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-758 and from that last layer's PR body.

# 2773: Views and themes on the public Matrix OS API

- Ticket: ENG-732 (Studio). This may move to its own ticket once approved.
- Status: draft, 2026-12-07. Requester and owner: Hamed.
- Builds on: [2770 Studio](../2770-desktop-studio/spec.md), [119 OS view parity](../119-os-view-parity/spec.md), [2692 Herdr parity](../2692-herdr-parity/spec.md) (sandbox rule for extensions), spec 029 (gateway plugins).

## Why

Hamed wants every shell (Studio, Canvas, Desktop) to be one *view* built only on the public Matrix OS API. That way anyone can change how Matrix looks or works: a Windows XP or Windows 11 desktop, an "agents-first" view, a Rex-style material skin, or something new built by the Matrix agent. Installed views appear in the same view picker as Studio, Canvas and Desktop.

This is the constitution's "Headless core, multi-shell" principle, applied to the desktop app.

## Today (research, 2026-12-07)

- `OS_VIEW_MODES = ["desktop","canvas"]` is a closed enum. `OsViewStatePatchSchema` is strict, with no slot for another view. The view picker hard-codes its options.
- The Electron renderer calls `/api/*` from about 87 files. It also uses 86 IPC channels (`desktop/src/shared/ipc-contract.ts`); most of them proxy gateway routes. Local terminals and embeds are Electron-only.
- There is no gateway OpenAPI document or client SDK. Contracts are Zod schemas in `packages/contracts`.
- The XP and Win11 "designs" are a closed union (`shell/src/hooks/useTheme.ts`) with hard-coded chrome components that exist only in the Web shell. Custom themes allow 5 colors.
- The app sandbox (`matrix.json`, `srcdoc`, `window.MatrixOS`) has data, app and theme verbs, but nothing for windows, tabs, views, terminals or the chats list.
- Gateway plugins (spec 029) run in-process and have no UI contribution points.
- Prior art:
  - Orca plugins have tiered execution (data, declarative, sandboxed-ui, trusted-worker), capability grants, sandboxed webview panels, an audited host API, and data-only themes. They cannot add full views.
  - t3code themes are data-only: `canvas` + `accent` generate the full palette, with an optional background image.
  - Herdr mods are unsandboxed; Matrix declined to port them in spec 2692. Herdr's board is a full view that talks only to the public RPC.

## Decisions (approved by Hamed, 2026-12-07)

1. **One client API for every view.**
   - `@matrix-os/client` is a typed SDK generated from the Zod contracts, plus a published OpenAPI document generated from the same schemas. It covers computers, projects, terminals (herdr-core), chats, agents, files, apps, browser, settings, theme, usage and the view state.
   - Platform-only features are optional capabilities that a view can detect, such as `capabilities.localTerminals`, `embeds` and `routedBrowser`.
2. **First-party views are modules restricted to the SDK.**
   - Studio, Canvas and Desktop run in-process for speed, but may import only `@matrix-os/client`, `packages/ui` and `@matrix-os/brand`.
   - A lint rule enforces this (an `eslint`/`oxlint` import boundary). It fails on imports of renderer stores or IPC. The existing panes move behind SDK calls as they are touched.
3. **Third-party views are sandboxed apps.**
   - A view is an app whose `matrix.json` declares `contributes.views: [{ id, title, icon }]`.
   - It runs in the existing app sandbox. On Electron this is a partitioned webview, as in Orca: no network except the bridge, CSP enforced.
   - It gets the same SDK surface over the bridge, gated by permissions the user grants at install, for example `terminals:read`, `terminals:send`, `chats:read`, `windows:open`, `views:state`.
   - Every mutation is audit-logged with the view id.
   - **Trusted tier (Hamed, 2026-12-07):** views from verified publishers may run in-process for speed and full UI power. They use the same `@matrix-os/client` SDK and the same import-boundary rules as first-party views. This deliberately relaxes spec 2692's "no unsandboxed extensions" rule for verified publishers only. It requires:
     - publisher verification;
     - signed releases pinned by hash;
     - an explicit "Runs with full access to this app" install warning that lists the declared capabilities;
     - per-view disable and uninstall;
     - catalog kill-list enforcement at launch;
     - audit logging of every mutation, as above.

     Unverified views always run sandboxed.
4. **The view registry is open.**
   - View ids become strings: the built-ins `desktop`, `canvas` and `studio`, and plugins as `view:<publisher>.<id>`. The picker lists built-ins first, then installed views.
   - View state gets one bounded, opaque slot per view (≤ 256 KB, schema-validated by the view).
   - Shared product state (chats, terminals, apps, settings) stays in existing stores, so switching views loses nothing (spec 119).
5. **Themes are data; skins are views.**
   - **Themes** are JSON files with `base` (light/dark), optional `canvas` + `accent` (the full palette is derived), optional token overrides, an optional background image, and optional terminal and icon themes.
   - Themes are discovered from `~/system/themes/` and from plugins. Contrast is checked (≥ 4.5:1 for text pairs), and the theme is rejected otherwise.
   - **Skins** such as XP and Win11 become view plugins (first-party at first), because they need their own chrome (taskbar, title bars) and not only colors. The hard-coded Web-only XP/Win11 components move into those views, so Electron gets them too.
6. **Distribution:** a catalog (gallery) with Git sources, publisher identity, auto-update with approval, and a kill list, following the Orca model. "Build your own view" opens a Matrix agent chat that scaffolds a view app.

7. **The same API controls Matrix from outside (Hamed, 2026-12-07).**
   - `@matrix-os/client` is also exposed as an MCP server (extending spec 120, Remote Computer MCP, and spec 2691, Matrix Core MCP) and as REST with OpenAPI. A local agent such as Claude Code on a Mac can list computers, open terminals on any computer, start agents, read results, and manage apps and settings.
   - Access uses scoped, expiring, revocable tokens.
   - Every external action is attributed to its token in the activity log.
   - Customer fleets for forward-deployed engineers (provisioning 3–100 computers for a customer org from the main account) use this same API. They get their own spec.

## Security and resources

- Bridge verbs are allowlisted and their schemas validated. Permissions are shown at install and can be revoked. Collaborators never inherit another owner's view permissions.
- Each view's state slot, storage and bridge rate are capped. A view that crashes or hangs is unloaded, and the picker falls back to Studio.
- Theme files are data-only: no CSS `url()`/`@import` to external origins and no scripts.

## Acceptance

- Studio passes the import-boundary lint: no renderer-internal imports.
- A sample third-party view, "Agents-first", installs from a URL, appears in the picker, lists agents across computers, and opens a terminal tab only through bridge verbs it was granted.
- An XP view and a Win11 view work on Web and Electron and show the same chats and terminals as Studio.
- A theme JSON file dropped in `~/system/themes/` appears in Appearance within 2 s.

## Resolved

- Third-party views run sandboxed. Verified publishers may opt into the trusted in-process tier (decision 3).

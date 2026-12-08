# 2786 Matrix Store: implementation plan

Ticket: ENG-764 (one shared ticket for every stack and standalone PR below). Spec: `spec.md` in this folder. Flags: `studio_v2 && studio_v2_store`, plus the platform kill switches `matrix-store`, `matrix-store-install` and `matrix-store-publish`.

The plan has three GitHub native stacks (6 + 6 + 2 layers) and two standalone PRs, 16 PRs in total. Each layer is a vertical slice (contract → platform/gateway → `@matrix-os/client` → `packages/ui` → hosts → tests) that works behind the flag, stays within 50 files and 3,000 additions (checked by `check:patterns` §9 `pr-size` before review), and starts with failing tests. Requirement ids (R-…) and frames refer to `spec.md`.

**Waves** (program spec 2780): WS-8 is a wave 2 workstream. Stacks A and B and the retirement PR S-R1 land in wave 2. Stack C waits for WS-11's `resolveOrgRole`, which is wave 3, so Stack C is wave 3. S-R2 (contract phase) ships one host-bundle release after S-R1, so it can fall in the wave 2 quality week or in wave 3. Nothing in WS-8 starts before wave 0 (WS-2 L1–L2, WS-3 L1) has merged.

**Size guard.** S-A1, S-A5 and S-B2 are the layers most likely to exceed 3,000 additions. If one does, it splits along its own vertical seam (named in each layer) into a follow-on layer only if its stack still has room; otherwise the overflow becomes the first layer of a follow-on stack after the current one merges. A stack never grows past 6 layers.

## Ownership

**WS-8 owns these exclusively:**

- `packages/contracts/src/store/**`
- `packages/platform/src/store/**`
- `packages/platform/src/database/migrations/matrix-store.ts`
- `packages/gateway/src/store/**`
- `packages/gateway/src/app-gallery/{routes,service,owner-index}.ts`. `pinned-directory.ts` and `filesystem.ts` are shared primitives (imported by `server/file-routes.ts`, `project-metadata.ts`, `chat/project-setup-*` and others), edited only when the Store needs it and only additively.
- `packages/gateway/src/app-runtime/{install-flow,distribution-policy,ack-store}.ts`
- `packages/client/src/store/**`. This is a module inside WS-2's package (which does not exist on main yet; WS-2 L1 creates it), under WS-2's lint and generation rules.
- `packages/ui/src/store/**`
- `shell/src/components/store/**`
- `desktop/src/renderer/src/features/store/**`
- `home/apps/app-gallery/**` (retired in S-R1)
- `tests/fixtures/store/**` (including the 30 `App=…` listing icons from Figma 3188:146304–146333)
- `docs/store/**`
- tests: `tests/contracts/store/**`, `tests/client/store/**`, `tests/platform/store/**`, `tests/gateway/store/**`, `tests/ui/store/**`, `tests/e2e/store/**`

**Shared files WS-8 touches only additively** (a single line or a single entry):

| File | Change |
|---|---|
| `packages/contracts/package.json` | export `./store` |
| `packages/platform/src/main.ts` | the store mount replaces line 891; the worker and sweeper stops join the close list |
| `packages/platform/src/database/migrate.ts` | step `matrix-store` |
| `packages/platform/src/database/migration-revision.ts` | the coordinator allocates the generation |
| `packages/platform/src/db.ts` | `extends StoreTables` |
| `packages/platform/src/feature-flags/server-flags.ts` | 3 keys in `PLATFORM_FEATURE_FLAGS` (line 21) |
| `packages/platform/src/account-deletion/cleanup-data.ts` | the store-table deletes, added in the layer that adds each table |
| `packages/gateway/src/server/app-management-routes.ts` | store registration beside `registerAppGalleryRoutes` (line 26) |
| `packages/gateway/src/server/home-utility-routes.ts` | one options line on the existing `registerAppManagementRoutes` call (line 199); `server.ts` is not touched |
| `shell/src/components/Desktop.tsx`, `shell/src/components/canvas/CanvasWindow.tsx` | `__matrix-store__` case |
| `desktop/src/renderer/src/features/desktop-shell/NativeDesktopShell.tsx`, or the WS-3 Studio surface registry | `__matrix-store__` |
| `.github/workflows/ci.yml` | one Electron e2e step for `tests/e2e/store/*.e2e.test.ts` |
| `packages/kernel/src/ipc-server.ts`, `packages/kernel/src/options.ts` | removals only, in S-R1 |
| `packages/contracts/src/app-gallery-bridge-policy.ts`, `shell/src/components/app-viewer-bridge-policy.ts`, `desktop/src/shared/native-app-gateway.ts` | removals only, in S-R1 |
| `packages/gateway/package.json` | removal of the `./app-publish` and `./app-fork` exports, in S-R1 |

## Dependencies on other workstreams (by interface)

| Interface | Owner | Needed by | Fallback until it lands |
|---|---|---|---|
| `createMatrixClient`, `client.computer(slot)`, `APP_OS_OPERATIONS` + `PUBLIC_API_BINDINGS` entries and `defineApiRoute`, `client.computer(slot).subscribe` (S5 cursor convention), `featureGate` (server) and `client.flags.get` (client) | WS-2 L1–L2 (wave 0) | S-A1 | none; this is a hard dependency |
| `packages/ui` tokens and primitives (Button, Dialog, Tabs, Badge, virtual list, skeleton row) | WS-3 L1 (wave 0) | S-A1 | none |
| `registerTabSurface`, the Apps rail entry, `useStudioComputers()`, the ⌘K command registry, the status-bar progress item | WS-3 | S-A1 (Studio tab, ⌘K), S-A4 (target picker), S-A5 (status bar) | the Desktop/Canvas window path works; the target defaults to the current computer; ⌘K entries land when the registry does; progress uses a persistent toast |
| `desktop.icons.placeNew`, dock pin, Canvas launcher badge | WS-9 | S-A5 | the existing desktop icon append through `os-view-state` with no badge; "Pin to dock" is hidden; the badge lands when WS-9 does |
| `InboxSource` (WS-8 implements source `store`) | WS-4 | S-B4, S-C2 | the existing `notifications` contract |
| `chats.create` (R19) | WS-5 | S-B3 | "Let Matrix fix it" is hidden; the other two options remain |
| `resolveOrgRole`, `sharing.shareAppWithOrg` | WS-11 (wave 3) | S-C1, S-A4 share toggle | the toggle is hidden; stack C waits |
| Matrix-absorbed spend policy | WS-15 | S-B2 | spec caps, enforced locally on the platform |
| Get Started moved off `/api/app-gallery` | WS-15 | S-R2 | `/api/app-gallery` stays; S-R2 keeps `app-gallery/routes.ts` |
| Native Mobile screens on `client.store` | WS-17 | after S-A6 | Web Mobile only |
| Platform `client.subscribe(name, { after })` with S5 replay (spec Q15) | WS-2 A4 | S-B4, S-C2 | event-dependent slices wait for the producer |

Cross-workstream changes go through a contract PR in WS-2 owned by the coordinator; WS-8 never edits another workstream's owned paths.

---

## Stack A: `store-install` (wave 2)

### S-A1. feat(store): Discover home on a secured catalog

**Frames:** 79.1 (3188:200507), 79.1d (3189:147847), 79 base (3187:148392), 79.L components (03 "Board / Store"). **Requirements:** R-UI-1, R-UI-2 (tile, row, chip and avatar), R-UI-3 (open and search entries), R-BR-1…R-BR-5.

**Files:**

- Contracts:
  - `packages/contracts/src/store/{index,catalog,listing,events,errors}.ts`
  - `packages/contracts/package.json`
- Platform:
  - `packages/platform/src/store/{routes,catalog-repository,tables,seed-first-party,errors}.ts`
  - `packages/platform/src/store-api.ts`: delete the three POST handlers
  - `packages/platform/src/database/migrations/matrix-store.ts`: `store_publishers`, `store_listings` (tsvector + GIN), `store_listing_versions`, `store_ratings`, `store_installs`, `store_install_events`, and the hide-legacy copy from `apps_registry`
  - `packages/platform/src/database/{migrate,migration-revision}.ts`, `db.ts`, `main.ts`
  - `packages/platform/src/account-deletion/cleanup-data.ts` (publishers, ratings, installs)
  - `packages/platform/src/feature-flags/server-flags.ts`
- Gateway:
  - `packages/gateway/src/store/{routes,platform-client,catalog-cache,errors}.ts`
  - `packages/gateway/src/server/app-management-routes.ts`, `server/home-utility-routes.ts`
- Client: `packages/client/src/store/{index,catalog}.ts`
- UI: `packages/ui/src/store/{index,StoreView,StoreDiscover,StoreAppTile,StoreAppRow,StoreIntegrationChip,StoreCreatorAvatar}.tsx`
- Hosts:
  - `shell/src/components/store/WebStoreHost.tsx`, `shell/src/components/Desktop.tsx`, `shell/src/components/canvas/CanvasWindow.tsx`
  - `desktop/src/renderer/src/features/store/ElectronStoreHost.tsx`, `NativeDesktopShell.tsx`

**Overflow seam:** the gateway catalog cache and stale serving can move to S-A2.

**Failing tests first** (each names the outcome and the fault it catches):

- `tests/platform/store/catalog-routes.test.ts` (PGlite, real routes):
  - only `live` and `public` listings are returned; org and link listings never appear anonymously;
  - legacy `POST /api/store/apps|rate|install` returns 404 (fault: anyone can publish as anyone);
  - a misconfigured object store or DB answers 503 `unavailable`, never 404;
  - errors carry only the generic codes, never a Postgres message.
- `tests/platform/store/seed-first-party.test.ts`: seeding the 31 starters twice is idempotent (`ON CONFLICT`), and they get `kind='matrix'`.
- `tests/platform/store/account-deletion-store.test.ts`: deleting an account removes its ratings and installs and anonymizes its publisher, in one transaction.
- `tests/gateway/store/catalog-proxy.test.ts` (real Hono app, stubbed platform over HTTP):
  - a non-owner principal gets 403, and a missing machine token gets 503;
  - when the platform returns 503 the response is served from cache with `stale: true, asOf`;
  - the cache holds at most 200 entries and evicts LRU;
  - the platform fetch carries `AbortSignal.timeout(5000)` and `redirect: "error"` (asserted by a hanging stub that must abort).
- `tests/ui/store/discover.test.tsx` (real `StoreView` with a client over a stub transport):
  - Made for you is hidden when the inventory is `null`;
  - a failed home section shows its own inline error while the other sections render;
  - the skeleton never shows before 150 ms (fake timers).
- `tests/e2e/store/browse.e2e.test.ts`, home cases, on Web Desktop, Web Canvas and Electron.

**Acceptance:**

- With the flags on, the Store opens from the Apps rail, the Desktop and Canvas, and through ⌘K.
- With the flags off, nothing is visible.
- Unauthenticated writes to the old store return 404.

**Waits for:** WS-2 L1–L2, WS-3 L1.

### S-A2. feat(store): search, categories and the no-results state

**Frames:** 79.2 (3189:148383), 79.3 (3189:148939), 79.26 (3195:181033). **Requirements:** R-UI-2 (`StoreResultRow`), R-BR-6…R-BR-9.

**Files:**

- Contracts: `packages/contracts/src/store/search.ts` (`StoreSearchQuerySchema`, signed cursor format)
- Platform: `packages/platform/src/store/{search-repository,cursor}.ts`; the search and category routes in `store/routes.ts`
- Gateway: `packages/gateway/src/store/routes.ts`, adding search and category
- Client: `packages/client/src/store/catalog.ts`
- UI: `packages/ui/src/store/{StoreSearch,StoreCategory,StoreEmpty,StoreResultRow,StoreFilters}.tsx`

**Failing tests first:**

- `tests/platform/store/search-plan.test.ts`:
  - with 10k seeded listings, EXPLAIN uses the GIN index (the latency budget is measured in `perf.e2e.test.ts` on real Postgres);
  - "Close matches" returns any-term prefix hits;
  - the cursor is opaque and HMAC-signed, a tampered cursor is `invalid_request`, and paging stops after 10 pages;
  - `q` over 100 characters and more than 8 `worksWith` ids are rejected at the route.
- `tests/ui/store/search.test.tsx`:
  - zero results lead to Close matches and then Build it with Matrix, which sends `appGalleryBuildPrompt(q)`;
  - results show which fields matched;
  - "Ready to use first" orders ready listings first.
- `tests/e2e/store/browse.e2e.test.ts`, search, category and empty cases (+ Web Mobile viewport).

**Acceptance:** search and categories work against the seeded catalog, and 79.2, 79.3 and 79.26 match side by side.

### S-A3. feat(store): app detail, reviews, ratings and offline catalog

**Frames:** 79.4 (3189:158410), 79.4d (3189:159053), 79.27 (3195:181488). **Requirements:** R-DT-1…R-DT-6, R-ER-1.

**Files:**

- Contracts: `packages/contracts/src/store/ratings.ts`
- Platform: `packages/platform/src/store/{listing-detail,ratings-repository,link-tokens}.ts`; the routes in `store/routes.ts`
- Gateway: `packages/gateway/src/store/routes.ts`, adding detail, reviews and rating
- Client: `packages/client/src/store/{catalog,offline-cache}.ts` (2 MB, LRU, IndexedDB or the Electron store through a host adapter)
- UI: `packages/ui/src/store/{StoreDetail,StoreReviews,StoreVersionHistory,StoreOffline,StoreRatingControl}.tsx`
- Fixtures: `tests/fixtures/store/icons/*.png` (the 30 listing icons) and the seed listings that use them

**Failing tests first:**

- `tests/platform/store/ratings.test.ts`:
  - only a user with a `store_installs` row can rate;
  - a second rating from the same user updates the first (`ON CONFLICT`);
  - the rating aggregate changes in the same transaction (fault injection: a failing aggregate update leaves no rating row).
- `tests/platform/store/link-tokens.test.ts`: a link listing resolves only by its token, the token is stored hashed, and a wrong token is `not_found`.
- `tests/client/store/offline-cache.test.ts`: LRU eviction at 2 MB, and the `asOf` timestamp is kept.
- `tests/ui/store/detail.test.tsx`:
  - "N of M connected" is hidden when M = 0;
  - Share builds the listing URL;
  - "You can share it with `<Org>`" appears only for org members.
- `tests/e2e/store/errors.e2e.test.ts`, the 79.27 case: going offline shows nothing for 5 s, then the cached home with installed apps first; "Try again" reconciles.

**Acceptance:** the detail page matches 79.4 and 79.4d side by side. The offline state shows within 5 s, and "Try again" reconciles.

### S-A4. feat(store): install plan, inline OAuth and permission consent (first-party install end to end)

**Frames:** 79.5 (3189:166847), 79.6 (3189:167171), 79.29 (3195:182302), 79.30 (3195:182573); 79.7 and 79.8 for "Made by Matrix" listings. **Requirements:** R-IN-1…R-IN-7, R-IN-9a, R-IN-10, R-ER-3, R-ER-4.

**Files:**

- Contracts: `packages/contracts/src/store/install.ts` (`StoreInstallPlanSchema`, `StoreInstallStartSchema`, `StoreInstallJobSchema`, and the integration failure reason allowlist)
- Gateway:
  - `packages/gateway/src/store/{install-plan,install-jobs,repository,capability-grants,compatibility}.ts`
  - `packages/gateway/src/app-gallery/service.ts`, exposing `installDefinition` (73-178) to the job runner
- Platform: `packages/platform/src/store/install-routes.ts`, recording installs and events with `ON CONFLICT DO NOTHING RETURNING`
- Client: `packages/client/src/store/install.ts`
- UI: `packages/ui/src/store/{InstallDialog,InstallIntegrationsStep,ConnectIntegrationCard,InstallPermissionsStep,StorePermissionRow,StoreStepper,InstallProgress,InstallDone,NeedsUpdateBanner}.tsx`
- Hosts:
  - `desktop/src/renderer/src/features/store/oauth-window.ts` (a secure auth window through the existing integration connect flow)
  - `shell/src/components/store/oauth-popup.ts`

**Failing tests first:**

- `tests/gateway/store/capability-grants.test.ts` (real temp home):
  - the writer adds only the declared and unskipped `{service: actions}` under the slug;
  - it preserves owner hand edits to other apps;
  - the write is atomic (tmp then rename) inside `withOwnerFileMutation`;
  - `readAppCapabilityAccess` returns `policy`, never `trusted-default`, for an `installed_from` app.
- `tests/gateway/store/install-plan.test.ts`:
  - a plan is rejected when `planRevision` is stale;
  - a computer whose `getVersion()` is below `minMatrixVersion` returns `incompatible`;
  - a skipped required integration still produces a plan in limited mode.
- `tests/gateway/store/install-jobs.test.ts`:
  - a duplicate start attaches to the running job (unique partial index);
  - the job runner is the single writer, and a revision conflict is a 409;
  - more than 2 running and 8 queued jobs answer `busy`.
- `tests/ui/store/install-dialog.test.tsx`:
  - the step order is correct, and the integrations step is skipped when there are no services;
  - the "can't" lines come only from undeclared actions;
  - an OAuth failure shows the allowlisted reason (79.29), and an unknown server string never renders.
- `tests/e2e/store/install-journey.e2e.test.ts`, first-party variant: a fake OAuth provider connects Slack, and the app installs. The Get-to-dialog paint budget is measured here with `performance.measure` (jsdom cannot measure paint).

**Acceptance:** Maya installs a "Made by Matrix" app with one inline connection. Skipping it gives a limited-mode install. The 79.30 banner blocks Get.

**Waits for:** WS-3 `useComputers` (falls back to the current computer).

### S-A5. feat(store): signed community install pipeline with rollback

**Frames:** 79.7 (3189:167464), 79.8 (3190:156242), 79.9 (3190:156836), 79.28 (3195:182041). **Requirements:** R-IN-8, R-IN-9b, R-IN-11, R-IN-12, R-ER-2.

**Files:**

- Platform:
  - `packages/platform/src/store/{artifact-storage,signing,artifact-routes,reports}.ts`. The R2 key is `store/v1/<sha256>`, served as streamed download with a 25 MB cap. Signing is Ed25519 with a `signing_key_id` keyring.
  - `resolveStoreObjectStorage` in `store/artifact-storage.ts`
  - migration addition: `store_reports`
- Gateway:
  - `packages/gateway/src/store/{artifact-download,artifact-verify,store-installer,staging-sweeper,job-watchdog,shutdown}.ts`
  - `packages/gateway/src/app-runtime/install-flow.ts`, adapted to copy the verified distribution according to runtime: Vite `dist/`, static entry and assets at the app root
  - `distribution-policy.ts`, adding a `store` tier keyed on signature, not `sandboxEnforced`
  - `packages/gateway/src/store/public-keys.ts`, the bundled keyring
- UI: `packages/ui/src/store/{InstallProgress,InstallFailed,ReportProblem,NewAppToast}.tsx`
- Hosts: a toast and icon placement adapter in `shell/src/components/store/` and `desktop/src/renderer/src/features/store/` (Canvas uses the launcher badge)

**Overflow seam:** the report flow (`reports.ts`, `ReportProblem.tsx`) can move to S-A6.

**Failing tests first:**

- `tests/gateway/store/artifact-verify.test.ts`, which must reject:
  - a bad signature, an unknown `signing_key_id`, and a `reviewState` other than `live`;
  - a sha mismatch;
  - a symlink or `..` entry;
  - more than 2,000 files;
  - `runtime: node`.
- `tests/gateway/store/store-installer.test.ts` (fault injection at each step):
  - a verified static listing with no `dist/` installs and opens through the existing static app route;
  - a failure at each step leaves no visible `apps/<slug>`, and `matrix.json` is published last;
  - a crash after publish finishes as `installed` on boot;
  - the staging sweeper skips symlinks (`lstat`) and removes abandoned staging older than 24 h after rechecking live job and draft references;
  - the watchdog marks `stalled` after 90 s;
  - shutdown aborts the in-flight download and leaves the job resumable; nothing is written after `close()`.
- `tests/platform/store/signing.test.ts`: the signature covers `{listingId, versionId, artifactSha256, reviewState}`, and going `live` re-signs.
- `tests/platform/store/reports.test.ts`: one report per person per listing per day; the threshold flags the listing; no logs or file contents are accepted.
- `tests/e2e/store/install-journey.e2e.test.ts`, community variant (fixture artifact signed with the test key):
  - the timing assertion is p95 under 20 s;
  - the new Desktop icon appears with Undo, and Undo removes only the icon.
- `tests/e2e/store/errors.e2e.test.ts`, the 79.28 case: an injected table-creation failure shows "Nothing was changed".

**Acceptance:** a signed fixture listing installs, the app opens with its tables, and grants are applied. A failure at any step is clean.

### S-A6. feat(store): limited mode, My apps, updates, uninstall with undo, kill list

**Frames:** 79.10 (3190:156962), 79.11 (3190:160655), 79.11d (3190:161322). **Requirements:** R-LM-1…R-LM-3, R-MY-1…R-MY-6, kill-list trust.

**Files:**

- Gateway:
  - `packages/gateway/src/store/{installed,updates-poller,uninstall,pending-drops,kill-list,limited-mode}.ts`
  - `packages/gateway/src/app-capabilities/policy.ts`, an additive export `readLimitedServices(homePath, app)` and an owner-session grant mutation over the same store as R-IN-7 (coordinate with the owner of 2732). Load the installed manifest and accept only explicitly approved declared actions for the requested service on that installation
- Platform: `packages/platform/src/store/{updates-routes,kill-routes}.ts`
- Client: `packages/client/src/store/installed.ts`
- UI: `packages/ui/src/store/{MyApps,UpdatesPanel,InstalledTable,LimitedModeBanner,UninstallDialog}.tsx`
- Hosts: the title-bar `Limited` badge adapter in `shell/src/components/store/` and `desktop/src/renderer/src/features/store/`

**Failing tests first:**

- `tests/gateway/store/limited-mode.test.ts`:
  - limited mode is derived on every open;
  - connecting a previously skipped service keeps its action denied. Declining consent keeps it denied. Explicit owner approval enables the selected action without a reinstall, leaves other app grants unchanged, and rejects collaborator and foreign-app attempts;
  - `MatrixOS.integrations` returns `approval_required` and never an empty success.
- `tests/gateway/store/updates.test.ts`:
  - updates with no new permissions auto-install;
  - growth asks first;
  - a locally edited app (hash mismatch) is never overwritten.
- `tests/gateway/store/uninstall.test.ts`:
  - uninstall moves the app to Trash, and Undo within 5 s restores it;
  - tables are dropped only after the window and only when "delete data" was chosen;
  - a restart inside the window neither loses nor hastens the drop (`store_pending_drops`).
- `tests/gateway/store/kill-list.test.ts`: a quarantined app's document is refused and its data kept; a kill list with a bad signature or an older sequence is ignored.
- `tests/e2e/store/perf.e2e.test.ts`, My apps case: 10k rows scroll with no long task over 50 ms (Playwright long-task observer; jsdom cannot measure this).
- `tests/e2e/store/{limited-mode,my-apps}.e2e.test.ts`

**Acceptance:** the 79.10 and 79.11 journeys pass on Web Desktop and Electron, and their Web Mobile viewport variant passes.

---

## Standalone PR S-R1: refactor(store): retire the App Gallery app, the fake publish tools and the legacy registry code

Based on `main` after Stack A merges (wave 2). **Frames:** none new; 79.1 is reached from old pins. **Requirements:** spec "Dead code removed".

**Files:**

- Delete:
  - `packages/kernel/src/ipc-server.ts` tools `publish_app`, `fork_app` and `install_app` (846-971), and their allowlist entries in `packages/kernel/src/options.ts:50-51`
  - `packages/gateway/src/{app-publish,app-fork,app-upload}.ts` and the `packages/gateway/package.json` exports `./app-publish` and `./app-fork` (lines 8-9)
  - `tests/gateway/{app-publish,app-fork,app-upload}.test.ts`
  - `packages/cli/src/commands/app-publish.ts`, `tests/cli/app-publish.test.ts`
  - `home/apps/app-gallery/src/**` after moving the installed starter icons and updating their installer path, `index.html`, `vite.config.ts`, `sync-*.mjs`, `package.json`, `pnpm-*` and `tsconfig.json`; the manifest stays, set to `hidden: true`
  - `isAllowedAppGalleryBridgeRequest` and its callers in `shell/src/components/app-viewer-bridge-policy.ts` and `desktop/src/shared/native-app-gateway.ts`
  - `packages/platform/src/store-api.ts`, `app-registry.ts`, `tests/platform/{store-api,app-registry}.test.ts`; the legacy GET is re-served from `store/legacy-routes.ts`
- Add:
  - `packages/gateway/src/store/legacy-alias.ts`: `apps/app-gallery` resolves to `__matrix-store__`
  - `packages/platform/src/profile-routing.ts`: the fetch at line 261 moves to `/api/store/v2/catalog?publisher=`

The `home/apps/app-gallery` tree has many asset files. If the PR exceeds 50 files, the `home/apps/app-gallery` deletions become a second standalone PR merged right after it.

**Failing tests first:**

- `tests/gateway/store/legacy-alias.test.ts`: an old pin to `apps/app-gallery` opens the Store.
- Run the existing starter installer after the legacy app UI is removed and verify that the installed app can read its relocated icon.
- `tests/kernel/ipc-server-registration.test.ts` (existing suite, new cases): the removed tools are not registered and not in the allowed tool list.
- `tests/platform/store/legacy-routes.test.ts`: the profile fetch still renders the published apps.
- The deleted tests are removed with recorded proof that the behavior they protected is gone, per `docs/dev/testing-effectiveness.md`.

**Acceptance:** `check:patterns`, typecheck and react-doctor stay clean. No reference to the removed modules remains (`rg` check in CI).

## Standalone PR S-R2: chore(store): contract phase (drop the legacy tables, the legacy GET and the `/api/app-gallery` compat)

Ships one host-bundle release after S-R1, so the previous bundle never reads a dropped table.

**Files:**

- `packages/platform/src/database/migrations/matrix-store.ts`: drop `apps_registry`, `app_ratings` and `app_installs`
- `packages/platform/src/account-deletion/cleanup-data.ts`: remove the legacy deletes at 131-147 (the store-table cleanup already landed with each table)
- `packages/platform/src/store/legacy-routes.ts`: delete it
- `packages/gateway/src/app-gallery/routes.ts`: delete it, but only after WS-15 moves the Get Started ports (`shell-get-started-port.ts`, `desktop-get-started-port.ts`) to `client.store`; otherwise this file stays and is listed as deferred in the PR body

**Failing tests first:** `tests/platform/store/account-deletion-store.test.ts` (extended): account deletion succeeds with the legacy tables gone.

**Acceptance:** no route reads the legacy tables, and the account-deletion path covers the store tables.

---

## Stack B: `store-publish` (wave 2; based on `main` after Stack A's S-A3 has merged; S-B4 needs S-A5)

### S-B1. feat(store): publish draft, listing details, screenshots and capability analysis

**Frames:** 79.12 (3191:162206), 79.13 (3191:162657), 79.14 (3191:163138). **Requirements:** R-PB-1…R-PB-5, R-PB-7.

**Files:**

- Contracts:
  - `packages/contracts/src/store/{publish,capabilities,storage}.ts` (`StoreStorageSchema`)
  - `analyzeAppCapabilities`, a pure function over file texts
- Gateway: `packages/gateway/src/store/{drafts,publishable-apps,clean-preview,screenshots}.ts` and `repository.ts` (`store_publish_drafts`)
- Client: `packages/client/src/store/publish.ts`
- UI: `packages/ui/src/store/{PublishPickApp,PublishListing,PublishCapabilities,StorePreviewTile,PublishStepper,ScreenshotPicker}.tsx`
- Hosts:
  - `desktop/src/renderer/src/features/store/capture-page.ts`
  - `shell/src/components/store/capture-preview.ts` (the in-frame rasterizer, pending spec Q12)

**Failing tests first:**

- `tests/contracts/store/capabilities.test.ts`:
  - finds `MatrixOS.service("gmail", "send_email", params)` and distinguishes `MatrixOS.integrations()` connection discovery;
  - analyzing zero files is an error, not a pass;
  - reports undeclared permissions and deterministic warnings.
- `tests/gateway/store/drafts.test.ts`:
  - `installed_from` apps are excluded;
  - draft PATCH is revision-checked (`WHERE revision = :base`);
  - a `node` runtime is refused;
  - more than 3 open drafts answer `busy`;
  - a screenshot that is not PNG or WebP, or over 2 MB, is rejected before it is stored.
- `tests/ui/store/publish-listing.test.tsx`:
  - the 62/80 counter works;
  - an optional integration requires its "Without it" copy.

**Acceptance:** Sam completes steps 1–3 for Garden Planner on Electron, Web Desktop and Web Canvas.

### S-B2. feat(store): on-device privacy scrub with free Matrix AI relay

**Frames:** 79.15 (3191:171949). **Requirements:** R-SC-1…R-SC-5.

**Files:**

- Contracts:
  - `packages/contracts/src/store/scrub.ts`
  - `scanDeterministicSecrets`, reusing the high-confidence patterns from `gateway/src/sites/bundle.ts:38` plus provider and entropy rules
- Gateway:
  - `packages/gateway/src/store/{clean-copy,scrub-runner,scrub-chunker,sample-records,scrub-relay-client}.ts`
  - `repository.ts` (`store_scrub_chunks`)
- Platform:
  - `packages/platform/src/store/{scrub-relay,scrub-budget}.ts`, using `store_scrub_usage`
  - the Workers AI call with a 45 s timeout, through the existing managed route client
- UI: `packages/ui/src/store/{PrivacyCheckProgress,PrivacyWhatHappens}.tsx`

**Overflow seam:** the platform relay and budget (`scrub-relay`, `scrub-budget`) with the AI pass can move to S-B3, leaving S-B2 as the deterministic scrub only.

**Failing tests first:**

- `tests/gateway/store/clean-copy.test.ts`:
  - the owner app is byte-identical afterwards;
  - `node_modules`, VCS and dotfiles are excluded;
  - symlinks are refused.
- `tests/gateway/store/scrub-runner.test.ts`:
  - resumes from the last committed chunk after a restart;
  - the heartbeat watchdog works;
  - a relay outage pauses at the AI step and keeps the deterministic findings;
  - when the daily budget pauses a draft, advance the clock past 24 h and the budget reset and run the real staging sweep. The draft keeps its exact clean copy and findings and resumes at its committed chunk. Discard releases the slot, and unreferenced staging is removed by the sweep;
  - relay output that fails `StoreScrubFindingSchema`, or that tries to add instructions, is dropped and logged, never applied.
- `tests/platform/store/scrub-relay.test.ts`:
  - machine auth is required;
  - the per-draft, per-owner and global caps are enforced atomically (one `UPDATE … WHERE` against the cap, not read-then-write);
  - the provider error never reaches the client;
  - the request body holds chunk text only, at most 96 KB.
- `tests/gateway/store/scrub-throughput.test.ts`: deterministic throughput is at least 5 MB/s (an asserting test, not a `bench` file).

**Acceptance:** the scrub on the 128-file fixture finishes in under 120 s with the stub relay, and its progress matches 79.15.

### S-B3. feat(store): review removals and blocked-secret resolution

**Frames:** 79.16 (3191:172401), 79.16d (3191:172992), 79.23 (3194:190756). **Requirements:** R-SC-6…R-SC-9.

**Files:**

- Gateway:
  - `packages/gateway/src/store/{findings,blocked-resolution,rescan-changed}.ts`
  - `repository.ts` (`store_scrub_decisions`)
- Client: `packages/client/src/store/publish.ts`
- UI: `packages/ui/src/store/{ScrubReview,ScrubCountTiles,StoreScrubFinding,ScrubDiffPanel,BlockedSecretPanel}.tsx`
- Hosts: the "Fix it yourself" editor deep link adapters

**Failing tests first:**

- `tests/gateway/store/findings.test.ts`:
  - high-confidence secrets cannot be restored (they are `blocked`);
  - Restore and Remove are revision-checked, and a conflict returns 409 with the server state;
  - zero findings return `checkedFiles > 0` and never a bare "clean".
- `tests/gateway/store/blocked-resolution.test.ts`:
  - "leave file out" drops the file and re-checks only its chunk;
  - after the agent fix rebuilds the app and changes three `dist/` chunks (including two that had passed), all three changed files and any added file are rescanned with the personal-data and secret checks, their earlier results are invalidated, and Continue stays disabled until they are checked and reviewed; a planted email in a previously passing chunk is found;
  - the agent fix calls `chats.create` (R19) once (idempotency key), and a task with no result after 30 min surfaces "Matrix couldn't finish this".
- `tests/ui/store/scrub-review.test.tsx`: Restore keeps the user's choice visible on a 409 with "Changed elsewhere · Review".
- `tests/e2e/store/blocked-secret.e2e.test.ts`

**Acceptance:** 79.16 and 79.23 match side by side, and Continue stays disabled until the blocked item is resolved.

### S-B4. feat(store): visibility, submit, automated checks and human review queue

**Frames:** 79.17 (3191:225606), 79.18 (3191:226070). **Requirements:** R-PB-6, R-RV-1…R-RV-3.

**Files:**

- Contracts:
  - `packages/contracts/src/store/review.ts`
  - `classifyStoreRisk`
- Gateway: `packages/gateway/src/store/submit.ts` (deterministic tar, artifact upload with a 30 s timeout)
- Platform:
  - `packages/platform/src/store/{submit-routes,checks-worker,checks/*,review-routes,review-repository,r2-orphans}.ts`
  - migration additions: `store_checks`, `store_reviews`, `store_appeals`
  - the `/admin/store/reviews*` reviewer allowlist with the same-origin check
- Reviewer CLI: `packages/sync-client/src/cli/commands/store-review.ts` (coordinate with WS-2 CLI ownership)
- Docs: `docs/store/review-guidelines.md`, owner to be decided (spec Q3)
- UI: `packages/ui/src/store/{PublishVisibility,SubmittedTimeline}.tsx`

**Failing tests first:**

- `tests/platform/store/checks-worker.test.ts`:
  - each check writes a `store_checks` row;
  - zero checks never moves a version to `live`;
  - a restored secret fails the rescan;
  - a `SKIP LOCKED` lease is reclaimed after 2 min, and `stop()` releases it.
- `tests/platform/store/review-routes.test.ts`:
  - a non-allowlisted user gets 403, and a cross-origin mutation gets 403;
  - a decision is a single transition under a revision check, and the version state, the live pointer and the re-signature commit together;
  - public first publish requires human review, and an org or link listing with unchanged scopes does not.
- `tests/platform/store/r2-orphans.test.ts`: the daily sweep deletes unreferenced objects older than 24 h.
- Test review delivery through the WS-2 A4 platform stream, including bounded replay after a disconnect, revision deduplication and a snapshot reload on `resync_required`.
- `tests/e2e/store/publish-journey.e2e.test.ts` (through 79.18)

**Acceptance:** a fixture public submission reaches `in_review`, a reviewer approves it, the creator receives the committed decision through the WS-2 platform stream, and it is listed and installable through S-A5.

### S-B5. feat(store): publisher listings, rejection with appeal, analytics

**Frames:** 79.19 (3191:226532), 79.20 (3194:187824), 79.21 (3194:188296). **Requirements:** R-PS-1…R-PS-3.

**Files:**

- Platform: `packages/platform/src/store/{publisher-routes,analytics-repository,appeals}.ts`
- Client: `packages/client/src/store/publisher.ts`
- UI: `packages/ui/src/store/{PublisherListings,ListingAnalytics,RejectedVersion,AppealForm}.tsx`

**Failing tests first:**

- `tests/platform/store/analytics.test.ts`:
  - aggregates only, with sources under 5 installs folded into Other;
  - no user ids;
  - 400-day retention.
- `tests/ui/store/publisher-states.test.tsx`:
  - an empty chart shows its empty state;
  - Rejected shows the rule id and the Now → Change to pair.
- `tests/e2e/store/publisher-states.e2e.test.ts`

**Acceptance:** all six listing states from 79.20 render from fixtures, and the "Live in the Matrix Store" hitstop is skipped under reduced motion.

### S-B6. feat(store): new versions, changed-file scrub, auto-approval and rollout

**Frames:** 79.22 (3194:188726). **Requirements:** R-PS-4, R-PS-5, R-MY-5 (publisher side).

**Files:**

- Gateway: `packages/gateway/src/store/{version-diff,incremental-scrub}.ts`
- Platform: `packages/platform/src/store/{versions,rollout}.ts`
- UI: `packages/ui/src/store/{NewVersion,WhatChanged,RolloutCard}.tsx`

**Failing tests first:**

- `tests/platform/store/versions.test.ts`:
  - unchanged capabilities are auto-approved;
  - capability growth goes to `in_review`;
  - the live version keeps serving until the new one is live;
  - Cancel withdraws it, and its 5 s Undo restores it.
- `tests/gateway/store/incremental-scrub.test.ts`: only changed files are scanned, and the count is shown.

**Acceptance:** the 79.22 journey passes, and installed computers receive the update under R-MY-5.

---

## Stack C: `org-store` (wave 3; waits for WS-11 `resolveOrgRole`)

### S-C1. feat(store): org install policy, risk classes and member requests

**Frames:** 79.25 (3194:191756), the right pane of 79.24 (3194:191232). **Requirements:** R-OR-2, R-OR-3, R-OR-5.

**Files:**

- Platform:
  - `packages/platform/src/store/{org-policy,org-requests,org-gate}.ts`
  - migration additions: `org_store_policies`, `org_store_requests`, `org_store_listing_approvals`, and their account-deletion cleanup
- Gateway: `packages/gateway/src/store/install-plan.ts`, adding the org decision to the plan
- Client: `packages/client/src/store/org.ts`
- UI: `packages/ui/src/store/{OrgApprovalRequired,OrgPolicyCard,OrgInstantAlternatives}.tsx`

**Failing tests first:**

- `tests/platform/store/org-gate.test.ts`:
  - `low_risk_instant` lets low-risk apps through and holds broad ones;
  - pending requests are unique, and more than 200 pending per org answer `busy`;
  - a request approved after its original install plan expires gets a fresh plan for the approved listing version. Changed capabilities or listing version require renewed approval. Send the replacement version through the real gateway install endpoint and verify a listing toggle for the old version cannot start it;
  - requests expire after 14 days.
- `tests/contracts/store/risk.test.ts`: the broad-scope table.

**Acceptance:** a member's request flow from 79.25 works end to end, including the "Install instantly at Acme" alternatives.

### S-C2. feat(store): org admin queue, approvals and org-built apps

**Frames:** 79.24 (3194:191232); 79.1 "Popular in Acme Studio". **Requirements:** R-OR-1, R-OR-4, R-BR-1 (org row).

**Files:**

- Platform: `packages/platform/src/store/{org-admin-routes,org-popular}.ts`
- UI: `packages/ui/src/store/{OrgStore,OrgApprovalQueue,OrgApprovedApps,OrgBuiltApps}.tsx`
- WS-4 inbox adapter: `packages/gateway/src/store/inbox-bridge.ts`

**Failing tests first:**

- `tests/platform/store/org-admin.test.ts`:
  - a non-admin gets 403;
  - a decision is applied exactly once (`ON CONFLICT`), together with the request status in one transaction;
  - toggles are revision-checked.
- Test authorized org request and decision delivery through the WS-2 A4 platform stream. Reconnect updates the existing Inbox item once. A revoked admin cannot receive queue events.
- `tests/e2e/store/org-store.e2e.test.ts`

**Acceptance:** Rosa approves in one click, and the member is notified and the install resumes.

---

## Every PR, before review

1. `bun run typecheck`, `bun run check:patterns` (including the PR-size check), `bun run test`, and `npx react-doctor@latest` on `shell`, `desktop` and `packages/ui`.
2. `bun run build:shell:production`.
3. A Figma side-by-side for the layer's node ids (listed in each layer), checked by an agent and then by a human.
4. Live evidence (screenshots and a short recording) on a preview VPS for Web Canvas, Web Desktop and Web Mobile, and on the Mac for Electron Desktop; Native Mobile once WS-17 renders the layer. Shared in Slack `#tech` with the permalink in the PR body.
5. Greptile 5/5 on the current head.
6. Hamed approves.

The PR body links ENG-764, the native stack (for stacked layers) and this spec, and carries the surface matrix and the Invariants section. Agents never merge.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering browsing and installing from the Store, publishing with the privacy check, the public review guidelines, reporting an app, and the org store. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-8 builder (ENG-764), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_store` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-764 and from that last layer's PR body.

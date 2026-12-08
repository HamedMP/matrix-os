---
status: draft
date: 2026-12-07
ticket: ENG-764 (parent ENG-756; folds in ENG-157, 158, 170, 322, 324, 343, 351, 607)
workstream: WS-8
flags: studio_v2 AND studio_v2_store (platform kill switches matrix-store-install, matrix-store-publish)
design: Figma USFVlYYFZ3WKJBAzFZSceC, section "79 · Matrix Store" (3187:148388)
---

# 2786: Matrix Store

## Goal and users

People should be able to find an app that works with what they have already connected, install it in about a minute, and share their own apps without leaking their data. Free apps only in v1. Paid apps (Stripe Connect) come later.

The users are the three personas on the journey card (79.0):

- **Installer.** Maya, a freelancer, has Gmail and Stripe connected. She wants apps that just work and never stall on a missing login.
- **Creator.** Sam built Garden Planner with the Matrix agent. He wants to share it for free without leaking his address, photos or keys.
- **Org admin.** Rosa runs Acme Studio. She decides which public apps members can install and publishes internal tools to the team.

Success is defined by 79.0:

- The installer's app is open and useful within a minute, and a missing integration never blocks the install.
- The creator's privacy check runs on their own computer and nothing personal or secret is published. The creator approves every removal, and a public app goes live within 1 business day, for free.
- The admin approves in one click, and members can install only what Acme allows.

## What exists today (re-verified on origin/main 1b7603845b on 2026-12-07; first drafted against the program branch commit e85d1b5e55, which is not on main. Where the gap reports disagree, this section follows the code)

- **The live gallery runs on the gateway, not the platform.** `packages/gateway/src/app-gallery/service.ts:51-197` (`installDefinition` at 73-178, the 2-job `inFlight` cap at 191) installs 31 first-party starters from the bundled `home/system/app-gallery.json`, using `home/app-templates/connected-starter` and pinned-directory staging. The UI is the sandboxed Vite app `home/apps/app-gallery` (930 LOC), and its bridge allowlist is `packages/contracts/src/app-gallery-bridge-policy.ts:4-7`. gaps-claude.md says "Gallery: pf/store-api.ts", but that is not the live gallery.
- **The platform has an unused registry with security holes.** `packages/platform/src/store-api.ts` is mounted with no auth at `main.ts:889-891`:
  - `POST /api/store/apps` takes `authorId` from the request body (`store-api.ts:66-99`), so anyone can publish as anyone.
  - `POST /apps/:id/rate` takes `userId` from the body (102-123), so ratings can be forged.
  - `POST /apps/:id/install` lets anyone inflate install counts (125-144).
  - `searchApps` has no `LIMIT` (`app-registry.ts:237-253`).
  - The only consumer is the profile page fetch at `profile-routing.ts:261`.
- **Publishing is a fake success.** The kernel tool `publish_app` (`packages/kernel/src/ipc-server.ts:846-891`) prints "ready to publish!" and never publishes, which breaks the "vacuously true" rule. `fork_app` and `install_app` (913-971) copy an arbitrary `source_path` through `packages/gateway/src/app-fork.ts`.
- **The verified install path exists but nothing calls it.** `app-runtime/install-flow.ts:1-17` says so in its own note (T081). It provides a rebuild, hash compare, rollback and an ack trust gate, and `distribution-policy.ts:32-36` hardcodes `sandboxEnforced: false`.
- **There are two manifest schemas.** `gateway/src/app-manifest.ts:33` and `gateway/src/app-runtime/manifest-schema.ts:79`. The Store validates with the `app-runtime` one (it carries `runtime` and the `build`/`serve` refinements at 81-85). Its `storage` field is `z.unknown()` (line 50), so `@matrix-os/contracts/store` adds a strict `StoreStorageSchema` (`tables` ≤ 32, column names `SAFE_SLUG`) used only for Store artifacts.
- **Imported apps get no integrations by default.** `app-capabilities/policy.ts:91-108` (`readAppCapabilityAccess`, with `isTrustedFirstParty` at 77-80) gives integrations only to first-party apps that were not imported, or through explicit grants in `system/app-capabilities.json`. Nothing writes that file today; owners edit it by hand.
- **Reusable pieces:**
  - the integration connect flow (`gateway/src/integrations/routes.ts:516-571`, Pipedream stays platform-owned) and `packages/ui/src/integrations/connect-poll.ts`;
  - the readiness derivation (`contracts/src/app-gallery.ts:39-80`);
  - the machine-bound platform credential (`platform/src/platform-token.ts:43`, used by `sites/management-routes.ts:28-46`);
  - the production artifact collector with credential patterns (`gateway/src/sites/bundle.ts:9-45`);
  - `getVersion()` (`gateway/src/system-info.ts:128`);
  - the trash and restore helpers (`gateway/src/trash.ts`);
  - the PostHog server flags (`platform/src/feature-flags/server-flags.ts:21`).

## Scope by Figma frame

| Frame (node) | Name | Requirements |
|---|---|---|
| 79.0 (3196:183368) | Journey card | All; success criteria R-ACC |
| 79 base (3187:148392) | Gallery shell (clone source, not a screen) | R-UI-1 shell only |
| 79.L (3203:6928) | Local components promoted to 03 | R-UI-2 |
| 79.1 (3188:200507), 79.1d (3189:147847) | Store home, light/dark | R-BR-1..5 |
| 79.2 (3189:148383) | Search results with filters | R-BR-6, R-BR-7 |
| 79.3 (3189:148939) | Category · Money | R-BR-8 |
| 79.4 (3189:158410), 79.4d (3189:159053) | App detail | R-DT-1..6 |
| 79.5 (3189:166847) | Install · integrations + inline OAuth | R-IN-1..4 |
| 79.6 (3189:167171) | Install · permissions consent | R-IN-5..7 |
| 79.7 (3189:167464) | Installing | R-IN-8..10 |
| 79.8 (3190:156242) | Installed | R-IN-11 |
| 79.9 (3190:156836) | New Desktop icon | R-IN-12 |
| 79.10 (3190:156962) | Limited mode | R-LM-1..3 |
| 79.11 (3190:160655), 79.11d (3190:161322) | My apps | R-MY-1..5 |
| 79.12 (3191:162206) | Publish · pick the app | R-PB-1 |
| 79.13 (3191:162657) | Listing details | R-PB-2, R-PB-3 |
| 79.14 (3191:163138) | Integrations and permissions | R-PB-4, R-PB-5 |
| 79.15 (3191:171949) | Privacy check running | R-SC-1..5 |
| 79.16 (3191:172401), 79.16d (3191:172992) | Review removals | R-SC-6..8 |
| 79.17 (3191:225606) | Visibility | R-PB-6 |
| 79.18 (3191:226070) | Submitted, in review | R-RV-1..3 |
| 79.19 (3191:226532) | Listing analytics | R-PS-3 |
| 79.20 (3194:187824) | Your listings and states | R-PS-1 |
| 79.21 (3194:188296) | Rejected with reason | R-PS-2 |
| 79.22 (3194:188726) | New version publishing | R-PS-4, R-PS-5 |
| 79.23 (3194:190756) | Blocked by a secret | R-SC-9 |
| 79.24 (3194:191232) | Acme store · admin | R-OR-1..4 |
| 79.25 (3194:191756) | Member requests a public app | R-OR-5 |
| 79.26 (3195:181033) | Empty · no results | R-BR-9 |
| 79.27 (3195:181488) | Error · offline | R-ER-1 |
| 79.28 (3195:182041) | Error · install failed | R-ER-2 |
| 79.29 (3195:182302) | Error · Slack sign-in failed | R-ER-3 |
| 79.30 (3195:182573) | Error · needs a newer Matrix | R-ER-4 |
| Section header (3187:148389) and 36 "Note / 79.x" frames (for example 3188:200504 and 3203:6963) | Annotations, not screens | none; see the design defects below |
| 03 Components "Board / Store" (linked from the 79.L pointer) | `Store/…` components and the `App=…` listing icon set (3188:146304 "Invoice Chaser" … 3188:146333 "Board Notes") | R-UI-2 |
| M9.1 (3230:8850), M9.2 (3230:8993) | Home in Light and Dark | R-BR-1, R-UI-1 |
| M9.3 (3230:9043), M9.4 (3230:9188) | Search and app detail | R-BR-6..9, R-DT-1..6 |
| M9.5 (3230:9268), M9.6 (3230:9339) | Integration review and permission consent | R-IN-1..8 |
| M9.7 (3230:9453), M9.8 (3230:9507) | Installed result and running app | R-IN-9..12, Mobile MB-T3 |

Checked against `get_metadata` on 3187:148388 on 2026-12-07: the section has 74 direct children, which are 37 frames (30 screens, 4 dark variants, the journey card, the base and the pointer), 36 note frames and the section header. Every one of the 37 frames is mapped above. Design defects to send back:

- Every "Note / 79.x" body and the section subtitle still carry text copied from section 78 ("Programme status, coverage by team, rabb…" / "Rabbits interview, watch and read…").
- Section 79 covers desktop. The Mobile page supplies the Store browse, install and launch frames in M9.1–M9.8.
- 79.26 shows "Close matches" but no "Build it with Matrix" state, so R-BR-9's second fallback has no frame.
- There is no frame for a reviewer console (Q2), for "Report a problem" (R-ER-2), or for Store loading skeletons. Loading uses the shared `packages/ui` skeleton row until a frame exists.

## Requirements

**UI shell**

- **R-UI-1.** The Store is one `packages/ui` feature, `StoreView`, with the tabs Discover, My apps, Publishing and `<Org> store`, plus "Publish an app". Every surface renders it through the built-in path `__matrix-store__`: as a Studio tab, a Web Desktop/Web Canvas/Electron Desktop window, and full screen on Web Mobile. The Apps sidebar row reads "Matrix Store · browse and install". On Electron, the hosted Studio Apps launcher opens the existing Store tab using the Store flags and selected computer (program D44). Unknown `__…` paths never fall through to `AppViewer`.
- **R-UI-2.** The 79.L components are built in `packages/ui/src/store/`:
  - `StoreAppTile`, `StoreAppRow` and `StoreResultRow`;
  - `StoreIntegrationChip` (connected, needs connecting, optional, failed);
  - `StoreCreatorAvatar` (person, org, Matrix);
  - `StoreStepper` (done, current, todo);
  - `StorePermissionRow`;
  - `StoreScrubFinding` (removed, kept, blocked).

  They use only `@matrix-os/brand` tokens. The 30 `App=…` icons in 03 (3188:146304–146333: Invoice Chaser, Board Notes and the other example apps) are listing icons for fictional apps. They become seed and e2e fixtures in `tests/fixtures/store/icons/`, not OS icons in `home/system/icons/`: a real listing's icon is the creator's upload, served from the artifact. The 31 "Made by Matrix" listings keep their shipped icons, resolved from each entry's `icon` field in `app-gallery.json` (for example `chess-coach` uses `chess`) through `/icons/{slug}.png` with its `.svg` fallback in `home/system/icons/`.
- **R-UI-3.** Every Store action is in ⌘K through the WS-3 command registry: "Open Matrix Store", "Search the Store", "My apps", "Check for app updates", "Publish an app", and, on a listing, "Get"/"Open". `/` focuses Store search, and Enter on a focused tile opens its detail. Focus order and focus rings follow the frames. Integration chips and listing states never rely on colour alone: each carries its text label and an accessible name such as "Slack, needs connecting".

**Browse**

- **R-BR-1.** The home page has the header "Matrix Store" with the subtitle "Apps run on your Matrix computer…" (79.1). It shows, in this order:
  - a featured hero with "Works with" chips;
  - categories (Work, Money, Sales, Engineering, Home & life, Health, Learning, Games);
  - Made for you;
  - Popular in `<Org>`, subtitled "What your teammates installed" (org members only; hidden, not empty, when fewer than 3 org installs exist, and built from counts only, never from who installed what);
  - Top apps, New this week, and Made by Matrix.
- **R-BR-2.** "Made for you" lists only apps that would be ready with the user's connected integrations (`galleryAppsReadyWith`, at most 6). If the integration inventory is unknown, the section is hidden instead of shown empty.
- **R-BR-3.** "Works with" chips show each integration's state for the target computer: connected, needs connecting, optional, or failed.
- **R-BR-4.** Every tile shows the creator, the rating, the install count and Get. If the app is installed, Get becomes Open.
- **R-BR-5.** The 31 bundled gallery starters appear as first-party "Made by Matrix" listings. They keep their current install path (R-IN-9a).
- **R-BR-6.** Search covers name, tagline, description, category and integration names. The header reads "N apps for 'q' · sorted by best match". The filters are Category, Works with and Org only, and "Ready to use first" orders the results.
- **R-BR-7.** Results are paginated with an opaque cursor, 24 per page, and capped at 10 pages.
- **R-BR-8.** A category page shows a header line plus the same list and filters.
- **R-BR-9.** When there are no results, the page shows "Close matches" (an any-term prefix query), and when that is empty too, "Build it with Matrix", which sends `appGalleryBuildPrompt(q)` to New app. The page never shows a blank list.

**App detail**

- **R-DT-1.** The header shows the icon, name, tagline, creator line (with their app count), rating, review count, installs, version and category. The page has Share and Get, and the line "Installs on `<computer>`" opens a computer picker.
- **R-DT-2.** The preview area shows the listing's screenshots, which were made from the clean copy.
- **R-DT-3.** "Works with · N of M connected" has one row per integration: its purpose, its chip and a Connect action. The footer reads "Missing one? You can still install. The app works in limited mode until you connect it."
- **R-DT-4.** The page also shows:
  - About;
  - Reviews (rating and 2 latest, with "See all" paginated);
  - Where it runs ("On your Matrix computer, in the sandboxed app runtime"; "Its data lives in your Matrix database, not the creator's"; and, for org members only, "You can share it with `<Org>`");
  - Permissions;
  - Version history (version, notes, date; last 10);
  - More from `<creator>`.
- **R-DT-5.** A signed-in installer can rate an installed app from 1 to 5 with an optional review of up to 500 characters, one per listing. They can edit it but cannot submit a second one.
- **R-DT-6.** Share copies `https://app.matrix-os.com/store/<publisher>/<slug>`. A link-only listing resolves through its unguessable link token.

**Install**

- **R-IN-1.** Get opens a 3-step dialog: Integrations → Permissions → Install. A listing with no integrations skips step 1. The dialog has to come from a fresh install plan for the target computer (`planId`, `planRevision`).
- **R-IN-2.** Step 1 reads "It works with N integrations. K are already connected." It shows each account (for example `hamed@acme.studio`) and offers Connect for the missing ones. Its buttons are "Install without `<X>`" and "Continue", and it notes that without X the app runs in limited mode, with the creator's words for what stops working.
- **R-IN-3.** Inline OAuth uses a "Connect `<X>`" card. The card lists what the app can and can't do, taken from the listing's declared actions; the line "It can't read your messages" is generated only from actions the app did not declare. "Continue to `<X>`" runs the existing `/api/integrations/connect` flow in a secure window (an Electron auth window; a Web popup). Completion is detected from the `integration.connected` event or a 2 s readiness poll, and the poll stops after 5 min. Each connected account shows its label and email (for example "Acme Studio account · hamed@acme.studio"), and the step's footer reads "Uses Matrix integrations. Revoke any time…", linking to Settings → Integrations (79.5).
- **R-IN-4.** Connecting never blocks the install. Every integration may be skipped. A required integration that is skipped puts the app in limited mode; it does not refuse the install.
- **R-IN-5.** Step 2, "Allow `<app>` to…", lists every declared capability as a `StorePermissionRow` with the creator's plain-language scope. A list with no capabilities says "This app uses only its own tables". It never says "no permissions" while the app has some.
- **R-IN-6.** Step 2 also shows a banner for each skipped integration, "Runs on `<computer>`" with the sandbox line, and a "Share with `<Org>` after install" toggle that is off by default and shown only to org members.
- **R-IN-7.** "Allow and install" writes integration grants only for the services and actions the listing declared and the user did not skip. They go into `system/app-capabilities.json` under the installed slug, written atomically (tmp file then rename) inside `withOwnerFileMutation` (`gateway/src/owner-file-mutations.ts`), and the owner's hand edits to other apps' entries are preserved. Nothing outside that set is ever granted.
- **R-IN-8.** Installing shows a progress bar and 5 steps:
  1. "Downloaded version V"
  2. "Checked the signature and privacy report"
  3. "Creating its database tables"
  4. "Linking `<services>`"
  5. "Adding it to your Desktop"

  The dialog says "You can close this. It keeps installing." and has a Hide button. Progress continues in the status bar.
- **R-IN-9.** The install pipeline runs on the target computer's gateway.
  - **9a.** First-party listings use the existing `app-gallery/service.ts` installer unchanged.
  - **9b.** Community listings go through these steps:
    1. Download the artifact through the platform (25 MB cap, 30 s timeout).
    2. Verify the sha256 and the platform's Ed25519 signature over `{listingId, versionId, artifactSha256, reviewState}`.
    3. Stage it privately in `data/store-staging/<jobId>` (4 slots).
    4. Copy the prebuilt `dist/` for Vite. For a static runtime, copy the verified static root with its entry page and referenced assets. Publish the installed manifest last in both layouts.
    5. Create its tables with the app DB migration from `storage.tables`.
    6. Write the grants.
    7. Stamp `installed_from: {store: {listingId, versionId}}`.
    8. Publish `matrix.json` last.
- **R-IN-10.** An install job is idempotent per `(computer, listingId, versionId)`. A second Get while a job runs attaches to that job.
- **R-IN-11.** The installed state shows "`<app>` is installed · On `<computer>` · version V". It offers "Add to Desktop" (on by default) and "Pin to dock", and "Share with `<Org>`" for org members. It repeats the limited-mode banner when one applies.
- **R-IN-12.** The new app gets a Desktop icon with a "New" badge and the toast "`<app>` is on your Desktop · Installed from the Matrix Store", with 5 s Undo. Undo removes only the icon placement; the app stays installed and listed in My apps. The icon is placed through WS-9. Web Canvas has no icon grid, so there the app appears in the launcher with the same badge and toast (parity exception, see the surface matrix). "Pin to dock" goes through the WS-9 dock API.

**Limited mode**

- **R-LM-1.** An installed app with an unmet integration shows a `Limited` title-bar badge and a dismissible banner, "Connect `<X>` to enable `<feature>`", with Connect. The rest of the app works.
- **R-LM-2.** Limited mode is derived from the grants and live readiness each time the app opens, never stored as a flag. Connecting an account makes it available. If the integration was skipped, show the app's declared actions for explicit owner approval, then update only that installed app's grants under the owner-file guard. Clear limited mode once the grant and live readiness both permit the action, without a reinstall.
- **R-LM-3.** `MatrixOS.integrations` calls from an app in limited mode return the `approval_required`/`unavailable` code from spec 2732. They never return a fake empty success.

**My apps**

- **R-MY-1.** My apps shows "N apps · K updates" and an "Updates available" panel. Each update row has the version arrow, the release notes and Update.
- **R-MY-2.** "Installed on `<computer>`" is a table with the columns App (version · creator), Integrations (chips), Shared and Last opened. The "Install on" control switches the computer. The list is virtualized.
- **R-MY-3.** The source of truth is each computer's `GET /api/store/installed`, which reads its manifests. The platform `store_installs` table drives analytics and update offers only.
- **R-MY-4.** Uninstall moves the app folder to Trash and asks whether to keep or delete its data. It offers a 5 s Undo, and its app tables are dropped only after the undo window closes and only when the user chose "delete data". The pending drop is a durable `store_pending_drops` row with `drop_after`, run by the job runner, so a gateway restart inside the window neither loses nor hastens it; Undo deletes the row. The row stays visible as "Removing…" until the server confirms; it is never cleared from the list first.
- **R-MY-6.** `GET /api/store/installed` is paginated (cursor, 100 per page). The table virtualizes over the loaded pages and fetches the next page on scroll.
- **R-MY-5.** Updates that add no new permissions or integrations install on their own when the listing has "Send updates automatically" on. Updates that add any ask first. An app whose files the owner has edited (its content hash differs from the installed artifact) is never overwritten; it shows "Edited on this computer · Update manually".

**Publish** (on Electron Desktop, Web Desktop and Web Canvas)

- **R-PB-1.** Pick the app. The list shows owner-built apps (not `installed_from`), each with a line such as "Built Nov 30 · 3 tables · Google Calendar" and its listing state (Published vN, In review, Private app). A "How publishing works" panel sits beside it. The header badge reads "Free to publish".
- **R-PB-2.** Listing details:
  - name, up to 40 characters;
  - category, from the 8 categories;
  - short description, up to 80 characters, with a live counter ("62 of 80");
  - icon;
  - 1 to 6 screenshots;
  - About, up to 2,000 characters.

  A store preview tile shows the listing as people will see it.
- **R-PB-3.** Screenshots are captured from the clean copy running with example data. Electron uses `webContents.capturePage` on the preview window. A browser cannot screenshot a sandboxed `srcdoc` iframe, so Web Desktop and Web Canvas inject a DOM rasterizer into the preview frame only (the clean copy's own document), which posts the PNG back over the bridge; the result is marked "captured", not "uploaded" (proposal, Q12). Uploaded images are allowed, but they are marked for human review.
- **R-PB-4.** "Found in the code" lists every integration the static analyzer detects (`MatrixOS.service(service, action, params)` and manifest `permissions`; `integrations()` lists connections). For each one the creator marks it required or optional and writes a "Without it:" line, which is mandatory for optional ones and at most 120 characters.
- **R-PB-5.** "Matrix checked" lists findings that are true only when checks actually ran:
  - "Every permission is used by the code";
  - "No access to mail, contacts or files";
  - "Runs in the sandboxed app runtime".

  If the analyzer ran on zero files, this pane shows an error, never a pass. Deterministic warnings found while analyzing appear in the same pane as notes, not passes (79.14: "Weather lookups use a key in your code…"), and carry forward into the privacy check as findings.
- **R-PB-6.** Visibility has three options:
  - Public: discoverable;
  - `<Org>` only;
  - Anyone with the link: unlisted.

  There is also a toggle, "Send updates automatically", that is on by default. The copy reads: "Every listing gets automated checks. Public apps also get a human review on first publish."
- **R-PB-7.** v1 accepts only `runtime: "static"` and `runtime: "vite"` apps. `node` apps run server code outside the iframe sandbox, so they show "This app needs a server and can't be published yet".

**Privacy scrub** (on the creator's computer, using Matrix AI for free)

- **R-SC-1.** The check makes a clean copy of the app (source plus `dist/`, excluding `node_modules`, VCS and dotfiles) in `data/store-staging/<draftId>/clean`. The owner's app and its data are never modified.
- **R-SC-2.** It runs these detectors in chunks of up to 64 KB and up to 8 chunks per wave:
  1. Deterministic detectors:
     - credential patterns (from `sites/bundle.ts` plus provider key formats and entropy above 4.0 on tokens of 20 characters or more);
     - integration credential files (`.matrix/cache/**`, Pipedream or OAuth token JSON);
     - private path references (`~/`, `/home/`, `file://`, absolute owner-home paths).
  2. App DB sample records: owner rows are replaced with at most 6 synthetic example rows per table, or the table is left empty.
  3. An AI pass for personal data in strings, JSON and markdown: names, emails, phone numbers, street addresses, photos referenced by path.
- **R-SC-3.** The AI pass goes only through the platform scrub relay (see Security architecture). Only chunk text from the clean copy is sent, never the app's database, its real rows or files outside the app. The draft copy "Your code never leaves this computer. Only AI requests go to the Matrix AI Gateway." is not true, because the AI requests carry code chunks; that would be a vacuous claim. The screen instead says: "Your app and its data stay on this computer. Only the text being checked goes to Matrix AI, which doesn't keep it." (wording to confirm, Q13). The relay's AI output is untrusted: it is parsed with `StoreScrubFindingSchema`, it can only propose findings, and replacements are applied by the deterministic rewriter after the user reviews them, so prompt text inside the app cannot change files or skip a finding.
- **R-SC-4.** The progress screen shows "Chunk i of n · `<dir>` · F files in all", a checklist of six rows, and the free badge "Runs on your computer · AI by Matrix, free". The six rows are:
  - Made a clean copy;
  - Personal data;
  - Secrets and tokens;
  - Sample records;
  - Private file references;
  - Integration credentials.
- **R-SC-5.** The check survives the page closing. It survives a gateway restart by resuming from the last completed chunk; findings for each chunk are committed in one transaction. On completion it sends a notification.
- **R-SC-6.** The review screen shows count tiles for Personal data, Secrets, Sample records, Private files and Credentials, and grouped findings. Each finding shows its file and line, the masked before and the after (for example `wk_live_9f…c2 → installer's own key`), its state and a Restore/Remove action. A side panel shows the diff and the reason ("Why").
- **R-SC-7.** Restoring a finding publishes that original value. Restore is unavailable for credentials and secrets that match a high-confidence pattern: they are `blocked`, not `removed`.
- **R-SC-8.** "Looks good · continue" is enabled only after the user has seen every finding group. If there are zero findings, the screen says "Nothing personal found in N files" and states how many files were checked. It never says "clean" over zero checked files.
- **R-SC-9.** When a secret cannot be removed safely (minified or vendor code), publishing pauses with a banner and a "Blocks publish" finding. The user has three choices:
  - "Let Matrix fix it" starts an agent task through WS-5 with a fixed prompt to remove the credential, use a supported Matrix integration when one exists, and rebuild. Keep publishing blocked when the app still needs an unsupported embedded credential. The wait has an owner and a timeout: after 30 min without a finished task the panel shows "Matrix couldn't finish this · Fix it yourself", and the draft stays paused, never waiting forever;
  - "Leave the file out";
  - "Fix it yourself" opens the file in the editor.

  After any of them, the scrub compares the new artifact with the scanned one by per-file sha256 and rescans every file that changed or was added (a rebuild can replace many `dist/` chunks, not just the affected one), with the full personal-data and secret checks. Earlier results for those files are invalidated; their findings return to unseen, and R-SC-8's "seen every finding group" applies again, so Continue stays disabled until the changed bytes are checked and reviewed. Unchanged files keep their results. The screen also says "N other changes are ready" with Review them.

**Review and publisher states**

- **R-RV-1.** Submitting uploads the clean artifact, the listing and a scrub-report summary (counts and finding hashes, never the values) to the platform. The platform stores it in R2 by its sha256 and runs automated checks on every listing version:
  - manifest schema;
  - runtime compatibility;
  - the deterministic secret rescan, which catches restored secrets;
  - declared versus detected capabilities (the same analyzer, run on the server);
  - malware heuristics: remote-code `eval`/`new Function`, crypto-miner signatures, obfuscation ratio above 0.6;
  - CSP-incompatible external hosts;
  - size limits.
- **R-RV-2.** When human review is required, the listing waits in the reviewer queue:
  - public listings on their first publish;
  - any version that adds permissions or integrations;
  - uploaded screenshots.

  Otherwise it goes live as soon as the automated checks pass.
- **R-RV-3.** The "Submitted" timeline has four steps: Submitted (time · version · visibility), Automatic checks passed (with their detail), Human review (with its start time; "usually within 1 business day"), and Live. "What you submitted" lists Visibility, Integrations (each marked required or optional), Privacy check ("31 removed · 1 kept") and Version (79.18). A step that has not run shows as pending, never as passed, and "Automatic checks passed" requires at least one `store_checks` row with `passed` and none `failed`.
- **R-PS-1.** Your listings shows "N apps · total installs". Each row shows its state:
  - Live (version · visibility · installs · rating);
  - New version pending ("Live users keep 1.0 until it passes");
  - In review;
  - Reviewer replied, with the reply and the requested fix;
  - Rejected, with its reason;
  - Draft ("Stopped at `<step>`").
- **R-PS-2.** A rejected listing shows the reason, the rule id and text (for example "Rule 2.1 · Ask only for the data the app needs"), and "What would pass" as a Now → Change to pair. The appeal is one text field of up to 1,000 characters. The history is timestamped.
- **R-PS-3.** Analytics cover the last 30 days:
  - installs with the change against the previous 30 days;
  - rating;
  - installs by day;
  - install sources (search, category, Made for you, your link);
  - the latest ratings.

  The creator sees aggregates only. Sources with fewer than 5 installs are folded into "Other".
- **R-PS-4.** A new version shows "What changed" (files added, modified or removed since the last live version), the release notes, and a privacy check of the changed files only. When permissions and integrations are unchanged it is auto-approved and labelled "No new permissions, so it installs on its own". Growth sends it back to human review. "Cancel version" withdraws it.
- **R-PS-5.** Rollout is a toggle, "Update the N people who have it", and R-MY-5 governs it on each computer. The live version keeps serving until the new one is live.

**Org store** (default: low-risk apps install instantly)

- **R-OR-1.** The `<Org> store` tab appears for org members. Its header reads "`<Org>` store · N members · you are an admin" (admins) or "· N members" (members). Admins also see a "Waiting for approval" queue, paginated at 20 per page. Each request shows the requester, the app, the reason quote, the scopes and Approve/Decline.
- **R-OR-2.** "Public apps for members" offers three policies:
  - **Low-risk apps install instantly** (the default). Apps asking for mail, files, payments or admin scopes need approval.
  - **Admin approves everything.**
  - **Anything allowed.**
- **R-OR-3.** A version is broad-access if it declares any of these:
  - mail read or send;
  - files outside its own app;
  - payments or finance read;
  - CRM writes;
  - admin scopes;
  - any spec 2732 risky scope.

  Anything else is low-risk. The classification is computed on the server from declared capabilities.
- **R-OR-4.** "Approved by you · N broad-access apps" lists them with on/off toggles. "Built at `<Org>` · org only" lists org listings with Open and "Publish to `<Org>`".
- **R-OR-5.** When a member's install needs approval, the dialog says "`<Org>` approves public apps first", "Ask `<Org>` to approve `<app>`", and "`<admin>` gets your request. The admin will see it can: …". It has a reason field of up to 280 characters. Beside it, "Install instantly at `<Org>`" lists up to 3 low-risk or already-approved listings in the same category, so the member is never left with only a wait (79.25). The request lands in the admin's queue and the WS-4 inbox. A decision notifies the member, and an approval permits a fresh install plan for the approved listing version and manifest. Recheck current policy, readiness and grants before resuming. A different version or changed approved capabilities require a fresh approval.

**Errors**

- **R-ER-1.** Offline:
  - A banner reads "You're offline · Showing the store from `<time>`. Your installed apps still work. Installing needs a connection." with Try again.
  - "Your apps work offline" lists the installed apps with Open.
  - "From your last visit" shows cached listings, dimmed, with "Get when online".
- **R-ER-2.** A failed install reads "`<app>` didn't install · Nothing was changed on `<computer>`". The failed step is marked with a generic reason, and the dialog offers Try again and "Report a problem". No visible app folder is left behind. "Report a problem" sends `POST listings/:id/report` with a reason enum (`install_failed`, `broken`, `misleading`, `privacy`, `other`), the failed step code and an optional note of up to 500 characters; it never sends logs or file contents. Reports land in the reviewer queue, and 5 distinct reporters within 7 days flag the listing for review (Q14).
- **R-ER-3.** When integration sign-in fails, the card reads "`<X>` didn't connect", followed by the safe reason from the allowlist (for example "Your Slack workspace needs an admin to approve Matrix"). It offers Try again and "Install without `<X>`", and states "Reminders stay in the app until you connect".
- **R-ER-4.** When the computer is too old, the page reads "Needs Matrix `<min>` or newer · `<computer>` runs `<current>`", with "Update `<computer>`" (the existing system update action). Get is disabled until the computer is updated.

## UX rules from the quality bar, applied

- **Perceived latency.**
  - Get and Open paint the dialog or window within 1 frame, from the cached listing.
  - Hovering or focusing a tile for 120 ms prefetches its listing and its install plan.
  - Skeletons appear only after 150 ms. The cached home renders first and server data reconciles into it.
- **Optimistic UI.**
  - Approve, Decline, policy changes, rating, finding Restore/Remove and Visibility apply instantly and reconcile by `revision`.
  - On a 409 the user's choice stays visible with "Changed elsewhere · Review", and nothing silently reverts.
  - Install is never optimistic about completion. The tile shows "Installing…" from the job event, not "Open".
  - Destructive actions (uninstall, discard draft, cancel version, decline) never clear local state before the server confirms; the item shows a pending state until then.
- **Coyote time.**
  - The "reconnecting" state appears only after 800 ms without a heartbeat, and offline (R-ER-1) after 5 s.
  - Uninstall, Leave file out and Cancel version get a 5 s Undo.
  - The OAuth window poll tolerates a 2 s blip.
- **Hitstop.**
  - There is one 60–80 ms settle and an accent pulse at two moments: "is installed" (79.8) and "Live in the Matrix Store" (79.19).
  - Neither appears on routine actions, and both are skipped under reduced motion.
- **Graceful degradation.**
  - A missing integration means limited mode.
  - An unknown integration inventory hides "Made for you".
  - A platform outage serves the cached catalog marked stale.
  - A scrub relay outage pauses at the AI step with "Resume", and the deterministic results are kept.
  - A failed home section shows its own inline error and never blanks the page.
- **Progressive disclosure.** Version history, full reviews, diffs and finding details are one click away. Install shows 3 steps, never one long form.
- **Information scent.**
  - Every tile shows the creator, rating, installs and its "Works with" state.
  - Get shows "Installs on `<computer>`", and My apps shows the computer, last opened and integrations.
  - Search results show which fields matched.
- **Liveness.**
  - Every install job and scrub has a heartbeat, written every 5 s.
  - A watchdog marks a job `failed: stalled` after 90 s without progress, and a scrub after 10 min of AI wait. Either state surfaces in My apps or Publishing with a retry.
  - A review older than 2 business days shows "Taking longer than usual" to the creator and pages the reviewer rotation.
  - Status chips carry `asOf`, and data older than 10 min is labelled stale.
- **Deadlock freedom.**
  - Gateway lock order: owner-file mutation coordinator → store job lock. Platform lock order: listing → version → org policy.
  - No network call happens inside a transaction or lock: downloads, relay calls and R2 uploads happen before or after.
  - An org approval waiting on an admin who has left the org is auto-declined after 14 days, with a notification. Every pending org request expires after 14 days even when its admins remain.
  - The Store's waits form a fixed, acyclic graph, so no cycle detector is needed: install job → OAuth (5 min) or org approval (14 days); scrub → relay (45 s × 3) or blocked-secret agent task (30 min); version → checks worker (2 min lease) → human review (paged at 2 business days). Each edge has a timeout and an owner, and no Store wait depends on another Store wait in the reverse direction.
- **Linearizability.**
  - The install job state machine (`planned → downloading → verifying → staging → tables → grants → publishing → installed|failed`) has one writer, the job runner, with `UPDATE … WHERE revision = :base`.
  - Listing version state (`draft → checks → in_review → live|rejected|withdrawn`) has one writer per transition, the checks worker or a reviewer, under the same revision check.
  - Every view reads the `store.*` events from the WS-2 ordered stream.
  - An org approval is applied exactly once: a unique `(request_id)` decision with `ON CONFLICT DO NOTHING`.
- **Vacuously true.**
  - The Store never shows "All checks passed" with zero checks, "Nothing personal found" over zero files, "N of M connected" with M = 0 (that row is hidden), "0 updates" as a success badge, "Approved by you · 0" as a list, or analytics charts with no installs. Empty states say empty.
  - Every required test lane asserts that at least one store test ran.
- **Keyboard and accessibility.** R-UI-3. Hitstop and progress animations are interruptible and never block input. Every dialog step is reachable and completable by keyboard, which the journey e2e tests drive in at least one run per journey.

## Observability and zero-bug policy

- PostHog events (server-side where the server decides, no personal data, no app content): `store_listing_viewed`, `store_install_started`, `store_install_completed` (duration, listing kind, limited-mode flag), `store_install_failed` (step, error code), `store_integration_connect_result`, `store_scrub_completed` (files, chunks, finding counts by kind, duration), `store_scrub_paused`, `store_version_submitted`, `store_version_decided`, `store_org_request_decided`.
- Error tracking: every `StoreError` mapped to `unavailable` or `busy` is captured with its internal cause on the server.
- SLO dashboard "Matrix Store" (created with `bun run observability:posthog-alerts`): install success ≥ 99% (excluding user cancel), install p95 < 20 s, scrub completion ≥ 98%, automated checks p95 < 2 min, human review p90 < 1 business day.
- Zero-bug policy: Store bugs found in the dev build go to the WS-8 queue with the program's 2-day (high) and 7-day (low) deadlines. WS-8 takes no new layer while it has an open high bug.

## Data model

### Platform (Kysely; migration step `matrix-store` in `database/migrations/matrix-store.ts`)

**Expand** (S-A1, S-A5, S-B4, S-C1):

- `store_publishers(id, owner_clerk_id UNIQUE, display_name, kind person|org|matrix, org_id NULL, created_at)`
- `store_listings(id, publisher_id, slug, visibility public|org|link, org_id NULL, link_token_hash NULL, category, status draft|live|removed, live_version_id NULL, install_count, rating_sum, rating_count, search tsvector GENERATED, revision, created_at, updated_at)`, with `UNIQUE(publisher_id, slug)`, a GIN index on `search`, and `(status, visibility, category)`
- `store_listing_versions(id, listing_id, version semver, manifest jsonb, capabilities jsonb, risk low|broad, min_matrix_version, artifact_sha256, artifact_bytes, signature, signing_key_id, scrub_summary jsonb, release_notes, state checks|in_review|live|rejected|withdrawn, review_required bool, auto_update bool, revision, submitted_at, decided_at)`, with `UNIQUE(listing_id, version)`
- `store_checks(version_id, check_id, status passed|failed|skipped, detail_code, ran_at)`, with `PK(version_id, check_id)`
- `store_reviews(id, version_id, reviewer_id, decision approved|rejected|changes_requested, rule_id, message, created_at)`
- `store_appeals(id, version_id, message, created_at)`
- `store_ratings(listing_id, user_id, rating, review, updated_at)`, with `PK(listing_id, user_id)`
- `store_installs(listing_id, owner_clerk_id, machine_id, version_id, installed_at, removed_at NULL)`, with `PK(listing_id, owner_clerk_id, machine_id)`
- `store_install_events(id, listing_id, version_id, source search|category|made_for_you|link|org|other, day date)`. It stores no user id; the daily aggregates come from this table.
- `org_store_policies(org_id PK, install_policy low_risk_instant|admin_all|anything, revision)`
- `org_store_requests(id, org_id, requester_clerk_id, listing_id, version_id, reason, status pending|approved|declined|expired, decided_by, revision, created_at)`, with `UNIQUE(org_id, requester_clerk_id, listing_id) WHERE status='pending'`
- `org_store_listing_approvals(org_id, listing_id, reviewed_version_id, reviewed_capabilities_digest, enabled, revision)`. The install gate requires both the immutable version and its canonical capability digest to match. An old enabled approval cannot authorize a replacement version
- `store_scrub_usage(owner_clerk_id, day, tokens_in, tokens_out, microusd)`, with `PK(owner_clerk_id, day)`
- `store_reports(id, listing_id, version_id, reporter_clerk_id, reason, step_code NULL, note, day date, created_at)`, with `UNIQUE(listing_id, reporter_clerk_id, day)` written with `ON CONFLICT DO NOTHING` so one person cannot flood a listing (S-A5)

**Account deletion.** Each layer that adds an owner-keyed table updates `platform/src/account-deletion/cleanup-data.ts` in the same transaction block that today deletes `app_ratings`, `app_installs` and private `apps_registry` rows (131-147): the publisher becomes anonymous and keeps live public listings, private and org listings are removed, and the user's ratings, installs, requests, reports and scrub usage are deleted. This lands with each table, not in the contract phase.

**Migrate.** `apps_registry` rows are copied into `store_listings` with `status='removed'` so they never surface unverified. The 31 first-party listings are seeded from `home/system/app-gallery.json` with `publisher.kind='matrix'`.

**Contract**, one host-bundle release after S-R1:

- drop the POST routes of `/api/store` (done immediately in S-A1 because they are a live hole);
- re-point the profile-page fetch to `/api/store/v2/catalog?publisher=` (S-R1);
- drop `apps_registry`, `app_ratings` and `app_installs` in S-R2.

`PLATFORM_SCHEMA_REVISION.generation` is bumped per layer by the coordinator.

**Gateway** (owner Postgres, `packages/gateway/src/store/repository.ts`, `CREATE TABLE IF NOT EXISTS`, the same pattern as `os-view-state/repository.ts`):

- `store_install_jobs(id, listing_id, version_id, state, step, error_code, revision, heartbeat_at, created_at)`, with `UNIQUE(listing_id, version_id) WHERE state NOT IN ('installed','failed')`
- `store_publish_drafts(id, app_slug, listing jsonb, step, revision, updated_at)`
- `store_scrub_chunks(draft_id, chunk_index, status, findings jsonb)`, with `PK(draft_id, chunk_index)`
- `store_scrub_decisions(draft_id, finding_id, decision removed|kept, revision)`
- `store_pending_drops(app_slug PK, tables jsonb, drop_after, revision)` (R-MY-4)

The gateway repository receives the owner Postgres handle by injection and never closes it; the gateway's shutdown path owns the pool.

Installed-state truth stays in the manifest's `installed_from` field.

## Contracts

- **Zod** (`packages/contracts/src/store/*.ts`, subpath `@matrix-os/contracts/store`):
  - `StoreListingSchema`, `StoreListingVersionSchema`, `StoreCapabilitySchema` (service, actions, required, withoutItCopy ≤ 120, purposeCopy ≤ 120), `StoreCatalogPageSchema` (items ≤ 24, `nextCursor`, `asOf`, `stale`), `StoreSearchQuerySchema` (q ≤ 100, category enum, worksWith ≤ 8 ids, orgOnly, cursor ≤ 256);
  - `StoreInstallPlanSchema`, `StoreInstallStartSchema` (planId, planRevision, skipped services, shareWithOrg), `StoreInstallJobSchema`;
  - `StoreInstalledAppSchema`, `StorePublishDraftSchema`, `StoreScrubFindingSchema` (kind, file ≤ 512, line, maskedBefore ≤ 120, after ≤ 120, confidence, state), `StoreSubmitSchema`;
  - `StoreOrgPolicySchema`, `StoreOrgRequestSchema`, `StoreEventSchema` (a discriminated union on `type`);
  - every action endpoint uses a discriminated union on `type`.

  The pure helpers `classifyStoreRisk`, `analyzeAppCapabilities` and `scanDeterministicSecrets` are shared by gateway and platform.
- **OpenAPI paths**, generated by WS-2 from the operation registry. The gateway routes, all under `/api/store`, are:

  | Group | Routes |
  |---|---|
  | Catalog | `GET catalog/home`, `GET search`, `GET categories/:id`, `GET listings/:id`, `GET listings/:id/reviews`, `POST listings/:id/report` |
  | Install | `POST installs/plan`, `POST installs`, `GET installs/:jobId`, `POST installs/:jobId/retry` |
  | Installed | `GET installed`, `POST installed/:slug/update`, `DELETE installed/:slug`, `POST installed/:slug/restore` |
  | Ratings | `PUT listings/:id/rating` |
  | Publishing | `GET publish/apps`, `POST drafts`, `PATCH drafts/:id`, `POST drafts/:id/scrub`, `GET drafts/:id/findings`, `PATCH drafts/:id/findings`, `POST drafts/:id/blocked/:findingId/resolve`, `POST drafts/:id/submit`, `DELETE drafts/:id` |
  | Publisher | `GET publisher/listings`, `GET publisher/listings/:id/analytics`, `POST publisher/versions/:id/appeal`, `POST publisher/versions/:id/cancel` |
  | Org | `GET org/:orgId`, `POST org/:orgId/requests`, `POST org/:orgId/requests/:id/decision`, `PUT org/:orgId/policy`, `PUT org/:orgId/approvals/:listingId` |
- **SDK** (`@matrix-os/client`, module `packages/client/src/store/`):

  | Area | Methods |
  |---|---|
  | Catalog | `store.catalog.home`, `search`, `category`, `listing`, `reviews`, `report` |
  | Install | `store.install.plan`, `start`, `get`, `retry` |
  | Installed | `store.installed.list`, `update`, `uninstall`, `restore` |
  | Ratings | `store.ratings.set` |
  | Publishing | `store.publish.apps`, `drafts.create`, `update`, `scrub`, `findings`, `decide`, `resolveBlocked`, `submit`, `discard` |
  | Publisher | `store.publisher.listings`, `analytics`, `appeal`, `cancelVersion` |
  | Org | `store.org.get`, `request`, `decide`, `setPolicy`, `setApproval` |
  | Events | `store.subscribe(types, cursor)` |

  The registry operations use the same names, so MCP and CLI (`matrix apps publish`, `matrix store search|install`) come from WS-2 generation.
- **Events** (WS-2 ordered stream): `store.install.progress|completed|failed`, `store.scrub.progress|completed|blocked`, `store.version.state`, `store.review.message`, `store.org.request|decision`, `store.updates.available`, `store.kill`. Every event is built with `StoreEventSchema.parse` by its producer and validated again by the client before it reaches UI state. An event is emitted only after the write it describes has committed, and carries the new `revision` and `asOf`.
- **Lists are bounded.** Every list route takes an opaque cursor and returns at most: catalog 24, reviews 20, installed 100, publisher listings 50, analytics 30 daily points, org queue 20, findings 200 per group.

## Security architecture

**Auth matrix**

| Route | Auth | Body limit |
|---|---|---|
| Gateway `/api/store/*` reads | Owner principal (`requireRequestPrincipal` plus an owner-id match, as in `app-gallery/routes.ts:13-17`). There is no dev fallback. | — |
| Gateway `/api/store/*` mutations, including DELETE | Same | 4 KB; drafts 64 KB; screenshots 2 MB each, at most 6 |
| Platform `GET /api/store/v2/{catalog,search,categories,listings/:id}` | Public, `visibility='public'` and `status='live'` only. Org and link listings need machine auth. Rate limit 60/min per IP through `createBoundedRateLimiter` (`platform/src/request-admission.ts:14`, capped at 10,000 keys; WS-8 adds no new Map) keyed by `runtimeSelectionSourceKey`. `CDN-Cache-Control: max-age=60`. | — |
| Platform link-token resolve (`GET /api/store/v2/l/:token`) | Public; the token is 32 random bytes base64url, stored only as a SHA-256 hash and compared with `timingSafeTokenEquals` (`platform-token.ts:3`). Rate limit 20/min per IP. A wrong token is `not_found`. | — |
| Gateway `POST /api/store/listings/:id/report` | Owner principal; forwarded with the machine bearer | 4 KB |
| Platform `/internal/containers/:handle/store/*` | Machine-bound bearer (`buildPlatformSyncVerificationToken`, runtime-epoch checked, owner = the machine's Clerk user) | 32 KB; artifacts 25 MB streamed to R2 |
| Platform `/internal/containers/:handle/store/scrub/complete` | Machine bearer plus per-draft budget | 96 KB |
| Platform `/admin/store/reviews*` | Clerk session plus the `STORE_REVIEWER_USER_IDS` allowlist; mutations also require a same-origin `Origin` header (CSRF) | 16 KB |
| Org routes | Machine bearer plus Clerk `org:admin` for decisions and policy (via WS-11 `resolveOrgRole`); members can request | 4 KB |
| Legacy `/api/store` | GET only, until the contract phase | — |

**Validation**

- Every path, query and body is validated with Zod at the boundary: Store-owned IDs (`:id`, `:jobId`, `:findingId`, `:listingId`) are UUIDs and `:orgId` uses `ClerkOrganizationIdSchema`, `:slug` is `SAFE_SLUG`, cursors are ≤ 256 characters and opaque (HMAC-signed by the server, so a forged cursor is `invalid_request`), and every action body is a discriminated union on `type`.
- Slugs use `SAFE_SLUG` and file paths `resolveWithinHome`.
- No server-side fetch in the Store takes a user-supplied URL. The gateway fetches only `PLATFORM_INTERNAL_URL` paths it builds itself, with `redirect: "error"` and `AbortSignal.timeout`. Listing icons and screenshots arrive as uploaded bytes, never as URLs. The "CSP-incompatible external hosts" check reads hosts from the artifact and never fetches them.
- All gateway file work (clean copy, staging, sweeps) uses `fs/promises`; no sync file I/O runs in a request handler.
- An artifact's entries are checked for no symlinks, no `..`, at most 2,000 files, at most 5 MB each and at most 16 levels deep.
- Manifests use `AppManifestSchema` with `runtime ∈ {static, vite}`.
- Screenshots must be PNG or WebP and are re-encoded on the server.

**Errors**

- Clients get only the generic codes: `invalid_request`, `not_found`, `conflict`, `busy`, `too_large`, `unavailable`, `approval_required`, `incompatible`, `paused`.
- Services throw a typed `StoreError(code, cause)`, never a raw `Response`; one `mapStoreError` per app (gateway and platform) turns it into the status and code, so auth failures, validation and misconfiguration cannot look like a missing listing. A missing `platformUrl`, machine token, signing key or repository is `unavailable` (503), never `not_found`.
- The details of Pipedream, R2, Postgres and the AI provider are logged on the server only. Integration sign-in reasons come from a fixed allowlist.
- The UI maps codes to fixed copy. It never renders a server string; an unknown code shows the generic "Something went wrong. Try again."

**Credentials**

- Install never copies any token. Grants name services and actions, and the owner's own connections serve the calls.
- The scrub relay holds the provider key on the platform.
- Artifact signing uses `STORE_SIGNING_KEY` (Ed25519) from Secret Manager. Computers ship only the public keys, in the host bundle, as a keyring keyed by `signing_key_id` so a key can rotate without breaking installed computers. Because the signed payload includes `reviewState`, the platform signs again when a version goes `live`; the gateway installs community versions only with `reviewState = live`.
- Kill-list responses are signed with the same keyring, so a forged or replayed response cannot quarantine or un-quarantine an app; each carries a monotonic sequence and the gateway ignores older ones.

**Third-party data flow**

- The scrub relay sends chunk text from the clean copy to the managed AI route (Cloudflare Workers AI through the existing managed route client). No owner database rows, no files outside the app and no user identifiers are sent; the request carries only the draft id hash for budgeting. The provider's retention and training terms for this route must be confirmed before the copy in R-SC-3 can say "doesn't keep it" (Q13).
- PostHog receives only the events listed under Observability.

**Trust**

- Store apps are `installed_from` and therefore imported. They never receive the trusted first-party default, and they never get spec 2732 `MatrixOS.os` until 2732 project 6 lands.
- A kill list (`store.kill` event plus a 6 h poll) quarantines a listing: the gateway refuses to serve its app documents and shows "Removed from the Matrix Store for safety", keeping the owner's data.

## Integration wiring

**Startup**

- **Platform.** `main.ts` mounts the store with `createStoreRoutes({ db, platformSecret, objectStore: resolveStoreObjectStorage(env) ?? sitesObjectStore, signingKey, flags })`, which replaces the line at 891. `createStoreChecksWorker` runs every 15 s with `FOR UPDATE SKIP LOCKED`, and its stop is added to the shutdown list.
- **Gateway.**
  - `registerAppManagementRoutes(app, { homePath, store: { platformUrl, machineToken, db } })` registers the store routes beside the gallery routes (`server/app-management-routes.ts:24-26`). Its only caller is `server/home-utility-routes.ts:199`, not `server.ts`, so the single-line options change lands there. When `platformUrl` or the machine token is missing, the routes still mount and answer `unavailable`.
  - `createStoreJobRunner` resumes jobs left non-terminal on boot, and runs due `store_pending_drops`.
  - Clear the update and kill-list pollers on shutdown.
  - **Platform delivery.** WS-2 A4 publishes committed review decisions, reviewer replies, org requests and org decisions on the authorized platform stream. Store consumers use `client.subscribe(name, { after })` with the S5 cursor. Reconnect uses bounded replay, and `resync_required` reloads the authorized snapshot. Deduplicate deliveries by event sequence and entity revision. Recheck current org membership and role for admin events. S-B4 and S-C2 depend on A4.
  - The hourly staging sweep uses `lstat` and skips symlinks. It deletes abandoned, unreferenced staging after 24 h. Keep a clean copy referenced by a live, paused or resumable draft until the draft is submitted or discarded. Recheck the draft reference and revision under its mutation guard immediately before removing a copy.
  - **Shutdown drain**, in this order: stop accepting new Store mutations (`busy`); stop the pollers and the sweeper; abort in-flight downloads and relay calls through their `AbortController`s; leave jobs and scrubs non-terminal at their last committed step, so the boot resume picks them up; then drop the reference to the repository handle (the gateway closes the pool it owns). The job runner never writes after `close()`.
- **Platform shutdown.** The stops of `createStoreChecksWorker` and the R2 orphan sweeper are added to the platform close list. An in-flight check releases its lease on stop, or the 2 min lease reclaims it after a crash.
- **Flags.**
  - The client gates the Store on `studio_v2 && studio_v2_store` (WS-2 flag registry).
  - The platform keys `matrix-store`, `matrix-store-install` and `matrix-store-publish` are added to `PLATFORM_FEATURE_FLAGS`.
  - When a kill switch is off, the matching mutations return `paused`, and installed apps keep working.

**Consumes**

| From | Interfaces |
|---|---|
| WS-2 | `createMatrixClient`, `client.computer(slot)`, `APP_OS_OPERATIONS` + `PUBLIC_API_BINDINGS` entries and `defineApiRoute`, `client.computer(slot).subscribe` and platform `client.subscribe` (S5 cursor convention), `featureGate` (server) and `client.flags.get` (client) |
| WS-3 | `registerTabSurface('__matrix-store__')`, the Apps rail sidebar entry API, `useStudioComputers()` for the install target, the ⌘K command registry (R-UI-3), the status-bar progress item for R-IN-8 (fallback until it lands: a persistent toast) |
| WS-9 | `desktop.icons.placeNew({ path, badge: 'new', undoMs: 5000 })`, the dock pin API for "Pin to dock", the Web Canvas launcher badge; the app icon menu calls our `store.installed.uninstall` |
| WS-11 | `resolveOrgRole(clerkUserId, orgId)`, `sharing.shareAppWithOrg(slug, orgId)` |
| WS-4 | the `InboxSource` interface `{source, list(cursor), subscribe(onChange)}` and `ActivityInboxItemSchema`: WS-8 implements source `store` with kinds `store.org_request`, `store.review`, `store.blocked_secret` |
| WS-5 | `chats.create({ prompt, cwd })` (R19) for "Let Matrix fix it" |
| WS-15 | the Matrix-absorbed spend ledger policy for the scrub budget; the deep link to Settings → Integrations |
| WS-17 | renders the Native Mobile screens on `client.store` |
| Existing | `/api/integrations/connect`, `/api/integrations`, `integration.connected`, `app-db-migration`, `trash`, `getVersion`, `withOwnerFileMutation`, `createBoundedRateLimiter` |

**Produces**

- the `@matrix-os/contracts/store` schemas;
- `client.store.*` and the `store.*` events;
- the `StoreView` component and `__matrix-store__`;
- `store.installed.uninstall` (consumed by WS-9);
- `classifyStoreRisk` (consumed by WS-11 for org fleet templates);
- the registry operations (consumed by WS-2 for MCP and CLI).

## Failure modes

**Timeouts**

| Call | Timeout |
|---|---|
| Platform catalog | 5 s |
| Artifact download | 30 s |
| R2 put | 30 s |
| Scrub relay per chunk | 45 s, 2 retries with jitter |
| OAuth wait | 5 min |
| Install job | 90 s without progress |
| Total install | 10 min |
| Platform-change poll, kill-list poll, update poll | 10 s each; a failure backs off to the next interval and marks `asOf` stale |
| Link-token resolve, report, rating | 5 s |
| Platform R2 get (artifact download proxy) | 30 s |
| Blocked-secret agent task (WS-5) | 30 min |

**Concurrency**

- Per computer: at most 2 install jobs (the same as the gallery's `inFlight`), 8 queued, 1 active scrub, and 3 open drafts.
- A duplicate Get attaches to the running job.
- Draft and decision writes are revision-checked.
- Org requests are unique while pending.
- The rating upsert uses `ON CONFLICT`, and the `rating_sum`/`rating_count` change happens in the same transaction.
- An install-count increment happens in the same transaction as the `store_installs` insert, using `ON CONFLICT DO NOTHING RETURNING`.
- A review decision writes `store_reviews`, the version `state` (`WHERE revision = :base`), the listing's `live_version_id` and the re-signed `signature` in one transaction. Signing is local crypto, so no network call is inside it.
- An org decision writes the decision row (`ON CONFLICT DO NOTHING`), the request `status` and, on approval, `org_store_listing_approvals` in one transaction.
- Every multi-row platform write in the Store goes through `db.transaction()`; no Store route reads outside a transaction and then writes inside a later one.

**Crash recovery**

- The manifest is published last, so a crash before it leaves only private staging. The sweeper removes it.
- A crash after publishing finishes the job as `installed` on boot when the stamped manifest matches.
- Scrub chunks are durable, so the scrub resumes.
- Platform check jobs are reclaimed with `SKIP LOCKED` after a 2 min lease.

**Offline and reconnect**

- The client keeps the last home page plus up to 200 listings: 2 MB in the Electron store or IndexedDB on Web, evicted LRU.
- The event subscription resumes from its cursor.
- Install progress is re-read with `GET installs/:jobId` after a reconnect.

**Partial failure**

- If the grants write fails after the tables were created, the job rolls back. The app tables stay (they are empty, so the orphan is acceptable) and are reused on retry.
- If the R2 put succeeds but the DB insert fails, the object is orphaned. A daily sweep deletes objects that no version references and that are older than 24 h.

## Resource management

- Gateway caches:
  - catalog LRU of 200 entries with a 60 s TTL;
  - plan map of 32 entries with a 10 min TTL;
  - OAuth pending map of 16 entries with a 10 min TTL.

  The subscriber caps come from WS-2.
- Staging: 4 install slots and 3 draft workspaces per owner, including paused drafts. Submission or discard releases the draft slot and makes its workspace eligible for cleanup. The 24 h cleanup TTL applies to abandoned staging without a live reference. The hourly symlink-safe sweep rechecks the reference before deletion.
- Scrub budgets:
  - at most 400k tokens per draft version;
  - at most 2M tokens per owner per day;
  - a global daily cap `STORE_SCRUB_DAILY_USD` (default $50). Once it is reached, the AI step pauses with "Resume tomorrow" and the deterministic results are kept.

  This usage is Matrix-absorbed and never charged to the user's credit.
- Platform limits:
  - artifacts up to 25 MB;
  - versions per listing up to 200, keeping the last 10 artifacts (older ones are pruned when no install references them);
  - pending org requests up to 200 per org.
- Analytics rows are kept for 400 days.

## Performance budgets (CI)

| Budget | Target | Measured by |
|---|---|---|
| Get/Open to dialog paint | < 50 ms | Playwright `performance.measure` in `tests/e2e/store/perf.e2e.test.ts` (Web Desktop and Electron) |
| Store tab switch (warm) | < 100 ms | same |
| Home first content (cold) | p95 < 400 ms | same, against a seeded platform |
| Search keystroke to results | p95 < 150 ms | same, with an 80 ms debounce counted |
| Catalog query on 10k listings | plan uses the GIN index (asserted in PGlite, like the other `tests/platform` suites); < 20 ms on real Postgres | `tests/platform/store/search-plan.test.ts` (EXPLAIN shape), and the latency in `tests/e2e/store/perf.e2e.test.ts` against the seeded platform |
| Install of a fixture vite app (2 MB) | p95 < 20 s; "useful within a minute" | `tests/e2e/store/install-journey.e2e.test.ts` timing |
| Deterministic scrub throughput | ≥ 5 MB/s | `tests/gateway/store/scrub-throughput.test.ts`, an ordinary vitest test that asserts the rate (a `bench` file does not fail CI) |
| My apps with 10k rows | 60 fps (no long task > 50 ms) | Playwright long-task observer |
| No layout shift on dialogs and toasts | CLS = 0 | same |

The perf suite runs in the e2e CI lane on every PR that touches a WS-8 path. A budget miss fails the PR, and the suite asserts that every budget was measured at least once (a skipped measurement fails, never passes).

## Surface matrix

| Surface | UI | Behavior | State/recovery | Automated tests | Real evidence |
|---|---|---|---|---|---|
| Web Canvas | `__matrix-store__` window | full; a new app lands in the launcher with the "New" badge instead of a Desktop icon (79.9 exception: Canvas has no icon grid) | shared | e2e | required |
| Web Desktop | `__matrix-store__` window | full | shared | e2e | required |
| Electron Desktop | Studio tab and window | full; OAuth in an auth window; screenshots by capturePage | shared | e2e (Electron) | required |
| Web Mobile | full-screen `StoreView` | browse, detail, install, My apps, org approvals | shared | e2e (mobile viewport) | required |
| Native Mobile (WS-17) | native screens on `client.store` | same as Web Mobile | shared | Jest plus a device run | required |

**Parity exceptions:**

- **Proposed, awaiting Hamed (Q6):** on Web Mobile and Native Mobile, publishing shows listing states, review replies and appeals (79.20, 79.21), but drafting, the scrub review (79.13–79.17) and blocked-secret fixes are desktop-only. Those screens need a code diff and file editing.
- **Recorded:** Web Canvas places a new app in the launcher, not on a Desktop icon grid (R-IN-12). Web OAuth uses a popup where Electron uses an auth window (R-IN-3). Web screenshots use the in-frame rasterizer where Electron uses `capturePage` (R-PB-3, Q12).
- Web Mobile and Native Mobile use M9.1–M9.8 for browse, install and launch. WS-8 supplies the full-screen Web Mobile host. WS-17 mounts it from More for the selected computer under program D32, and owns the native `client.store` screens. Verify both live on their respective surfaces.

## Acceptance (journey e2e, Web Desktop and Electron; Web Mobile where noted)

| Test file | What it covers |
|---|---|
| `tests/e2e/store/browse.e2e.test.ts` | 79.1, 79.1d, 79.2, 79.3, 79.26 (+ Web Mobile) |
| `tests/e2e/store/install-journey.e2e.test.ts` | 79.4 → 79.5 (fake OAuth provider) → 79.6 → 79.7 → 79.8 → 79.9 (+ Web Mobile) |
| `tests/e2e/store/limited-mode.e2e.test.ts` | 79.10; connect a skipped service and verify its action stays denied. Decline consent and verify it remains denied. Explicit owner approval clears the badge and the same app action succeeds without a reinstall. Run on both Web Desktop and Electron. |
| `tests/e2e/store/my-apps.e2e.test.ts` | 79.11, 79.11d; update and uninstall with undo |
| `tests/e2e/store/publish-journey.e2e.test.ts` | 79.12 → 79.13 → 79.14 → 79.15 (stub relay) → 79.16 → 79.17 → 79.18 |
| `tests/e2e/store/publisher-states.e2e.test.ts` | 79.19, 79.20, 79.21, 79.22 |
| `tests/e2e/store/blocked-secret.e2e.test.ts` | 79.23 |
| `tests/e2e/store/org-store.e2e.test.ts` | 79.24, 79.25 |
| `tests/e2e/store/errors.e2e.test.ts` | 79.27, 79.28, 79.29, 79.30 |

The journeys run in the existing e2e lane (`vitest.e2e.config.ts`, which includes `tests/e2e/**/*.e2e.test.ts`, run by `bun run test:e2e:run` in `ci.yml`). Web cases drive Playwright Chromium; Electron cases drive `_electron` under `xvfb-run`, the same way `tests/e2e/app-ai-electron.e2e.test.ts` does, and get their own `ci.yml` step. Each journey asserts at least one executed check, and each is named after its user outcome, its fault (for example "a failed grants write leaves no visible app"), and the surface it runs on, following `docs/dev/testing-effectiveness.md`. The fake OAuth provider and the stub relay replace only the external service; the gateway, platform routes, Postgres (PGlite in unit tests, real Postgres in e2e) and the renderer stay real. Each screen PR includes a Figma side-by-side for its node ids.

## Dead code removed

| Path | Evidence | Layer |
|---|---|---|
| `packages/platform/src/store-api.ts` POST routes | Unauthenticated, spoofable (see above) | S-A1 |
| `packages/platform/src/store-api.ts`, `app-registry.ts` (whole) | Replaced by `platform/src/store/*`; `getAppRating`, `listAppRatings` and `deleteApp` have no non-test callers | S-R1 (tables S-R2) |
| Kernel tools `publish_app`, `fork_app`, `install_app` (`ipc-server.ts:846-971`) and their allowlist entries `mcp__matrix-os-ipc__publish_app` and `mcp__matrix-os-ipc__fork_app` (`kernel/src/options.ts:50-51`) | Fake success, and arbitrary source copy | S-R1 |
| `packages/gateway/src/app-publish.ts`, `app-fork.ts`, `app-upload.ts` and their `package.json` exports (`./app-publish`, `./app-fork` at lines 8-9) | `app-publish` and `app-fork` are used only by the kernel tools above (`ipc-server.ts:859, 926, 961`) and their tests; `app-upload.ts` has no export and only `tests/gateway/app-upload.test.ts` imports it | S-R1 |
| `packages/cli/src/commands/app-publish.ts` and `tests/cli/app-publish.test.ts` | Imported only by its own test; local HMAC "store" | S-R1 |
| `home/apps/app-gallery/**` | Replaced by `StoreView`. The manifest is kept with `hidden: true`, and its launch path is aliased to `__matrix-store__` so existing pins keep working | S-R1 |
| `isAllowedAppGalleryBridgeRequest` and its two callers, `shell/src/components/app-viewer-bridge-policy.ts:27` and `desktop/src/shared/native-app-gateway.ts:50,60` | Only the retired app used it; the starter identities (`APP_GALLERY_STARTER_IDENTITIES`) stay | S-R1 |

Kept on purpose:

- `app-gallery/pinned-directory.ts` and `filesystem.ts`, because `server/file-routes.ts:41`, `project-metadata.ts:5` and the `chat/project-setup-*`, `chat/agent-recipe-skills.ts` and `project-agent-context*.ts` modules import them;
- `/api/app-gallery`, because the Get Started ports `shell/src/components/get-started/shell-get-started-port.ts` and `desktop/src/renderer/src/features/get-started/desktop-get-started-port.ts` call it (they feed `packages/ui/src/get-started/app-gallery-step.tsx`), until WS-15 migrates them;
- `install-flow.ts`, which gets wired in instead of deleted.

## Risks and open questions for Hamed

1. **Org-only listings.** Do they need org-admin approval? 79.20 shows "Board Notes · Acme Studio only · Submitted 2h ago". Proposal: they go live after automated checks if the publisher is an admin, and otherwise wait in the admin queue.
2. **Human review staffing and tooling.** There is no reviewer console in Figma. Proposal: platform `/admin/store/reviews` plus `matrix store review` for allowlisted reviewers, with a target of 1 business day. Who is on the rotation?
3. **Review guidelines.** They have to exist before public launch, because 79.21 cites "Rule 2.1". Who writes them? The proposed home is `docs/store/review-guidelines.md`.
4. **Scrub cost caps.** Proposed: 400k tokens per draft, 2M per owner per day, $50 per day globally, all Matrix-absorbed. This has to be confirmed with WS-15 against the starter-credit policy.
5. **Excluding `node` runtime apps from v1** (R-PB-7).
6. **Mobile parity exception** for publishing (surface matrix). Confirm whether mobile publishing is limited to listing status, review replies and appeals, with drafting and scrub review on desktop.
7. **Existing homes keep `apps/app-gallery`.** Hiding it and aliasing it relies on the template update path; protected user paths are never deleted.
8. **Production rows in `apps_registry`.** The count is unknown. The migration hides them all (`status='removed'`).
9. **Account-free first run** (WS-3): the Store requires sign-in, and Browse shows "Sign in to browse".
10. **Store apps and spec 2732 risky scopes.** Store apps get no risky scopes until 2732 project 6. Is that right for v1?
11. **Pre-existing problems outside WS-8's paths**, reported to their owners: `gateway/src/integrations/routes.ts:516-536` (`/connect`) returns `parsed.error.issues` (line 530) and `Unknown service: ${service}` (line 536) to the client. Its body limit does exist: the shared connect router applies `bodyLimit({ maxSize: 4096 })` first (`integrations/native-gmail/connection-routes.ts:34`). The same `issues` leak is at lines 693 and 796. The Store's inline OAuth calls this route, so R-ER-3 maps every failure to the allowlist on the client regardless.
12. **Web screenshot capture.** Browsers cannot screenshot a sandboxed `srcdoc` iframe. Proposal: inject a DOM rasterizer into the preview frame only and treat its output as "captured" (no human review). The alternative is upload-only on Web, which sends every Web creator to human review. Which one?
13. **Privacy-check copy and AI retention.** The draft copy "Your code never leaves this computer" is false, because the AI pass sends code chunks. Is "Your app and its data stay on this computer. Only the text being checked goes to Matrix AI, which doesn't keep it." acceptable, and do the managed route's terms allow "doesn't keep it"?
14. **Reporting a listing.** Figma has "Report a problem" only on 79.28. Should the detail page (79.4) also get "Report this app" for a public store, and is "5 distinct reporters in 7 days flags the listing" the right threshold?
15. **Platform delivery, resolved.** Review and org events use the WS-2 A4 platform stream and S5 replay.


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Renamed (consumed):** `client.forComputer` → `client.computer(slot)`; `defineOperation` → `APP_OS_OPERATIONS` + `PUBLIC_API_BINDINGS` entries and `defineApiRoute`; `client.events.subscribe` → `client.computer(slot).subscribe` (and platform `client.subscribe`); `isFeatureEnabled` → `featureGate` / `client.flags.get`; `registerStudioSurface` → `registerTabSurface`; `useComputers()` → `useStudioComputers()`; `inbox.items.upsert` → WS-8 implements the WS-4 `InboxSource` with source `store`; `chats.startTask` → `chats.create`. The umbrella flag is `studio_v2_store` (was `store_v2`).
- **Added to Produces:** `StoreListingSchema.kind: "app" | "view" | "theme" | "rabbit_template"`, `store.catalog.list({ kind })` and `store.catalog.killList()` (S-A1); installing a non-app kind delegates to its owner (`views.install.preview`, `themes.apply`, `rabbits.templates.import`) in S-A4. Consumers: WS-2 B6, WS-6 B5.
- **Q15 answered:** WS-2 adds platform streams (`client.subscribe`, A4), so review and org-approval delivery need no 30 s poll.
- **Ownership:** WS-8 owns `shell/src/components/settings/sections/IntegrationsSection.tsx`; WS-15 removes its two MCP mounts additively.
- **Pre-existing issue recorded:** `/api/integrations/connect` lacks `bodyLimit` and leaks Zod issues; it is now inside WS-8's integration surface and is fixed in S-A4.

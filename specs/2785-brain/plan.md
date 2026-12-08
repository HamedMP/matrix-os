# 2785 Brain: implementation plan

Spec: `specs/2785-brain/spec.md` · Ticket: ENG-763 (stack ticket for every layer; each PR body names ENG-763 and its native stack) · Flags: `studio_v2` && `studio_v2_brain`, plus the sub-flags in spec §9.

Five native GitHub stacks (`gh stack`):

| Stack | Layers | Wave | Depends on |
|---|---|---|---|
| 7A `brain-vault` | 6 | 2 | none |
| 7B `brain-her` | 4 | 2 | 7A-L1 |
| 7C `personal-apps` | 4 | 2 (late) | 7B-L2 |
| 7D `company-brain` | 6 | L1 Wave 2, L2–L6 Wave 3 | 7A-L2 |
| 7E `company-connectors-contract` | 3 | 3 + quality week | 7D-L6 |

Each stack has at most 6 layers. Each PR stays within 50 files and 3,000 additions (lockfile excluded). Estimated sizes are noted on the heaviest layers; a layer that would exceed the limit moves its overflow into a follow-on stack after the current one merges, never into a 7th layer.

Waves match the program (`2780 spec.md`): WS-7 is Wave 2. Anything that consumes a Wave 3 workstream (WS-10 calendar writes, WS-11 org/sharing, WS-13 Slack transport) ships its UI hidden behind a sub-flag in Wave 2 and is switched on in Wave 3, or is placed in a Wave 3 layer (7D-L2..L6, 7E).

Every layer is a working vertical slice: contract → gateway → `@matrix-os/client/brain` → UI → tests, dark behind its flag.

Per-layer gate:
- `bun run typecheck`, `check:patterns`, `test`, `react-doctor` on changed React project dirs, and `build:shell:production` when `shell/` changes;
- a Figma side-by-side for the named frames, citing the node ids listed on each layer (light and dark where a dark frame exists);
- live evidence on a preview VPS (Web Canvas, Web Desktop) plus Electron on the Mac;
- Greptile 5/5 on the current head.

Agents never merge.

**Test boundaries** (`docs/dev/testing-effectiveness.md`): concurrency tests (revision checks, lease takeover, `ON CONFLICT` captures, one active onboarding session, access-request dedupe) use independent real Postgres connections on the CI Postgres service, not mocks. Vault tests use a real temp home with the real chokidar watcher. ACL tests pass real connector ACL mapper output into the real search SQL. Contract tests feed producer output into the real consumer schema (Brain → WS-5/6/13 ports, platform MCP forward → gateway handler). Provider fixtures are recorded responses validated by the production Zod schemas; the model is a stub route behind the real app-AI runtime. Every bug fix records a red/green replay. Every required lane fails on zero executed tests.

## Ownership

**Exclusive to WS-7:**
- `packages/contracts/src/brain/**`
- `packages/gateway/src/brain/**`
- `packages/gateway/src/company-brain/**`
- `packages/gateway/src/startup/brain.ts`
- `packages/client/src/brain/**` (subpath `@matrix-os/client/brain`)
- `packages/ui/src/brain/**`, `packages/ui/src/brain-onboarding/**`, `packages/ui/src/company-brain/**`
- `packages/platform/src/brain-mcp/**`
- `desktop/src/main/brain/**`, `desktop/src/renderer/src/features/brain/**`
- `shell/src/components/brain/**`
- `home/apps/{brain-subscriptions,brain-people,events,birthdays,chores,todo}/**` (slugs per spec A-8; the gallery's `subscriptions`/`people` stay with WS-8)
- `home/system/icons/{brain,brain-subscriptions,brain-people,events,birthdays,chores}.{svg,png}` (new names only; existing `subscriptions.svg`, `people.svg`, `todo.svg`, `v3-todo.png` are not edited, because template sync never replaces an existing home icon)
- `tests/{contracts,gateway,ui,e2e,perf}/brain/**`
- `specs/2785-brain/**`

WS-7 also deletes these, by agreement with WS-15:
- `packages/gateway/src/onboarding/company-brain-readiness.ts`
- `packages/gateway/src/onboarding/company-brain-routes.ts`
- `tests/gateway/company-brain-readiness.test.ts`

**Shared files, single-line additive changes only:**
- `packages/contracts/package.json` and `packages/client/package.json`: one subpath export each.
- `packages/gateway/src/server.ts`: one mount line. The net change is negative, because L1 of 7D removes the demo mount at lines 146, 675 and 1264. The file is at 1,970 LOC, so nothing more is added there.
- `packages/contracts/src/os-view.ts` and `shell/src/lib/builtin-apps.ts`: `__brain__` entries.
- `shell/src/components/Desktop.tsx` (1,405 LOC, owned by WS-9) and `shell/src/components/canvas/CanvasWindow.tsx`: one lazy `case "__brain__"` each. WS-9 is told about Desktop.tsx's size.
- The WS-3 rail registry: one `registerRailItem` call.
- `shell/src/lib/os-bridge.ts` and the desktop app-view bridge: a `brain` namespace, about 20 lines.
- `distro/customer-vps/host-bin/matrix-sync-bundled-home-assets` (host bundle, coordinated with WS-1): add `"brain/"` to `userOwnedPrefixes` (7A-L1) and the A-8 slug guard, one function that skips every file of an app slug whose home `matrix.json` is not system-owned first-party (7C-L1), with a test in `tests/platform/`.
- `packages/gateway/src/app-capabilities/routes.ts` (110 LOC, shared): `brain.*` kinds only, delegating to `brain/bridge-handler.ts`.
- `packages/gateway/src/slack/company-service.ts` is **not** edited by WS-7. WS-13 (spec 2795) removes the thread capture and runs `slack/storage-scrub.ts`, which rewrites legacy `slack_thread` rows through WS-7's revisioned `CompanyBrainService` write. WS-7 supplies `captureMatrixMessage` and rejects thread text at the API.
- `packages/kernel/src/ipc-server.ts`: the `memory_search` delegation to `BrainSearchPort`, landed by WS-5 (7A-L5 only exports the port).
- `tests/e2e/onboarding-activation.spec.ts`: delete the company-brain cases (295–340, 363–365).
- `pnpm-lock.yaml`: only through `pnpm install` from the root (adds `d3-force` in 7A-L3; it must be older than the 7-day `minimumReleaseAge`).
- `home/apps/todo/src/App.tsx` is 767 LOC today: 7C-L4 extracts before adding, so it ends below its starting size.

---

## Stack 7A `brain-vault`

### 7A-L1 `feat(brain): open the ~/brain vault in Studio, Desktop and Canvas`
- **Files:**
  - `packages/contracts/src/brain/{index,vault,events,errors}.ts`
  - `packages/gateway/src/brain/{database,migrations,path-policy,vault-service,vault-routes,events,errors,flags}.ts` (migrations create only `brain_settings`, `brain_sources`, `brain_items`, `brain_links`, `brain_events`)
  - `packages/gateway/src/startup/brain.ts`
  - `packages/client/src/brain/{index,vault,events}.ts`
  - `packages/ui/src/brain/{BrainSurface,BrainSidebar,VaultTree,NoteEditor,EmptyVault,ConflictBanner}.tsx`, `packages/ui/src/brain/brain-store.ts`
  - `desktop/src/renderer/src/features/brain/BrainView.tsx`, `shell/src/components/brain/ShellBrain.tsx`
  - `home/system/icons/brain.{svg,png}` (Figma `3165:111838`)
  - the shared one-liners: os-view, builtin-apps, Desktop, CanvasWindow, rail, server.ts, sync prefix, package exports
  - Estimated ~38 files, ~2,600 additions. Overflow rule: the "Show diff" conflict view and per-folder counts move to 7A-L2, so all three surfaces still ship in L1.
- **Failing tests first** (`tests/gateway/brain/vault-routes.test.ts`, `vault-path-policy.test.ts`, `migrations.test.ts`; `tests/ui/brain/note-editor-conflict.test.tsx`; `tests/contracts/brain-vault.test.ts`):
  - `../`, absolute, symlinked and non-`.md` paths are rejected;
  - a `dev-default` principal is rejected;
  - the flag off returns 503 `unavailable` through `featureGate` (never 404);
  - an oversized PUT returns 413, and a DELETE without a body still passes `bodyLimit`;
  - a stale `baseEtag` returns 409, and the UI keeps the local text;
  - when sync publishes after an editor reads its base and before Brain obtains the same path lock, the save returns 409 and keeps the synced bytes. If the lock is lost just before publication, return retryable busy and preserve the current file;
  - concurrent `bootstrapBrainDatabase` calls are idempotent;
  - templates are created with `wx` and never overwrite;
  - the tree is paginated (≤ 500 entries per page);
  - a crash between temp write and rename leaves the old note intact, and the sweep removes the stray temp (symlinked temps are skipped); a temp only 2 min old at boot survives the boot sweep and is removed by the periodic sweep once older than 10 min (fake timers); shutdown clears the sweep timer;
  - a startup failure in the brain bootstrap leaves the gateway up and Brain routes returning 503 `unavailable`;
  - shutdown drains SSE subscribers before the pool closes.
  - with fake timers, a quiet healthy events stream (heartbeat every 15 s) never shows Reconnecting or offline; a missed heartbeat shows Reconnecting at due + 800 ms and offline at due + 5 s; a closed stream shows them at once.
- **Acceptance:** with the flags on, Brain opens from the rail and `__brain__` in all three surfaces. Notes are created, edited and saved with conflict handling. L6.3 shows "Meet your brain" (wired to 7B-L3 once it exists; until then it is hidden). Delete goes to trash with a 5 s undo.
- **Frames:** A1 `3158:149730` (tree and editor), L6.3 `3185:127840`.
- **Consumes:** WS-3 `registerRailItem` and `packages/ui` primitives; WS-2 client base and flag reader.
- **Wave:** 2.

### 7A-L2 `feat(brain): index the vault with backlinks, unlinked mentions and unified search`
- **Files:**
  - `packages/gateway/src/brain/indexer/{watcher,markdown,reconcile,job-runner}.ts`
  - `packages/gateway/src/brain/{links-service,rename-rewrite}.ts`
  - `packages/gateway/src/brain/search/{service,routes,rrf,federated-chats,federated-files,app-sources}.ts`
  - `packages/contracts/src/brain/search.ts`, `packages/client/src/brain/search.ts`
  - `packages/ui/src/brain/{BacklinksPane,SearchView,SearchResultRow,SearchPreview}.tsx`
- **Failing tests first:**
  - an API edit is searchable within 1 s (indexed in the write path), and an out-of-band edit within 2 s with the real chokidar watcher on a temp home; with the watcher forced into polling fallback, within 7 s and the footer shows the degraded state;
  - a rename rewrites inbound `[[links]]` atomically;
  - the debounce map is capped (overflow triggers a rescan);
  - "Link all" is one write per note;
  - deleted chats disappear from results immediately (federated, no copy);
  - the result counts equal the items actually searched;
  - queries containing tsquery/SQL metacharacters (`'`, `&`, `|`, `!`, `:*`) return correct matches without error (bound `websearch_to_tsquery`), and queries over 500 chars get 400.
- **Acceptance:** A1 backlinks pane with linked and unlinked mentions; A6 search over notes, Notes app, Todo, chats and files on the current computer; "Ask instead" is shown but disabled until L5.
- **Frames:** A1 `3158:149730`, A6 `3160:126921`.
- **Consumes:** WS-5 `client.chats.search`, WS-9 `fileSearch` (files rows hidden, not faked, until WS-9 lands).
- **Wave:** 2.

### 7A-L3 `feat(brain): add the graph view`
- **Files:** `packages/gateway/src/brain/graph-service.ts` (and its route), `packages/contracts/src/brain/graph.ts`, `packages/client/src/brain/graph.ts`, `packages/ui/src/brain/graph/{GraphView,GraphFilters,GraphHoverCard}.tsx`, `packages/ui/src/brain/graph/layout.worker.ts`, plus `d3-force` in `packages/ui`.
- **Failing tests first:**
  - responses are capped at 2,000 nodes and 8,000 edges, with a `hiddenCount`;
  - depth is limited to 1–3;
  - type counts match the database;
  - in the perf test, layout causes no main-thread long task over 50 ms;
  - dark tokens only (a lint rule against raw colours).
- **Acceptance:** A2 and A7 filters, depth, orphans, the ring on the selected note, and hover details.
- **Frames:** A2 `3158:152969`, A7 `3158:157871`.
- **Wave:** 2.

### 7A-L4 `feat(brain): add daily notes and ⌘⇧Space quick capture`
- **Files:**
  - `packages/gateway/src/brain/{daily-service,capture-service,capture-routes,internal-capture-routes,detect}.ts`
  - `packages/contracts/src/brain/{daily,capture}.ts`, `packages/client/src/brain/{daily,capture}.ts`
  - `packages/ui/src/brain/{DailyNote,CaptureOverlay,CaptureToast}.tsx`, `packages/ui/src/brain/capture-queue.ts`
  - `desktop/src/main/brain/{capture-shortcut,capture-window}.ts`
- **Failing tests first:**
  - a duplicate `clientCaptureId` is a no-op;
  - an append under an `etag` race retries at most 3 times and never loses text;
  - Undo within 5 s removes the capture and reverts the append;
  - the offline queue is capped at 200 and replays once;
  - captures are rate-limited to 120/min;
  - the internal route rejects a bad HMAC or timestamp;
  - the brief block is replaced idempotently by its marker;
  - detection finds people, tags and dates without a model call.
- **Acceptance:** the A3 daily note with live calendar/tasks/brief panels; the A4 overlay in Electron within 100 ms (pre-warmed) and in-app on Web; `BrainCapturePort` is ready for WS-13.
- **Frames:** A3 `3158:153655`, A4 `3158:157706`.
- **Consumes:** WS-9 global-shortcut registry, WS-14 `voice.sessions.open` → `VoiceSessionHandle` (the voice button is hidden when it is unavailable), WS-6 brief writer.
- **Wave:** 2.

### 7A-L5 `feat(brain): answer questions from your brain with cited sources`
- **Files:** `packages/gateway/src/brain/ask/{service,routes,citations,prompt}.ts`, `packages/gateway/src/brain/{mcp-tools,search-port}.ts`, `packages/contracts/src/brain/ask.ts`, `packages/client/src/brain/ask.ts`, `packages/ui/src/brain/{AskView,CitationList,ScopePane,AskAboutNote}.tsx`.
- **Failing tests first:**
  - with zero snippets, the model is never called (`no_sources`);
  - an invalid `[n]` is stripped, and an answer with zero valid citations is `ungrounded`;
  - the prompt has ≤ 8 snippets and ≤ 12k characters, and no tools;
  - no route gives `no_route` while search still returns;
  - a 30 s timeout keeps the sources;
  - snippets are framed as untrusted;
  - Google-origin snippets are dropped when `GoogleDataInferenceAuthority.authorize` denies the route, and the scope pane shows the dropped count (spec S-6);
  - the MCP tools enforce the owner principal;
  - the Ask rate limit (20/min) returns `capacity`.
- **Acceptance:** A5 (sources render before the answer), "Ask about this note", "Ask instead", ⌘⏎ from capture; `BrainSearchPort` is exported for WS-5.
- **Frames:** A5 `3160:126378`.
- **Consumes:** app-ai runtime (existing), google-data inference authority (existing), WS-2 `registerCoreMcpServers` (WS-2 M5).
- **Wave:** 2.

### 7A-L6 `feat(brain): search other computers and opted-in terminals`
- **Files:** `packages/client/src/brain/fan-out.ts`, `packages/ui/src/brain/{ComputerChips,SourceCounts}.tsx`, `packages/gateway/src/brain/sources/{terminal-source,secret-scrub}.ts`, `tests/perf/brain/{search,ask,vault-tree,graph}.bench.ts` and the matching Playwright perf specs.
- **Failing tests first:**
  - each computer times out at 800 ms and an offline one shows a chip, never "all searched";
  - fan-out is capped at 8 and the LRU cache at 256 entries;
  - the terminal source is off by default;
  - the scrubber removes `sk-…`, tokens and `/home/…` secrets;
  - each tab keeps ≤ 256 KiB, with a 200-tab cap;
  - every perf budget in spec §10 is asserted.
- **Acceptance:** the A5/A6 terminal and computer rows; the perf lane runs in CI.
- **Frames:** A5 `3160:126378`, A6 `3160:126921`.
- **Consumes:** WS-3 `clientFor(computerId)` (over WS-2 `client.computer(slot)`), WS-1 `TerminalTranscriptReader`.
- **Wave:** 2.

## Stack 7B `brain-her`

### 7B-L1 `feat(brain): connect sources with consent, pause and forget`
- **Files:**
  - `packages/gateway/src/brain/sources/{service,routes,consent,forget,pause,job-leases}.ts`
  - `packages/gateway/src/brain/sources/google/{purpose,gmail-source,calendar-source,contacts-source,provenance}.ts`
  - `packages/contracts/src/brain/sources.ts`, `packages/client/src/brain/sources.ts`
  - `packages/ui/src/brain/settings/{BrainSettingsPanel,SourceList,ConsentCard,ForgetDialog,PausedBanner,PrivacyPage}.tsx`
- **Failing tests first:**
  - pause stops workers within 2 s;
  - the forget preview counts equal the actual deletes;
  - Undo within 5 s cancels, and the purge runs in batches of 1,000 per transaction;
  - forget revokes through google-data;
  - consent scope toggles limit what is fetched (only header fields when the body scope is off);
  - the lease takeover after expiry is single-writer (`WHERE revision`);
  - provider errors map to generic codes;
  - a 10 s fetch timeout;
  - the Gmail source calls only `messages.list`, `messages.get`, `history.list` (any other method fails the test), never stores attachments, and keeps ≤ 1,200-char snippets (spec S-2);
  - Google-origin rows are registered with google-data provenance, and a google-data purge delivery removes them (S-6);
  - forget removes Brain-written blocks from person notes and keeps the person's own text; a source with nothing learned shows "Nothing learned … yet" and still revokes;
  - a crash mid-forget resumes at boot.
- **Acceptance:** Settings → Brain lists sources; the C3 card is reusable; C9, C10 and C11 work outside onboarding.
- **Frames:** C3 `3164:111150`, C9 `3166:114509`, C10 `3166:114695`, C11 `3166:114901`. C9 copy tests assert each privacy line against the runtime fact (spec S-5).
- **Consumes:** WS-16 Gmail live check (ENG-637); WS-15 Settings host. Gmail stays limited to test users until ENG-638.
- **Wave:** 2.

### 7B-L2 `feat(brain): learn people, subscriptions, dates and chores from sources`
- **Files:** `packages/gateway/src/brain/entities/{repository,routes,schemas}.ts`, `packages/gateway/src/brain/extract/{subscriptions,people,recurring,dates,chores,runner}.ts`, `packages/contracts/src/brain/entities.ts`, `packages/client/src/brain/entities.ts`, `packages/ui/src/brain-onboarding/{AnalysingView,LearnedView,DiscoveryFeed}.tsx`.
- **Failing tests first:**
  - a subscription needs 2 receipts or a renewal email, and is never invented from one mention;
  - currencies are never summed together;
  - `lastUsedAt` is null without evidence;
  - candidate → confirmed is one transaction that also writes the person note with `wx`;
  - a revision-mismatched update gets 409;
  - evidence is capped at 8;
  - the source watchdog trips at 90 s and the phase caps at 10 min with partial results;
  - extraction makes no model call (a stub route records zero requests, spec S-7).
- **Acceptance:** C4 shows live discoveries with per-source progress; C5 has editable groups and nothing persists before "Looks right".
- **Frames:** C4 `3164:111421`, C5 `3165:110892`.
- **Wave:** 2.

### 7B-L3 `feat(brain): meet your brain by voice`
- **Files:** `packages/gateway/src/brain/onboarding/{session-repository,routes,noted-extractor}.ts`, `packages/contracts/src/brain/onboarding.ts`, `packages/client/src/brain/onboarding.ts`, `packages/ui/src/brain-onboarding/{HerOnboarding,VoiceHello,LifeInterview,NotedChips,TalkOrType}.tsx`.
- **Failing tests first:**
  - the session resumes at its stage after reload;
  - there is one active session per owner (partial unique index);
  - the Noted extractor validates its output and uses no tools, and its cost stays under the free allowance;
  - without voice, it falls back to typing;
  - chips are capped at 50 and can be corrected;
  - the "turned into text on your computer" line renders only when the voice session reports local STT (O-1);
  - only utterance text (≤ 4 KiB/turn) reaches the onboarding route, and the route used matches what C9 shows (O-2).
- **Acceptance:** C1, C12 and C2 work by voice and by typing; L6.3's "Meet your brain" opens it; WS-15's first-run door opens it.
- **Frames:** C1 `3164:110754`, C2 `3164:110963`, C12 `3166:115112`.
- **Consumes:** WS-14 `voice.sessions.open` → `VoiceSessionHandle`, WS-15 first-run door and `freeOnboardingAllowance`.
- **Wave:** 2.

### 7B-L4 `feat(brain): suggest apps, routines and a first rabbit, then finish onboarding`
- **Files:** `packages/gateway/src/brain/onboarding/{suggestions,completion}.ts`, `packages/ui/src/brain-onboarding/{SuggestionsView,HatchView,DoneView}.tsx`, `tests/e2e/brain/{brain-her,brain-privacy}.e2e.ts`.
- **Failing tests first:**
  - decisions are revision-checked, with Undo within 5 s;
  - the counter is exact;
  - completion lists only the records that were created, and with zero accepted shows "Your Brain is ready" instead of an empty list;
  - a hatch failure or 30 s timeout leaves onboarding resumable at C7 with a visible "Try again";
  - the rabbit preview comes from WS-6 (producer → consumer contract test);
  - the hitstop is skipped under reduced motion.
- **Acceptance:** journeys 1 and 2 of spec §12 pass on Web Desktop and Electron.
- **Frames:** C6 `3165:111276`, C7 `3165:111612`, C8 `3166:113960`.
- **Consumes:** WS-6 `client.rabbits.drafts.{create,hatch}`, `client.rabbits.routine.updateSchedule`; WS-9 Desktop placement API.
- **Wave:** 2.

## Stack 7C `personal-apps`

### 7C-L1 `feat(apps): add Subscriptions fed by your brain`
- **Files:** the `brain` namespace in `shell/src/lib/os-bridge.ts` and the desktop bridge; the `brain.*` kinds in `app-capabilities/routes.ts`; `packages/gateway/src/brain/{bridge-handler,reminders/scheduler}.ts`; `home/apps/brain-subscriptions/{matrix.json,index.html,vite.config.ts,tsconfig.json,src/*}`; the `brain-subscriptions` icon; the A-8 slug guard in `matrix-sync-bundled-home-assets`.
- **Failing tests first:**
  - the bridge denies an app without a manifest `brain` grant;
  - the reminder fires N days before and is idempotent per renewal;
  - zero subscriptions shows the empty state;
  - mixed currencies give separate totals;
  - limited mode without Gmail allows manual add;
  - the cancel link must be HTTPS, credential-free and on the sender's verified domain, otherwise only the domain is shown;
  - "Last used" shows "—" without an evidence signal;
  - template sync into a home that already has a gallery-installed `subscriptions` app adds no files to it (A-8).
- **Frames:** D1 `3165:111916`, D8 `3166:113783`.
- **Wave:** 2.

### 7C-L2 `feat(apps): add People, your personal CRM`
- **Files:** `home/apps/brain-people/**`, `packages/gateway/src/brain/entities/person-notes.ts`, the `brain-people` icon.
- **Failing tests first:**
  - a note edit and an entity edit reconcile without losing either (`etag` + revision);
  - the overdue rule is 1.25 × rhythm;
  - a duplicate person merges only on an explicit action;
  - a life-event nudge appears only with a cited mail.
- **Frames:** D2 `3165:112425`.
- **Wave:** 2.

### 7C-L3 `feat(apps): add Events and Birthdays with reminders`
- **Files:** `home/apps/events/**`, `home/apps/birthdays/**`, `packages/gateway/src/brain/reminders/{rules,routes}.ts`, the events and birthdays icons.
- **Failing tests first:**
  - reminders at 14 d, 2 d and on the day at 09:00 local, across DST;
  - "add to calendar" needs confirmation and goes through WS-10; with WS-10 absent it is hidden and the row offers "Open mail" only;
  - per-date reminder toggles persist and each reminder fires once;
  - without WS-6 C6 hide Pip drafting and leave existing manual actions available. With the real C6 port enabled, verify its draft is never sent without the user's review;
  - "Leave by" is hidden with the sub-flag off.
- **Frames:** D3 `3166:111624`, D4 `3166:112072`.
- **Consumes:** WS-10 `calendar.createEvent` (Wave 3; hidden until then), WS-6 C6 rabbit draft-message task (Wave 3; Pip drafting is hidden until then).
- **Wave:** 2 (calendar write switched on in Wave 3).

### 7C-L4 `feat(apps): add Chores and link Todo tasks to their sources`
- **Files:**
  - `home/apps/chores/**`
  - `home/apps/todo/{matrix.json,src/App.tsx,src/TodoDetail.tsx,src/todo-model.ts}`: the new columns `source_kind`, `source_ref`, `linked_note_path`, `steps`; `TodoDetail.tsx` is extracted so `App.tsx` stays under 800 LOC.
  - `packages/gateway/src/brain/apps/placement.ts`, the chores icon, `tests/e2e/brain/personal-apps.e2e.ts`.
- **Failing tests first:**
  - the fairness meter is empty-safe;
  - a swap request is accepted exactly once;
  - Brain only inserts todos (no update races);
  - the old todo rows survive the additive columns;
  - placement happens only for accepted apps;
  - with `brain_chores_sharing` off, housemates are named people in the owner's rota, and nothing is sent to them.
- **Frames:** D5 `3166:112672`, D6 `3166:113146`, D7 `3166:113654`.
- **Consumes:** WS-11 sharing and WS-13 Telegram reminders, both Wave 3, behind `brain_chores_sharing` (off in Wave 2).
- **Wave:** 2 (sharing switched on in Wave 3).

## Stack 7D `company-brain`

### 7D-L1 `fix(company-brain): store only messages sent to Matrix and unify the brain store`
- **Files:**
  - `packages/gateway/src/company-brain/{service,store-adapter}.ts` (dual-write and `captureMatrixMessage`)
  - `packages/gateway/src/brain/migrations.ts` (backfill)
  - `packages/gateway/src/brain/company/{home-service,routes,authority}.ts`
  - `packages/contracts/src/brain/company.ts`, `packages/client/src/brain/company.ts`, `packages/ui/src/company-brain/CompanyHome.tsx`
  - the deletion of the readiness demo (2 source files, 1 test, e2e cases, 3 lines in `server.ts`)
  - `captureMatrixMessage({kind, text, channelId, ts})` next to `captureSlackMention`; the old method stays for WS-13's transport until 7E-L2
  - migrations for the company tables (`brain_provider_identities`, `brain_query_audit`, `brain_access_requests`, `brain_erased_captures`) plus dual-write and backfill: expand and migrate ship together (spec §6)
- **Failing tests first:**
  - a captured Slack record contains only the message sent to Matrix (dm, mention, later thread reply) or Matrix's reply, and `captureMatrixMessage` rejects any context field;
  - a stored Slack message is cited only to askers who pass the live channel-membership check (C-11); until WS-13's `channelMembers` lands (Wave 3), only to the person who sent it;
  - the backfill is idempotent and the old bundle still reads the old tables;
  - Home with zero questions shows "No questions yet";
  - a member without scope authority gets 403.
- **Frames:** B1 `3160:127496` (Slack-only), B8 `3161:111423`.
- **Wave:** 2.

### 7D-L2 `feat(company-brain): connect Notion and Linear with permission sync and health`
- **Files:** `packages/gateway/src/brain/company/connectors/{framework,acl,identities,health,notion,linear}.ts`, `packages/ui/src/company-brain/{ConnectorsHealth,ConnectorRow,ConnectorOwnerPicker}.tsx`.
- **Failing tests first:**
  - an ACL sync failure, or a sync older than 1 h, excludes the connector's items;
  - "Syncing %" comes from the cursor;
  - ownerless sources are flagged;
  - provider calls use fixed hosts with a 10 s timeout;
  - the admin-only routes are enforced;
  - only verified identities map to ACL principals; an unverified asker sees only org-wide items (C-4).
- **Frames:** B5 `3161:110165`, B1 `3160:127496`.
- **Consumes:** existing Matrix OAuth integrations, WS-11 roles.
- **Wave:** 3.

### 7D-L3 `feat(company-brain): connect GitHub and Google Drive`
- **Files:** `connectors/{github,drive}.ts` and their fixtures.
- **Failing tests first:**
  - a Drive shared-drive ACL maps to principals, including domain-wide;
  - a private repo is visible only to collaborators;
  - the Drive failure scenario pauses answers.
- **Frames:** B1 `3160:127496`, B5 `3161:110165`.
- **Wave:** 3.

### 7D-L4 `feat(company-brain): answer as the asker, refuse calmly and request access`
- **Files:** `packages/gateway/src/brain/company/{ask-service,live-check,access-requests,audit}.ts`, `packages/ui/src/company-brain/{CompanyAsk,HowAnswered,RefusalCard}.tsx`.
- **Failing tests first:**
  - a source the asker can't open is never in the prompt or the citations;
  - the hidden count shows no titles;
  - a live recheck failure drops the source;
  - the audit stores the question but not the hidden IDs;
  - access requests are deduplicated;
  - `revealHiddenSpace` off hides the space name;
  - access requests expire after 14 days with "No response".
- **Frames:** B2 `3160:128088`, B6 `3161:110793`, B7 `3161:111284`.
- **Consumes:** WS-11 notifications.
- **Wave:** 3.

### 7D-L5 `feat(company-brain): expose the company brain over MCP with scoped tokens`
- **Files:** `packages/platform/src/brain-mcp/{route,forward}.ts`, `packages/gateway/src/brain/company/mcp-handler.ts`, `packages/ui/src/company-brain/{McpEndpoint,ScopedTokens}.tsx`.
- **Failing tests first:**
  - an expired or revoked token is rejected;
  - a space-scoped token can't fetch other spaces;
  - the token acts as its owner (it never sees more than the owner can open);
  - the platform forward is signed and bounded (1 MiB, 30 s);
  - the rate limit is 60/min per token; copy-ready configs never embed a token.
- **Frames:** B3 `3160:128802`.
- **Consumes:** WS-2 `tokens.create` / `verifyScopedToken`.
- **Wave:** 3.

### 7D-L6 `feat(company-brain): answer @Matrix in Slack channels from channel-safe sources`
- **Files:** `packages/gateway/src/brain/company/channel-audience.ts`, the `retrieveForRun` audience parameter, `tests/e2e/brain/{slack-matrix,company-brain}.e2e.ts`.
- **Failing tests first:**
  - the source set is the intersection of the members' access;
  - more than 500 members means org-wide sources only;
  - the member list is never persisted;
  - "answered from sources everyone can open" appears only when at least one source was used.
- **Frames:** B4 `3160:129322`.
- **Consumes:** WS-13 envelope and `channelMembers`.
- **Wave:** 3.

## Stack 7E `company-connectors-contract`

- **7E-L1** `feat(company-brain): connect HubSpot and shared Gmail inboxes`. Files: `connectors/{hubspot,gmail-shared}.ts`. Frames: B1 `3160:127496`, B5 `3161:110165`. Wave 3.
- **7E-L2** `refactor(company-brain): stop reading the legacy company brain tables`. Contract-phase reads (dual-write continues); removes the `slack_thread` provenance and `captureSlackMention`. It needs 7D-L1's release live on the stable fleet. Wave 3.
- **7E-L3** `chore(company-brain): drop the legacy company brain tables`. Stops dual-writing and drops the old tables. Runs in the quality week after 7E-L2's release is verified on the stable fleet and no older bundle is live.

## Coordination asks, by interface

| WS | Asks |
|---|---|
| WS-2 | `brain` scopes in the token scope enum; the OpenAPI registry; `registerCoreMcpServers` (WS-2 M5) |
| WS-3 | the rail slot "Brain" (after Apps and Rabbits) |
| WS-5 | adopt `BrainSearchPort` in `memory_search`, then delete SQLite memory |
| WS-6 | `client.rabbits.drafts.{create,hatch}`, `client.rabbits.routine.updateSchedule`, a draft-message task, and the brief block writer contract |
| WS-1 | review the `matrix-sync-bundled-home-assets` changes (`brain/` prefix, A-8 slug guard) |
| WS-8 | retire or redirect the App Gallery `subscriptions`/`people` templates (spec A-8, question 14) |
| WS-9 | `__brain__` render slot; global-shortcut registry; Desktop placement API; optional Browser visit signal |
| WS-10 | `calendar.createEvent` (Wave 3) |
| WS-11 | membership and roles, brain host computer, notifications, sharing |
| WS-13 (spec 2795) | the transport fix and storage scrub; switch to `captureMatrixMessage`; `channelMembers`; Telegram/WhatsApp → `BrainCapturePort` |
| WS-14 | `voice.sessions.open` → `VoiceSessionHandle` |
| WS-15 | first-run door, Settings host, free allowance; retire `/ws/onboarding` and the `company_brain` goal after 7B lands |
| WS-16 | ENG-637 and ENG-638 |
| WS-17 | mobile Brain surfaces on `@matrix-os/client/brain` |

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering Brain (sources, search, privacy and hidden spaces), personal apps, Her onboarding, and the company brain. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-7 builder (ENG-763), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_brain` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-763 and from that last layer's PR body.

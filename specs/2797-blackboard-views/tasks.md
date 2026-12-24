# Tasks: 2797 Blackboard, user-defined OS views

**Input**: [spec.md](./spec.md) and [plan.md](./plan.md). Research, the data model and the API contracts live in spec.md; there are no separate files.
**Ticket**: ENG-796. **Flag**: `blackboard-shell`, fails closed.
**Tests**: required. The constitution makes TDD non-negotiable, so every implementation task follows a failing test task in the same layer.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task).
- **[Story]**: the user story the task serves. Setup, Foundational and Polish tasks have none.
- Each group names its stack layer from plan.md (for example **A1**). One layer is one PR.

## User stories

Derived from spec.md → Purpose, Done means, and Decisions.

| Story | Priority | Owner can... | Layers |
| --- | --- | --- | --- |
| US1 | P1 🎯 MVP | start on an empty board, say what they want, and see a working view from real data in under 30 s | B1 to B4, C1 to C3 |
| US2 | P1 | change any part by selecting it and talking, including theme and composer, and get a new block when none fits; always undo or recover | C4, C5 |
| US3 | P2 | use today's Matrix (Desktop, Canvas, Chats, Settings) as views they can reshape, on Web and Electron Desktop | D1 to D6 |
| US4 | P2 | fork any built-in and publish views, blocks and spaces | E1 to E3 |
| US5 | P3 | build from the full block catalog | F1 to F4 |

## Path conventions

- Contracts: `packages/contracts/src/blackboard/`, additive edits in `packages/contracts/src/app-os/`
- Gateway: `packages/gateway/src/blackboard/`
- Blocks: `packages/blocks/src/<category>/<block>.tsx` with `<block>.manifest.ts`
- Shell: `shell/src/blackboard/`; Electron: `desktop/src/renderer/src/blackboard/`
- Kernel: `packages/kernel/src/tools/blackboard.ts`; skill: `skills/matrix-blackboard/SKILL.md`
- Tests: `tests/blackboard/<area>/`, evals: `tests/blackboard-evals/`

---

## Phase 1: Setup

- [ ] T001 Create the stack A worktree with `git worktree add -b feat/blackboard-a1-contracts ../blackboard-a origin/main` and run `gh stack init` there (see `docs/dev/stacked-prs.md`)
- [ ] T002 Add the `blackboard-shell` key to `PLATFORM_FEATURE_FLAGS` in `packages/platform/src/feature-flags/server-flags.ts` and document it in `docs/dev/feature-flags.md`, defaulting off on cold start
- [ ] T003 [P] Create `packages/blocks/package.json` and `packages/blocks/tsconfig.json` (React 19, deps on `@matrix-os/ui`, `@matrix-os/brand`, `@matrix-os/contracts`), then run `pnpm install` from the repo root to update `pnpm-lock.yaml`
- [ ] T004 [P] Create the empty test folders `tests/blackboard/{contracts,brand,blocks,gateway,kernel,shell}/` with a shared fixture file `tests/blackboard/fixtures/money-view.ts` holding the Money example from spec.md → View

---

## Phase 2: Foundational (stack A, blocks every story)

### A1 · contracts and expression parser

- [ ] T005 [P] Write failing tests in `tests/blackboard/contracts/limits.test.ts`: 501 nodes, 41 sources, depth 13 and 256 KB + 1 byte are each refused; 10,001 rows into a transform are refused
- [ ] T006 [P] Write failing tests in `tests/blackboard/contracts/expr.test.ts`: paths, every pipe listed in spec.md → Expressions, templates, a 65-step expression returns `null`, a bad path returns `null`, and a 1,000-expression benchmark stays under 2 ms each
- [ ] T007 [P] Write failing tests in `tests/blackboard/contracts/view.test.ts`: node ids must be `n_` slugs, unknown types are refused, `owner.<slug>` types pass, `override` needs a named taste rule, composer and trust-prompt types cannot appear as nodes
- [ ] T008 [P] Write failing tests in `tests/blackboard/contracts/shape.test.ts`: `rows<{date, value}>` binds to a line-chart prop, `number` does not, and the error names the rule
- [ ] T009 [P] Write failing tests in `tests/blackboard/contracts/apps-scope.test.ts`: a `db.*` source naming an app missing from the view's `apps` list is refused, and a composed app's view lists its own slug
- [ ] T010 Implement limits in `packages/contracts/src/blackboard/limits.ts`, reusing `CANVAS_MAX_NODES` and `CANVAS_DOCUMENT_MAX_BYTES` values
- [ ] T011 Implement the parser and evaluator with the step budget in `packages/contracts/src/blackboard/expr.ts`
- [ ] T012 Implement `DataShape` in `packages/contracts/src/blackboard/shape.ts`
- [ ] T013 Implement node, view, space and theme schemas in `packages/contracts/src/blackboard/{node,view,space,theme}.ts` and the barrel `index.ts`; add the subpath export to `packages/contracts/package.json` and one line to `packages/contracts/src/index.ts`

### A2 · themes

- [ ] T014 [P] Write failing tests in `tests/blackboard/brand/themes.test.ts`: all six themes resolve every token, body text meets 4.5:1 and large text and marks 3:1 via `contrastRatio`, status words and colours are tokens
- [ ] T015 Implement Night, Studio, Paper, Ember, Grove and Contrast in `packages/brand/src/themes/blackboard/{night,studio,paper,ember,grove,contrast}.ts`, status tokens in `status.ts`, export from `index.ts`

### A3 · block package and 15 core blocks

- [ ] T016 [P] Write failing tests in `tests/blackboard/blocks/manifest.test.ts`: every registered manifest validates against `BlockManifest`
- [ ] T017 [P] Write failing tests in `tests/blackboard/blocks/lint.test.ts`: a hex literal in `packages/blocks/src/**` fails the lint
- [ ] T018 [P] Write failing tests in `tests/blackboard/blocks/states.test.tsx`: each block renders loading, empty, error, too-small and 375 px width in all six themes, with 44 px targets and labelled controls
- [ ] T019 Implement `BlockManifest` in `packages/blocks/src/manifest.ts`, shared state components in `packages/blocks/src/states/`, and the registry in `packages/blocks/src/registry.ts`
- [ ] T020 Implement the token-only lint in `packages/blocks/src/lint/no-hex.ts` and wire it into `bun run check:patterns` (`scripts/review/check-patterns.sh`) with a row in the Mandatory Code Patterns table
- [ ] T021 [P] Implement layout blocks `layout.stack`, `layout.grid`, `layout.split`, `layout.tabs`, `layout.page` in `packages/blocks/src/layout/`
- [ ] T022 [P] Implement data blocks `stat`, `stat.trend`, `list`, `table`, `feed`, `keyvalue`, `empty`, `skeleton`, `text`, `badge` in `packages/blocks/src/data/`

### A4 · 15 more core blocks and the gallery

- [ ] T023 [P] Write failing chart-choice fixtures in `tests/blackboard/blocks/chart-choice.test.ts` for each row of spec.md → Chart choice that uses the A4 charts
- [ ] T024 [P] Implement `chart.line`, `chart.area`, `chart.bar`, `chart.donut`, `chart.rank`, `chart.spark` in `packages/blocks/src/chart/`
- [ ] T025 [P] Implement `chat.message`, `chat.thread`, `chat.suggestions` in `packages/blocks/src/chat/`, `agent.card` in `packages/blocks/src/agent/`, `app.tile` in `packages/blocks/src/app/`
- [ ] T026 [P] Implement `button`, `chip`, `input.text`, `form` in `packages/blocks/src/input/` on the shadcn controls in `packages/ui`
- [ ] T027 Implement the flag-gated block gallery page in `shell/src/blackboard/gallery/page.tsx` showing every block in every theme and state

### A5 · repository, versions and mirror

- [ ] T028 [P] Write failing tests in `tests/blackboard/gateway/repository.test.ts`: stale `baseRevision` returns 409 and changes nothing; repeated `mutationId` is idempotent; version insert and view update commit in one transaction
- [ ] T029 [P] Write failing tests in `tests/blackboard/gateway/versions.test.ts`: inverse ops restore exactly; a snapshot every 50 revisions; restore writes a new revision; soft delete hides the view and a repeat delete leaves the tombstone unchanged
- [ ] T030 [P] Write failing tests in `tests/blackboard/gateway/mirror.test.ts`: mirror failure keeps Postgres committed and retries on next commit; empty tables plus a non-empty mirror import once; template sync never writes `home/shell/`
- [ ] T031 Implement tables `blackboard_space`, `blackboard_view`, `blackboard_view_version`, `blackboard_compose_turn` and the Kysely repository in `packages/gateway/src/blackboard/repository.ts`, following `packages/gateway/src/canvas/repository.ts`
- [ ] T032 Implement versions and snapshots in `packages/gateway/src/blackboard/versions.ts`
- [ ] T033 Implement the write-behind mirror in `packages/gateway/src/blackboard/mirror.ts` using `resolveWithinHome` and async `fs/promises`
- [ ] T034 Add `home/shell/` to the protected paths in `distro/customer-vps/host-bin/matrix-sync-bundled-home-assets` and `scripts/host-bundle-incremental-manifest.mjs`
- [ ] T035 Write `packages/gateway/src/blackboard/DOMAIN.md` with source of truth, transaction scope, and every registry's cap and eviction

### A6 · routes, WebSocket and validator

- [ ] T036 [P] Write failing tests in `tests/blackboard/gateway/routes.test.ts`: every route owner-only; flag off returns 404; `bodyLimit` on every mutating route including DELETE; path and query params validated; client errors generic
- [ ] T037 [P] Write failing tests in `tests/blackboard/gateway/validate.test.ts`: every hard rule refused even with an override; every taste rule refused without an override and accepted with one
- [ ] T038 [P] Write failing tests in `tests/blackboard/gateway/subscriptions.test.ts`: frames validated after parse; 100-subscriber cap; idle sweep by `lastTouched` at 5 min; shutdown drain; one failed send does not stop the others and evicts the dead socket; REST mutations broadcast revision and timestamp
- [ ] T039 [P] Write failing tests in `tests/blackboard/gateway/auth-matrix.test.ts` covering every row of spec.md → Auth matrix: 401 without a principal, 404 for another principal, 404 with the flag off, and each row's body limit
- [ ] T040 [P] Write failing tests in `tests/blackboard/gateway/flag.test.ts`: the flag client caches 5 minutes, times out at 5 s with `AbortSignal.timeout`, and treats timeout, error and unknown as off
- [ ] T041 [P] Write failing tests in `tests/blackboard/gateway/startup.test.ts`: a missing dependency skips the module with no routes mounted; routes mount last; shutdown runs in reverse, drains subscribers, clears timers and never closes the shared pool
- [ ] T042 Implement the validator in `packages/gateway/src/blackboard/validate.ts` (schema, shapes, scopes, limits, layout, design rules, contrast)
- [ ] T043 Implement the service in `packages/gateway/src/blackboard/service.ts` and routes in `packages/gateway/src/blackboard/routes.ts` for every row of spec.md → REST except compose and publish
- [ ] T044 Implement `/ws/blackboard` in `packages/gateway/src/blackboard/subscriptions.ts`, add the query-token allowlist entry, and mount the domain in `packages/gateway/src/server.ts` behind `resolveRuntimeSwitch`
- [ ] T045 Implement the platform route `GET /internal/flags/:flag` in `packages/platform/src/internal-flags-routes.ts` (VPS auth like the `/api/integrations*` proxy, answers with `resolveRuntimeSwitch`) and the gateway client in `packages/gateway/src/blackboard/flag.ts`
- [ ] T046 Implement `packages/gateway/src/blackboard/startup.ts` in the order of spec.md → Integration wiring, and replace the direct mount in `server.ts` with one `startBlackboard(ctx)` line
- [ ] T047 Write and pass the stack A integration test in `tests/blackboard/integration/views-http.test.ts` with real Postgres and real `server.ts` wiring: create, patch, conflict, restore and delete over HTTP while a WebSocket subscriber receives each revision

**Checkpoint**: stack A merged. The Money fixture saves, renders in the gallery, patches, conflicts on a stale revision and restores.

---

## Phase 3: User Story 1 · empty board to a working view (P1) 🎯 MVP

**Goal**: a new owner on the flag talks to the composer and sees a working view from real data.
**Independent test**: on a preview runtime with the flag on, a fresh owner says "show my agents and what they cost this week" and a view with real `agents.list` and `usage.summary` data is on screen within 30 s.

### B1 · App OS operations, part 1

- [ ] T048 [P] [US1] Write one failing contract test per operation in `tests/blackboard/app-os/part1.test.ts` for `apps.*`, `chats.*`, `agents.*`, `notifications.*`, `usage.summary`: schema, declared shape matches real output, scope enforcement
- [ ] T049 [P] [US1] Write failing tests in `tests/blackboard/app-os/risky-scopes.test.ts`: `chats.approve` and `agents.start` ask once per view through `permissions.request`; without the scope the call is refused
- [ ] T050 [US1] Add the part 1 operations and any new scopes to `packages/contracts/src/app-os/{operations,scopes}.ts`
- [ ] T051 [US1] Implement their gateway handlers in `packages/gateway/src/blackboard/ops/{apps,chats,agents,notifications,usage}.ts`, each backed by the existing module named in spec.md → Operations to add

### B2 · App OS operations, part 2, and source resolution

- [ ] T052 [P] [US1] Write failing contract tests in `tests/blackboard/app-os/part2.test.ts` for `projects.*`, `worktrees.*`, `files.*`, `routines.list`, `integrations.query`, `memory.search`, `db.*`, `computers.*`, `runs.*`, `prs.get`, `store.*`, `apps.permissions`, `org.apps.list`, `blackboard.views.*`
- [ ] T053 [P] [US1] Write failing tests in `tests/blackboard/gateway/data.test.ts`: transforms run in the gateway and return only bound fields; 10,000-row cap; a 10 s timeout fails only that source; 30 s cache; at most 12 live sources
- [ ] T054 [US1] Add the part 2 operations to `packages/contracts/src/app-os/{operations,scopes}.ts`
- [ ] T055 [US1] Implement their handlers in `packages/gateway/src/blackboard/ops/` and `POST /api/blackboard/views/:id/data` with transforms in `packages/gateway/src/blackboard/transforms.ts`

### B3 · kernel tools and compose

- [ ] T056 [P] [US1] Write failing tests in `tests/blackboard/kernel/tools.test.ts`: each of the eight tools validates input; dependencies resolve at registration time; drafts never persist before `views_commit`
- [ ] T057 [P] [US1] Write failing tests in `tests/blackboard/gateway/compose.test.ts`: a stopped turn leaves the view byte-identical; a 90 s timeout discards the draft; startup marks orphaned `running` turns `failed`; turn registry capped and swept; 30 turns a minute per owner
- [ ] T058 [P] [US1] Write failing tests in `tests/blackboard/gateway/compose-routing.test.ts`: only `AiProviderSnapshotV3` runnable routes are offered; Matrix AI turns take a hold and settle like Chat; own-subscription turns take no Matrix hold
- [ ] T059 [P] [US1] Write failing tests in `tests/blackboard/kernel/tool-scope.test.ts`: Chat, bot, channel and routine turns have none of the blackboard tools; a stale or foreign `turnId` is refused
- [ ] T060 [P] [US1] Write failing tests in `tests/blackboard/gateway/compose-concurrency.test.ts`: one running turn per view and 3 per owner; 30 a minute enforced atomically under parallel requests; owner edits during a turn rebase when nodes differ and fail the turn otherwise
- [ ] T061 [P] [US1] Write failing tests in `tests/blackboard/gateway/compose-failures.test.ts`: `views_ask` timeout stops the turn and keeps the draft 10 minutes; no runnable route or no budget refuses before the turn starts with nothing held
- [ ] T062 [US1] Implement the tools in `packages/kernel/src/tools/blackboard.ts` and register them in `packages/kernel/src/ipc-server.ts`
- [ ] T063 [US1] Implement compose routes and the `compose.*` WS frames in `packages/gateway/src/blackboard/compose.ts`, routing through `packages/gateway/src/bots/route-resolver.ts`
- [ ] T064 [US1] Write and pass the stack B integration test in `tests/blackboard/integration/compose-haiku.test.ts`: one turn on a real model (haiku) from `POST /api/blackboard/compose` to a committed revision with a real App OS source

### B4 · skill and evals

- [ ] T065 [P] [US1] Write failing tests in `tests/blackboard/kernel/injection.test.ts`: sample rows containing instructions do not change the plan; untrusted data is fenced
- [ ] T066 [US1] Write `skills/matrix-blackboard/SKILL.md` (planning, change ladder, hard and taste rules, chart choice, examples), keeping the kernel prompt under 7K tokens
- [ ] T067 [US1] Write the 50 eval prompts, rubric and runner in `tests/blackboard-evals/`, reporting p95 first-block time, one-block change time, design-rule failures and the rung used per prompt
- [ ] T068 [US1] Run the evals on the managed route and one own-subscription route and record the confirmed numbers in `specs/2797-blackboard-views/plan.md` → Numbers to confirm

### C1 · flag and presentation switch

- [ ] T069 [P] [US1] Write failing tests in `tests/blackboard/shell/presentation.test.tsx`: flag off hides `blackboard` and the server rejects it; switching keeps app paths, Chat identity and Settings; existing owners keep their saved mode; no pre-hydration Developer chrome
- [ ] T070 [US1] Add `blackboard` to `OS_VIEW_MODES` in `packages/contracts/src/os-view.ts`, accepted only when the flag resolves on, and add the launcher entry in Web Desktop (`shell/src/components/Desktop.tsx`) and Web Canvas (`shell/src/components/canvas/`)

### C2 · host layer and composer

- [ ] T071 [P] [US1] Write failing tests in `tests/blackboard/shell/host-layer.test.tsx`: no view or app frame renders above the host layer at any z-index a spec can express; the composer cannot be hidden, only collapsed to the orb; the system button is always present and opens Settings and the view switch; a block cannot render a trust-prompt or system-button lookalike
- [ ] T072 [US1] Implement the host layer and composer in `shell/src/blackboard/host/{HostLayer,Composer,SystemButton,Suggestions,AskCard,TrustPrompt}.tsx` using `SHELL_Z_INDEX` and `ShellNotificationStack`, matching every composer state in `design/system/`
- [ ] T073 [US1] Implement the empty board with three quiet suggestions (starter spaces among them) in `shell/src/blackboard/host/EmptyBoard.tsx`

### C3 · renderer and selection

- [ ] T074 [P] [US1] Write failing tests in `tests/blackboard/shell/renderer.test.tsx`: draft ops apply locally and vanish on failure; a conflict reload keeps local optimistic edits visible; debounced saves guard the active document
- [ ] T075 [US1] Implement the renderer in `shell/src/blackboard/host/Renderer.tsx` and the WS client in `shell/src/blackboard/compose/client.ts`
- [ ] T076 [US1] Implement selection and the "Change with Matrix" entry in `shell/src/blackboard/select/`

**Checkpoint**: US1 works end to end on Web Desktop and Web Canvas from a preview runtime.

---

## Phase 4: User Story 2 · change anything, and always recover (P1)

**Goal**: the owner changes theme, composer and any block by talking; when no block fits, Matrix makes one; undo, Versions and safe mode always work.
**Independent test**: select a block and say "make it warmer and move the composer left" (rung 1), then "a radial clock of my meetings" (rung 3); undo both; break the new block on purpose and recover through safe mode.

### C4 · versions, safe mode and rung 1

- [ ] T077 [P] [US2] Write failing tests in `tests/blackboard/shell/recovery.test.tsx`: undo restores the previous revision; safe mode loads the default theme and composer with no owner-made blocks; destructive actions clear local state only after the server confirms
- [ ] T078 [P] [US2] Write failing tests in `tests/blackboard/gateway/space-patch.test.ts`: `space_patch` changes theme and composer style; a contrast failure is kept only with an owner override and returns a readability warning
- [ ] T079 [US2] Implement the Versions panel and undo in `shell/src/blackboard/select/Versions.tsx`
- [ ] T080 [US2] Implement safe mode (fixed shortcut and orb long press) in `shell/src/blackboard/host/SafeMode.tsx`
- [ ] T081 [US2] Implement composer style from the space (shape, size, anchor, orb) in `shell/src/blackboard/host/Composer.tsx`

### C5 · owner-made blocks (rung 3)

- [ ] T082 [P] [US2] Write failing tests in `tests/blackboard/kernel/blocks-create.test.ts`: `blocks_create` builds through the existing pipeline, writes `block.json`, and adds `owner.<slug>` to the catalog; the kernel climbs to rung 3 only when no block fits
- [ ] T083 [P] [US2] Write failing tests in `tests/blackboard/shell/owner-block.test.tsx`: an owner-made block renders in the sandbox with theme variables and bound data; it cannot draw over the host layer; a render error shows its error state; its scopes join the view's scope list
- [ ] T084 [P] [US2] Write failing tests in `tests/blackboard/shell/owner-block-bridge.test.tsx`: the block bridge exposes only `props`, `theme` and `emit` until the owner approves more; a gallery-imported block starts with none
- [ ] T085 [P] [US2] Write failing tests in `tests/blackboard/kernel/block-limits.test.ts`: one build per owner, 120 s timeout, 2 MB cap, 100 blocks per owner, failed build leaves the view unchanged, daily sweep removes unreferenced builds older than 30 days
- [ ] T086 [US2] Implement `blocks_create` in `packages/kernel/src/tools/blackboard.ts` using `packages/kernel/src/build-pipeline.ts`
- [ ] T087 [US2] Implement the sandboxed block frame in `shell/src/blackboard/host/OwnerBlock.tsx` on the existing `AppViewer` srcdoc frame and `shell/src/lib/os-bridge.ts`
- [ ] T088 [US2] Implement the narrowed block bridge and the grant prompt in `shell/src/blackboard/host/OwnerBlockBridge.ts` and `shell/src/blackboard/host/TrustPrompt.tsx`
- [ ] T089 [US2] Implement build limits and the unused-build sweep in `packages/gateway/src/blackboard/owner-blocks.ts`
- [ ] T090 [US2] Write and pass the stack C integration test in `tests/blackboard/integration/rung3-build.test.ts`: one owner-made block built on a real model and rendered in the sandbox

**Checkpoint (stage 5 gate)**: on a preview runtime, empty board to a working view in under 30 s, and a request no block can meet produces a new block. Live screenshots and a recording for Web Desktop and Web Canvas; post in `#tech`.

---

## Phase 5: User Story 3 · today's Matrix as views, on Web and Electron Desktop (P2)

**Goal**: Desktop, Canvas, Chats and Settings are views the owner can reshape, and the blackboard runs in Electron Desktop.
**Independent test**: open the Desktop starter space, reshape Chats and the reshapeable part of Settings by talking, then repeat the same journey in Electron Desktop with matching behaviour.

- [ ] T091 [P] [US3] D1: write failing tests in `tests/blackboard/starters.test.ts` that each starter in `home/shell-templates/` validates and renders; then implement `layout.free`, `layout.dock`, `layout.window`, `layout.sheet`, `app.window`, `app.live` in `packages/blocks/src/{layout,app}/`
- [ ] T092 [US3] D1: write the starter spaces in `home/shell-templates/{desktop,canvas,daybook,orbit}/` and offer them from `shell/src/blackboard/host/Suggestions.tsx`
- [ ] T093 [P] [US3] D2: write failing tests in `tests/blackboard/chats-view.test.tsx`: the `kind: chat` view streams through `chats.stream`, approvals route through the host prompt, the composer is the thread's input
- [ ] T094 [US3] D2: implement `chat.header`, `chat.tool`, `chat.thinking`, `chat.approval`, `chat.ask`, `chat.artifact`, `chat.list`, `nav.rail` in `packages/blocks/src/{chat,nav}/` and the default Chats view in `home/shell-templates/chats.json`
- [ ] T095 [P] [US3] D3: write failing tests in `tests/blackboard/settings-view.test.tsx`: security, account, billing, AI providers and keys, and recovery render host-drawn and cannot be replaced by a view node; the rest is a view
- [ ] T096 [US3] D3: implement `switch`, `select`, `checkbox`, `radio` in `packages/blocks/src/input/` (the Settings view this task first named was dropped 2026-12-18: the system button opens the classic Settings window)
- [ ] T097 [P] [US3] D4: write failing parity tests in `tests/blackboard/electron-parity.test.tsx` comparing Web and Electron for the US1 journey
- [ ] T098 [US3] D4: implement the blackboard presentation in `desktop/src/renderer/src/blackboard/`, moving any code both need into `packages/ui`
- [ ] T099 [US3] D5: bring owner-made blocks, Versions and safe mode to `desktop/src/renderer/src/blackboard/` and extend the parity tests to US2
- [ ] T100 [US3] D6: write Notes, Tasks, Inbox, Agent board and Money as gallery specs in `home/shell-templates/suggested/` with failing-first render tests in `tests/blackboard/suggested.test.ts`

**Checkpoint (stage 6 gate)**: Web Desktop, Web Canvas and Electron Desktop pass the surface matrix with matching behaviour.

---

## Phase 6: User Story 4 · fork anything and publish (P2)

**Goal**: any built-in can be forked and changed; views, blocks and spaces can be published.
**Independent test**: fork `table`, restyle it, switch every table to the fork in one revision, undo; publish the space and import it into a second test owner with their own data.

- [ ] T101 [P] [US4] E1: write failing tests in `tests/blackboard/forks.test.ts`: fork keeps `forkedFrom`; switching all uses is one revision and undo restores the built-in everywhere; a changed original produces a merge offer, never an overwrite; "Reset to Matrix default" works
- [ ] T102 [US4] E1: implement forks in `packages/gateway/src/blackboard/forks.ts`, the `blocks_create` `forkedFrom` path, and menu and status-label forks in `shell/src/blackboard/select/`
- [ ] T103 [P] [US4] E2: write failing tests in `tests/blackboard/critic.test.ts` for the headless render and one revision pass below the rubric bar
- [ ] T104 [US4] E2: implement the critic in `packages/gateway/src/blackboard/render.ts` and `packages/gateway/src/blackboard/critic.ts`
- [ ] T105 [P] [US4] E3: write failing tests in `tests/blackboard/publish.test.ts`: no owner data leaves in a gallery publish; matrix.page uses only `public: true` sources; imports re-validate and show risky scopes before install
- [ ] T106 [P] [US4] Write failing tests in `tests/blackboard/publish-guard.test.ts`: publish needs the host prompt's one-time token; takedown stops matrix.page at once; 10 pages per owner; overrides stripped on import
- [ ] T107 [US4] E3: implement view, block and space publishing in `packages/gateway/src/blackboard/publish.ts` on `packages/gateway/src/app-gallery/`
- [ ] T108 [US4] Write and pass the stack E integration test in `tests/blackboard/integration/space-publish.test.ts`: publish a space and import it into a second test owner with no data crossing

---

## Phase 7: User Story 5 · the full block catalog (P3)

**Goal**: every block in spec.md → Catalog exists. May run beside Phases 5 and 6 in its own worktree.
**Independent test**: the gallery page shows every catalog block in all six themes and states, and the evals' rung-3 rate drops.

- [ ] T109 [P] [US5] F1: implement and test the remaining data and calendar blocks in `packages/blocks/src/data/` and `packages/blocks/src/calendar/`
- [ ] T110 [P] [US5] F2: implement and test the remaining charts and inputs in `packages/blocks/src/chart/` and `packages/blocks/src/input/`
- [ ] T111 [P] [US5] F3: implement and test the remaining app, navigation, code and system blocks in `packages/blocks/src/{app,nav,code,system}/`
- [ ] T112 [P] [US5] F4: implement and test the 23 Matrix 2.0 blocks in `packages/blocks/src/{work,store}/`, backed by the `computers.*`, `runs.*`, `prs.get` and `store.*` operations

---

## Phase 8: Polish and cross-cutting

- [ ] T113 Run `/update-docs` and add a Blackboard entry to `docs/dev/feature-flags.md` and the OS View Gotchas in `AGENTS.md`
- [ ] T114 [P] Run `npx react-doctor@latest shell` and on `packages/blocks`, and resolve findings
- [ ] T115 [P] Run `bun run build:shell:production` and `bun run build:desktop`
- [ ] T116 [P] Check `packages/gateway/src/blackboard/DOMAIN.md` lists every registry in spec.md → Resource limits with its cap, sweep and shutdown drain
- [ ] T117 Confirm every number in plan.md → Numbers to confirm is measured or kept, and update spec.md where a number changed

---

## Dependencies and execution order

- Setup → Foundational (stack A) → US1 (B, C1 to C3) → US2 (C4, C5) → US3 (D) → US4 (E).
- US5 (F) may start after US2 and run beside US3 and US4, touching only block folders no open layer touches.
- Inside a layer: failing tests, then contracts, then services, then routes or UI.

### GitHub stack plan

| Stack | Layers | Tasks |
| --- | --- | --- |
| A | A1 to A6 | T005 to T047 |
| B | B1 to B4 | T048 to T068 |
| C | C1 to C5 | T069 to T090 |
| D | D1 to D6 | T091 to T100 |
| E | E1 to E3 | T101 to T108 |
| F | F1 to F4 | T109 to T112 |

## Parallel examples

- A1: T005 to T009 together, then T010 to T013.
- A3: T021 and T022 after T019.
- B1: T048 and T049 together.
- US5: T109 to T112 in four worktrees.

## Implementation strategy

1. **MVP**: Setup, stack A, then US1. Stop and validate the 30 s journey on a preview runtime.
2. **Core promise**: US2 right after, so the first release can already change anything and make new blocks.
3. **Then**: US3 (today's Matrix and Electron Desktop), US4 (forks and publishing), with US5 beside them.

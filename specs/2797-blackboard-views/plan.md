# 2797 plan: Blackboard, user-defined OS views

- Spec: [spec.md](./spec.md). Ticket: [ENG-796](https://linear.app/matrix-os/issue/ENG-796/blackboard-let-owners-build-their-own-os-view-by-talking-spec-2797). Every layer links ENG-796 and its native stack.
- Flag: PostHog `blackboard-shell`, server `resolveRuntimeSwitch` (`packages/platform/src/feature-flags/server-flags.ts:75`), client `useFeatureFlag` (`packages/ui/src/feature-flags.ts`). Fails closed. With the flag off, no route, table write, kernel tool or shell entry from this plan is reachable.
- Rollback is a flag flip. No layer changes an existing route, table or presentation while the flag is off.
- Worktree: `git worktree add -b <layer-branch> ../blackboard-<stack> origin/main`, one per stack. Never `main`, never Agent-tool worktree isolation.
- Six native stacks (A to F), each at most 6 layers, each PR at most 50 files and 3,000 additions. A stack starts after the one before it has merged, except where Order says otherwise.
- Independent of Studio v2 (specs 2773, 2791). All new paths use the `blackboard` name so they never touch paths 2773's plan owns (`packages/gateway/src/views/**`, `tests/views/**`, `packages/contracts/src/view-registry.ts`).

Research, the data model and the API contracts live in spec.md (View spec, Data layer, Gateway API, Persistence). This plan does not repeat them; it orders the work and fixes the numbers.

## Technical context

| Item | Value |
| --- | --- |
| Language | TypeScript 5.5 strict, ES modules, Node 24 |
| Contracts | Zod 4 (`zod/v4`) in `packages/contracts/src/blackboard/` |
| Gateway | Hono, owner Postgres through Kysely, tables created by the repository like `canvas/repository.ts:161` and `os-view-state/repository.ts:151` |
| Shell | Next.js 16, React 19, new presentation at `shell/src/blackboard/` |
| Blocks | New `packages/blocks`, built on `packages/ui` and shadcn controls, tokens from `packages/brand` |
| Kernel | Agent SDK V1 `query()`; eight tools registered in `packages/kernel/src/ipc-server.ts`, implemented in `packages/kernel/src/tools/blackboard.ts` |
| Models | Existing provider routing (`AiProviderSnapshotV3`, `packages/gateway/src/bots/route-resolver.ts`): own subscription or the Matrix AI gateway |
| Owner-made blocks | Existing app sandbox (`AppViewer` srcdoc frame, `shell/src/lib/os-bridge.ts`) and build pipeline (`packages/kernel/src/build-pipeline.ts`) |
| Tests | Vitest, `@vitest/coverage-v8`, React Testing Library; `tests/blackboard/`, `tests/blackboard-evals/` |
| Surfaces | Web Desktop and Web Canvas (stacks A to C), Electron Desktop from stack D. Web Mobile and Native Mobile out of scope |

No Storybook: the repo has none. Each block gets Vitest render tests in all six themes and four states, and a flag-gated gallery page at `shell/src/blackboard/gallery/` shows every block for review and screenshots.

## Constitution check

| Principle | How this plan meets it | Status |
| --- | --- | --- |
| I. Data belongs to its owner | Spaces, views, versions and owner-made blocks live in owner Postgres; `home/shell/` mirror keeps them inspectable and exportable. `home/shell/` joins the protected paths in `distro/customer-vps/host-bin/matrix-sync-bundled-home-assets` and `scripts/host-bundle-incremental-manifest.mjs` (A5) | Pass |
| II. AI is the kernel | Compose runs as kernel tools and one skill; routing is the existing provider routing | Pass |
| III. Headless core, multi-shell | Every capability is a gateway route and a kernel tool first; the shell is one renderer. Electron Desktop reuses the same blocks | Pass |
| IV. Self-healing, self-expanding | Rung 3 lets the OS grow new blocks; safe mode recovers from a broken one | Pass |
| V. Quality over shortcuts | Validator with hard and taste rules, critic, 50 eval prompts | Pass |
| VI. App ecosystem | Owner-made blocks are apps in `home/apps/<slug>`; gallery publishing reuses `app-gallery/` | Pass |
| VII. Multi-tenancy | One space per owner. Org spaces are out of scope for this plan | Pass (scoped) |
| VIII. Defense in depth | Auth matrix, `bodyLimit` on every mutating route, Zod at every boundary, capped and swept registries, generic client errors, sandbox for all code (see Security per layer) | Pass |
| IX. TDD | Every layer below lists its failing tests first | Pass |
| X. Worktree, PR, review | Manual worktrees, native stacks, Greptile requested per head, human approval before merge | Pass |

No violations; no complexity tracking needed.

## Numbers to confirm

The spec's numbers are proposals. Each is either copied from an existing cap (kept unless a test shows a problem) or measured at a named gate.

| Number | Source | Confirmed at |
| --- | --- | --- |
| 500 nodes, 256 KB per view | `CANVAS_MAX_NODES`, `CANVAS_DOCUMENT_MAX_BYTES` (`canvas/contracts.ts:4,7`) | Kept |
| 40 sources, depth 12, 10,000 transform rows | Proposal | A1 contract tests; A6 load test on the Money example |
| 64 expression steps, 2 ms | Proposal | A1 benchmark test over 1,000 generated expressions |
| 12 live sources, 30 s cache, 15 s poll | Proposal | A6 load test |
| 100 WS subscribers, 32 KB frames, 5 min idle | `canvas/subscriptions.ts` caps | Kept |
| 200 views and 30 compose turns a minute per owner | Proposal | B3 rate-limit test |
| 90 s compose timeout, 10 s source timeout, 2 repair rounds | Proposal | B4 evals (p95 turn time) |
| 4 s first block, 6 s one-block change, 30 s new app | Proposal | B4 evals on the managed route and one own-subscription route |
| 30 s empty board to working view | Done criterion | C5 gate, timed from a real preview runtime |
| 50 eval prompts | Proposal | B4 lands the set; owner reviews the list |
| 116 blocks in the first release | Spec catalog | Final count after F; missing blocks are visible in rung-3 eval stats |
| Snapshot every 50 revisions, 30-day soft delete, 90-day full history | Proposal | A5 restore and compaction tests |
| 1 turn per view, 3 per owner; 120 s and 2 MB block builds; 100 blocks per owner | Proposal | B3 and C5 tests, then B4 evals |
| Source cache 200 entries and 8 MB per owner; 60 live sources per owner | Proposal | A6 load test |
| Flag cache 5 minutes, 5 s timeout | Proposal | A6 tests |

## Order

```text
A foundations ─▶ B data and compose ─▶ C blackboard (web) ─▶ D rebuild today + Electron ─▶ E change everything
                                         └──────────────▶ F remaining blocks (may run beside D and E)
```

F only adds blocks, so it may start once C has merged and run beside D and E, in its own worktree, touching only `packages/blocks/src/<category>/` files no other open layer touches.

## Stack A · foundations (stages 1, 2)

**A1 · feat(blackboard): space, view, node and theme contracts with the expression parser**
- Files: `packages/contracts/src/blackboard/{space,view,node,theme,shape,expr,limits,index}.ts`, one export line in `packages/contracts/src/index.ts` and `package.json` subpath.
- Tests first (`tests/blackboard/contracts/`): each limit refused at limit + 1; a view's `apps` list is required for any `db.*` source; unknown block type refused; node ids `n_` slugs; `owner.<slug>` types accepted; expression grammar, pipes and templates; 64-step budget returns `null`; bad path returns `null`; binding shape checks (`rows<{date, value}>` into `chart.line` passes, `number` fails with the rule named); taste `override` accepted only with a named rule; protected-core types (composer, trust prompts) cannot appear as nodes.

**A2 · feat(brand): blackboard themes and status tokens**
- Files: `packages/brand/src/themes/blackboard/{night,studio,paper,ember,grove,contrast,status,index}.ts`, additive export.
- Tests first: every theme resolves to the full token set; contrast pairs checked with the existing `contrastRatio` (`packages/brand/src/themes/customization.ts:40`); status words and colours are tokens; no theme is a hex literal outside `packages/brand`.

**A3 · feat(blocks): block package, manifest, shared states and 15 core blocks**
- Files: `packages/blocks/{package.json,tsconfig.json}`, `src/manifest.ts`, `src/states/`, `src/registry.ts`, `src/lint/` (no hex, tokens only), blocks `layout.stack`, `layout.grid`, `layout.split`, `layout.tabs`, `layout.page`, `stat`, `stat.trend`, `list`, `table`, `feed`, `keyvalue`, `empty`, `skeleton`, `text`, `badge`.
- Tests first: every block renders loading, empty, error, too-small and phone width in all six themes; manifest validates; lint fails on a hex value; 44 px touch targets; labelled controls.

**A4 · feat(blocks): 15 more core blocks and the gallery page**
- Blocks: `chart.line`, `chart.area`, `chart.bar`, `chart.donut`, `chart.rank`, `chart.spark`, `chat.message`, `chat.thread`, `chat.suggestions`, `agent.card`, `app.tile`, `button`, `chip`, `input.text`, `form`. Gallery at `shell/src/blackboard/gallery/`, behind the flag.
- Tests first: as A3, plus the chart-choice table (spec) as validator fixtures for these chart blocks.

**A5 · feat(blackboard): repository, tables, versions and the home mirror**
- Files: `packages/gateway/src/blackboard/{repository,versions,mirror,DOMAIN.md}.ts`; protected-path entries for `home/shell/`.
- Tests first: `UPDATE ... WHERE revision = :baseRevision` loses with 409 and changes nothing; repeated `mutationId` is idempotent; version row and view update in one transaction; inverse ops restore exactly; snapshot every 50 revisions; soft delete filters `deleted_at IS NULL` and repeat delete does not refresh the tombstone; mirror failure leaves Postgres committed and retries; empty table plus non-empty mirror imports once; template sync never writes `home/shell/`.

**A6 · feat(blackboard): routes, WebSocket, validator, flag client and startup**
- Files: `packages/gateway/src/blackboard/{routes,service,subscriptions,validate,contracts,flag,startup}.ts`, one line in `packages/gateway/src/server.ts`, query-token allowlist entry for `/ws/blackboard`, platform `GET /internal/flags/:flag` in `packages/platform/src/` (the first gateway-side flag client; spec → Integration wiring).
- Tests first: every row of spec → Auth matrix (401 without principal, 404 for another principal, 404 with the flag off, body limits); flag client caches 5 minutes, times out at 5 s and fails closed; startup mounts routes last and skips the module on a missing dependency; shutdown runs in reverse and never closes the shared pool; integration test with real Postgres and real `server.ts` wiring (create, patch, conflict, restore, delete over HTTP with a live WebSocket subscriber); `bodyLimit` on every mutating route including DELETE; path and query params Zod-validated; errors generic (`UNSAFE_CLIENT_ERROR` pattern); hard rules refused, taste rules refused unless overridden; WS frames schema-validated after parse; subscriber cap, idle sweep by `lastTouched`, shutdown drain, per-subscriber send isolation and dead-sender eviction; REST mutations notify subscribers with revision and timestamp; flag off returns 404 for every route.

## Stack B · data and compose (stages 3, 4)

**B1 · feat(app-os): operations for apps, chats and agents**
- Additive entries in `packages/contracts/src/app-os/{operations,scopes}.ts` and gateway handlers: `apps.list`, `apps.open`, `chats.list`, `chats.stream`, `chats.send`, `chats.approve`, `agents.list`, `agents.events`, `agents.start`, `agents.stop`, `notifications.list`, `notifications.events`, `usage.summary`.
- Tests first: one contract test per operation; declared `DataShape` matches real output; risky scopes go through `permissions.request` once per view; a wrong-shape binding is refused with the rule named.

**B2 · feat(app-os): operations for projects, files, data, store, computers and runs**
- `projects.list`, `worktrees.list`, `worktrees.diff`, `files.list`, `files.read`, `routines.list`, `integrations.query`, `memory.search`, `db.*`, `computers.*`, `runs.*`, `prs.get`, `store.*`, `apps.permissions`, `org.apps.list`, `blackboard.views.get`, `blackboard.views.patch`, and `POST /api/blackboard/views/:id/data` with server-side transforms.
- Tests first: as B1; transforms run in the gateway and return only bound fields; 10,000-row cap; 10 s source timeout shows the block's error state only.

**B3 · feat(kernel): blackboard tools**
- `packages/kernel/src/tools/blackboard.ts` with the eight tools; registration in `ipc-server.ts` resolves dependencies at registration time; compose routes and `blackboard_compose_turn`.
- Tests first: the tools exist only in compose turns, never in Chat, bot, channel or routine turns, and dependencies resolve at registration; `turnId` checked on every call; one running turn per view and 3 per owner; the 30-a-minute limit is atomic under parallel requests; `views_ask` timeout stops the turn and keeps the draft 10 minutes; no runnable route or no budget refuses before the turn starts; owner edits during a turn rebase or fail per spec → Concurrency; integration test with haiku from `POST /api/blackboard/compose` to a committed revision; draft ops never persist before `views_commit`; stopped turn leaves the view byte-identical; startup marks orphaned `running` turns `failed`; turn registry capped and swept; 30 turns a minute per owner; routing uses `AiProviderSnapshotV3` runnable routes only; Matrix AI turns take a hold and settle like Chat.

**B4 · feat(kernel): `matrix-blackboard` skill and evals**
- `skills/matrix-blackboard/SKILL.md` (planning, change ladder, design rules, examples), `tests/blackboard-evals/` (50 prompts, rubric, runner).
- Tests first: sample rows containing instructions do not change the plan; taste override only when the turn text asks; the evals report p95 times and the rung used per prompt. Kernel prompt stays under 7K tokens.

## Stack C · blackboard presentation, web (stage 5)

**C1 · feat(shell): blackboard flag and presentation switch**
- `OS_VIEW_MODES` gains `blackboard` (`packages/contracts/src/os-view.ts:3`) only when the flag resolves on; launcher entry in Web Desktop and Web Canvas; existing owners keep their saved mode.
- Tests first: flag off hides the mode and rejects it server-side; switching keeps shared product state (app paths, Chat identity, Settings); no pre-hydration Developer chrome.

**C2 · feat(shell): host layer and composer**
- `shell/src/blackboard/host/`: composer in every state on the design canvas, composer style from the space, three quiet suggestions, `compose.ask` cards, trust prompts, undo toast. Uses `ShellNotificationStack` and `SHELL_Z_INDEX`.
- Tests first: no view or app frame renders above the host layer at any z-index a spec can express; the composer cannot be hidden, only collapsed to the orb; a block cannot mimic a trust prompt.

**C3 · feat(shell): renderer and selection**
- `shell/src/blackboard/{host/renderer,select}/`: draws specs with `packages/blocks`, live sources over `/ws/blackboard`, selection and "Change with Matrix".
- Tests first: draft ops apply locally and vanish on failure; conflict reload keeps local optimistic edits visible; debounced saves guard the active document; selection points at stable node ids.

**C4 · feat(shell): versions, safe mode and rung 1 changes**
- Versions panel, restore, undo; safe mode shortcut and orb long press; theme and composer changes through `space_patch`.
- Tests first: safe mode loads the default theme and composer and no owner-made blocks; undo restores the previous revision; destructive actions clear local state only after the server confirms.

**C5 · feat(blackboard): owner-made blocks (rung 3)**
- `blocks_create` end to end: `block.json` manifest, build through the existing pipeline, `owner.<slug>` in the catalog, render in the sandbox with theme variables and bound data.
- Tests first: the block bridge has only `props`, `theme` and `emit` until the owner grants more, and gallery imports start with none; one build per owner, 120 s timeout, 2 MB cap, failed build leaves the view unchanged; 100 blocks per owner and the unused-build sweep; integration test of one rung-3 build on a real model; the kernel climbs to rung 3 only when no block fits; an owner-made block cannot draw over the host layer; one that throws on render shows its error state and safe mode recovers; its scopes join the view's scope list.
- Gate (stage 5): on a preview runtime, a new owner goes from empty board to a working view from real data in under 30 s, and a request no block can meet produces a new block.

## Stack D · rebuild today and Electron Desktop (stage 6)

- **D1 · starter spaces:** `home/shell-templates/{desktop,canvas,daybook,orbit}`, offered among the suggestions; blocks they need (`layout.free`, `layout.dock`, `layout.window`, `layout.sheet`, `app.window`, `app.live`).
- **D2 · Chats as a view:** `kind: chat` view; `chat.header`, `chat.tool`, `chat.thinking`, `chat.approval`, `chat.ask`, `chat.artifact`, `chat.list`, `nav.rail`; the composer is the thread's input.
- **D3 · Settings as a view:** reshapeable sections as a view; security, account, billing, AI providers and keys, and recovery stay host-drawn; `switch`, `select`, `checkbox`, `radio`.
- **D4 · Electron Desktop, part 1:** the blackboard presentation in `desktop/src/renderer` from the same blocks and host components; shared code moves to `packages/ui` where both need it.
- **D5 · Electron Desktop, part 2:** owner-made blocks, safe mode and versions in Electron; parity tests against Web.
- **D6 · suggested apps:** Notes, Tasks, Inbox, Agent board and Money as gallery specs.
- Gate: the "Today's Matrix" table has no open gaps (mobile excepted); Web Desktop, Web Canvas and Electron Desktop pass the surface matrix with matching behaviour.

## Stack E · change everything (stage 7)

- **E1 · forks (rung 4):** fork any built-in block, starter space, Chats, the reshapeable part of Settings, context menus and status labels; switch all uses in one revision; merge offers when the original changes; "Reset to Matrix default".
- **E2 · critic:** headless render and the vision rubric; one revision pass below the bar.
- **E3 · publishing:** views, owner-made blocks and whole spaces to the gallery; views to matrix.page with `public: true` sources only, behind the host publish prompt and its one-time token; takedown route; 10 pages per owner, hourly refresh at most; re-validation, override stripping and grant review on import; integration test publishing a space and importing it into a second test owner with no data crossing.
- Gate: an owner forks a built-in and switches every use in one revision; undo restores the built-in everywhere; published views pass the contrast check.

## Stack F · remaining blocks (stage 7, may run beside D and E)

About 55 blocks remain after A, D and C5's needs, in layers of 15 to 20, grouped by category so no two open layers touch the same folder:

- **F1** data and calendars (`progress`, `list.rich`, `timeline`, `calendar.week`, `calendar.month`, `board`, `gallery`, `note`, `avatar.stack`, ...)
- **F2** remaining charts (`chart.stacked`, `chart.funnel`, `chart.heatmap`, `chart.ring`, `chart.bullet`, `chart.scatter`, `chart.number`) and inputs
- **F3** apps, navigation, code and system (`nav.*`, `command.palette`, `terminal`, `code`, `diff`, `files.tree`, `worktree.list`, `preview`, ...)
- **F4** work across computers and store and access (the 23 Matrix 2.0 blocks)

If a layer passes 50 files or 3,000 additions it splits; F never exceeds 6 layers.

## Every PR

- Each stack's last layer carries that stack's integration test from spec → Tests that must exist; a stack does not merge without it.
- Body: ENG-796, stack name and link, the surface matrix (Electron Desktop N/A with the spec's rationale until D4; Web Mobile and Native Mobile N/A, out of scope), Invariants for backend layers.
- Checks: `bun run typecheck`, `bun run check:patterns`, `bun run test`, `npx react-doctor@latest shell` (and `packages/blocks`) for React layers, `bun run build:shell:production` for shell layers.
- UI layers: live screenshots and a recording per affected surface from a preview runtime, uploaded with `scripts/pr-evidence upload`, and one post in `#tech`.
- Review: `@greptileai please review` for each new head; merge only with a human approval on the current head, through `gh stack merge`.

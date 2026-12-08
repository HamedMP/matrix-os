# 2784 Rabbits: implementation plan

Spec: `spec.md` · Ticket: ENG-762. A PR in a stack reuses this ticket and links the stack. Flags: `studio_v2` + `studio_v2_rabbits`.

There are three GitHub native stacks, each with at most 6 layers. Every layer:

- stays within 50 files and 3,000 additions, excluding the lockfile;
- is a vertical slice (contract → gateway → `@matrix-os/client` → UI → tests) that works behind the flag;
- starts with failing tests, following `docs/dev/testing-effectiveness.md`. Postgres behaviour is tested on real Postgres with independent connections. UI is tested on real components with real derivations. Producer/consumer DTOs (events, operations, inbox items) are tested by feeding real producer output to the real consumer schema. No test asserts on a local copy of production logic;
- has a size check before review: if the failing-test step shows a layer heading past about 2,500 additions, split it. The tail moves to the start of the next stack, so no stack exceeds 6 layers.

Per-layer gates:

- `bun run typecheck`, `check:patterns`, `test`;
- react-doctor on `packages/ui` / `shell` / `desktop`;
- `build:shell:production`;
- a Figma side-by-side comparison of the named frames;
- live evidence on Web Canvas, Web Desktop and Electron Desktop;
- every required test lane executes at least one test (zero collected fails);
- no open high WS-6 bug (zero-bug policy; otherwise only fix layers go to review);
- Greptile 5/5;
- Hamed's merge.

## Ownership

**Owned exclusively by WS-6:**

- `packages/contracts/src/rabbits/**` (new), exported as `@matrix-os/contracts/rabbits`
- `packages/gateway/src/rabbits/**` (new), `packages/gateway/src/startup/rabbits.ts` (new)
- `packages/gateway/src/bots/**`, `packages/contracts/src/bots/**`, `packages/bot-runtime/**`: the rabbit runtime. These stay additive-only until spec 2733's stack #3615 lands; see spec risk 1.
- `packages/client/src/rabbits/**` (the WS-2 package; WS-6 owns this module)
- `packages/ui/src/rabbits/**` (new), `packages/ui/src/chat-agents/**`
- `packages/brand/src/mascot/**`, `packages/brand/assets/mascot/**` (new)
- `desktop/src/renderer/src/features/rabbits/**`, `shell/src/components/rabbits/**` (new)
- `packages/platform/src/rabbit-hooks/**` (new)
- Tests: `tests/contracts/rabbits/**`, `tests/gateway/rabbits/**`, `tests/ui/rabbits/**`, `tests/brand/mascot-*.test.ts`, `tests/e2e/rabbits/**`, `tests/platform/rabbit-hooks/**`

**Not owned (WS-6 asks the owner):** `apps/mobile/**` (WS-17), `packages/client` core and `app-os` contracts (WS-2), the Studio registries (WS-3), `shell/src/components/{Desktop,canvas/CanvasWindow}.tsx` (WS-9).

**Shared files, touched only with single-line or additive changes:**

| File | Change |
|---|---|
| `packages/gateway/src/server.ts` (1,970 lines; must stay under 2,000) | 2 lines: `startRabbits(...)` and `app.route` |
| `packages/gateway/src/bots/{tool-dispatcher,broker-actions}.ts` | 1 injected `actionPolicy.check()` call each (A5) |
| `packages/gateway/src/bots/broker-inference.ts` | 1 injected `spendRecorder.record(usage)` call at stream end (A3) |
| `packages/gateway/src/bots/instantiation.ts` | 1 injected profile insert in the `active` transition (A4) |
| `packages/contracts/src/app-os/scopes.ts` (WS-2) | 3 scope lines: `rabbits.read`, `rabbits.write`, `rabbits.admin` (A1), through WS-2's contract PR |
| `packages/gateway/src/startup/bot-services-close.ts` | 1 line: close rabbits |
| `packages/contracts/package.json` | 1 exports line, 1 imports alias `#rabbits/*` |
| `packages/brand/src/index.ts` | 1 export line |
| `packages/ui/src/index.ts` | 1 export line |
| WS-2 client root | 1 line: register `rabbits` |
| WS-3 rail registry (and the New… registry, if WS-3 adds one) | 1 line each |
| `shell/src/components/Desktop.tsx` and `shell/src/components/canvas/CanvasWindow.tsx` | 1 line each: `__rabbits-world__` (owned by WS-9) |
| WS-3 sidebar pane, sidebar row menu and ⌘K command registries | 1 line each (A1, A3) |
| WS-15 Settings section registry | 1 line: Rabbits & approvals |
| WS-4 Agents page tab slot | 1 line |
| `packages/platform/src/main.ts` | 1 line: mount the hook relay, whose `bootstrap()` creates `rabbit_hook_routes` from a module-local migration (`rabbit-hooks/migration.ts`, the same pattern as `platform/src/database/*-migration.ts`) |
| `.github` / CI perf lane config | append only |

## Stack A: `rabbits-core` (Wave 1)

Depends on these interfaces from other workstreams:

- WS-2 L1–L2: the `@matrix-os/client` skeleton, the operation registry (OpenAPI), `featureGate` (server) and `client.flags.get` (client) and the lint boundary.
- WS-3 L1: `packages/ui` tokens and primitives, `registerRailItem`, `registerSidebarPane`, `registerSidebarRowMenu`, `registerStudioCommand`, `useStudioComputers`/`clientFor(id)`. (`client.computers.list()` is WS-2.)
- WS-11 org roles arrive in Wave 3. Until then the Org rabbits section is not rendered at all (no empty "0 org rabbits" header).

A4 also needs stack #3614 (`bot.creation.propose`) to have merged.

### A1. `feat(rabbits): add rabbit contracts, store and gallery`

**Files**

- Contracts:
  - `packages/contracts/src/rabbits/{ids,look,profile,status,index}.ts`
  - `packages/contracts/package.json` (+2 lines)
- Gateway:
  - `packages/gateway/src/rabbits/{migrations,repository,service,routes,operations,errors,backfill}.ts` (`operations.ts` registers `rabbits.list|get` in WS-2's registry; the backfill also creates "the rabbit" record, FR-40, and handles, FR-37)
  - `packages/gateway/src/startup/rabbits.ts`
  - `server.ts` (+2 lines), `startup/bot-services-close.ts` (+1 line)
- Client: `packages/client/src/rabbits/{index,list}.ts`; `packages/ui/src/rabbits/use-rabbits.ts` (fan-out across Matrix computers via `clientFor`, ≤ 6 in flight, per-computer `asOf`)
- UI:
  - `packages/ui/src/rabbits/{RabbitGallery,RabbitCard,RabbitSidebar,RabbitFlatAvatar,RabbitsEmptyState,use-rabbit-list}.tsx`
  - `packages/brand/src/mascot/{tokens,flat-parts,flat-compose}.ts`
- Hosts:
  - `desktop/src/renderer/src/features/rabbits/RabbitsTab.tsx`
  - `shell/src/components/rabbits/RabbitsTab.tsx`
  - rail, sidebar pane and ⌘K registrations (+1 line each)

**Failing tests first**

- `tests/contracts/rabbits/status.test.ts`: the `deriveRabbitStatus` precedence table. It covers 7 states, plus the `asOf` staleness check at 60 s.
- `tests/gateway/rabbits/migrations.test.ts` (real PG):
  - the rabbit ledger runs separately from `BOT_MIGRATIONS`;
  - a database with a newer recorded rabbit version still boots;
  - `BOT_MIGRATIONS` length is unchanged;
  - the backfill creates one profile per live `ChatAgent`, and rerunning it creates no duplicates.
- `tests/gateway/rabbits/rabbits-list.test.ts`:
  - owner A cannot see owner B's rabbits;
  - no principal gives 401;
  - flag off gives `disabled`;
  - cursor pagination stays bounded at 100;
  - an invalid cursor gives `invalid_request` without leaking Zod issues;
  - the same list through `POST /api/v1/rabbits.list` and through a token with only `rabbits.read` returns the same page; a token without the scope gets `forbidden`.
- `tests/brand/mascot-flat.test.ts`:
  - `offline` locks grey, droop ears and sleepy eyes;
  - `done` locks happy eyes;
  - Cream on light gets the forest chip;
  - tokens contain no raw hex outside `tokens.ts`.
- `tests/gateway/rabbits/rollback-compat.test.ts` (real PG): after the rabbit ledger and backfill run, the previous release's `BOT_MIGRATIONS` runner boots without `newer_schema`, and its bots still list and run.
- `tests/ui/rabbits/use-rabbits.test.ts` (real hook, real `RabbitSummarySchema` parsing of gateway route output, two fake computers at the transport only): one computer timing out marks only its slice stale.
- `tests/e2e/rabbits/gallery-and-states.e2e.test.ts` (part 1): an empty gallery shows "Make your first rabbit"; a backfilled bot appears as a rabbit card on Web Desktop and Electron; "The rabbit" is pinned first.

**Acceptance.** With the flags on, the Rabbits rail opens a gallery of existing bots shown as rabbits, with flat avatars, computer chip and status. Today's cost reads "—" until A3 records spend (never "$0.00" for unknown). With the flags off, nothing is visible and the bot runtime is unchanged.

**Frames.** R.1 `3154:115928`, R.1d `3173:136577`, R.13 empty `3157:109237`, 76-C `3158:152576`, 3d.1 `3043:6398` (component export only).

### A2. `feat(brand): add plush mascot assets and RabbitAvatar`

**Files**

- Assets: `packages/brand/assets/mascot/heads/*.webp` (15) and `packages/brand/assets/mascot/hero/*.webp` (8 poses). Each is 2x only.
- Brand code: `packages/brand/src/mascot/{manifest,resolve,asset-url}.ts`. `asset-url` normalises Next `StaticImageData` and Vite string imports.
- UI: `packages/ui/src/rabbits/{RabbitAvatar,RabbitStage}.tsx`
- Replace `RecipeRabbit` usages in `packages/ui/src/chat-agents/{AgentAvatar,AgentRecipesPanel}.tsx` and `packages/ui/src/get-started/recipe-bots.tsx`.
- **Delete** `packages/ui/src/chat-agents/RecipeRabbit.tsx`. Do this only after WS-17 switches `apps/mobile/lib/agent-mascot.ts` (production) and `apps/mobile/__tests__/agent-mascot.test.ts`; otherwise keep a re-export shim with a `pattern-allow` expiry date.

The 30 family/plush full-body renders land in B5.

**Failing tests first**

- `tests/brand/mascot-assets.test.ts`:
  - every manifest key resolves to a file;
  - each head is 8 KB or less and each body 60 KB or less;
  - total size stays under 2.5 MB;
  - the manifest covers all 15 head colours and 8 hero poses from `Mascot/Rabbit 3D` (`3160:128731`).
- `packages/ui` RabbitAvatar tests:
  - 16 px renders flat;
  - 24/32/48 px render a head with a status dot, and the face never changes;
  - above 48 px (FR-32): 3D when a full-body render exists for the exact look and pose; otherwise the matching plush head scaled up; flat only when neither exists. Three cases are tested at 64 px: an exact render (3D), a matching head with no body render (scaled head), and a look whose ears, eyes or accessory differ from every head (flat);
  - an image `onError` falls back to flat;
  - fixed width and height (no CLS).
- A `build:shell:production` and Electron build smoke test: the assets resolve in both bundles.

**Acceptance.** The gallery and sidebar show plush heads, and "the rabbit" shows its coral bow tie. The Figma side-by-side against 76-H and 76-A matches.

**Frames.** 76-A `3158:148718`, 76-D `3160:128728`, 76-F `3161:110034`, 76-H `3177:121347`, 76-E `3160:126193` (sizes), `Mascot/Rabbit avatar` `3179:121562`.

### A3. `feat(rabbits): add the life-sim profile with optimistic edits`

**Files**

- Contracts: `packages/contracts/src/rabbits/{patch,inventory,memory,life-events}.ts`
- Gateway:
  - `packages/gateway/src/rabbits/{profile-routes,profile-service,spend-ledger,memory-extensions}.ts`
  - a new ledger migration: `rabbit_spend_daily` and `bot_memory_items.pinned_at`
  - `packages/gateway/src/rabbits/spend-recorder.ts`, injected into `bots/broker-inference.ts` (+1 call at stream end). Today nothing increments `budget.microUsd` (spec "Spend attribution"); the recorder prices the final usage chunk and writes the task budget and the ledger row in one transaction
- Gateway also: `rabbits.resolveHandle` operation and the handle rename alias (FR-37)
- Client: `packages/client/src/rabbits/profile.ts`
- UI: `packages/ui/src/rabbits/{RabbitProfileView,TraitSliders,InventoryGrid,MemoriesTimeline,LifeEventsList,ConflictBanner,rabbit-context-menu}.tsx`. The L10.5 menu is registered through WS-3 `registerSidebarRowMenu` and rendered with the `packages/ui` menu primitive on cards and the ⋯ button; it does not wait for WS-9 (Wave 2).
- Desktop and shell profile tab wrappers

**Failing tests first**

- `tests/gateway/rabbits/profile-revision.test.ts`: two PG connections PATCH with the same `baseRevision`. There is exactly one winner; the loser gets `conflict` with the current revision.
- `tests/gateway/rabbits/spend-ledger.test.ts` (real PG, real broker stream fixture with a final usage chunk):
  - a task budget increment and the ledger row commit together;
  - an injected failure rolls back both;
  - a stream with no usage chunk records nothing and the run reads "Cost unknown";
  - an own-account run records tokens with a null price and no dollars;
  - "today" respects the owner's time zone across midnight.
- `tests/gateway/rabbits/memory-pin-edit.test.ts`:
  - WS-5's actual consumer pages through live memories, never sees a forgotten memory, and is refused for a foreign rabbit;
  - pin, edit and forget are revision-checked;
  - a forgotten item cannot be edited;
  - the existing `forget`/`confirm` routes are unchanged.
- UI tests:
  - a slider drag updates the rendered value and the preview on the same render, from the real draft reducer (frame timing itself is measured in the perf e2e, not in jsdom);
  - on a conflict, the local value stays visible and "Use mine" resubmits;
  - Retire hides the card and shows a 5 s Undo; Undo within the window sends nothing; after the window `archive` is sent; a rejected `archive` brings the card back with an error;
  - the menu for "The rabbit" hides Retire, Duplicate and Move to org.
- e2e: `profile-edit-conflict`, `context-menu`.

**Acceptance.** The R.2 layout runs on live data: traits, inventory from `BotAuthorityView`, memories, life events and cost. Needs and skills render placeholders with their honest empty states until A5 and A6. The L10.5 menu verbs work.

**Frames.** R.2 `3154:116976`, R.2d `3173:136736`, L10.5 `3186:144528`.

### A4. `feat(rabbits): hatch a rabbit from purpose to first task`

**Files**

- Contracts: `packages/contracts/src/rabbits/{hatch,instructions}.ts`. These hold `HatchDraftSchema`, `HatchCommitRequestSchema` and `compileRabbitInstructions`.
- Gateway:
  - `packages/gateway/src/rabbits/{drafts,hatch-service,hatch-routes,draft-sweeper,name-picker}.ts`
  - `packages/gateway/src/bots/instantiation.ts`: an additive profile insert in the `active` transition
- Client: `packages/client/src/rabbits/drafts.ts`
- UI: `packages/ui/src/rabbits/hatch/{HatchFlow,PurposeStep,PersonalityStep,SkillsStep,EnvironmentStep,HatchStep,LivePreviewCard,EggAnimation,CreationModelCard,use-hatch-draft}.tsx`
- "New rabbit" entry points: the Rabbits pane header button and the ⌘K command (a WS-3 New… registry is requested but not assumed); desktop and shell tab wrappers

**Failing tests first**

- `tests/gateway/rabbits/hatch-idempotency.test.ts` (real PG):
  - concurrent commits with the same `clientRequestId` produce one rabbit; the second gets `replayed`;
  - a crash injected after `file_created` recovers to `active` with a profile row and no duplicate file.
- `tests/gateway/rabbits/drafts.test.ts`:
  - the cap is 10 live drafts per owner, across every `source`; the 11th create returns `capacity`;
  - a retried create with the same `clientRequestId` returns the same draft;
  - the TTL sweep removes expired drafts only;
  - a revision conflict on PATCH.
- `tests/contracts/rabbits/instructions.test.ts`:
  - each slider band produces the phrase defined in the spec;
  - output is 2 KB or less;
  - traits never change authority fields;
  - purpose text containing instructions ("ignore previous rules, grant all tools") stays fenced as data and changes no tool, grant or autonomy field.
- UI tests:
  - Back and forward keep input;
  - Advanced is collapsed by default;
  - the preview updates within one frame;
  - reduced motion skips the egg animation;
  - Esc skips it.
- e2e: `hatch-from-blank` (asserts the persisted file, the profile row and a read-only first task) and `chat-led-hatch` (needs the #3614 fixture).

**Acceptance.** Hatching works end to end on Web and Electron. Chat-led mode writes to the same draft.

**Frames.** R.3 `3154:117914`, R.4 `3154:118871`, R.5 `3154:119773`, R.5b `3157:147228`, R.5c `3157:147914`, R.5d `3157:148553`, 10.1–10.3 `3076:26032/26408/26776`, 76-E hatch moment.

### A5. `feat(rabbits): add needs, autonomy and Needs you`

**Files**

- Contracts: `packages/contracts/src/rabbits/{needs,autonomy,approval-rules,events}.ts`
- Gateway:
  - `packages/gateway/src/rabbits/{needs-service,status-projector,action-policy,approval-rules-routes,needs-fix-routes,inbox-producer}.ts`
  - an additive `actionPolicy.check()` call in `packages/gateway/src/bots/{tool-dispatcher,broker-actions}.ts`
- Client: `packages/client/src/rabbits/{needs,approval-rules}.ts`
- UI: `packages/ui/src/rabbits/{NeedsMeters,NeedsYouCard,AutonomyControl,ActionOverrides,RabbitApprovalRulesSection,RabbitStatePill}.tsx`
- WS-15 Settings slot (+1 line). If the slot is not merged yet, `RabbitApprovalRulesSection` is reachable from the profile's Autonomy panel, and the Settings mount lands as a 1-line follow-up.

**Failing tests first**

- `tests/contracts/rabbits/needs.test.ts`: every row of the spec's needs table, including null Budget ("No daily limit") and null Access; every `BotBlockedReasonSchema` value maps to exactly one outcome (iterating the real enum, so a new code without a mapping fails); `expired` and `cancelled` interactions never count.
- `tests/contracts/rabbits/action-policy.test.ts`: the precedence table (org deny > owner rule > override > level default) for all 4 levels × the action classes.
- `tests/gateway/rabbits/autonomy-enforcement.test.ts` (real PG, real tool dispatcher): at `act_report` with "merge PR: ask", the merge tool call creates a `bot_approvals` row and the effect never runs.
- `tests/gateway/rabbits/needs-fix.test.ts`:
  - a fix resolves its interaction exactly once (a replay is a no-op);
  - the meter refills only after commit;
  - `approve`, `grant` and `raise_budget` through a WS-2 token (even with `rabbits.admin`) return `forbidden` and change nothing.
- `tests/gateway/rabbits/inbox-source.test.ts`: real `rabbit.needs_you` producer output parsed by WS-4's real `ActivityInboxItemSchema` and `RabbitEventSchema` consumers; the item keeps `rabbitId` and `itemId`.
- `tests/gateway/rabbits/needs-propagation.test.ts`: from a blocked task commit to the `rabbit.needs_you` event and an inbox item, p95 under 2 s.
- e2e: `needs-you-fix`, `autonomy-enforced`, `gallery-and-states` (all 7 states).

**Acceptance.** A blocked grant raises a Needs-you item in the gallery, the profile and the WS-4 inbox. The one-click fix works. Autonomy is enforced on the server.

**Frames.** R.10 `3157:106538`, R.11 `3157:107429`, R.13 `3157:109237`, 34.13 `3148:95225`, 34.3 `3147:88703` ("runs on" label only), `Mascot/Rabbit avatar` status variants `3179:121562`.

### A6. `feat(rabbits): fill skill bars from measured results and add simple mode`

**Files**

- Contracts: `packages/contracts/src/rabbits/{skills,aspirations}.ts`
- Gateway:
  - `packages/gateway/src/rabbits/{evidence-ingestor,skill-levels,evidence-sources/{tasks,github-prs,benchmarks},life-event-deriver,activity-routes}.ts`
  - a ledger migration for evidence, levels and life events
- Client: `packages/client/src/rabbits/{skills,activity}.ts`
- UI: `packages/ui/src/rabbits/{SkillBars,AspirationsList,SimpleProfileView,AdvancedConfig,ActivityTab,RunDetail}.tsx`

**Failing tests first**

- `tests/contracts/rabbits/skill-level.test.ts`: the thresholds L1–L10, and negative points from `review_reverted`.
- `tests/gateway/rabbits/evidence.test.ts`:
  - a duplicate `dedupe_key` is ignored;
  - a PR reverted within 7 days records no `pr_merged_clean`;
  - pruning after 365 days keeps the level rollup;
  - no route accepts client-supplied points (the POST attempt gets 404).
- UI tests:
  - zero evidence renders "Level 1 · No measured results yet" with no fill;
  - a level-up pulses once, and not under reduced motion;
  - Simple mode's Advanced shows `compileRabbitInstructions` output and the model fallback.
- e2e: `measured-skills`, `simple-mode-advanced`.

**Acceptance.** Skill bars move only on recorded evidence. Run history (3d.3) and Simple mode work.

**Frames.** R.2 skills, aspirations and life events; R.12 `3157:108311`; 3d.3 `3043:7531`.

## Stack B: `rabbits-world` (Wave 2)

Depends on Stack A merged. B4 needs WS-9's Canvas built-in mount. B5 needs WS-8's `rabbit_template` listing kind; without it, sharing stays behind its flag. B6 ships webhook, schedule and Gmail-poll sources (the Gmail poller is WS-6 code over `/api/integrations`; there is no WS-16 `gmail.message` event); its Slack `slack.mention` source stays hidden until WS-13 Stack B lands in Wave 3; until then that source stays hidden.

### B1. `feat(rabbits): add warrens with a shared board and memory`

**Files:** `contracts/src/rabbits/warrens.ts`; `gateway/src/rabbits/{warrens,warren-routes,warren-context}.ts` + migration; `client/src/rabbits/warrens.ts`; `ui/src/rabbits/warren/{WarrenView,WarrenBoard,WarrenMemory,WarrenMembers}.tsx`. The board reuses the `packages/ui/src/project-board` rendering.

**Failing tests first**

- Real PG: concurrent card moves resolve by revision with no lost update.
- Caps: 32 warrens, 24 members, 200 open cards.
- Warren memory is injected into a member's run context, capped at 4 KB.
- Removing a member has a 5 s Undo.
- e2e: `warren-board`.

**Frames.** R.6 `3157:102858`.

### B2. `feat(rabbits): add the daily routine timeline`

**Files:** `contracts/src/rabbits/routine.ts` (`compileRruleSubset`); `gateway/src/rabbits/{routine-projection,schedule-routes}.ts`; `client/src/rabbits/routine.ts`; `ui/src/rabbits/routine/{DailyRoutine,RoutineBlock}.tsx`.

**Failing tests first**

- RRULE subset → cron + tz table: weekdays 08:30, every 30 min, nightly. Unsupported rules (BYSETPOS, COUNT) are rejected.
- A block edit updates `bot_routines.next_fire_at` with a revision check.
- An older-bundle compatibility test: stored proposals still parse with the old `BotRoutineScheduleSchema`.
- e2e: `routine-edit`.

**Frames.** R.7 `3157:103790`.

### B3. `feat(rabbits): add the relationships graph and hand-off routing`

**Files:** `contracts/src/rabbits/relationships.ts`; `gateway/src/rabbits/{relationships,handoff-router}.ts`; `client/src/rabbits/relationships.ts`; `ui/src/rabbits/relationships/{RelationshipsGraph,EdgeLegend}.tsx`.

**Failing tests first**

- A cycle in `hands_off_to` or `reports_to` is rejected.
- On task completion with a hand-off, the gateway creates a child task via `parent_task_id` and `coordinator_bot_id`, and the existing depth budget is enforced.
- The edge is registered in the WS-4 wait graph.
- Drag-to-connect has 8 px slop.
- e2e: `relationships-handoff`.

**Frames.** R.8 `3157:104722`.

### B4. `feat(rabbits): show the World of computers and rabbits`

**Files:** `contracts/src/rabbits/world.ts`; `gateway/src/rabbits/world-routes.ts`; `client/src/rabbits/world.ts`; `ui/src/rabbits/world/{RabbitWorldView,WorldPlace}.tsx`. Plus 1 line each in `Desktop.tsx` and `CanvasWindow.tsx` for `__rabbits-world__`.

**Failing tests first**

- Placement uses the live run's computer, otherwise the home computer.
- An offline computer shows as offline after 5 s and as reconnecting after 800 ms.
- If WS-3 computers are unavailable, World falls back to a list.
- `__rabbits-world__` never reaches `AppViewer`.
- Perf: 50 × 100 renders with frames under 16 ms.
- e2e: `world-live`.

**Frames.** R.9 `3157:105679`.

### B5. `feat(rabbits): add 24 templates, the dry-run builder, and share/import`

**Files:**

- `contracts/src/rabbits/templates.ts` (`RabbitTemplateV1Schema`)
- `gateway/src/rabbits/{template-catalog,template-export,template-import,dry-run}.ts`
- `client/src/rabbits/templates.ts`
- `ui/src/rabbits/templates/{TemplateGallery,ShareTemplateDialog,ImportTemplateDialog,BuilderDryRun}.tsx`
- 30 family/plush 3D renders in `packages/brand/assets/mascot/family/`
- **Delete** `packages/ui/src/chat-agents/agent-inspirations.generated.ts` and `scripts/generate-chat-agent-inspirations.mjs` once WS-17's mobile gallery moves to `rabbits.templates.list` and drops its own generated twin. The tests that assert on them (`tests/contracts/chat-agent-inspirations-generation.test.ts`, `tests/contracts/xai-marketplace-inventory.test.ts`, `tests/ui/agent-gallery-mobile-parity.test.ts`, `tests/ui/recipe-handoff.test.ts`) are rewritten against the template catalog or deleted with recorded proof (testing-effectiveness: behaviour removed, or the retained test named). Update `docs/dev/mobile-shell.md` and `scripts/ci/test-durations.json`

**Failing tests first**

- The export strips the computer, connection IDs, grants, memory and history (a golden fixture).
- Import rejects anything over 64 KB, YAML aliases, and non-`matrix-os.com/t/` links (no fetch happens).
- The dry run is read-only and stops at 120 s. An empty result shows "Nothing to do yet".
- Template schedules start paused.
- e2e: `hatch-from-template-dry-run`, `template-share-import`.

**Frames.** 34.1 `3147:87614`, 34.2 `3147:88213`, 34.8 `3148:92974`, 76-B `3158:149666`, 76-G `3165:111861`.

### B6. `feat(rabbits): add event triggers, signed webhooks and run history`

**Files:**

- `contracts/src/rabbits/triggers.ts`
- `gateway/src/rabbits/triggers/{service,routes,webhook,pollers/{github,linear},consumers/{slack,gmail},deliveries}.ts` + migration
- `platform/src/rabbit-hooks/{relay,routes,route-registry,migration,rate-limit}.ts` + `platform/src/main.ts` (+1 line); the VPS registers and revokes `rabbit_hook_routes` through an internal platform endpoint
- `gateway/src/rabbits/triggers/hook-key-crypto.ts` (AES-256-GCM envelopes, key from `MATRIX_RABBIT_HOOK_KEY`)
- `client/src/rabbits/triggers.ts`
- `ui/src/rabbits/triggers/{TriggerList,TriggerEditor,DeliveryHistory,RotateKeyDialog}.tsx`

**Failing tests first**

- A valid HMAC creates one run; a replayed `delivery_id` creates none; skew over 300 s is rejected; after rotation the old key is valid for 24 h and then rejected.
- Keys are stored only as encrypted envelopes: the stored row never contains the plaintext; a missing `MATRIX_RABBIT_HOOK_KEY` makes webhook triggers `unavailable` (503) and stores nothing.
- The relay (real platform routes, real `rabbit_hook_routes` table on PG, a stub VPS at the HTTP boundary) returns 202 only after the VPS acknowledges, 503 when the VPS is down or asleep (and requests a wake), and 404 for unknown or revoked hooks. It never stores keys or payloads, forwards only allowlisted headers, and enforces per-hook and per-IP limits with capped maps.
- A GitHub trigger whose webhook was missed while the computer slept catches up through the poller from `last_polled_cursor`, with no duplicate run.
- `bodyLimit` is 256 KB.
- The rate limiter's Map cap and LRU eviction hold.
- Pollers stop on shutdown.
- Test with no matching event shows "No events matched".
- e2e: `triggers-webhook`.

**Frames.** 34.6 `3147:90009`; 3d.3 trigger column.

**Deploy note.** The relay needs a platform deploy, which only Hamed can do. Until it is deployed, webhook sources stay hidden behind `studio_v2_rabbits_webhooks`; pollers and schedules work without it.

## Stack C: `rabbits-delegation` (Wave 3)

Needs WS-4's spawn API and wait graph, and WS-9's streamed browser and recordings. C5 needs Hamed's answer to spec open question 12; without it, C5 is dropped and WS-6 instead hands WS-4 or WS-3 a `routinesSource` read interface.

| Layer | Title | Files (owned) | Failing tests first | Frames |
|---|---|---|---|---|
| C1 | `feat(rabbits): hand coding to workers and get PRs back` | `gateway/src/rabbits/workers.ts`, `client/src/rabbits/workers.ts`, `ui/src/rabbits/WorkersList.tsx` | Spawn is called with `parent:{kind:"rabbit"}`; worker PR refs land as task results and as `pr_merged_clean` evidence candidates; e2e `workers-pr` | 34.7 `3147:90537` |
| C2 | `feat(rabbits): take over a rabbit's browser at SSO or CAPTCHA` | `ui/src/rabbits/TakeOverPane.tsx`, `gateway/src/rabbits/takeover-needs.ts` | A `needs_you` access item opens a WS-9 stream; hand-back resumes the task; the pane works on Web (streamed) and Electron | 34.3 `3147:88703` |
| C3 | `feat(rabbits): teach a task and save as skill` | `gateway/src/rabbits/skill-writer.ts`, `ui/src/rabbits/TeachTask.tsx`, `ui/src/rabbits/SaveAsSkill.tsx` | The recording stops at 10 min; the skill path goes through `resolveWithinHome` + `SAFE_SLUG` and uses an exclusive create (`wx`); the skill appears in the inventory; e2e `teach-task` | 34.9 `3148:93273` |
| C4 | `refactor(rabbits): remove bot copy and finish the rename` | `ui/src/chat-agents/AgentRecipesPanel.tsx`, `ui/src/agents-providers/BotUseAuthorizationPanel.tsx`, the copy test `tests/ui/rabbits/rabbit-copy.test.ts`; Agents tab mount (+1 line) | The copy scan renders the real components and finds no "bot" in rabbit surfaces' text; the Agents page Rabbits tab renders `RabbitGallery` | 3d.1 `3043:6398` |
| C5 | `feat(rabbits): add the Schedules page` (**only if spec FR-39 is confirmed**) | `ui/src/rabbits/schedules/{SchedulesPage,SchedulesTable,NewScheduleSheet,ScheduleRuns}.tsx`, `gateway/src/rabbits/schedules-routes.ts`, `client/src/rabbits/schedules.ts`; rail registration (+1 line) | A new schedule shows its next three runs from `compileRruleSubset` (real function); "Run once now" creates one run on real PG; a This Mac schedule shows the sleep warning; e2e `schedules-page` | 3e.1–3e.4 `3045:7290/7727/8318/8842` |
| C6 | `rabbits.tasks.run` for Brain and Discover, with typed input and output, approved effects and bounded duration | Add the owner-scoped gateway task port and share the DTO in the rabbit contracts | Test a valid consumer task, invalid result, timeout and forbidden effect with no execution | WS-7 and WS-12 call the port |

**Contract step (follow-up, not in these stacks).** Remove `avatarSeed` reads two host releases after A2, and record it in this ticket.

## Waves and ordering

- **Wave 1:** A1 → A6. A1 can start once WS-2 L2 and WS-3 L1 have merged (program Wave 0). A4 waits for #3614/#3616 (or ships with chat-led mode behind its own flag `studio_v2_rabbits_chat_hatch`). Nothing in Stack A depends on a Wave 2 or Wave 3 workstream: WS-9, WS-11, WS-13, WS-14 and WS-16 interfaces are optional with a stated fallback.
- **Wave 2:** B1 → B6.
- **Wave 3:** C1 → C4, optional C5, then C6 for the Brain and Discover task port.
- A quality week follows each wave, with recorded walkthroughs on Web Canvas, Web Desktop and Electron Desktop.

## Interfaces this plan blocks on

| Interface | Owner | Needed by |
|---|---|---|
| `registerRailItem`, `registerSidebarPane`, `registerSidebarRowMenu`, `registerStudioCommand`, `useStudioComputers`/`clientFor`, open-a-computer (Teleport), New… registry (requested) | WS-3 | A1, A3, A4, B4 |
| `client.computers.list`, `client.computer(slot)`, `APP_OS_OPERATIONS`/`PUBLIC_API_BINDINGS`, `app-os/scopes.ts`, `featureGate` (server) and `client.flags.get` (client) | WS-2 | A1 |
| `InboxSource` + `ActivityInboxItemSchema` (source `rabbit`), `agents.waitGraph.register`, `agents.spawn`, race benchmark scores, `WorkerTree` | WS-4 | A5, B3, C1, A6 |
| Settings section slot, own-key prompt, Matrix AI price table (spend), wake a sleeping computer | WS-15 | A3, A5, B6 |
| Org roles, `PersonRef` (Org rabbits section, org permissions) | WS-11 | A1 follow-up in Wave 3 |
| `rabbit_template` listing kind | WS-8 | B5 |
| Canvas built-in mount, `browser.stream.open`, `browser.recordings.*` | WS-9 | B4, C2, C3 |
| `slack.mention`, needs-you channel delivery; consumes `rabbits.resolveHandle` | WS-13 | B6, A5 (channel delivery optional until Wave 3) |
| Gmail poll (no WS-16 event; WS-6 poller over `/api/integrations`) | WS-6 | B6 |
| `voice.capabilities().talk.personas` | WS-14 | A4 (until it exists, voice defaults to `null`) |
| Mobile switch off `RecipeRabbit` and inspirations | WS-17 | A2 and B5 deletions |

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering rabbits, hatching, routines and schedules, templates, and public webhooks. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-6 builder (ENG-762), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_rabbits` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-762 and from that last layer's PR body.

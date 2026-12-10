# 2780 Studio v2: cross-workstream interfaces

Status: reconciled 2026-12-07 by the program architect. Source of truth for names. When a workstream spec and this file disagree, this file wins and the workstream spec is fixed (each spec has a "Program reconciliation (2780)" section listing what changed).

Rules:
- A consumer uses the producer's name. A mismatch is fixed in the consumer spec, never with an alias. The only aliases allowed are the thin `chats.create` wrappers in WS-5 R19 and the one-release `matrix shell spawn` alias.
- Every SDK namespace lives in `packages/client/src/<domain>/**` and is owned by the domain workstream. WS-2 owns `packages/client/src/*.ts` (core, transports, flags, computers, views, themes, tokens) and the generated names (2773 S7).
- Every operation is one `APP_OS_OPERATIONS` entry plus one `PUBLIC_API_BINDINGS` line, landed through the WS-2 contract PR the coordinator owns. REST paths are mounted with `defineApiRoute`. MCP tools and CLI commands are generated from the bindings by WS-2 (no `registerMcpTool`, `defineRoute` or `defineOperation`).
- Streams use the WS-2 S5 cursor convention: input `{ after?: cursor }`, monotonic per-owner `seq`, bounded replay, `resync_required`. Gateway streams: `client.computer(slot).subscribe(name, { after })`. Platform streams: `client.subscribe(name, { after })` (added to WS-2 A4 by this reconciliation). There is no `client.events.subscribe`.
- Event and operation names are dot-separated (`slack.mention`, `messaging.changed`, `rabbit.routine.completed`). No colons.
- Scopes are dot form (`agents.read`, `brain.read`). Every `*.approve` scope is human-only (2773 K3). Figma's colon names are illustrative.
- Flags are read only through WS-2 `featureGate(flag)` (server) and `client.flags.get(name)` (client, and the `MatrixOS.features` bridge snapshot for sandboxed apps). A disabled gate answers 503 `unavailable`, never 404. Per-workstream host env kill switches (`MATRIX_STUDIO_V2_AGENTS`, `MATRIX_FEATURE_RABBITS`, `MATRIX_CHAT_BRANCHING`, …) are the first step of `featureGate`, not a separate mechanism.

## Program flags (one per workstream)

All live in `packages/contracts/src/public-api/flags.ts` (`STUDIO_V2_FLAGS`, owned by WS-2). Platform `PLATFORM_FEATURE_FLAGS` may store a kebab-case PostHog key; the snapshot id is the snake_case key below.

| WS | Umbrella flag | Notes |
|---|---|---|
| all | `studio_v2` | dev build = `main` with every flag on (`MATRIX_FLAGS` env for local dev, 2773 F1) |
| 1 | `studio_v2_terminals` | engine chosen by host `MATRIX_TERMINAL_ENGINE`; `terminal_direct_link` |
| 2 | `studio_v2_api` | host `MATRIX_PUBLIC_API`, `MATRIX_THIRD_PARTY_VIEWS` |
| 3 | `studio_v2_shell`, `studio_v2_first_run` | |
| 4 | `studio_v2_agents` | host `MATRIX_STUDIO_V2_AGENTS` |
| 5 | `studio_v2_chat` | host `MATRIX_CHAT_BRANCHING`, `MATRIX_MEMORY_LEARNING`; `chat_file_restore` |
| 6 | `studio_v2_rabbits` | host `MATRIX_FEATURE_RABBITS`; `studio_v2_rabbits_{webhooks,triggers_poll,world,chat_hatch}` |
| 7 | `studio_v2_brain` | `brain_company`, `brain_her`, `brain_personal_apps`, kill switches |
| 8 | `studio_v2_store` (was `store_v2`) | platform `matrix-store`, `matrix-store-install`, `matrix-store-publish` |
| 9 | `studio_v2_ws9` | `ws9_routed_browser_kill`, `ws9_file_transfer_kill` |
| 10 | `studio_v2_office` | host `MATRIX_OFFICE_HOME` |
| 11 | `studio_v2_team_org` (`studio-v2-team-org`) | `team-invite-links`, `org-apps`, `org-app-roles`, `org-connectors`, `task-sources`, `fde-fleets` |
| 12 | `studio_v2_discover` | `discover_voice`, `discover_capture`, `discover_public_links` |
| 13 | `studio_v2_messaging` (`studio-v2-messaging`) | `messaging-whatsapp-rabbit`, `messaging-telegram-rabbit`, `messaging-slack-routes`, `messaging-bridge` |
| 14 | `studio_v2_voice` (was `ws14_voice`) | host `MATRIX_VOICE_LIVE_ENABLED`; `studio_v2_voice_local_stt` |
| 15 | `studio_v2_lifecycle` | `free-upgrade-enabled`, `plan-change`, `account-pool-autoswitch` |
| 16 | `studio_v2_growth` | `growth-*` kill switches, `gmail-public-access` |
| 17 | `studio_v2_mobile` (was `ws17_mobile`) | `ws17_push_actions`, `ws17_live_activities`, `ws17_widgets`, `ws17_watch` |

## Interfaces by producer

Contract location: Zod schemas in `packages/contracts/src/…` (subpath export), SDK in `packages/client/src/<domain>/`, UI in `packages/ui/src/…`. "Added" marks an interface a consumer needed that the producer spec did not list; it was added to the producer spec by this reconciliation.

### WS-1 Terminal engine (2772)

| Interface | Consumers | Contract location |
|---|---|---|
| `terminals.run({ computerId, parent, lifetime, focus, placement, labels, cwd? })`, `terminals.children`, `terminals.wait`, `terminals.send`, `terminals.read`; `terminal.children` stream; wait-cycle reports | WS-4 (spawn), WS-9 (F-12 "Open terminal here", **`cwd` added**), WS-15 (quick commands), WS-16 (first agent) | `packages/client/src/terminals/terminals.ts`; contracts in `terminal-engine.ts` |
| `TerminalView` (with `inputOverlay` slot), warm-attach manager with `prefetch(ref)` (canonical for "prewarm"/"terminal.prefetch"), `resolveTerminalTheme()`, E7 connection states | WS-3, WS-4, WS-9, WS-14 (overlay slot), WS-17 | `packages/ui/src/terminal/**`, `packages/ui/src/terminal/warm-attach.ts`, `packages/terminal-themes` |
| `terminals.appearance.get|patch`, `terminals.themes.*`, `terminals.setThemeOverride`, `TerminalThemeGallery` (renamed from `ThemeGallery`), `AppearanceTerminalRow` | WS-15 (Appearance page block), WS-17 | `terminal-appearance.ts`, `terminal-themes.ts`, `packages/ui/src/terminal-appearance/**` |
| `terminals.search`, `terminals.directory`, address links | WS-3 (⌘P), WS-17 | `terminal-search.ts` |
| `terminals.engine.status|migrateNow`, `terminal.engine.migration` | WS-3 (banner slot) | `terminal-engine.ts` |
| `computers.herdrRoute` + `/ws/herdr/direct` | Electron (WS-1 own), WS-3 route kind display | `herdr-direct.ts` |
| **Added:** `terminals.agentStatus(ref) → { agent, nativeSessionId, state }`, `terminals.markContinuedInChat(ref)` | WS-5 D2 (terminal → chat) | `terminal-engine.ts`; lands in WS-1 A3 |
| **Added:** `TerminalTranscriptReader.readCommitted(tabRef, sinceSeq, maxBytes)` (gateway-internal port) | WS-7 7A-L6 (opted-in terminals as a brain source) | `packages/gateway/src/terminal-search/transcript-reader.ts`; lands in WS-1 C3 |
| Not produced: `herdr.files`, `computerLink` | WS-9 falls back to its own providers; WS-4 owns `computerLink` (see WS-4) | — |

### WS-2 Client SDK, API, tokens, MCP, CLI, views, themes (2773)

| Interface | Consumers | Contract location |
|---|---|---|
| `createMatrixClient({ platformUrl, auth, fetch?, WebSocket? })`, `client.computers.list|get`, `client.computer(slot)` (canonical; not `forComputer`), `.connection`, `client.capabilities` | every UI workstream, WS-17 (React Native-safe) | `packages/client/src/*.ts` |
| S5 cursor convention, `client.computer(slot).subscribe(name, { after })` | WS-1, WS-4, WS-5, WS-6 (`rabbits.events`), WS-7, WS-8, WS-9, WS-12 (`discovery.events`), WS-16 | `packages/client/src/subscribe.ts` |
| **Added:** platform streams `client.subscribe(name, { after })` (same S5 rules, `target: "platform"`) | WS-8 (review and org delivery; replaces the 30 s poll), WS-11 (org events), WS-15 (lifecycle events), WS-16 (waitlist) | `packages/client/src/subscribe.ts`; lands in WS-2 A4 |
| `featureGate(flag)` (server), `client.flags.get` (client), `STUDIO_V2_FLAGS` | all | `packages/gateway/src/public-api/feature-gate.ts`, platform twin, `packages/contracts/src/public-api/flags.ts` |
| **Added:** `MatrixOS.features` bridge snapshot (read-only projection of `client.flags`) | WS-10 (sandboxed office apps) | `shell/src/lib/os-bridge.ts`, `home/apps/_shared/matrix-os.d.ts`; lands in WS-2 A2 |
| **Added:** manifest `availability: { flag }` field | WS-9 D-16 launcher, WS-10 Mail | `packages/gateway/src/app-runtime/manifest-schema.ts`; contract PR before WS-9 A4 |
| `APP_OS_OPERATIONS` + `PUBLIC_API_BINDINGS` lines, `defineApiRoute(app, op, { method, path })`, OpenAPI | all | `packages/contracts/src/app-os/operations.ts`, `packages/contracts/src/public-api/**`, `packages/gateway/src/public-api/define-route.ts` |
| Scoped tokens, `api-token` principal, scope catalog (dot form), `verifyScopedToken`, `createScopedMcpEndpoint`, `createdBy` provenance | WS-4, WS-5, WS-6, WS-7 (org MCP), WS-1 | `packages/contracts/src/app-os/scopes.ts`, `packages/platform/src/api-tokens/**` |
| `registerCoreMcpServers(deps)`; MCP and CLI generation from bindings; `CLI_MAP` | WS-4, WS-5, WS-7, every WS with a 39.2 row | `packages/sync-client/src/mcp/**`, `packages/sync-client/src/cli/**`, `packages/contracts/src/cli-map.ts` |
| `ViewIdSchema`, `BUILTIN_VIEW_IDS`, `normalizeViewId`, `<ViewPicker>` | WS-3, WS-9 | `packages/contracts/src/view-registry.ts`, `packages/ui/src/view-picker` |
| `themes.list({ has })`, `themes.active` (mode signal), `themes.apply` (single writer of `system/theme.json`), `ThemeGallery`, `CoreMcpServers`, `McpServerFailureCard` | WS-1, WS-15 | `packages/contracts/src/theme-file.ts`, `packages/gateway/src/themes/**`, `packages/ui/src/{theme-gallery,mcp-settings}` |
| View import boundary (§10) | WS-3, WS-9, WS-17 and every renderer | `scripts/review/check-view-imports.mjs` |

### WS-3 Studio shell (2781)

| Interface | Consumers | Contract location |
|---|---|---|
| Registries `registerRailItem`, `registerSidebarPane`, `registerTabSurface` (not `registerStudioSurface`), `registerRightPanelTab`, `registerStatusSegment` (not `StatusBar.registerSegment`), `registerStudioCommand` (not `registerCommand`), `registerSidebarRowMenu`, `registerPaneMenuItem`, `registerShellBanner`, `registerFirstRunStep`, `registerComputersColumn` | WS-1, WS-4, WS-5, WS-6, WS-7, WS-8, WS-9, WS-11, WS-12, WS-14, WS-15, WS-16 | `packages/ui/src/studio/registries/**` |
| **Added:** `registerCreateAction({ id, label, icon, run })` (the New… menu, B6) | WS-6 (New rabbit), WS-3 project/workspace, WS-8 (New app) | `packages/ui/src/studio/registries/create-actions.ts` |
| `studio.openTab({ surface, ref, computerId, placement?, focus? })` | WS-4 (spaces), WS-5, WS-6, WS-8, WS-9 | `packages/ui/src/studio` |
| **Added:** `studio.openComputer(computerId)` (open a computer tab; the "Teleport" entry for rabbits) | WS-6 B4, WS-11 A5 | `packages/ui/src/studio`; lands in WS-3 B3 |
| Store `createStudioComputersStore`, `useStudioComputers()` (not `useComputers()`), `clientFor(computerId)`, `defaultTargetFor`, `pickTarget`, `ComputerPicker`, connection state (the canonical "computer health"; there is no `computers.health` event) | WS-1, WS-4, WS-6, WS-7, WS-8, WS-9, WS-11, WS-17 | `packages/ui/src/studio`, `@matrix-os/contracts/studio` |
| `ComputerDirectory.primaryComputerId()`: the oldest `computer:<slot>`, else the first enrolled owned machine; changeable in Settings → Computers | WS-1 (account appearance doc), WS-9 (Desktop state) | `packages/ui/src/studio/computers` |
| `useActiveContext()`, titlebar slot `topBar.agentSlot`, `RightPanelHost` | WS-14 | `packages/ui/src/studio` |
| Computer-health `InboxSource` (offline > 5 min) | WS-4 | `packages/ui/src/studio` |
| `studio.computerSummary` op, `studio.projectClone.*` | WS-17, WS-4 | `packages/contracts/src/studio/**`, `packages/gateway/src/studio/**` |
| **Added:** `projects.listArchived|restore|deleteForever` (archive, L11; answers 2781 Q11) | WS-5 (ArchivedKindProvider), WS-17 | `packages/gateway/src/studio/`; lands in WS-3 B6 |
| `@matrix-os/ui/studio/model` (session tree, fleet health, tabs, checklist facts) | WS-17 | `packages/ui/src/studio/model` |
| Studio primitives (`Menu`/`ContextMenu`, `Toast` with Undo, `Dialog`, `VirtualList`, `EmptyState`, `ViewSwitcher`, …), tokens `@matrix-os/brand/studio` | every UI workstream | `packages/ui/src/studio/**`, `packages/brand/src/studio/**` |
| **Added:** perf harness `tests/perf/harness/**` (shared runner and budgets reporter) | WS-5, WS-9, every perf lane | `tests/perf/harness/**`; lands in WS-3 A2 |

### WS-4 Agents (2782)

| Interface | Consumers | Contract location |
|---|---|---|
| `InboxSource { source, list(cursor), subscribe(onChange) }`, `ActivityInboxItemSchema` | WS-3 (computer health), WS-5 (chat), WS-6 (`rabbit`), WS-8 (`store`, was `inbox.items.upsert`), WS-9 (`files_jobs`), WS-11 (`access_requests`), WS-12 (`discovery`), WS-13 (reads), WS-17 | `@matrix-os/contracts/agents-orchestration/inbox.ts`. **Added:** `source` is an open, registered set; kinds are namespaced by source (`store.review`, `discovery.capture_request`, …) |
| `agents.inbox.{list,counts,act,markRead}` (not `inbox.counts`, not `agentInbox.subscribe`) | WS-3 (rail badge via registries), WS-14 (overlay builds its `AgentInboxModel` locally), WS-17 | `packages/client/src/agents/**` |
| `agents.stream.subscribe({ after })` (S5: `resync_required` on a stale cursor) with `inbox.item.upserted|resolved`, `approval.*`, `node.spawned|status|finished|removed`, `race.*`, `waitgraph.cycle`, `watchdog.stall`, … | WS-13, WS-14, WS-16 (`node.finished`, not `agent.run.settled`), WS-17 | `@matrix-os/contracts/agents-orchestration/stream.ts` |
| `agents.approvals.{get,decide}` | WS-13, WS-17 | `approvals.ts` |
| **Added:** internal `ApprovalDecisionPort.decide({ approvalId, revision, decision, actionDigest, sessionGeneration, clientRequestId, actor: { kind: "human", via: "studio" \| "mobile_action" \| "channel_link" \| "voice" } }) → { outcome, revision, decidedAt, replayed }`, the single writer for agent approvals (2782 APR-8). `decision` is `allow_once \| allow_session \| deny`; a repeat with the same `(approvalId, clientRequestId)` returns the stored result with `replayed: true`; any other late caller gets `stale_approval` with the real outcome | WS-13 C5, WS-14 B4, WS-17 B1 | `packages/gateway/src/agents/approvals/decision-port.ts`; lands in WS-4 A2 |
| `agents.spawn`, `agents.nodes.*`, `agents.spaces.*`, `agents.races.*`, `agents.benchmarks.rerun`, `agents.waitGraph.{get,register}`, `agents.sessions.*`, `agents.broadcast`, `agents.reviewBatches.*`, `agents.ask` | WS-5, WS-6 (`parent: { kind: "rabbit" }`), WS-11, WS-16, WS-17 | `packages/client/src/agents/**` |
| **Added:** `HarnessLimitSignal` emission, `session.turnBoundary`, `spawn.queued`, `agents.sessions.pause|resume` | WS-15 E4–E6, F1 | `@matrix-os/contracts/ai-accounts/limit-signal.ts` (schema by WS-15), emitted from `packages/gateway/src/agents/watchdog`; lands in WS-4 A6 |
| `computerLink`: WS-4 adapter over WS-2 `client.computer(slot)` with the token transport (no WS-1 dependency; gateways never call each other) | WS-4 only | `packages/gateway/src/agents/computer-link.ts` |
| UI `AgentsPage`, `ActivityInbox`, `ApprovalCard`, `AgentToastCard`, `ChildCardStrip`, `SpawnPicker`, `SpaceTree`, `WorkerTree`, `RaceView`, `RaceLauncher`, `OrchestrationSettings`; Agents tab slot | WS-6 (Rabbits tab, `WorkerTree`), WS-11, WS-16 | `packages/ui/src/agents/**` |
| Race benchmark scores (for `eval_score`) | WS-6 | `race.ts` |
| Not produced in v1: `approvals.policy`, `policy.explain`, `matrix policy` (post-launch, WS-4), session move (M2.8), always-allow (open question) | WS-9, WS-17 | — |

### WS-5 Chat and memory (2783)

| Interface | Consumers | Contract location |
|---|---|---|
| `chats.create({ intent?, prompt?, cwd?, computerId?, projectId?, context?, seedSkill? })` (canonical for `chats.startTask`, `chat.startWithContext`, `chat.send`) | WS-2 (views), WS-3, WS-4, WS-8, WS-9, WS-12 | `packages/contracts/src/chat-master.ts`, `packages/client/src/chat/**` |
| `chats.fork|rewind|undoRewind|checkpoint|fromTerminal|ensureMaster|search|sideChat.*` | WS-4, WS-7 (`chats.search`), WS-17 | `chat-branching.ts` |
| `MemoryPort { remember, recall, forget, list, suggest, recallForConsumer }`, `memory.*` SDK, `memory_remember`/`memory_recall` MCP | kernel, WS-6, WS-7, WS-14, WS-16, WS-17 | `packages/contracts/src/memory.ts`, `packages/kernel/src/memory-port.ts` |
| `ChatTabSurface`, chat row status, master-chat slot data | WS-3 | `packages/ui/src/chat/**` |
| `registerComposerAction`, chat-attention `InboxSource`, `ArchivedKindProvider`, queue/steer | WS-4, WS-3 | `packages/ui/src/archive/**`, `packages/ui/src/chat/**` |
| `openChatTab`, `resolveDefaultMatrixChat`, re-exported `chatAdmission.submitTurn`, `approvals.respond` (chat-run approvals), `chatEvents.subscribe` | WS-14, WS-13 | `packages/client/src/chat/**` |
| Chat turn boundary, `ChatComposer` toast host; run-settled hook, composer prefill, banner slot | WS-15, WS-16 | `packages/ui/src/chat/**` |
| `ChatEphemeralContextPort`, `CanonicalChatActivityRetention`, chat-header origin slot; `MessageOrigin` on messages (WS-2 contract PR) | WS-13 | `packages/gateway/src/chat/**`, `packages/contracts/src/messaging-origin.ts` |
| chats `ShareLinkSource` | WS-11 | `packages/ui/src/chat` |

### WS-6 Rabbits (2784)

| Interface | Consumers | Contract location |
|---|---|---|
| `client.computer(slot).rabbits.{list,get,update,pause,resume,archive,unarchive,needs.*,memory.*,drafts.*,templates.*,warrens.*,relationships.*,routine.*,triggers.*,world,resolveHandle,approvalRules.*}` | WS-5 (`memory.*` = `RabbitMemoryService`), WS-7 (`drafts`, `routine.updateSchedule`), WS-10, WS-12, WS-13 (`resolveHandle`), WS-16 (`drafts.create({ source: "growth", prefillTask })` + `drafts.hatch`, not `rabbits.hatch`), WS-17 | `@matrix-os/contracts/rabbits`, `packages/client/src/rabbits/**` |
| **Added:** `rabbits.list({ default: true })` returns "The rabbit" (FR-40) | WS-10, WS-14 | same |
| Events `rabbit.updated|status|needs_you|needs_resolved|hatched|level_up`, `warren.updated`, `rabbit.trigger.delivered`; **added:** `rabbit.routine.completed { rabbitId, routineId, runId, outcome }`, and `rabbit.hatched` carries `draftId` | WS-4, WS-12, WS-13 (C4) | `RabbitEventSchema` |
| **Added:** server-side `rabbits.tasks.run(rabbitId, { input, outputSchema, authorizedEffects, timeoutMs })` | WS-12 analysis jobs, WS-7 message drafts | `packages/gateway/src/rabbits/tasks.ts`; lands in WS-6 C6 (Wave 3) |
| `InboxSource` source `rabbit` | WS-4, WS-13 | — |
| `RabbitAvatar`, `RabbitGallery`, `RabbitProfileView`, `HatchFlow`, `RabbitApprovalRulesSection`, `rabbitContextMenuItems`, `RabbitWorldView` | WS-4 (Rabbits tab), WS-7 C7, WS-11, WS-12, WS-15 Settings | `packages/ui/src/rabbits/**` |
| Mascot manifest, `resolveMascotAsset(look, pose, size)` | WS-14, WS-17, site | `packages/brand/src/mascot/**` |
| `RabbitEvidenceIngestor.record()` | WS-11 (factory outcomes) | gateway-internal |

### WS-7 Brain (2785)

| Interface | Consumers | Contract location |
|---|---|---|
| `@matrix-os/client/brain` (`brain.*`, `companyBrain.*`), events `brain.*` | WS-10 (`brain.ask`), WS-17 | `@matrix-os/contracts/brain`, `packages/client/src/brain/**` |
| `BrainSearchPort` | WS-5 (kernel `memory_search`, "when present") | gateway-internal port in contracts |
| `BrainCapturePort` + `POST /api/internal/brain/captures` | WS-13, WS-17 (share sheet) | same |
| `brain.daily.get`, `brain.entities.list` | WS-6 routines | same |
| `CompanyBrainService.{retrieveForRun, verifyEvidence, captureMatrixMessage}` | WS-13 | `packages/gateway/src/company-brain/**` |
| MCP `brain.search|ask|fetch_source` (`/mcp/org/:orgSlug`) | external agents | `packages/platform/src/brain-mcp/**` |
| `BrainSettingsPanel` | WS-15 | `packages/ui/src/brain/**` |
| **Added:** `brain.onboarding.learnFromImport({ jobId })` and the Her onboarding step registry `registerOnboardingStep` | WS-16 D1, D4 | `@matrix-os/contracts/brain`; lands in WS-7 7B-L2 (registry) and 7B-L4 (import) |

### WS-8 Matrix Store (2786)

| Interface | Consumers | Contract location |
|---|---|---|
| `client.store.{catalog,install,installed,ratings,publish,publisher,org}`, `store.*` events, `StoreView`, `__matrix-store__` | WS-17, WS-2 (CLI/MCP) | `@matrix-os/contracts/store`, `packages/client/src/store/**` |
| **Added:** `StoreListingSchema.kind: "app" \| "view" \| "theme" \| "rabbit_template"`, `store.catalog.list({ kind })`, `store.catalog.killList()`; non-app installs delegate to the owner op (`views.install.preview`, `themes.apply`, `rabbits.templates.import`) | WS-2 B6 gallery (was `store.listings.list`/`store.killList`), WS-6 B5 | lands in WS-8 S-A1 (schema, read) and S-A4 (delegated install) |
| `store.installed.uninstall`, `UninstallDialog` | WS-9 | `packages/ui/src/store` |
| `classifyStoreRisk`, `analyzeAppCapabilities`, `store.install.plan` | WS-11 (fleet templates) | `@matrix-os/contracts/store` |

### WS-9 Desktop, Files, Browser (2787)

| Interface | Consumers | Contract location |
|---|---|---|
| `desktop.*` incl. `desktop.icons.placeNew({ path, badge, undoMs })`, `desktop.favorites()`, `desktop.dock.pin` | WS-3, WS-7, WS-8 | `packages/contracts/src/desktop-extras.ts`, `packages/client/src/desktop/**` |
| `files.*` incl. `files.search`, `files.versions.list|read`, `files.trash.list({ ext })`, `files.moved` (not `file.moved`), `files.transfer`, `files.job` | WS-2 CLI, WS-7, WS-10, WS-17 | `files-api.ts`, `file-jobs.ts`, `packages/client/src/files/**` |
| `browser.tabs.open({ url, via })`, `browser.stream.open`, `browser.*` library | WS-4 (preview ports), WS-6 C2 | `routed-browser.ts`, `browser-library.ts` |
| `registerBuiltinSurface(path, component)` (built-in window registry) | WS-6, WS-7 (`__brain__`), WS-12 (`__discover__`) | `shell/src/components/desktop/ws9-builtins.tsx` |
| `AppContextMenu`, `FilesExplorer` (incl. right-panel variant), `FilePreview`, `ViewOnlyDesktop`, launcher tab mount, `BrowserSettingsSection` | WS-3, WS-11, WS-15, WS-17 | `packages/ui/src/{desktop,files,browser}` |
| `InboxSource` source `files_jobs` | WS-4 | — |
| Not produced in v1: `browser.recordings.*`, routed-browser navigation hook, Browser visit signal | WS-6 C3, WS-12 capture, WS-7 Subscriptions | open questions |

### WS-10 Office, Mail, Calendar (2788)

| Interface | Consumers | Contract location |
|---|---|---|
| `client.office.home.*`, `office.home.changed`, `client.office.thumbnail` | WS-17 | `packages/contracts/src/office-home.ts` |
| `AskAboutContextSchema` | WS-14 (`openMatrixAgent({ context })`) | `packages/contracts/src/ask-about.ts` |
| `calendar.createEvent` (owner-confirmed), `mail.open(ref)` | WS-7 (hidden until Wave 3) | `packages/client/src/office/**` |
| Gmail and Outlook office actions (agent tools) | kernel, WS-6 rabbits | `packages/gateway/src/integrations/office-actions.ts` |

### WS-11 Team, org, sharing (2789)

| Interface | Consumers | Contract location |
|---|---|---|
| `team.*`, `join.*`, `sharing.*`, `apps.accessRequests.*`, `orgApps.*`, `connectors.*`, `taskSources.*`, `vault.*` (also `matrix secrets`), `fleet.*`; org events | WS-12, WS-17, WS-2 CLI | `packages/contracts/src/{team-org,org-apps,fleet}.ts`, `packages/client/src/{team,org-apps,fleet}/**` |
| `OrgComputerRef` / `organizationComputers.orgHost(orgId)`, `resolveOrgAgentComputer(orgId)`, `resolveOrgPrincipal`, `org_service` principal, `resolveGroupMembership` | WS-7, WS-12, WS-13 | platform `organizations/**` |
| `resolveOrgRole`, `sharing.shareAppWithOrg` | WS-8 | same |
| `PersonRef` | WS-6 | `team-org.ts` |
| `orgOwnership.blockingOrgs(actorId)` (lands in WS-11 A1) | WS-15 C4 (interim local check until then) | platform |
| `ShareLinkSource` (implemented by WS-1, WS-5, WS-6, WS-9, WS-16) | those | `packages/ui/src/share` |
| `OrgSwitcher`, `TeamSidebarGroupSlot` (the "Team sidebar group registry"), `OrgAppsLauncherTab`, `OrgAppsSidebarGroup`, teleport banner | WS-9, WS-12, WS-8 | `packages/ui/src/team/**`, `packages/ui/src/org-apps/**` |
| **Added (built by WS-11, reviewed by WS-15):** `billing.quoteComputers`, `billing.organizationAccount`, `billing.setOrganizationPayer`, `usage.orgRoi` | WS-11 D3/D5, A4 | `packages/contracts/src/fleet.ts` |
| **Added (Q31, accepted 2026-12-08):** `sharing.sharedWithMe` (items shared with the caller, read-only list) and `sharing.openDialog` (opens the shared Share dialog for a file or app ref), both built in WS-11 B1 | WS-10 (Office "Shared with me" and Share) | `packages/contracts/src/team-org.ts`, `packages/client/src/team/**` |
| Not produced in v1: `org.drive.list`, `team.freeBusy` (Q31: Office hides Org drive and the team free-busy row in v1) | WS-10 | — |

### WS-12 Discover (2790)

| Interface | Consumers | Contract location |
|---|---|---|
| `client.discovery.*`, `discovery.events`, MCP `discovery.get_sop|report_outcome|add_finding`, `InboxSource` source `discovery`, briefs for WS-6/WS-5 | WS-4, WS-17 | `@matrix-os/contracts/discovery` |

### WS-13 Messaging (2795)

| Interface | Consumers | Contract location |
|---|---|---|
| `POST /internal/messaging/notify` | WS-4, WS-6 | `packages/contracts/src/messaging-v2.ts` |
| `messaging.changed`, `slack.mention` (dot form) | WS-6 B6 (Slack source, Wave 3), WS-15 | same |
| `messaging.*` SDK, `/approve/:token` resolve/decide | WS-17 | `packages/client/src/messaging/**` (was `namespaces/messaging.ts`) |
| `MessagingOverview` | WS-15 Settings search | `packages/ui/src/messaging/**` |

### WS-14 Voice and overlay (2791)

| Interface | Consumers | Contract location |
|---|---|---|
| `openMatrixAgent({ context?, prefill? })` (canonical for `overlay.open`, `overlay.askAbout`) | WS-3, WS-9, WS-10 | `packages/ui/src/matrix-agent/**` |
| **Added:** `matrixAgent.state` (idle, working, needs-you, open) | WS-3 titlebar | lands in WS-14 A1 |
| `voice.capabilities()` (personas live in `talk.personas`; there is no `voice.voices.list` or `voice.catalog`), `voice.preferences.*`, `voice.sessions.open({ mode })`, `speech.dictation.open` | WS-5, WS-6, WS-7, WS-12, WS-17 | `@matrix-os/contracts/voice-session`, `voice-preferences` |
| **Added:** host-internal `voice.sessions.openForRespondent({ briefId, maxSessionMs, locale, persona })`; interview `briefId` is opaque (breaks the WS-7 ↔ WS-14 cycle) | WS-12, WS-7 | lands in WS-14 D1 |
| **Added:** Electron main `registerGlobalShortcut(id, accelerator, handler)` (the "Electron global-shortcut registry") | WS-7 quick capture, WS-9 | `desktop/src/main/speech/global-shortcuts.ts`; lands in WS-14 B3 |
| `speech:synthesize` platform op; **added:** `audio/ogg; codecs=opus` transcription input | WS-13 C3, kernel `speak` | `packages/platform/src/speech/**`; lands in WS-14 D2 |
| `VoiceSettingsSection`, `DictationTargetRegistry`, `MatrixOS.dictation.insert` | WS-15, WS-1 (overlay slot) | `packages/ui/src/voice-settings/**` |

### WS-15 Lifecycle and billing (2792)

| Interface | Consumers | Contract location |
|---|---|---|
| `registerSettingsPage` (`SettingsSectionRegistry`), `SettingsEmptyCard` | WS-1, WS-2, WS-3, WS-4, WS-6, WS-7, WS-9, WS-11, WS-13, WS-14, WS-16 | `packages/ui/src/settings/**` |
| `openSignUp({ returnTo })`, sign-up `?invite=<token>` | WS-3, WS-11 | platform `auth-pages.ts` |
| `FreeOfferSlot`, `provisionFreeRuntimeForRequest` with optional `capacity` (`FreeCapacityPort`), `pauseFreeComputer`/`resumeFreeComputer` | WS-16 | `packages/platform/src/free-tier/**` |
| `billing.*`, `account.*`, `settings.appearance.*` (composition over WS-2 `themes.active|apply`, not `themes.get`), `usage.summary|history`, `accountPool.*` incl. `accountPool.choices(harness)`, `budgets.*`, `system.capacity`, `resolveHarnessAccountEnv` | WS-3, WS-4, WS-5, WS-17 | `packages/contracts/src/{lifecycle,ai-accounts,settings}/**`, `packages/client/src/{billing,account,usage,ai-accounts,budgets,system}/**` |
| **Added:** optional `attribution { kind, id }` on ai-usage records | WS-13 B6 (per-requester Slack spend) | `packages/contracts/src/ai-usage/**` |
| Lifecycle PostHog events (`lifecycle_*`), `lifecycle.free.asleep` | WS-16 (funnel), WS-17 (push) | — |
| Compute wizard pairing (87.1–87.3). The authenticated wizard registers a unique, expiring code bound to its owner in platform Postgres. The public node start resolves that code directly. Wizard approval, node listing and readiness use the same platform enrollment and node identity. | Section 87 owns the wizard adapter. WS-15 owns the platform enrollment and signed node routes. Matrix-node consumes the public pairing flow. | [Spec 2798 §§5.1–5.2](../2798-compute-and-import/spec.md) |

### WS-16 Launch and growth (2793)

| Interface | Consumers | Contract location |
|---|---|---|
| `growth.*` (waitlist, holds, first run, credit state, milestones, referral), `runShares.*`, `imports.*`, `growthAdmin.*` | WS-15, WS-17 | `@matrix-os/contracts/growth`, `packages/client/src/{growth,run-shares,imports}/**` (was `modules/*.ts`) |
| `growth.credit` (canonical; not `credit.starter.state`), `growth.milestone`, the `activated` milestone | WS-15, WS-12 | same |
| Campaign claim API (starter, referral, paid; **also the free onboarding allowance**, campaign `her_onboarding`) | WS-15, WS-7 (was `freeOnboardingAllowance`) | `packages/platform/src/growth/**` |
| `WaitlistCard`, `ClaimHoldCard`, `FirstAgentCard`, `CreditLowBanner`, `RunShareDialog`, `ReferralRow`, `ChatImportPanel` v2 | WS-15, WS-3 | `packages/ui/src/growth/**` |

### WS-17 Mobile (2794)

| Interface | Consumers | Contract location |
|---|---|---|
| `@matrix-os/contracts/mobile`, `@matrix-os/client/mobile`, `mobile.decoratePush` | WS-4 push, WS-12, WS-15, WS-16 | `packages/contracts/src/mobile.ts`, `packages/client/src/mobile/**` |
| Native push, Live Activities, widgets, share-sheet `BrainCapturePort` source | WS-7, WS-12, WS-15, WS-16 | `apps/mobile/**` |

## Dependency cycles found and how they are broken

| Cycle | Break |
|---|---|
| WS-3 ↔ WS-4 (rail dot needs `agents.inbox.counts`; WS-4 needs WS-3 registries) | Inversion: WS-4 registers its rail badge and status segment through `registerRailItem`/`registerStatusSegment`. WS-3 never imports WS-4. |
| WS-3 ↔ WS-14 (titlebar rabbit button; overlay needs `topBar.agentSlot`) | Inversion: WS-14 mounts `MatrixAgentButton` into `topBar.agentSlot` and exposes `matrixAgent.state`. |
| WS-3 ↔ WS-5, WS-3 ↔ WS-9, WS-3 ↔ WS-15 | Same: `registerTabSurface`, `registerRightPanelTab`, `registerSettingsPage` are mounted by the producer of the content. |
| WS-5 ↔ WS-7 (`MemoryPort` / `BrainSearchPort`) | Both ports are interfaces in contracts and injected at gateway startup. WS-5 C4 delegates "when present"; WS-7 consumes `MemoryPort` from Wave 1. |
| WS-7 ↔ WS-14 (Her onboarding needs interview mode; interview mode needs WS-7 brief ids) | WS-14 D1 takes an opaque `briefId` and ships with a mock brief; WS-7 registers brief content. |
| WS-9 A4 ↔ WS-11 A5/B4 (teleport view, launcher Org tab, share menu) | WS-9 A4 ships mount points (`ViewOnlyDesktop`, launcher tab mount, `AppContextMenu` item registry); WS-11 registers its items. A4 lands late Wave 2 after WS-11 B1. |
| WS-15 ↔ WS-16 (Free-card slot / waitlist; free admission / capacity port) | Contract first: WS-16 contract PR defines `FreeCapacityPort`, WS-15 implements it in `provision-free-runtime.ts`, WS-16 A1 mounts `WaitlistCard` into `FreeOfferSlot`. |
| WS-4 ↔ WS-15 (spawn picker account row needs `accountPool.choices`; account switching needs `HarnessLimitSignal`) | WS-4 emits `HarnessLimitSignal` in A6 (Wave 1); the A3 account row stays hidden until WS-15 E2 (Wave 2). |
| WS-6 ↔ WS-13 (`slack.mention` trigger; `rabbits.resolveHandle`) | Layer order: WS-6 A1 (Wave 1) gives `resolveHandle`; the WS-6 B6 Slack source stays hidden until WS-13 Stack B (Wave 3). |
| WS-11 ↔ WS-15 (invite sign-up; delete-account org check) | WS-15 C1 ships `?invite=` in Wave 1; WS-15 C4 ships an interim org-owner check behind `orgOwnership.blockingOrgs`'s signature until WS-11 A1 (Wave 2). |
| WS-2 C (CLI parity) ↔ every workstream | Not a real cycle: WS-2 A is Wave 0; WS-2 C consumes finished operations in Waves 2-3. |

No cycle remains at layer level.

## Coordinator decisions (overnight build, 2026-12-08)

Decisions made while the swarm runs. Each names the request, the contract, and who was told.

- **D1 · fast-check (request `ws15-fast-check`).** `fast-check ^4.11.0` is a root devDependency, added once on `hamed/sv2-fast-check` (commit `7142a04c76`, PR #4080). Workstreams merge that exact commit instead of adding the dependency themselves, so lockfiles do not conflict. Told: all 17 workstreams and the integrator.
- **D2 · Shared mount files.** `vitest.config.ts` aliases, `packages/contracts/{package.json,src/index.ts}` exports and `packages/platform/src/feature-flags/server-flags.ts` flag entries are additive, one line per workstream. The integrator resolves conflicts there by keeping every side's line.
- **D3 · Formal model CI (request `ws13-alloy-ci`).** One runner, `scripts/formal/check-models.sh`, and one workflow, `Formal Models`, on `hamed/sv2-formal-ci` (commit `70b1ebac1d`, PR #4081). TLA+ models are `specs/<ws>/models/<Name>.tla` with `<Name>.cfg` or `<Name>-<variant>.cfg`; Alloy models are `*.als`, where every `check` must be UNSAT and every `run` SAT. The jars are pinned by sha256. Workstreams merge that commit and do not ship their own runners. Told: all workstreams and the integrator.
- **D4 · vitest thread cap.** vitest 4.1 rejects `--poolOptions.forks.maxForks`; use `--pool=forks --maxWorkers=2`.
- **D5 · Stubs while ENG-635 is unmerged.** WS-2 builds on the ENG-635 stack, which is not on `main` yet. Workstream branches keep their `// swarm-stub` and match WS-2's contract: flag names from `STUDIO_V2_FLAGS`, a flag is on only when its parents are on, `MATRIX_FLAGS` is a comma list where `all` turns every flag on and `-name` turns one off, and an off flag returns 503, never 404. Workstream branches do not merge WS-2's branch. Only `hamed/studio-v2-dev` merges it. Stubs are swapped for the real contract once ENG-635 is on `main`.
- **D6 · Waitlist slot and capacity port (request `ws16-waitlist-mount`).** WS-15 owns `FreeOfferSlot` and `provision-free-runtime.ts` and does not import WS-16 code. It exposes two seams, typed structurally in its own files:
  - `FreeOfferSlot` takes `waitlist?: () => ReactNode`.
  - Admission takes an optional `capacity?: { admit(trx, { clerkUserId, at }): Promise<'ok' | 'busy'> }`. It is called right after `takeCapacityLock(trx)` in both `admit` and `claimFreeSlot`, and `busy` returns `{ kind: 'busy' }`. Without `capacity`, behaviour is unchanged.

  WS-16 exports `WaitlistCard`, `createGrowthClient` and `createFreeCapacityPort`. The composition line that passes them in lives at the mount site: the integrator adds it in `hamed/studio-v2-dev`, and on `main` it goes in whichever of the two PRs lands second. `FreeOfferState` derives from `GET /api/growth/free-capacity` (`open|full|closed`).
- **D7 · Temporary mounts before the registries land (request `ws6-rabbits-mounts`).** WS-3's Studio registries (`registerRailItem`, `registerSidebarPane`, `registerStudioCommand`, `registerCreateAction`, `registerTabSurface`) and WS-9's `registerBuiltinSurface` are the only mount paths, and their contracts are already fixed.
  - Until a registry lands, a consumer (WS-6, WS-7 `__brain__`, WS-12 `__discover__`, WS-8, and others) may add one-line mounts in WS-3 or WS-9 files on its own branch, each marked `// swarm-stub: mount via <registry> from WS-<n>`.
  - The integrator keeps both sides of these lines in `hamed/studio-v2-dev`.
  - When the registry lands, the consumer replaces its one-line mounts with registry calls in its own files. Such a mount never reaches a PR to `main`.
  - WS-3 ships `packages/ui/src/studio/registry/` and WS-9 ships `ws9-builtins.tsx` as early as their plans allow, because many consumers depend on them.
- **D8 · WS-3 registries are available (refines D7).** The registries landed at `d6df0ca7b0` on `hamed/ws3-studio-shell`: 2.5k lines including WS-3 A1, based on `main`, with no ENG-635. Import them from `@matrix-os/ui/studio`: `registerRailItem`, `registerSidebarPane`, `registerTabSurface`, `registerRightPanelTab`, `registerStatusSegment`, `registerStudioCommand`, `registerCreateAction`, `registerSidebarRowMenu`, `registerPaneMenuItem`, `registerShellBanner`, `registerFirstRunStep` and `registerComputersColumn`. Each takes an optional `{ flag }`. The rail ids are `studio, agents, team, rabbits, brain, schedules, apps, more, settings`.
  - Consumers that mount into Studio merge exactly `d6df0ca7b0` (`git merge --no-edit d6df0ca7b0`) and register from their own files, replacing their D7 one-liners in WS-3 files.
  - Their PRs then depend on WS-3's first PR and stay draft until it is on `main` (waves.md rule).
  - The same rule applies to WS-9's `registerBuiltinSurface` once WS-9 posts its commit.
- **D9 · Shortcut contract PR #2 (request `ws14-shortcut-contract`, per Q41).** The bindings:
  - `agent.toggle` is ⌘J / Ctrl+J, and opens the overlay everywhere.
  - `chat.new-thread` moves to ⌘⇧J.
  - `agent.side-panel` is ⌘⌥J / Ctrl+Alt+J, not ⌘⇧K, which is "Ask about this" on Web.
  - `voice.talk` is ⌘⇧Space with `keyUp: true`. `voice.dictate` ships unbound until dictation-anywhere exists (it swallowed ⌘E from apps; #4083 e91f7be904). Both are in the group `voice`.
  - Brain quick capture is ⌘⇧C.
  - Action definitions get `keyUp?: true`, and `desktop/src/main/shortcuts/input-matcher.ts` passes key-up only for those actions.

  Conflicts this resolves: WS-3 R41's right-panel toggle moves off ⌘J to ⌘⌥B / Ctrl+Alt+B. WS-4 INB-8/INB-10 "⌘J jumps to the session" becomes ↩ on a focused inbox item or ping, plus click.

  Landed at `249268b562`, PR #4083. WS-14 writes this one contract commit on its own branch `hamed/sv2-shortcuts-contract` from `origin/main`. It touches only `packages/contracts/src/keyboard-shortcuts.ts`, `input-matcher.ts` and their tests, TDD. WS-3, WS-4, WS-7 and WS-14 merge that exact commit, which goes up as its own PR with ENG-756.
- **D10 · Schema revision generations (bug `ws8-ws16-schema-generation-42-clash`).** `packages/platform/src/database/migration-revision.ts`, and any gateway equivalent, holds one global counter, so it is serialized. Each branch bumps to `main`'s generation + 1. Whichever PR lands on `main` second rebases, takes the next number and recomputes the fingerprint. That is a rebase step, not a bug. In `hamed/studio-v2-dev` the integrator renumbers in merge order. Workstreams never pre-claim numbers ahead of `main`.
- **D11 · WS-9 built-in surface registry is available.** `registerBuiltinSurface('__<name>__', Component)` landed at `5c8d534c63` on `hamed/ws9-desktop-files-browser`, in `shell/src/components/desktop/ws9-builtins.tsx`. The component receives `{ windowId, path, title, active, visible, mobile, presentation, close }`. It is rendered in `DesktopWindow` (Web Desktop) and `CanvasWindow` (Web Canvas).
  - A consumer adds exactly one import line for its registering module to `shell/src/components/desktop/builtin-surface-mounts.ts`. That file is a shared mount file, additive per D2.
  - Consumers merge exactly `5c8d534c63` and delete their D7 one-liners in WS-9 files. On Electron, tabs register through WS-3's `registerTabSurface` (D8).
- **D12 · Studio built-in paths and the Electron registration host (request `ws7-studio-brain-mount`).** WS-3 makes two changes:
  1. `STUDIO_BUILTIN_PATHS` (`packages/contracts/src/studio/tab-ref.ts`) is no longer a closed list that every consumer edits. A built-in tab path is any `__[a-z0-9-]+__`. `registerTabSurface({ kind: "builtin", path })` validates against that pattern and against the set of registered surfaces. Retired paths such as `__workspace__` are still refused.
  2. Electron gets one startup registration host, `desktop/src/renderer/src/features/studio-registrations.ts`. It is imported once before the first render, and the Web shell gets the same host at `shell/src/components/studio/studio-registrations.ts`. Each consumer adds exactly one import line for its own registration module to these files, which are additive per D2. Consumers keep their D7 one-liners until WS-3 posts this commit's sha, then delete them in the same change that switches to the registry.
- **D13 · Opening tabs from registered entries (request `ws11-team-tab`; extends D12).**
  - The D12 startup host calls each workstream's `register<Name>Studio(host)` with one `StudioHost`, `{ openTab(ref: TabRef), openSettings(pageId) }`, provided by WS-3 for both Electron and Web. Registered `onSelect` and `run` handlers close over `host`, and no workstream imports Studio stores.
  - Built-in tab refs may carry bounded params: `{ kind: "builtin", path: "__team__", params?: Record<string, string> }`, with at most 8 keys and values matching `SAFE_SLUG` or UUID. Team uses `params.organizationId`.
  - Applies to WS-6 `registerRabbitsStudio`, WS-7 `registerBrainStudio`, WS-11 `registerTeamStudio` and later consumers.
- **D14 · View-import ratchet vs. D5 stub clients (bug `program-ws2-s10-ratchet-vs-d5-stubs`).** Option (c), with a dev-only bridge.
  - On `main`, the merge order is ENG-635 → WS-2 A1/A2 → consumers. Each consumer rebases onto `main` once WS-2 A2 is there and replaces its stub client (`*-client.ts` with direct `fetch` or IPC) with its `@matrix-os/client` namespace before it leaves draft.
  - Nobody adds stub files to `view-import-baseline.json`, and nobody adds `pattern-allow` lines for them.
  - In `hamed/studio-v2-dev` only, the integrator keeps one dev-only commit that lists the stub files in the baseline. It never reaches a PR.
  - WS-2 publishes how a consumer gets a namespace: its routes declared with `defineApiRoute` generate `client.<domain>`. WS-5, 7, 9, 11, 12 and 16 write their gateway routes that way now, so the swap is mechanical.
- **D15 · Self-serve client domains without breaking D5.** WS-2 (`e45ef44f2f`) lets each domain self-serve: a domain adds its own `domains/<domain>.ts`, one line in `domains/index.ts`, and `registerOperationHandler` / `registerPlatformOperationHandler` calls. Because D5 still holds (workstream branches do not merge WS-2, which carries ENG-635), this work goes on a separate side branch:
  - The side branch is `hamed/ws<N>-ops` from `e45ef44f2f`. It holds only the domain file, the index line and the handler registrations, with the schemas copied from or re-exported by the producer's contracts.
  - The integrator merges it into `hamed/studio-v2-dev`, so the dev build gets real `client.<domain>` calls.
  - On `main` it becomes the consumer's first layer after WS-2 lands, at which point D14's stub swap happens.
  - Priority: after the workstream's planned layers for tonight. Stubs already make the dev build testable.
- **D16 · Mobile approvals send at once (Q52).** The spec's 5 s hold is replaced: Native Mobile and Web Mobile send an approval decision immediately and show Undo until the agent resumes. WS-4 adds `agents.approvals.revoke({ approvalId, decisionId })`. It succeeds only while the run has not consumed the decision, and is applied exactly once under the same single-writer and revision rule as `decide`. Once the run has consumed the decision it returns `conflict`, and the client then shows "Already applied". WS-17 builds against this signature with a stub until WS-4 lands it.
- **D17 · The shared parent flag entry in `server-flags.ts`.** `studioV2: 'studio-v2'` in `PLATFORM_FEATURE_FLAGS` is one shared line. A workstream may add it on its branch when it needs it. Whichever PR lands on `main` second drops its copy during the rebase: TypeScript reports the duplicate key, TS1117. Workstream-specific keys stay one line per workstream (D2). The integrator dedupes in dev.
- **D18 · Gateway startup composer (server.ts line budget).** `packages/gateway/src/server/studio-v2-startup.ts` landed at `48b2a6b1da` on `hamed/sv2-gateway-composer` (PR #4084). Workstreams no longer add mount, close or import lines to `server.ts`.
  - Each workstream writes `start<Area>Studio(ctx)` in its own files and returns `{ close? }`. Then it adds ONE line to `STUDIO_V2_MODULES`: `{ id: "ws<N>-<area>", start }`.
  - `ctx` carries `app`, `upgradeWebSocket`, `env`, `homePath`, `kysely`/`chatKysely`/`ownerKysely`, `ownerId(s)`, `handle`, `requirePrincipal`/`optionalPrincipal`, `broadcastToOwner`, `watcher`, `osViewState`, `botServices`, `pushAdapter`, `fundedCredentialProvider`, `terminalAgents`, `officeDocuments`, `homeMirrorReadiness` and `usageHistory`. A missing dependency is one added field: tell the coordinator.
  - Modules start in list order and close in reverse, and the composer closes them at the start of shutdown. A start that throws or runs past 30 s is logged and skipped.
  - Edits to existing `server.ts` lines, such as WS-7 replacing company-brain or WS-1 adding fields, stay as they are.
- **D19 · `MATRIX_FLAGS=all` never turns on kill switches (amends D5).** Any flag whose name ends in `_kill` is a kill switch. `all` skips it, and it turns on only when named explicitly, as `MATRIX_FLAGS=all,ws9_routed_browser_kill`. WS-2's `parseMatrixFlagsEnv` and every stub implement this rule.
- **D20 · Module ports (request `ws17-ctx-approval-port`).** Composer `9ba74049ab` gives every module `ctx.ports`. A producer calls `ctx.ports.provide(PORT, value)` during start, and a consumer reads `ctx.ports.get(PORT)` lazily at request time, so start order does not matter. Tokens are `defineStudioV2Port<T>("<domain>.<name>")`, at most 64, one provider each.
  - WS-4 provides `agents.approvals` as `{ port: ApprovalDecisionPort, approvalForPush(attention) }`.
  - WS-17 reads it for push Approve/Deny. Until then it answers 503 and sends plain pushes.
  - Ports replace one-off context fields for workstream-to-workstream services. Context fields stay for things `server.ts` owns.
- **D21 · PR stacks that depend on shared program commits.** A workstream stack carries the exact shared commits it uses, so the same SHAs appear everywhere: #4080 fast-check `7142a04c76`, #4081 formal CI, #4083 shortcuts, #4084 composer. They drop out when the stack rebases after those PRs merge. Do not swap in a `server.ts` mount line, and do not wait.
  - PR bodies name the shared PRs under "Depends on".
  - The stack stays draft until those PRs and any producer workstream's PRs are on `main`.
  - The carried commits count toward PR size. If a layer goes over 3,000 additions, put the shared commits in the bottom layer alone.
- **D22 · Right-panel tabs receive context (bug `ws3-ws9-right-panel-tab-contract`).** The right panel follows the active tab (R41), so WS-3 passes context to it.
  - `RightPanelTab.component` receives `{ context: RightPanelContext }`, where `RightPanelContext` is `{ computerId: string; projectPath: string | null; activeTab: TabRef | null; openFile(path: string, at?: { line: number; column?: number }): void }`.
  - `openFile` is implemented by WS-3 through the Studio host, on the computer in `computerId`.
  - The context changes when the active tab changes. Components must not cache it across renders.
  - WS-9 adapts its `render(ctx)` tabs to that component shape in its own files and adds the `@matrix-os/ui/files/right-panel-tabs` package export. WS-5 (Changes), WS-4 (Tests & CI, 83.7/83.8) and later tabs use the same props.
- **D23 · Cross-workstream dependencies in PR stacks (request `ws7-stack-plan`).** Never stack one workstream's PR on another workstream's PR branch, and never carry another workstream's unmerged feature commits in a PR. D21 shared program commits are the only exception.
  - Tonight a workstream opens draft stacks only for layers whose base is `main` plus D21 shared commits.
  - Layers that build on another workstream's unmerged code stay on the branch and are listed in the status file as "PR after WS-<n> lands". They become a sequential follow-on stack once the producer's stack is on `main`, as CLAUDE.md allows.
  - Producers that others build on open first: WS-3 (registries, host), WS-9 (`registerBuiltinSurface`), WS-14 (voice kit), WS-11 (team slots), WS-15 (Settings registry), WS-1, and WS-2 once ENG-635 lands.
  - Priority tonight stays the dev build; opening PRs comes second.
- **D24 · Agent pushes through `notification_events` (request `ws4-agent-push`).** By ownership.md, WS-4 is first in the `notifications/**` migration order, so WS-4 makes all three changes itself, additively and TDD:
  1. The migration takes the next version after `main`'s highest (11 today). It adds `agent_item_id uuid` and widens the source check to include `agents`. An `agents` row requires `agent_item_id`; rows written by older bundles stay valid.
  2. `AttentionPushSchema.target` gains `{ type: "agent_item", itemId, approvalId? }`, and `AttentionPhoneDataSchema` follows.
  3. An `agents` source adapter, with presence routing as for `coding_agent` and no command text in the preview.

  The reserved versions are WS-4 11, WS-17 12 and WS-13 13. On rebase, a branch renumbers to stay in that order above `main`. WS-17's app must accept the new phone-data target, with unknown targets ignored and never crashing.
- **D25 · The feature gate as a composer port (request `ws17-ws2-feature-gate-port`, from Greptile on #4133).** WS-2 registers a `ws2-public-api` module, first in `STUDIO_V2_MODULES`, that provides port `public-api.featureGate` with the shape `{ isEnabled(flag: string): Promise<boolean> }`, backed by the real gate (platform/PostHog snapshot, then kill switches, then `MATRIX_FLAGS`).
  - Every other module's flag check reads that port lazily.
  - Only when the port is null (WS-2 not on `main` yet) does a module fall back to its D5 `MATRIX_FLAGS` stub, which fails closed.
  - A flag that matters on a VPS therefore works through PostHog as soon as WS-2 lands, with no per-workstream change.
- **D29 · Apps open Settings › Connect Apps (request `ws10-settings-connect-route`, Codex P0 on #4142).** The only allowed Settings deep link from an app is `settings://integrations?connect=<service>`, with `<service>` from the closed list `google_calendar | gmail | google_drive | outlook` (Zod enum).
  - Anything else under `settings://` is refused. No free-form paths.
  - WS-9 accepts it in both `openApp` routers: Electron `desktop/src/shared/native-app-open.ts` / `NativeAppOpenRequestSchema`, and the Web shell's app-bridge launch router used by Desktop and Canvas.
  - The routers open Settings at the `integrations` section with the service preselected, through the existing open-Settings-section path (`StudioHost.openSettings` in Studio).
  - WS-15 owns the section and makes `connect=<service>` preselect a card.
  - Tests on both hosts: the link reaches the section, and an unknown service or path is refused.
- **D30 · Agent callers on the terminal spawn/wait/send verbs (WS-1 ↔ WS-4, security).** Fail closed.
  - `/api/terminal/(spawn|wait|send)` refuse every non-owner caller with 403 until WS-4's per-terminal credential lands.
  - That credential identifies the calling terminal, with a verified ref on the request context, not a body claim.
  - WS-1 then wires `agentTerminal` in one line, and an agent may act only within its own workspace and spawn tree.
  - The named-ref model of `tabs/:t/send` is not extended to the new verbs.
- **D26 · Composer built-in ports.** The composer provides `gateway.productAnalytics` (`PRODUCT_ANALYTICS_PORT`) from `server.ts`'s `captureGatewayProductEvent` before modules start. Events carry enums, counts and booleans only.
- **D27 · Restacking without the shared rebase state.** `gh stack rebase` keeps one paused-rebase state for all worktrees, and a single conflict blocks every pane. Tonight, restack with plain `git rebase --onto <parent> <old-parent> <layer>` in your own worktree, layer by layer, and tag old heads first. Use `gh stack` only for the short `init`/`add`/`submit`/`link` steps, under the flock. Verify each layer's parent before pushing with `--force-with-lease`.
- **D28 · ChatGPT import (request `ws16-chatgpt-import-harness`).** By ownership.md row 20, WS-16 owns `gateway/src/chat/local-import/**` and `contracts/src/local-chat-import/**`, so WS-16 adds harness `chatgpt` and `source_kind: chatgpt_export`, read from disk staging under `$MATRIX_HOME/.cache/imports/<jobId>/`.
  - The staging has a TTL sweep, `lstat` and symlink-safe handling, and is removed after the job.
  - The `harness` value in `CanonicalChatMessagePartSchema` is a one-word additive enum change, and WS-5 is told.
  - Archive limits:
    - The total-inflate ratio cap is 20×, not the spec's 8×, because repetitive JSON compresses past 8×.
    - The ratio cap sits under a hard ceiling of 4 GiB inflated in total, plus the 2 GiB compressed limit and the 10k-conversation cap.
    - Inflation is streamed per entry, with the ceiling checked as bytes arrive.
    - Spec 2793's security section is updated to match.
- **D31 · Creator-hosted access decisions and Clerk membership (WS-11, ENG-767).** The app owner alone lists or decides access requests. Explicit org-wide confirmation starts a revision-checked approval, and the owner's share dialog enables the audience with the owner's session. The platform settles and audits approval after the share becomes active. Clerk owns email invite creation and revocation and membership changes. Matrix projects Clerk events idempotently and shows an explicit Clerk-backed Remove action when a successful join races with revoke. See spec 2789 R-17, R-23 and R-24.
- **D32 · Full Store in Web Mobile (WS-8 → WS-17, ENG-764).** WS-8 exports `WebMobileStoreHost` from `shell/src/components/store/` and owns the shared Store renderer and transport. WS-17 mounts it from the More menu for the selected home computer and passes that computer's `baseUrl`, `onBack()` and `onOpenApp(path, name)`. More and the Store host require `studio_v2` and `studio_v2_store`. Detail, integration review, consent, install and open use the same selected computer. WS-17 retains the Native Mobile flow.
- **D33 · Exact consent for Brain Google sources (WS-16 → WS-7, ENG-637/ENG-763).** WS-16 supplies the account connection ID, consent ID, profile revision and retention decision. WS-7 uses `googleContextOriginId(ownerId, connectionId, consentId)` for copy provenance. Revoke checks the current revision for the supplied Brain consent ID. The account connection and other purposes remain active. WS-7's worker handles the `brain-*` source-data and receipt cleanup. WS-16's shared expiry worker leaves those receipts for Brain. Both workers use the same owner pool for the acceptance test. Historical receipts that identify only an account and purpose stay pending until WS-16 can link the copy or its source generation to the admitting consent. A new consent starts a separate source generation.
- **D34 · Tracked Brain content moved through Files (WS-9 → WS-7, ENG-763).** Files owns mutation and path validation. Brain owns its provenance and capture references. Under the existing owner-file mutation guard, Files hands Brain validated home-relative source and destination paths. A directory move remaps only descendants of that directory on path-segment boundaries. A move within `brain/` succeeds once the file and tracked metadata agree, with rollback or recoverable reconciliation on failure. Until the producer can guarantee cleanup outside `brain/`, reject moves of tracked content out of the vault before writing either side. An end-to-end regression moves a nested directory through Files, runs Forget, and verifies that the owner text remains and the learned blocks are removed at the new path.
- **D35 · Mobile push registration generation (WS-17, ENG-773).** WS-17 owns the delivery registration change in `notifications/push-tokens.ts` and the additive notification schema migration, following D24 migration order. Each `notification_push_tokens` row gets an opaque generation at insert. Token removal ends that generation. A change of owner, retained identity or platform rotates it atomically, including for delivery upserts from older bundles. Routine refreshes preserve it. WS-17 binds an action to the issuing generation at mint and matches it in the short claim transaction. An unavailable or unbound generation permits plain push only. Regression cases cover ordinary refresh, remove and re-add, owner A → B → A and iOS → other → iOS.
- **D36 · Talk shortcut in a Web app iframe (WS-2/WS-9 → WS-14, ENG-770).** WS-2 owns the `os-bridge` bootstrap hook. WS-9 owns the `AppViewer` and helper lifecycle mount for each document. WS-14 owns shortcut phases, the availability gate and the existing Talk hold controller. Scope the bootstrap privately to one document. Accept trusted phases only from that window and its current document, release any hold on blur or replacement, and leave the chord to the app when Talk is unavailable. An availability change updates the live gate without reloading open apps. Exercise press, release, unavailable mode and invalid phases on Web Desktop and Canvas. The tested starting point is `7a397df77f`; split it by path ownership before integrating.
- **D37 · Studio rail content and sidebar ownership (WS-3, WS-4, WS-6, WS-7, ENG-759).** WS-3 renders eligible `sidebarPanes` in the active rail's Web and Electron slot using the existing `railId`, `component` and owner flag. The Computers pane yields when another rail owns the sidebar. Team and Discovery use their existing registrations. WS-6 and WS-7 provide their Rabbits and Brain navigation in their own paths, sharing selection with the main view and preserving standalone navigation outside Studio. WS-3 mounts WS-4's existing Agents content as the full-page surface and preserves Back to app and the previous tab. Verify the shared mounts on both hosts before owners remove inline Studio navigation.
- **D38 · Chat tab inside Studio (WS-3/WS-5, ENG-759/ENG-761).** WS-3 provides the existing `SurfaceChromeContext` when Studio embeds `WorkTab` and owns the Figma 3b.2 subheader (`3036:826`). It uses the active draft title and real project/computer context, keeps New chat, terminal and inspector actions reachable, and avoids a second navigation or inspector gutter. WS-5 owns the composer and empty state. Verify in flagged Electron Studio at normal and narrow widths, including opening the inspector. Preserve standalone Chat behavior.
- **D39 · Team without an active organization (WS-11/WS-3/WS-15, ENG-767).** The Team rail and palette command use the existing Team surface even when no org is selected. In personal context, show an icon, the heading “No organization”, the line “Open an invite link to join.” and the button “Choose organization” (quality bar §10). The button opens canonical Organization Settings. Landing on Team stays on its empty state until the user chooses the button. WS-3 forwards explicit `openSettings("organization")` calls to WS-15's canonical Organization page. Verify both Team entry points with and without an active org, plus the Settings deep link, on Web Desktop and Canvas.
- **D40 · Messaging admission and shared Chat dependencies (WS-5/6/13/15, ENG-769).** For bound Slack routes, WS-13 uses the shared Chat approval writer from WS-5 (#4200) and its authorized project-computer handoff link. Match the approval, requesting actor, owner, scope, Chat and run, and recheck current project access. Personal Slack DMs keep their existing personal route. WS-6 supplies the saved channel approval preference to WhatsApp and Telegram admission for new runs. Retries reuse their original decision and run identity. Enable the Settings control after both providers exercise supervised actions. WS-15 supplies settled cost for the exact shared run in its authorized org and requester scope, distinguishing confirmed zero from unresolved cost. WS-13 retains an unresolved reservation. D23 governs the dependent PR layers.
- **D41 · Studio Appearance for hosted apps (WS-3/WS-9/WS-10/WS-15, ENG-759/ENG-766).** WS-15 supplies the existing Settings Appearance choice. WS-3 resolves the palette and applies one `data-studio-v2` marker and a resolved `data-studio-theme` to the Studio shell and hosted surfaces, including Files and Chat. For native WebContentsView and Web app viewer documents, WS-3 and the respective host owner use the existing trusted app theme channel to apply both markers and the Matrix app color properties before display. Appearance changes update open documents without reload. Leaving Studio clears its presentation markers. WS-10 removes repeated Office branding while preserving the designed Office Home navigation and open-document controls. Verify Docs, Sheets, Calendar and Mail against H.1–H.4 in Light and Dark, including an Appearance change while Docs is open.
- **D42 · Terminal and rabbit presentation in Electron Studio (WS-1/WS-3/WS-14/WS-16, ENG-757/ENG-759/ENG-770/ENG-772).** WS-1 provides TerminalView's `followAppTheme` fallback when the account palette is absent and its existing `controlsHost`. WS-3 passes `followAppTheme` into the signed-out Studio LocalPane and the signed-in Studio TabPane terminal branch. Scope the shared TabPane opt-in to Studio. Verify saved Light and Dark on both mounts and verify an explicit account terminal look takes precedence. WS-3 owns the Studio pane title, current directory, shell, computer and close action and uses the Studio sidebar as the session navigator (3a.6 and 3b.1). At the App mount, WS-3 passes `showMinimizedRabbit={currentView !== "studio"}` to WS-14's persistent host using the same flag-aware, hydrated view as MissionControl. Before hiding the floating button, WS-3 mounts WS-14’s existing desktop rabbit mark in the titlebar or connects the registered agent slot to the same toggle. The combined build must open Matrix and Talk from the titlebar. WS-16 keeps the setup checklist inline. Any retained reminder uses the shared notification stack. Verify view switches, flags, and open Talk, using mock voice.
- **D43 · Restart a terminal command on Mobile (WS-1 → WS-17, ENG-757/ENG-773).** WS-1 owns replay by the original authorized terminal reference. Use server-retained launch details and preserve the original terminal's output and computer/workspace association. Surface a distinct unavailable outcome when the launch details are absent. WS-17 consumes the operation for MB-V7 and shows that outcome. Never reconstruct a command from output or substitute a new shell for the Restart action. D23 governs the consumer layer.
- **D44 · Open Matrix Store from Electron Studio Apps (WS-8/WS-3, ENG-764).** WS-8 supplies one Matrix Store entry for the hosted Apps launcher, using the existing Store gate and Studio tab route for the selected computer. WS-3 reviews the host mount. Preserve the App Gallery and existing Desktop and Canvas launcher behavior. A signed-in Electron check opens Matrix Store from Studio Apps, verifies Store Home and Install in Light and Dark, and confirms the entry is hidden when either Store flag is off.
- **D45 · Observe first and resume an existing terminal lease on Mobile (WS-1 → WS-17, ENG-757/ENG-773).** WS-1 supplies `TerminalApp ownership="observe-first"`; WS-17 passes it from the Web Mobile mount. Opening or focusing starts an observer. Only Take control or Resume here can claim exclusive ownership. A reconnect starts observing unless the gateway atomically proves the same authorized writer still owns the lease at the supplied epoch and terminal incarnation. Retain the identity across an empty viewer set within the existing reconnect window and return the resume outcome in attach. A stale, unknown or mismatched claim leaves the current writer untouched. Held keys stay local until the resume and existing acknowledgement cursor establish safe replay. Until the producer lands, reconnect watching and visibly discard held keys. Verify with a simultaneous desktop writer and a reconnect both before and after a new claim. D23 governs the consumer layer.
- **D46 · Brain Trash shares the sync publication guard (WS-9 → WS-7, ENG-763/ENG-765).** WS-9 owns the common fileDelete and trashRestore guard. Lock the validated live source before trashing and the validated live destination before restoring. Recheck the inode or version and assert lock ownership immediately before moving. Keep restore no-replace and preserve the undo entry on busy or conflict. Continue to serialize the Trash manifest using its existing queue. WS-7 consumes the common guard for Brain notes, without acquiring the same path lock recursively. Regression covers sync replacing a source before trash, a destination created by sync before restore, and a lost lock at publication.
- **D47 · Appearance across app viewers and the Web titlebar (WS-2/3/9/10/14, ENG-756).** On the host, `data-studio-active` means the current view is Studio. The Web view picker can keep the feature enabled in Desktop and Canvas. WS-9 reads the applied mode and computed Studio tokens on entry and change, and supplies WS-2's optional `studio: { theme: "light" | "dark" } | null` through the existing trusted bridge. Send explicit null on exit, restoring the ordinary host palette. Use the existing app token names, including `--matrix-bg`, `--matrix-fg`, `--matrix-muted-fg` and `--matrix-primary-fg`. Verify computed Office colors on both hosts and an Appearance switch on an open document. On Web, WS-14 supplies the same optional minimized-rabbit switch as Electron. WS-3 mounts its host and titlebar slot in Web Studio. Exercise the titlebar, mock Talk and Desktop → Studio → Canvas → Studio transitions with one active entry and feed.
- **D48 · Terminal downgrade admission (WS-1, ENG-757).** A5 supplies the running engine's rollback and health outcomes. WS-1 owns the A6/Z wiring in the explicit host updater and automatic recovery path for the terminal transition. Before a downgrade swaps binaries, call the running bundle's rollback command and stop on failure, leaving the installed bundle and live sessions in place. Health must account for saved live tabs and their verified holder. Exercise both entry points against local fixture installations with a mixed workspace and an unavailable engine. The A6 rollout remains gated on that evidence. If a newly installed candidate fails to start and its rollback command also fails or cannot run, leave that candidate installed, retain the previous snapshot and report the blocked recovery to the operator.
- **D49 · Free invite redemption (WS-15/16, ENG-771/ENG-772).** A live 48-hour reservation counts toward regional capacity when issued (R-WL-5). An ordinary cap reduction or pause on new invites preserves an outstanding reservation. WS-15 admits through its existing locked transaction. WS-16 validates the matching owner, region and hold, and transitions it with invite redemption in that transaction. Preserve operator invites without growth holds and existing account safety and provisioning checks. On failure roll back both transitions. Verify concurrent ordinary and explicit redemption, expiry, cap reduction, paused issuance, and retry after interrupted setup. After provisioning, reopening the claim returns the existing computer or completed state. Exercise the combined generation-81/82 code without allocating a VM.
- **D50 · One Team rail pane for Team and Discovery (WS-3/11/12, ENG-768).** WS-11 owns the Team rail pane. In integrated Web and Electron Studio, WS-12 contributes its existing navigation through `registerTeamSidebarGroup(discoveryTeamSidebarGroup(Sidebar))` and omits its whole-pane fallback registration. Keep a single usable in-tab navigation when the sidebar is collapsed or unavailable. The contribution follows the Discover flag and the current organization. WS-3 continues to render the selected rail's one pane. With both flags enabled and an organization selected, verify Team overview and Discover rows together, select Interviews, invoke a Home action, return to Programmes, and collapse and reopen the rail on both hosts. Independently verify personal-context Team, Discover off and repeated registration. Brain owns its own rail and is qualified separately in both themes.
- **D51 · Clerk email invitation callback (WS-11/15 and the shell host, ENG-767).** Reserve the static path `/join/clerk` on the configured app origin for Clerk email invites. WS-15 and the shell host provide a tracking-free document from the initial response through sign-in, sign-up or signed-in acceptance. Omit billing tracking, GTM, analytics and replay before scripts or client instrumentation initialize. Set `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. After Clerk consumes the ticket, continue on a clean URL. WS-11 retains signed-webhook group/FDE assignments and the separate Matrix share-link handler. Exercise redirects and errors using a synthetic marker and inspect rendered scripts, outgoing requests, telemetry and log arguments for leakage. Before enabling the custom redirect, the ingress owner confirms query omission on the actual callback route across edge, platform and retained access logs. Until then use the existing hosted Clerk email flow. [Clerk invitation behavior](https://clerk.com/docs/guides/development/custom-flows/organizations/accept-organization-invitations)
- **D52 · Rabbits within the Agents page (WS-4/6, ENG-760).** WS-4 owns the Running, Rabbits and Activity tabs and their selection. WS-6 supplies a connected gallery for the selected Rabbits tab from the same authorized computer inventory that feeds `RabbitsHome` on Web and Electron. The badge and gallery share the inventory result and its freshness. A loading or unavailable inventory cannot establish a count of zero. Opening a rabbit and returning preserves the selected Agents tab and one set of page controls. Verify populated, confirmed-empty and partial/offline states on both hosts at Figma 3c.1 and its dark counterpart. Register the integrated producer SHA in the swarm request.
- **D53 · Keep native apps interactive during Talk (WS-3/9/14, ENG-770).** WS-14 reserves a footer for mock or live Talk and releases the full-window overlay lease for a hands-free session once the host has applied the reserved bounds. WS-9 exposes active native host state at the shared embed host and clips the native surface to the intersection of its intended bounds and the usable viewport. WS-3 wires the same geometry into tabbed, floating and Canvas layouts. Restore the current normal bounds when Talk ends or its host unmounts. The ordinary agent dialog retains its modal behavior. Verify clicks and typing reach a real native Browser or hosted document while Pause and End remain reachable, including a Canvas window extending below the viewport, window resizing and tab changes.
- **D54 · Slack-origin content on shared Chat retries (WS-5/13, ENG-769).** WS-13 supplies the receipt-based sanitizer used when claiming a Slack turn. WS-5 invokes it inside the existing retry transaction with the locked source request and authorized Chat owner, before writing retry parts. Propagate the original receipt through repeated retries. Preserve complete sender-authored text, including quoted headings, and omit historical derived excerpts lacking independent provenance. Preserve unrelated Matrix requests and independently verified new evidence. Verify two retries of a pre-upgrade request after the scrub cursor has passed, then check the persisted retry and committed Chat turn.
- **D55 · Recover tracked Brain moves after a process restart (WS-7/9, ENG-763/ENG-765).** Under the owner-file guard, WS-9 provides the validated source, destination and disk identity for each entry in a single or batch move. WS-7 persists the owner-scoped move intent before any tracked rename, binding entries to their capture references and expected identities. Files reports publication or identity-checked rollback per entry. Commit the proved path changes and settle their intents together in Postgres. Recovery reacquires the same guard, examines both locations and can resume after another interruption. Keep ambiguous or replaced entries pending, preserve owner files, and expose incomplete Forget cleanup for retry. The vault's own moves use the same intent lifecycle. Files owns the disk outcome while its batch journal exists. On restart, Files rolls back phase 1, legacy or untracked journals, and any rollback already in progress. Otherwise it completes a tracked phase 2 batch, restoring an entry safely if its destination was taken. Brain defers inferred settlement until the journal clears and settles each entry against its full original identity, including birth time. A single rename passes its already-held source and destination publication locks to prepare and settlement, including rollback. Test a restart before the first rename, between batch renames, and after publication before metadata commit. Exercise Forget after recovery and verify owner-authored text, siblings and replacement files survive.
- **D56 · Strip Clerk callback data before Cloud Run (WS-15, ENG-767).** WS-15 owns the narrow app-host route in the Cloudflare edge Worker and its edge tests. Match both `/join/clerk` and `/join/clerk/`. Fetch only the static callback document upstream on GET/HEAD. Construct its upstream URL without a query and omit incoming referrer, credentials and arbitrary browser headers. Continue to generate the required trusted edge metadata. Refuse other methods locally. Send no-store and no-referrer on successes and errors. The isolated browser document keeps its original URL long enough for the Clerk exchange. Verify marker absence from upstream requests and retained application telemetry. Cloudflare sees the incoming request before Worker code runs, so actual zone logging and export policy still need operator evidence before custom redirects activate.
- **D57 · Trusted Electron theme subscriptions (WS-9/2, ENG-758).** WS-9 owns the main-process transport for the signed-in renderer’s theme event stream to its selected gateway. Preserve the gateway’s exact origin checks and the isolation of embedded documents, other sessions and other destinations. WS-2 owns the SDK subscription and its live two-client check. Record the Electron artifact and gateway heads, selected computer, successful SSE response, delivered event and updated active theme in the already-open gallery after the second client changes Appearance.
- **D58 · Typed child-wait observations (WS-4/1, ENG-760/ENG-757).** WS-4’s `waitChildren` service retains every typed stop observed during a poll for the verified child pane, with its report or turn identity and whether intervening work was observed. A sibling’s progress or the child resuming before the next gateway read must preserve the pending observation. WS-1 matches observations to the caller’s requested status and cursor for the latest send. A report predating that send cannot complete the new wait. Verify both owners’ production path with sibling progress plus completion, blocked → working → error, and a new send followed by no fresh report.
- **D59 · Electron dev gateway icons (WS-9/8, ENG-765/ENG-764).** WS-9 owns image-source policy in the trusted renderer for icons served by the selected local HTTP dev gateway. Scope HTTP image loading to that exact configured origin, including its port. Verify unrelated HTTP origins remain excluded and the existing HTTPS image behavior and embedded-document policies are preserved. WS-8 verifies that actual Store icons decode on the corrected Electron artifact in saved Light and Dark. Visual QA records the artifact and gateway heads with the captures.

- **D60 · Rabbits public operations (WS-6/2, ENG-762).** WS-6 owns the Rabbits operation definitions, scopes and bindings in `packages/contracts/src/public-api/domains/rabbits.ts`, their gateway handlers and the Web and Electron adapter swap to `client.computer(slot).rabbits`. Follow the existing domain registration procedure in `domains/README.md`. WS-2 coordinates the shared domain index and generated OpenAPI snapshot with WS-6 and verifies SDK routing. Preserve existing authorization, feature gates, revision conflicts and cancellation. Exercise the generated calls against registered gateway handlers for the selected computer. Keep the direct-use baseline at 21 while removing the 39 reported uses. New Rabbits reads use the SDK.

- **D61 · Studio chat defaults (WS-5/15, ENG-761/ENG-771).** WS-5 owns the owner-scoped Postgres writer, the project recall logic and the shared resolver used by Web and Electron. WS-15 binds Settings to the capabilities the selected runtime advertises. `GET /api/chat/defaults` returns the revision, new-chat selection and project selections. The new-chat and project writers (`PUT /api/chat/defaults/new-chat` and `PUT /api/chat/defaults/projects/:projectId`) validate the selection against Provider V3 and use the caller’s base revision. A fresh project chat uses its project selection first, then the owner’s new-chat default, the device’s last choice and finally the first runnable route. A saved choice that cannot run shows its reason. Existing chats keep their own selection. On the first admitted turn, project recall records the selection in the admission transaction when the owner has no explicit project default. Qualify through both hosts with a fresh project chat, an existing chat and two owner scopes. WS-1 and WS-3 are tracing a separate new-terminal preference. Command-boundary enforcement awaits a product decision.

  Hosted Web Settings sends both D61 writes through the same-origin Chat gateway with `expectedTarget: { ownerId, machineId, runtimeSlot }` from the account and computer displayed when the owner edits the setting. The gateway compares all three fields to its authenticated principal and runtime identity before catalog validation or persistence. It returns HTTP 409 with `chat_unavailable` on a mismatch and HTTP 503 when its machine identity is unavailable. The field is optional for existing clients. To qualify, switch the routing cookie after rendering, attempt a save and verify that the other computer’s revision stays unchanged. Reload Settings on the chosen computer and verify that a fresh save succeeds.

- **D62 · Organization employee rabbits in Team (WS-6/11, ENG-762/ENG-767).** WS-6 provides the organization employee list and profile reads for Team R-01 and R-06. Each read checks the caller’s current membership and scopes the query to the active organization, including direct profile lookups by `rabbitId`. Both surfaces read the same rabbit. As Hamed decided, the Employee badge requires a role, a work identity (email or Slack) and the rabbit’s own dedicated computer. WS-11 clears the former organization’s roster and profile on switch and consumes WS-6’s authorized reads. Verify a member can open a listed employee, a switch or membership loss removes access, and personal or other-organization rabbits stay private on both reads. WS-6 supplies the operation names and producer head for joint qualification.

- **D63 · Computer scope in Agents Running (WS-2/3/4, ENG-759/ENG-760).** WS-2 supplies the authorized inventory through `client.computers.list` and the authenticated HTTP and event transport for each `client.computer(slot)`. WS-3 binds the Web and Electron hosts and owns opening a terminal on the row’s computer. Pass the slot together with its workspace and tab IDs through navigation. WS-4 keeps that identity in its Running store, project lookups, retries and launches, and applies the INB-5 concurrency limit of eight. Keep the existing D37 registered Agents surface. Qualify through both hosts with two authorized computers sharing workspace and tab IDs. Open a row on the second computer while the first is selected, and retry a failed lookup on its original computer. WS-2 and WS-3 identify the concrete host entry points and supported operations for WS-4.

- **D64 · Team copy and launcher notice (WS-11/3/15, ENG-767).** The revised D39 heading and action apply to both hosts. In personal context, exercise Team rail and “Open Team” on Web Desktop and Canvas. Each of the four cases must show the exact D39 heading, invite line and button in the Team surface. Click the button and assert canonical Organization Settings. Recheck the roster separately with a verified membership. WS-11 owns copy row 11 in the shared launcher notice and the corresponding text expectations. Show “Shared apps unavailable” with the working Retry action. WS-15 uses “rabbit” in Settings and WS-11 uses “Employee” as the D62 badge for a qualifying rabbit.

- **D65 · Organization name in the Team sidebar (WS-11/12, ENG-767/ENG-768).** WS-11 supplies `organizationName: string` alongside `organizationId: string` in `TeamSidebarGroupProps`. Read both values from the same active organization record used by the Team header. WS-12 uses the display name for “Discover · {organizationName}” in the D50 sidebar group and the in-tab navigation when the rail collapses. Navigation and authorization continue to use the ID. On Web and Electron, switch between two organizations with different names and verify that the displayed name and navigation target change together. Recheck the personal context and collapsed rail.

- **D66 · Customize the rail across Web and Electron (WS-2/3, ENG-758/ENG-759).** The signed-in owner's rail order and visibility live in one `studio_rail_preferences` row in platform Postgres. The platform derives the owner from the authenticated account and includes the row in account export and deletion. Studio stays pinned first and Settings pinned last. The picker follows [Figma section 91](https://www.figma.com/design/USFVlYYFZ3WKJBAzFZSceC/?node-id=3453-239309).

  | Root SDK operation | Platform route | Contract |
  | --- | --- | --- |
  | `client.studio.rail.get()` | `POST /api/v1/studio.rail.get` | Return version 1, ordered IDs, hidden IDs and the preference revision. A missing row returns the defaults at revision 0. |
  | `client.studio.rail.set({order, hidden, baseRevision})` | `POST /api/v1/studio.rail.set` | Enforce the revision in the write and return the committed preferences. Two first writes at revision 0 yield one success and one conflict. A stale revision yields `conflict`. |
  | `client.subscribe("studio.rail.events", options)` | `GET /api/v1/stream/studio.rail.events` | Publish an owner-scoped revision invalidation after commit. A4/S5 delivers it across platform instances with bounded replay and resync. Keep the stream cursor separate from the preference revision. |

  Both hosts use the authenticated platform transport. Read when the stream becomes live and refetch on invalidation or resync. A computer switch retains the account state and cursor. An account switch closes the previous stream and discards its cache and in-flight results.

  WS-3 owns the rail schema and domain, migration, single writer, invalidation event, shared picker and both host consumers. WS-2 owns shared platform POST and stream routing, authenticated account transports, SDK routing, domain index and generated OpenAPI. For joint acceptance, edit on Web with computer A selected while Electron stays on B. Verify convergence on the committed revision, persistence through preview selection, isolation after account switch, competing first writes and both locked rail items.

- **D67 · Provider setup terminals on the selected Web computer (WS-15/3/1, ENG-771/ENG-759/ENG-757).** WS-15 passes the computer where it created the session or setup action to `openExistingProviderTerminal(sessionId, { gateway })` or `openSetupTerminal(action, { gateway })`. The optional target is a canonical same-origin computer route such as `/vm/design` or `/vm/design?runtime=review`. Existing single-argument callers use the current document.

  WS-3 validates the target and carries it through the provider event. For a different computer it hands the request to the destination document, which resolves its own setup window ID. WS-1 binds workspace inventory, exact tab lookup, queued setup actions, retries and the terminal socket to that computer. For the review slot, HTTP and WebSocket requests use the path prefix `/vm/design/~runtime/review/`. If the handoff cannot be saved, keep the source document open. Qualify through the mounted provider section after shared-project navigation and verify the terminal on the selected computer for both an existing session and a new setup action.

- **D68 · A tab surface can select its home rail and label its scope (WS-3/11/12, ENG-759/ENG-768).** WS-3 owns the shared `TabSurface` registration and its Web Studio and Electron Studio hosts. A surface may declare `railId?: string`. On activation, including palette entry, deep link, tab switch and restore, the host resolves the active surface and calls its existing `railPane.select(railId)` if that rail and pane are available under the current flags and rail preferences. The selected rail supplies the highlight and sidebar. Apply the selection on activation so a rerender cannot undo a later manual rail choice. Tabs without a declaration keep their existing behavior. Preserve an explicit user collapse. When rail switching alone hid the sidebar, show it for the declared rail.

  WS-12 declares `railId: "team"` on Discover. WS-11 supplies the Team sidebar and its D50 group slot. WS-12 supplies the navigation through that slot, with one inline fallback when the slot is unavailable or collapsed. Reopening the sidebar returns that navigation to Team. D65 supplies the organization name.

  For the P2 tab chip, WS-3 exposes `scopeLabel?: (ref: StudioTabRef) => string | null` on the same registration. Both hosts render a chip for a nonempty label. WS-12 returns “Company” for an organization-scoped Discover ref and `null` for personal scope. The label is presentation metadata. The existing organization boundary still governs access.

  Qualify the P1 rail fix independently of the chip. In both mounted hosts, open Discover from Computers, restore it, switch away and back, and verify the Team highlight and exactly one Discover navigation in the expanded Team sidebar. Exercise explicit collapse, reopen and an unavailable Team pane. For the chip, exercise organization and personal refs and verify the label after switching contexts. Record the paired producer and consumer commits with the joint result.

- **D69 · Settings and Chat share the selected computer’s authenticated client (WS-5/15, ENG-761/ENG-771).** Each host supplies one `ComputerBindingSource` to both features. A bound snapshot identifies the selected computer, owner, machine, runtime slot and generation. Changing selection or owner, losing or restoring connectivity, removing the node, or refreshing auth to a different principal invalidates the generation and aborts its outstanding requests. A connecting or unbound snapshot gives the consumer no client.

  WS-5 owns the shared type, request helper and client registry in `@matrix-os/ui/computers`, plus the Chat consumer keyed by `chat`. WS-15 owns the Web and Electron producers and the Settings consumer keyed by `provider-settings-v3`. The registry reuses each feature client within one binding and defaults to eight bindings. Electron main holds node credentials and enforces the approved owner, node, generation, route, HTTP method and response-size limit.

  A feature supplies a same-origin path, method, optional JSON body, cancellation signal and timeout. The binding combines call and generation cancellation with a 30-second default timeout and a ten-minute maximum. The host supplies authentication and the binding adds `x-matrix-expected-target` on writes. Consumers receive the HTTP response, including a target-mismatch conflict. Qualify both mounted consumers through a computer switch with a request still pending, and check that disconnect or sign-out prevents a later write to the previous computer.

- **D70 · Mission goal workers across computers (WS-2/4, ENG-758/ENG-760).** WS-4 owns the Board query for active goals in each program, the worker query on each target gateway and aggregation. WS-2 binds each delegation to the original caller, owner, `agents.read` scope, operation, selected source, one permitted target, concrete goal IDs and expiry. The receiving gateway verifies that grant before the worker query. Owner credentials stay at the originating boundary.

  For `agents.goals.list`, return counts. Program totals cover active goals across pages, including goals outside the visible cursor. Intersect each goal’s intended computers with the caller’s permitted slots. Each batch names at most 100 distinct goal IDs on one target. Count each goal and slot pair once and include each imported goal’s stored aggregate once. For `agents.goals.get`, scope the query to one admitted goal and return the count plus at most 50 children across the combined result. Retain each child’s source slot.

  Reads report `ok`, `denied` or `unavailable`. Only a successful authoritative read can supply zero. Bound aggregation by the request deadline and return an unavailable total if a required authorized batch fails. Qualify against independent gateway databases with a goal beyond the first page, a restricted caller, a removed target, a mismatched goal selector and an offline authorized target.

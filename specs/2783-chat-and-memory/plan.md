# 2783 plan: Chat parity and memory controls (WS-5)

Ticket ENG-761 (parent ENG-756). Every PR body links ENG-761 and its native stack. UI is behind `studio_v2` && `studio_v2_chat`. Server routes are additive and do nothing until a flagged UI or SDK calls them; `MATRIX_CHAT_BRANCHING=off` turns the branching routes off on a host. Memory learning has its own kill switches: `memory_settings.paused` per owner, and `MATRIX_MEMORY_LEARNING=off` per host.

## Ownership

**WS-5 owns these exclusively (new unless marked):**
- `packages/contracts/src/chat-branching.ts`, `packages/contracts/src/chat-event-v2.ts` (Stack A), `packages/contracts/src/chat-master.ts` (Stack D), `packages/contracts/src/memory.ts` (Stack C)
- `packages/gateway/src/chat/{fork-repository,rewind-repository,branching-routes,branching-database,reply-reference,turn-checkpoints,checkpoint-gc,master-chat-database,master-chat-repository,master-chat-routes,terminal-to-chat,chat-seams}.ts`
- `packages/gateway/src/memory/**` (including `chat-learning-database.ts` and `memory-learning-routes.ts`), `packages/gateway/src/server/memory-routes.ts`
- `packages/client/src/chat/**`, `packages/client/src/memory/**` (modules inside WS-2's package, exported as subpaths)
- `packages/ui/src/memory/**`, `packages/ui/src/archive/**`
- new `packages/ui/src/chat/*` files named in the layers below
- `shell/src/components/memory/**`, `desktop/src/renderer/src/features/memory/**`
- `packages/kernel/src/memory-port.ts`
- tests under `tests/{contracts,gateway,ui,kernel}/` named in the layers below, `tests/e2e/studio-v2/chat-*`, `tests/e2e/studio-v2/memory-*`, `tests/e2e/studio-v2/archive-*`, `tests/perf/chat/**`, `tests/perf/memory/**`, `tests/spikes/2783-*`

**WS-5 owns these existing files and may edit them:** `packages/gateway/src/chat/*` (the program's "gateway chat"), `packages/ui/src/chat/**`, `shell/src/components/chat/**`, `desktop/src/renderer/src/features/chat/**`, and the kernel memory files `packages/kernel/src/{memory,memory-search,prompt,ipc-server,db,schema}.ts` (memory parts only).

**One owner per file across WS-5's own stacks.** The four stacks run in parallel, so a file is edited by one stack only, except the single-line registration points listed under "shared" below:
- Each stack has its own bootstrap module: Stack A `chat/branching-database.ts`, Stack C `memory/database.ts` and `memory/chat-learning-database.ts` (`chats.memory_learning`), Stack D `chat/master-chat-database.ts` (`chats.master_scope`). New columns are typed in the owning module (a local `ChatsTable & {...}` row type), so `chat/database.ts` only gains one bootstrap call per stack.
- Stack B owns both menu builders (`ui/src/chat/chat-menu-items.ts`: the L10.1 row order and the L12.3 header order) and `ChatContextMenu.tsx`. Fork and "Remember this chat" are capability-gated items (`client.capabilities.has("chats.fork")`, `"chats.memoryLearning"`), so Stacks A and C never edit the menu.
- Stack A owns `canonical-chat-api.ts` and `chat-event-wire.ts` edits. Stack C adds `chat.memory.remembered` to the A2-created `chat-event-v2.ts` registry, which is a one-entry additive change (C2 depends on A2).
- Stack A owns `chat/turn-admission.ts` and `chat/session-history.ts`. Stack C injects memory through `chat/agent-context.ts` (one call into `memory/context-builder.ts`); Stack A's A3 edits `agent-context.ts` only to append the reply quote. A3 lands before C3 (cross-stack order recorded below).

**WS-5 touches these shared files additively, one line or one entry each:**
- `packages/contracts/src/index.ts` and `packages/contracts/package.json` (subpath exports)
- `packages/contracts/src/app-os/{operations,scopes}.ts` (WS-2 registry: operations and the `memory.read`/`memory.write` scopes), through the coordinator's WS-2 contract PR
- `packages/client/src/index.ts` and `package.json` (WS-2)
- `packages/gateway/src/server.ts`: one import and one mount line. It is at 1,970 lines, so nothing else may go there; C4 removes the silent-extractor block.
- `packages/gateway/src/server/collaboration-chat-routes.ts`, `packages/gateway/src/server/route-inventory.ts`
- `packages/gateway/src/chat/database.ts`: one bootstrap call per stack
- `packages/gateway/src/chat/matrix-mcp-launch.ts`: tool registration
- `shell/src/components/Desktop.tsx` and `shell/src/components/canvas/CanvasWindow.tsx`: one built-in route line each, only if the standalone Memory surface ships as a built-in path (both must be wired; never fall through to `AppViewer`)
- the WS-3 registries `registerStudioCommand`, `registerSidebarRowMenu`, `registerTabSurface`
- the WS-7 Brain Memory section mount
- the WS-1 terminal pane action registry

**Large-file rule:**
- `chat/repository.ts` (1,937) and `chat/orchestrator.ts` (1,322) take no new behaviour. Every new behaviour goes in a new module.
- `shell/src/components/ChatApp.tsx` (1,071) and `desktop/src/renderer/src/features/chat/CanonicalChatWorkspace.tsx` (1,438) shrink in B1 before any wiring. A1 wires through `ChatAppContentViews.tsx` and `SharedChatSurface.tsx`, not these two files; if B1 has not merged, A1 waits rather than growing them.

## Spikes (throwaway, before the dependent layer; results recorded in this folder)

| Spike | Question | Blocks |
|---|---|---|
| S1 | Can the native harness fork? Claude `--resume … --fork-session` (plus `resumeSessionAt`) and Codex thread fork/rollback. If not, the canonical replay path is used. | A1 "native fidelity" follow-up (not A1 itself) |
| S2 | A git checkpoint with a temporary `GIT_INDEX_FILE` + `write-tree` + `commit-tree`, then restore, on a dirty worktree with untracked files, symlinks and LFS. Measure time on a 50k-file repo. | A6 |
| S3 | Hand off a herdr-core agent tab (`nativeSessionId`) to a canonical chat without two writers. | D2 |

## Test rules for every layer

Per `docs/dev/testing-effectiveness.md`:
- Each test names the fault it detects and exercises production code. Gateway tests use the real routes and repositories against Postgres; concurrency, uniqueness and revision tests use two independent real Postgres connections.
- Contract tests validate the real producer's output with the real consumer parser (for example the v2 event encoder against the v1 subscriber).
- UI tests render the real component with real state derivation; they do not qualify the gateway. Journey e2e tests drive the real client against first-party services.
- Each layer's PR records red/green evidence: the new test failing for the intended reason before the change, then passing.
- Required lanes fail on zero collected tests or skips.

## Stack A `ws5-chat-branching`: fork, rewind, reply, Plan, /btw, file restore (6 layers)

Each layer is a vertical slice: contract, gateway, SDK, UI (Web + Electron), then tests.

**A1 `feat(chat): fork any reply into a new tab`** (Wave 1)
- Frames: 34.12 action bar and Fork tab (3148:94694).
- Files:
  - `contracts/src/chat-branching.ts`; `contracts/src/canonical-chat-content.ts` (`fork_chat` becomes a real Fork action);
  - `gateway/src/chat/{fork-repository,branching-routes}.ts`; mounts;
  - `client/src/chat/branching.ts` (advertises the `chats.fork` capability);
  - `ui/src/chat/{MessageActionBar,ForkProvenanceBanner,use-chat-branching}.tsx|ts`;
  - `shell/src/components/chat/ChatAppContentViews.tsx`; `desktop/src/renderer/src/features/chat/SharedChatSurface.tsx`.
- Failing tests first:
  - `tests/gateway/chat-fork-postgres.test.ts`: copies committed messages ≤ the cut; the parent's revision is unchanged; credentials and run events are not copied; the same `clientRequestId` returns the same chat (two connections racing); 5,001 messages return 413; a viewer forks into their own chat.
  - `tests/gateway/chat-branching-routes.test.ts`: `bodyLimit`; Zod 400 without `issues`; 404 vs 503 mapping; `MATRIX_CHAT_BRANCHING=off` returns 503; no raw errors.
  - `tests/ui/chat/message-action-bar.test.tsx`: Fork · Rewind · Reply · Copy on hover and focus; reserved space (no layout shift).
  - `tests/gateway/chat-fork.bench.ts`
  - `tests/e2e/studio-v2/chat-fork.e2e.test.ts`
- Acceptance: the Fork tab opens in 1 frame; the server p95 is under 300 ms at 2,000 messages; the tab shows "Forked from"; a `provider_instance_locked` error offers Fork.
- Depends on: WS-2 client base and import lint (Wave 0); WS-3 `registerTabSurface`. The fallback is the existing chat window open.

**A2 `feat(chat): rewind to a reply with Undo`** (Wave 1)
- Frames: 34.12 Rewind; 5.12 "Revert to this turn ⌘⌫" (3067:21821).
- Files:
  - `gateway/src/chat/{branching-database,rewind-repository}.ts`; `chat/database.ts` (bootstrap line);
  - `chat/run-lifecycle-repository.ts` (ignore invalidated adapter state);
  - `chat/detail-repository.ts`, `chat/session-history.ts`, `chat/sharing.ts` (filter `rewound_by IS NULL`);
  - `contracts/src/{chat-branching,chat-event-v2,canonical-chat-api,chat-event-wire}.ts` (`chat.rewound` at `eventVersion=2`);
  - `client/src/chat/branching.ts`; `ui/src/chat/{RewindMarker,RewindConfirmDialog,TurnMenu}.tsx`.
- Failing tests first:
  - `tests/gateway/chat-rewind-postgres.test.ts`: messages are hidden from detail, search, share and history; a concurrent turn on a second connection gets 409; Undo returns 409 after a new turn; the next run gets no resume state and replays without the rewound messages; an active run is cancelled outside the transaction first and a cancel failure aborts the rewind.
  - `tests/gateway/chat-event-wire-v2.test.ts`: the real v2 encoder's output parsed by the v1 subscriber schema yields `chat.updated`.
  - `tests/ui/chat/rewind-marker.test.tsx`
  - `tests/e2e/studio-v2/chat-rewind-undo.e2e.test.ts`
- Acceptance: the collapse shows in 1 frame; the server p95 is under 150 ms; Undo works until the next send.
- Depends on: none.

**A3 `feat(chat): reply to a message or work-log step`** (Wave 1)
- Frames: 34.12 Reply chip.
- Files:
  - `contracts/src/{canonical-chat-api,chat-message-wire}.ts` (`reply_reference` at `inputVersion=2`; older clients get a projection);
  - `gateway/src/chat/{reply-reference,turn-admission,agent-context}.ts`;
  - `ui/src/chat/composer/ReplyChip.tsx`; `MessageActionBar` Reply; the work-log step Reply.
- Failing tests first:
  - `tests/gateway/chat-reply-reference.test.ts`: the excerpt is resolved on the server; a client excerpt is ignored; a message from another chat gets 400; a rewound target gets 409.
  - `tests/contracts/chat-reply-wire.test.ts`
  - `tests/e2e/studio-v2/chat-reply-to.e2e.test.ts`
- Acceptance: the run prompt contains the bounded quote.
- Depends on: A1 (action bar).

**A4 `feat(chat): Plan mode on Web and Electron`** (Wave 1)
- Frames: 34.12 Plan mode pill.
- Files:
  - `contracts/src/canonical-chat-execution-controls.ts` (`supportsPlanMode`);
  - `ui/src/chat/composer/PlanModeToggle.tsx`, `ui/src/chat/{PlanModePill,ApprovePlanAction}.tsx`;
  - `shell/src/components/chat/WebChatComposerControls.tsx`; `desktop/src/renderer/src/features/chat/SharedChatComposer.tsx`;
  - `gateway/src/chat/*-provider-adapter.ts`, only if a driver drops `review`.
- Failing tests first:
  - `tests/gateway/chat-plan-mode-adapters.test.ts`: every driver whose catalog entry lists `review` in `supports.interactionModes` launches in plan or read-only mode (for Claude, `claudeChatPermissionMode` returns `plan`).
  - `tests/ui/chat/plan-mode-toggle.test.tsx`: hidden with a tooltip reason when unsupported; ⇧Tab cycles.
  - `tests/e2e/studio-v2/chat-plan-mode.e2e.test.ts`: a plan arrives; Approve sends in `default` mode; there is a 70 ms settle that reduced motion skips.
- Depends on: none. "Approve plan" waits for Hamed's answer to spec question 7; the toggle and pill ship regardless.

**A5 `feat(chat): /btw and fork a side chat from a turn`** (Wave 1)
- Frames: 34.12 /btw panel; 5.12 "Fork side chat ⌘⇧F".
- Files:
  - `contracts/src/canonical-chat-api.ts` (`forkedFromMessageId`);
  - `gateway/src/chat/{side-chat-routes,side-chat-repository,side-chat-generation,branching-database}.ts`;
  - `client/src/chat/side-chat.ts`;
  - `ui/src/chat/{SideChatPanel,canonical-slash-entries}.tsx|ts`; the A2 `TurnMenu` entry.
- Failing tests first:
  - `tests/gateway/side-chat-fork.test.ts` (extends `tests/gateway/side-chat-routes.test.ts` rather than duplicating it): context is cut at `forked_from_seq`; the main run is never interrupted; a 512 B body limit.
  - `tests/ui/chat/btw-slash.test.tsx`
  - `tests/e2e/studio-v2/chat-btw-side.e2e.test.ts`
- Depends on: A1, A2 (turn menu).

**A6 `feat(chat): restore files when rewinding`** (Wave 2, after S2; flag `chat_file_restore`)
- Frames: 5.12 Revert.
- Files:
  - `gateway/src/chat/{turn-checkpoints,checkpoint-gc,branching-database,rewind-repository,branching-routes,turn-admission}.ts`;
  - `client/src/chat/branching.ts`; `ui/src/chat/RewindConfirmDialog.tsx` (diff stat, "Also restore files", "Rewind chat only").
- Failing tests first:
  - `tests/gateway/chat-turn-checkpoints.test.ts`: uses real temp git repos; the user's index is untouched; untracked files are handled; symlinks are skipped; a 10 s timeout leaves no partial restore; a restore failure leaves the chat unrewound; a chat-rewind failure after a successful restore puts the files back; GC caps at 50 per chat with a 7-day TTL; the timer is cleared on shutdown; a scoped token gets 403 for `restoreFiles: true`.
  - `tests/e2e/studio-v2/chat-rewind-restore-files.e2e.test.ts`
- Acceptance: no checkpoint means no option; an empty diff says "Files already match".
- Depends on: S2 only.

## Stack B `ws5-chat-surface`: picker, menus, archive, transcript, dictation (5 layers)

**B1 `feat(chat): compact model picker, context row and new-chat empty state`** (Wave 1)
- Frames: 3b.2 (3036:826), Model trigger (3034:335), Model menu (3034:346), Composer (3034:402), provider logos (3074:25364).
- Files:
  - `ui/src/chat/composer/{ChatModelPicker,ChatModelMenu,ComposerContextRow}.tsx`, `chat-composer.css`; `ui/src/chat/NewChatEmptyState.tsx`;
  - extraction: `shell/src/components/ChatApp.tsx` moves composer wiring to `shell/src/components/chat/useWebChatComposer.ts`; `CanonicalChatWorkspace.tsx` moves it to `desktop/src/renderer/src/features/chat/use-canonical-composer.ts`; both files must shrink;
  - `desktop/src/renderer/src/features/chat/ProviderModelPicker.tsx`;
  - `ui/src/chat/composer/composer-action-slot.ts`, which provides `registerComposerAction` for WS-4 race launch (RAC-9).
- Failing tests first:
  - `tests/ui/chat/composer-action-slot.test.tsx`: registered actions render in a fixed order, and the registry is capped at 8.
  - `tests/ui/chat/chat-model-menu.test.tsx`: search; grouping by access source; route badges; a disabled route shows its reason and cannot be picked; the effort control; keyboard only; V3 projection is the only input.
  - `tests/ui/chat/new-chat-empty-state.test.tsx`: three starters; "start without a project".
  - `tests/perf/chat/composer-input.perf.ts` (under 50 ms)
  - `tests/e2e/studio-v2/chat-model-picker.e2e.test.ts`
- Depends on: WS-3 `packages/ui` primitives (Wave 0).

**B2 `feat(chat): chat row and header menus in the L10.1 and L12.3 order`** (Wave 1)
- Frames: L10.1 (3186:141825); L12.3 header menu (3187:143774).
- Files:
  - `ui/src/chat/{ChatContextMenu,chat-menu-items}.tsx|ts` (pure order builders shared by Web, Electron and, through `@matrix-os/client/chat`, WS-17);
  - `shell/src/components/chat/WebChatLifecycleGroups.tsx`; `desktop/src/renderer/src/features/work/WorkRail.tsx`; the `registerSidebarRowMenu` entry.
- Failing tests first:
  - `tests/ui/chat/chat-menu-items.test.ts`: row order Rename, Pin, Move to project ›, Fork, Share…, Archive, Delete; header order Rename, Pin, Remember this chat, Share…, Archive, Delete; Fork, Share… and Remember are hidden while their capability is absent.
  - `tests/ui/chat/chat-context-menu-keyboard.test.tsx`: ⇧F10 and ⋯ open it; ↩ renames and ⌫ deletes; the selection does not move; the submenu tolerates a 300 ms overshoot.
  - `tests/e2e/studio-v2/chat-row-menu.e2e.test.ts`
- Depends on: none (items appear as A1, C2 and WS-11 capabilities land).

**B3 `feat(archive): one Archived list with restore in place and Undo`** (Wave 1)
- Frames: L11.1 (3186:145936), L11.2 (3186:146674), L11.3 (3186:147457); Mobile M2.10 (3216:1952) for Web Mobile.
- Files:
  - `ui/src/archive/{ArchivedItemsPage,archived-kind-provider,chat-archived-provider,DeleteForeverDialog,pending-delete}.tsx|ts`; `ui/src/chat/ArchivedChatsPage.tsx` becomes a thin wrapper;
  - `shell/src/components/ChatApp.tsx` (one mount, after B1 shrank it); `desktop/src/renderer/src/features/work/WorkSurfaceRuntime.tsx`; the `registerStudioCommand` entry "Archived";
  - `gateway/src/chat/routes.ts`, only if a restore loses `project_id` (test first).
- Failing tests first:
  - `tests/gateway/chat-archive-restore-in-place.test.ts`: project and position are kept; a stale revision gets 409.
  - `tests/ui/archive/archived-items-page.test.tsx`: a kind with no provider is hidden, not shown as zero; filter counts; search; the restore toast has Undo (10 s), Open and Dismiss; sessions and projects need the name typed; chats use a simple confirm; a confirmed delete is held 5 s and Undo sends nothing; empty says "Nothing archived".
  - `tests/perf/chat/archived-list-scroll.perf.ts`
  - `tests/e2e/studio-v2/archive-restore-delete.e2e.test.ts`
- Depends on: WS-4 and WS-3/WS-9 `ArchivedKindProvider` implementations. The layer ships with the chat provider alone.

**B4 `feat(chat): stream, approval, error and cross-context parity`** (Wave 1, on the ENG-559 stack)
- Frames: 3b.3 (3036:1359), 3b.4 (3036:1942), 3b.5 (3036:2554), 4.2 dark (3064:23175), 16.3 (3082:32512); component boards Messages (3034:637), Tool call (3034:654), Diff card (3034:696), Approval (3034:748), Error banner (3034:786).
- Files: `ui/src/chat/{ChatConversation,WorkLogGroup,VirtualTranscript,ChatNoticeCard,SupervisedToolApprovalCard,TouchedSystemsFooter}.tsx`; `ui/src/chat/touched-systems.ts` (derived from tool calls); `shell/src/components/chat/CanonicalChatFailureMessage.tsx`.
- Failing tests first:
  - `tests/ui/chat/work-log-group.test.tsx`: a failed row is red text, not a block; a cross-context row names its target.
  - `tests/ui/chat/approval-placement.test.tsx`: ⌘↵ approves; "Approve for this chat" appears only when `approve_for_session` is supported.
  - `tests/ui/chat/touched-systems.test.ts`: the chips come from tool calls, not model text.
  - `tests/perf/chat/transcript-scroll.perf.ts`: 60 fps at 5,000 messages.
  - `tests/perf/chat/transient-layout-shift.perf.ts`: CLS 0.
  - `tests/e2e/studio-v2/chat-stream-approval-error.e2e.test.ts`: the draft is kept after an error.
- Depends on: ENG-559 and ENG-714 (#4035) merged or rebased.

**B5 `feat(chat): dictation in every chat composer`** (Wave 2)
- Frames: 18.2 (3081:32079).
- Files: `ui/src/chat/composer/ComposerMicButton.tsx`; `desktop/src/renderer/src/features/chat/DesktopSpeechInputControl.tsx` (replaced by the shared control); `shell/src/components/chat/ChatInputExtras.tsx`.
- Failing tests first:
  - `tests/ui/chat/composer-mic.test.tsx`: hold-to-talk and tap-to-toggle on ⌘E; settled and forming ink; engine label; Esc restores the pre-dictation draft; nothing sends before Enter; when the service is unavailable the copy explains it and nothing is typed.
  - `tests/e2e/studio-v2/chat-dictation.e2e.test.ts` (fake speech stream that emits frames validated by WS-14's real schema)
- Depends on: WS-14 `speech.dictation.open` (spec 2791). The fallback is the existing `/api/speech` file STT.

## Stack C `ws5-memory`: Memory view, learning, use in chat, kernel migration, upkeep (6 layers)

**C1 `feat(memory): Memory view with edit, pin and forget`** (Wave 1)
- Frames: L12.1 (3187:142047), L12.4 (3187:144639).
- Files:
  - `contracts/src/memory.ts`; the `memory.read`/`memory.write` scope entries (WS-2 contract PR);
  - `gateway/src/memory/{database,repository,routes,errors,port}.ts`; `gateway/src/server/memory-routes.ts`; mounts;
  - `client/src/memory/index.ts` (including the pure tab and scope derivation for WS-17);
  - `ui/src/memory/{MemoryPage,MemoryRow,ForgetMemoryDialog,memory-store,memory-tabs}.tsx|ts`;
  - `shell/src/components/memory/MemoryApp.tsx`; `desktop/src/renderer/src/features/memory/MemoryRoute.tsx`; the `registerStudioCommand` entry "Memory".
- Failing tests first:
  - `tests/gateway/memory-repository-postgres.test.ts`: the upsert is `ON CONFLICT`; a revision mismatch on a second connection gets 409 in the UPDATE; forget is a soft delete hidden from reads; suppression blocks re-learning; the 5,000 and 50-pinned caps hold; ids match `^umem_`.
  - `tests/gateway/memory-routes.test.ts`: auth matrix; scoped tokens; apps cannot hold `memory.write`; `bodyLimit` on POST, PATCH and PUT; Zod errors without `issues` leaking; 503 when the port is missing.
  - `tests/ui/memory/memory-page.test.tsx`: the empty state is never "up to date"; an edit conflict keeps the user's text; the forget dialog names consumers and offers both choices; the Rabbits tab is hidden when the interface is absent and shows retry when it fails.
  - `tests/perf/memory/list-scroll.perf.ts`; `tests/gateway/memory-search.bench.ts`
  - `tests/e2e/studio-v2/memory-page.e2e.test.ts`
- Acceptance: reachable from ⌘K "Memory"; mounted in the Brain Memory section when WS-7 is present.
- Depends on: WS-6 `RabbitMemoryService` (spec 2784) for the Rabbits tab only.

**C2 `feat(memory): learn in chat with Undo, pause, and per-chat opt-out`** (Wave 1)
- Frames: L12.2 (3187:143014), L12.3 (3187:143774).
- Files:
  - `gateway/src/memory/{mcp-tools,learning-policy,grounding,chat-learning-database,memory-learning-routes}.ts` (reuses the exported `groundedIn` from `bots/memory-service.ts:49` by import only);
  - `gateway/src/chat/matrix-mcp-launch.ts` (registration);
  - `contracts/src/chat-event-v2.ts` (one entry: `chat.memory.remembered`);
  - `client/src/memory/learning.ts` (advertises the `chats.memoryLearning` capability);
  - `ui/src/chat/{MemoryRememberedCard,MemoryOffBanner}.tsx`; the composer ⋯ item; the Pause button.
- Failing tests first:
  - `tests/gateway/memory-learning-policy.test.ts`: paused, chat off, shared chat, host switch and suppressed each mean nothing is stored; grounded facts become active and the rest become suggested; a switch flipped on a second connection mid-run wins.
  - `tests/gateway/memory-mcp-tools.test.ts`: the tool is registered at launch and fails closed when the port is missing.
  - `tests/e2e/studio-v2/memory-learn-undo.e2e.test.ts`
  - `tests/e2e/studio-v2/memory-chat-optout.e2e.test.ts`
- Depends on: A2 (event v2 registry), WS-2 Core MCP registration seam.

**C3 `feat(memory): use memories in chat runs and show where they are used`** (Wave 1)
- Frames: L12.4 "Used by…" line.
- Files:
  - `contracts/src/chat-agent-context.ts` (the `memory` field, within the existing 64 KB cap);
  - `gateway/src/memory/{context-builder,usage-recorder}.ts`; `gateway/src/chat/agent-context.ts` (one call);
  - `ui/src/memory/MemoryUsage.tsx`.
- Failing tests first:
  - `tests/gateway/memory-context-builder.test.ts`: pinned first; at most 24 items and 2K tokens; private items never go to shared chats or rabbits; project scope matches.
  - `tests/gateway/memory-usage-recorder.test.ts`: the queue is capped at 1,000 and counts drops; 50 per memory LRU; failures are logged; shutdown flushes.
  - `tests/gateway/memory-context.bench.ts` (under 20 ms)
- Depends on: C1; A3 (both touch `agent-context.ts`; A3 lands first).

**C4 `feat(memory): move kernel memories to Postgres`** (Wave 1 end; migrate)
- Files:
  - `gateway/src/memory/legacy-kernel-import.ts`; `kernel/src/memory-port.ts`;
  - `kernel/src/{ipc-server,prompt,memory-search}.ts` (the tools use an injected `MemoryPort`);
  - the `memory_search` conversation and notes scope delegates to WS-7 `BrainSearchPort` when present, and returns memory results only when it is absent; the summaries directory scan with sync reads goes away;
  - `gateway/src/dispatcher.ts` (passes the port); `gateway/src/server.ts` (deletes the silent extractor block, so the file shrinks).
- Deletes: `gateway/src/memory-extractor.ts`, `extractMemories` and `exportToFiles` in `kernel/src/memory.ts`, `tests/gateway/memory-extractor.test.ts`, and the matching cases in `tests/kernel/memory.test.ts`, with the removal recorded in the PR as "behaviour intentionally removed" (testing-effectiveness).
- Failing tests first:
  - `tests/gateway/memory-legacy-import.test.ts`: idempotent; a partial failure retries on the next boot; two gateways racing import once (advisory lock); the SQLite source is untouched.
  - `tests/kernel/memory-port-tools.test.ts`: the kernel tools read and write Postgres through the port, which is resolved at registration, and registration fails closed without it.
  - `tests/gateway/legacy-finalize-no-silent-memory.test.ts`
- Depends on: none.

**C5 `refactor(memory): stop creating SQLite memory tables`** (Wave 2; one host-bundle release after C4)
- Files: `kernel/src/{memory,db,schema}.ts`; `tests/kernel/{memory,prompt-memory,memory-search-tool}.test.ts`.
- Failing test first: `tests/kernel/no-sqlite-memory.test.ts`: a fresh `createDB` has no `memories` table, and an existing file is left intact.
- Depends on: C4 released.

**C6 `feat(memory): nightly upkeep with diff and Undo, and Look around`** (Wave 2)
- Frames: 34.10 (3148:93792).
- Files:
  - `gateway/src/memory/{upkeep,upkeep-scheduler,look-around}.ts`; routes;
  - `client/src/memory/upkeep.ts`; `ui/src/memory/{UpkeepCard,LookAroundCard}.tsx`.
- Failing tests first:
  - `tests/gateway/memory-upkeep.test.ts`: zero changes says "No changes tonight" and hides "Undo all"; Undo of one change and Undo all are both revision-checked; a second concurrent run cannot start; a stale `running` run older than 15 min becomes `failed`; AI calls run outside transactions with a 60 s timeout; there is a 20k-token budget, and with no credit it runs a deterministic-only pass and says so; the timer is cleared on shutdown.
  - `tests/gateway/memory-look-around.test.ts`: read-only (asserts no row changes); 1 per minute; the limiter map is capped.
  - `tests/e2e/studio-v2/memory-upkeep-undo.e2e.test.ts`
- Depends on: WS-4 `agents.sessions.list` and WS-6 routine failures (Look around providers); WS-15 funded AI route.

## Stack D `ws5-chat-scopes`: master chats, seams for other workstreams, terminal → chat (3 layers)

**D1 `feat(chat): master chats and chat entry points for other workstreams`** (Wave 1, early: WS-3 and WS-14 critical path)
- Frames: 5.1 (3060:17209).
- Files:
  - `gateway/src/chat/{master-chat-database,master-chat-repository,master-chat-routes}.ts`;
  - `contracts/src/chat-master.ts` (`EnsureMasterChatRequestSchema`, `ChatCreateRequestSchema`), a D-owned file so Stack A keeps `chat-branching.ts` alone;
  - `client/src/chat/{master,entry-points}.ts`, which provide `chats.create` with the R19 aliases, `ensureMaster`, `resolveDefaultMatrixChat`, and re-exports of `submitTurn`, `approvals.respond`, `chatEvents.subscribe` and `chats.search`;
  - `ui/src/chat/{MasterChatHeader,MasterChatNeedsYouCard,DelegatedChip,ChatTabSurface,chat-row-status,open-chat-tab}.tsx|ts`;
  - `ui/src/chat/chat-attention-inbox-source.ts` (WS-4 `InboxSource`).
- Failing tests first:
  - `tests/gateway/chat-master-postgres.test.ts`: concurrent ensure calls on two connections return one row (`ON CONFLICT DO NOTHING` then select). The same holds for `resolveDefaultMatrixChat`.
  - `tests/ui/chat/chat-row-status.test.ts`: the status carries `updatedAt`, and stale is marked stale.
  - `tests/ui/chat/chat-attention-inbox-source.test.ts`: the upsert key is `(chat, chatId)`; idempotent; validated by WS-4's real `ActivityInboxItemSchema`.
  - `tests/e2e/studio-v2/chat-master.e2e.test.ts`
- Produces:
  - for WS-3: `chats.ensureMaster`, `ChatTabSurface` and chat row status;
  - for WS-14: `openChatTab` and `resolveDefaultMatrixChat`;
  - for WS-4: the chat `InboxSource`;
  - for WS-2 views, WS-8, WS-9 and WS-12: `chats.create` and its aliases.
- Depends on: WS-4 inbox model and `agents.sessions.send` for the needs-you cards and delegation chip; those render only when present.

**D3 `feat(chat): chat seams for lifecycle, growth, sharing and messaging`** (Wave 1 for WS-15/WS-16 hooks; lands before WS-13 needs it in Wave 3)
- Frames: none of its own (interfaces for 81.x, 34.11, Slack R-S8).
- Files: `gateway/src/chat/chat-seams.ts` (run-settled hook with tool-call count, turn-boundary event, `ChatEphemeralContextPort`, `CanonicalChatActivityRetention` scrub at run end); `ui/src/chat/composer/{composer-banner-slot,composer-toast-host,composer-prefill}.ts`; `ui/src/chat/ChatHeaderOriginSlot.tsx`; `client/src/chat/share-link-source.ts` (WS-11 `ShareLinkSource` for chats).
- Failing tests first:
  - `tests/gateway/chat-seams.test.ts`: the run-settled hook fires once per run with the real tool-call count; ephemeral context is never written to any table and is gone after the run; `retention: "run"` activity is scrubbed at run end and after a crash on the next boot; a throwing subscriber does not break the run.
  - `tests/ui/chat/composer-slots.test.tsx`: banner and toast slots are bounded (at most 2 banners, 3 toasts) and never shift the transcript.
- Depends on: none. Consumers: WS-15 (spec 2792), WS-16 (spec 2793), WS-11 (spec 2789), WS-13 (spec 2795).

**D2 `feat(chat): continue a terminal agent session in chat`** (Wave 2, after S3)
- Frames: 34.12 "From terminal session".
- Files: `gateway/src/chat/terminal-to-chat.ts`; routes; reuses `chat/local-import/canonical-projection.ts`; `client/src/chat/from-terminal.ts`; `ui/src/chat/FromTerminalChip.tsx`; the WS-1 pane action registration (one entry).
- Failing tests first:
  - `tests/gateway/chat-from-terminal.test.ts`: a working agent gets 409; an idle Claude or Codex agent becomes a chat whose adapter state holds the native id; if the chat is created but the hand-off fails, the chat stays and is labelled; the `TerminalRef` ACL is enforced; a 15 s timeout surfaces a failure.
  - `tests/e2e/studio-v2/chat-from-terminal.e2e.test.ts`
- Depends on: WS-1 `terminals.agentStatus` and `markContinuedInChat`, which spec 2772 does not yet produce. The coordinator adds them through a WS-1 contract PR; until then D2 does not start.

## Cross-workstream interface ledger

| Interface | Direction | Other side | Layer | Status |
|---|---|---|---|---|
| `registerTabSurface`, `registerSidebarRowMenu`, `registerStudioCommand`, `packages/ui` primitives | consumed | WS-3 (2781) | A1, B2, B3, C1 | named in 2781 |
| operation registry, `memory.read`/`memory.write` scopes, flag API, client base | consumed | WS-2 (2773) | all | contract PR via coordinator |
| `terminals.agentStatus`, `markContinuedInChat` | consumed | WS-1 (2772) | D2 | **missing in 2772** |
| `RabbitMemoryService` | consumed | WS-6 (2784) | C1, C6 | named in 2784 |
| `BrainSearchPort`, Brain Memory section host | consumed | WS-7 (2785) | C4, C1 | named in 2785 |
| `speech.dictation.open` | consumed | WS-14 (2791) | B5 | named in 2791 |
| `agents.sessions.{listArchived,restore,deleteForever,send}`, inbox model | consumed | WS-4 (2782) | B3, D1 | named in 2782 (`send` to confirm) |
| `ChatTabSurface`, row status, master slot | produced | WS-3 | D1 | |
| `registerComposerAction`, chat `InboxSource`, `ArchivedKindProvider`, queue/steer, `chats.fork` | produced | WS-4 | B1, D1, B3, A1 | |
| `openChatTab`, `resolveDefaultMatrixChat`, admission/approvals/events re-exports | produced | WS-14 | D1 | |
| `chats.create` + aliases | produced | WS-2, WS-8, WS-9, WS-12 | D1 | names reconciled in spec R19 |
| turn boundary, composer toast host | produced | WS-15 | D3 | |
| run-settled hook, prefill, banner slot | produced | WS-16 | D3 | |
| `MemoryPort.suggest` | produced | WS-16 (81.11) | C1 | |
| chats `ShareLinkSource` | produced | WS-11 | D3 | |
| `ChatEphemeralContextPort`, `CanonicalChatActivityRetention`, header origin slot | produced | WS-13 | D3 | |
| `MemoryPort`, `client.chats.search` | produced | kernel, WS-6, WS-7, WS-14 | C1, C4 | |
| shared menu, memory and rewind derivations | produced | WS-17 | B2, C1, A2 | |

## Merge order and size

Order (each stack is linear; cross-stack waits are explicit):
1. D1 (Wave 1 day 1, on the WS-3/WS-14 critical path), then D3
2. A1, B1, C1 in parallel; B2 in parallel (it needs nothing)
3. A2–A5, B3–B4, C2 (after A2), C3 (after A3), C4
4. Wave 2: A6, B5, C5, C6, D2

Stacks: A has 6 layers, B 5, C 6, D 3, all within the program's 6-layer cap.

Size limits:
- Every layer is at most 50 files and 3,000 additions. B1 and C1 are the largest, at about 35 files and 2,400 lines.
- If a layer goes over, split UI from gateway only when the gateway half already ships an SDK method plus an e2e test against the API, so each half is still a working slice.

Every layer runs `typecheck`, `check:patterns`, `test`, and react-doctor (`shell`, `desktop`, `packages/ui`). The production shell build is required when `shell/` changes. Each UI layer names its Figma frame and component node ids (listed per layer above), attaches a side-by-side comparison checked by an agent and then by a human, live evidence for every affected surface (Web Desktop, Web Canvas, Electron Desktop, Web Mobile where listed), and reaches Greptile 5/5. A WS-5 layer does not start while a WS-5 high bug from the dev build is open.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering Rewind and branching, terminal-to-chat, and memory controls. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-5 builder (ENG-761), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_chat` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-761 and from that last layer's PR body.

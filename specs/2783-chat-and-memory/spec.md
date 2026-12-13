# 2783: Chat parity (t3-style) and memory controls

Status: Draft · Workstream WS-5 · Ticket: ENG-761 (parent ENG-756) · Flag: `studio_v2` + `studio_v2_chat` · Host kill switches: `MATRIX_CHAT_BRANCHING=off`, `MATRIX_MEMORY_LEARNING=off` · Design: Figma `USFVlYYFZ3WKJBAzFZSceC`, page "Studio · Orca core" (3026:2) and page "Mobile" (3209:188441)

## Goal and users

Chat in Matrix becomes at least as good as t3code: fork from any reply, rewind, Plan mode, `/btw` side chats, reply-to a step, a compact model picker, dictation, a full right-click menu, archive with restore, and turning a live terminal agent into a chat. Users also see, edit, pin and forget everything Matrix remembers, and nothing is remembered silently.

Users: individual developers running several agents (primary), and non-technical owners who chat with Matrix and their rabbits (memory controls).

## What exists today (verified on `origin/main` at `1b7603845b`, 2026-12-07)

Where a gap report disagrees with the code, this list follows the code. Every file:line below was re-read on that commit.

- **Fork is reserved, not built.** `chats.fork_provenance` exists (`packages/gateway/src/chat/database.ts:48,361`) and so does the contract (`packages/contracts/src/canonical-chat.ts:144-147`, `CanonicalChatForkProvenanceSchema`). Every writer sets it to null (`creation-repository.ts:77,101`, `codex-importer.ts:214`). The `fork_chat` recovery action is shown as "New chat" (`canonical-chat-content.ts:196`). The gap reports say fork is "refused at `coding-provider-adapter.ts:676`". That line only refuses to fork silently when native history is lost.
- **There is no rewind and no reply-to.** `chat_runs.history_boundary_seq` (`database.ts:488`) and the canonical-history replay (`session-history.ts:12-30`, capped at 40 messages / 12,000 bytes by `session-history-limits.ts`) can carry both. Resume state comes from `run-lifecycle-repository.ts:134` (`getLatestAdapterStateForChat`).
- **Plan mode is in the API but has no UI.** Coding drivers advertise `supportedModes: ["default","review"]` (`coding-agents/provider-registry.ts:101`), projected to `supports.interactionModes` by `chat/provider-catalog.ts:157`. `review` maps to Claude's `plan` permission (`claude-chat-launch.ts:30`). No canonical composer on Web or Electron lets you choose it. The Electron "plan" mode (`desktop/src/renderer/src/features/chat/canonical-composer-adapter.ts:106,392`) only covers the legacy AgentThread path.
- **Side chat exists.** It is one tool-less thread per chat (`chat_side_threads`, `database.ts:374`; `side-chat-routes.ts`; `packages/ui/src/chat/SideChatPanel.tsx`). There is no `/btw` command and no "fork from turn" seed.
- **The rest of the chat surface exists.** Archive and delete (`PATCH /api/chats/:chatId/lifecycle` at `chat/routes.ts:536`, `DELETE /api/chats/:chatId/archived` at `chat/routes.ts:381`, `ArchivedChatsPage.tsx`), the row menu (`packages/ui/src/chat/ChatContextMenu.tsx`), the model picker (`composer/ChatModelPicker.tsx`), queue with reorder (`composer/QueuedTurnsPanel.tsx`) and steer, the speech control (`DesktopSpeechInputControl.tsx`), and the approval decision `approve_for_session` (`contracts/src/canonical-chat.ts:278`) that "Approve for this chat" maps to. Native Mobile already has a chat row menu (`apps/mobile/components/ChatContextMenu.tsx`).
- **Memory is split and not visible to the user.**
  - (a) Legacy kernel memory is in **SQLite** (`kernel/src/memory.ts`, `db.ts:62-76`, `schema.ts:37`, `$MATRIX_HOME/system/matrix.db`), which breaks the Postgres-only rule. It is written silently by a regex extractor when a legacy WS or channel conversation ends (`gateway/src/server.ts:1018-1027`), and read by the kernel tools `remember`, `recall`, `forget`, `list_memories` (`kernel/src/ipc-server.ts:603-662`) and `memory_search` (`:1011`), and by `prompt.ts:78-100`. `memory-search.ts:42-47` scans summaries with sync file reads.
  - (b) Rabbit memory is in Postgres (`bot_memory_items`, `bots/database-migrations.ts:279`) with grounding rules (`bots/memory-service.ts:49`, exported `groundedIn`). Its ids already use `^mem_`, so new Matrix memories must not reuse that prefix. It is owned by WS-6.
  - (c) Canonical Chat (Claude, Codex, OpenCode, Pi) reads and writes **no** memory.
- **Large-file constraints.** `chat/repository.ts` has 1,937 lines, `chat/orchestrator.ts` 1,322 and `gateway/src/server.ts` 1,970. None may grow. `shell/src/components/ChatApp.tsx` (1,071) and `desktop/src/renderer/src/features/chat/CanonicalChatWorkspace.tsx` (1,438) need extraction before they take any behaviour.

## Scope by Figma frame

Every frame below was opened through the Figma MCP (session of 2026-12-07) and its visible text and design note read. "Delta" marks where the frame differs from an earlier draft of this spec.

| Frame (node) | Requirement |
|---|---|
| 34.12 Chat · fork, rewind, Plan mode, /btw, reply-to, terminal to chat (3148:94694) | R1, R2, R3, R4, R5, R6 (action bar is Fork · Rewind · Reply · Copy) |
| 5.12 Mid-run controls · steer, queue, fork, revert (3067:21821) | R2 (turn menu "Revert to this turn ⌘⌫"), R5 ("Fork side chat ⌘⇧F", "forked from turn 1", "Ask on the side…"), R7 (Revert rolls code and chat back); steer (⌘↵), queue (↵) and queue reorder already exist and are restyled in R9 |
| 3b.2 Chat · new (3036:826) | R8 (compact picker, context row), R20 (empty state: one question, centred composer, three starters) |
| Board / Model trigger (3034:335) · Board / Model menu (3034:346) | R8 |
| Board / Composer (3034:402) · Messages (3034:637) · Tool call (3034:654) · Diff card (3034:696) · Approval (3034:748) · Error banner (3034:786) · Provider & harness logos (3074:25364) | R8, R9 (WS-3 spec 2781 assigns these component boards to WS-5; they are built in `packages/ui/src/chat`) |
| 3b.3 streaming (3036:1359) · 3b.4 diff + approval (3036:1942) · 3b.5 error (3036:2554) · 4.2 Dark chat (3064:23175) | R9 |
| 18.2 Voice in chat (3081:32079) | R10 |
| 5.1 Master chats (3060:17209) | R11 (gateway, chat header and in-chat cards; WS-3 owns the sidebar pinned slot) |
| 16.3 Matrix agent · home chat across contexts (3082:32512) | R18 (WS-14 spec 2791 records this frame as "consumed from WS-5/WS-4") |
| L10.1 Right-click a chat (3186:141825) | R12 |
| L11.1 Archived (3186:145936) · L11.2 Restore + Undo (3186:146674) · L11.3 Delete forever (3186:147457) | R13 |
| L12.1 Memory view/edit/pin/forget (3187:142047) | R14 |
| L12.2 Memory suggestion in chat with Undo (3187:143014) | R15 |
| L12.3 Don't remember this chat (3187:143774) | R16 (delta: the frame's menu is the chat-header menu, label "Remember this chat" with a switch) |
| L12.4 Forget a memory · confirm (3187:144639) | R14.4 |
| 34.10 Memory upkeep diff + Undo · Look around (3148:93792) | R17 |
| Mobile M5 · Chat (3210:190609) | Section header only today ("t3-style chat: model sheet, attachments, dictation, fork and rewind, memory controls"). No frames drawn. See Surface matrix. |
| Mobile M2.10 Archived, with Undo (3216:1952) | R13 on Web Mobile (Native Mobile renderer is WS-17) |
| Not WS-5 (interface only): L10.2 (WS-4), L10.3/L10.4/L10.6 (WS-3), L10.5 and R.2/R.2d rabbit memories (3154:116976, 3173:136736; WS-6), 3h.4 and 3c.6 (WS-4, which calls WS-5 queue/steer), 18.3 terminal dictation and 24.4 dictation into fields (WS-14), 8.3 desktop windows (WS-9), B2/B7 company-brain chat (WS-7), 3g.7 and 81.10 chat import (WS-16; 81.11 "facts to keep or forget" writes suggestions through `MemoryPort.suggest`) | Consumed or produced interfaces below |

**Figma deltas that need a decision (see open questions):**
- 34.12 shows a plan message ("Nothing is changed until you approve") but no "Approve plan" button. R4's button is a spec addition and is not drawn.
- 34.12 calls the action "Rewind"; 5.12 calls it "Revert to this turn". This spec uses "Rewind" for the message action bar and keeps "Revert to this turn" only in the 5.12 mid-run turn menu, both calling the same API.
- L10.1 has no memory item. "Remember this chat" lives in the chat-header ⋯ menu (L12.3) and the composer ⋯, not in the sidebar row menu.

## Requirements

Each requirement has a test listed in `plan.md`.

- **R1 Fork from a reply.**
  - Fork in the message action bar (34.12: Fork · Rewind · Reply · Copy) or the row menu creates a new private chat in a new tab titled "Fork · <title>". It contains the committed messages up to and including the chosen message.
  - The new chat records `forkProvenance {parentChatId, throughMessageId}` and shows "Forked from <title>" with a link back.
  - The parent is never changed.
  - Fork accepts an optional model `selection`, so a fork is also how you switch harness mid-thread. `provider_instance_locked` recovery offers a real Fork.
  - Fork is idempotent by `clientRequestId`.
- **R2 Rewind to a reply.**
  - Rewind (action bar) or "Revert to this turn" (⌘⌫, 5.12 turn menu) hides every message after the chosen message, and the next turn continues from there.
  - Rewinding during a run asks for confirmation, then cancels the run through the existing cancel path. The cancel completes outside any transaction; the rewind transaction then re-checks that no run is active and returns 409 otherwise.
  - Rewound messages are kept, and Undo restores them until the next turn is admitted.
  - After a rewind, the next run starts a fresh native session with canonical history replay. The stale native session is never resumed.
- **R3 Reply-to.**
  - Reply on a message or a work-log step attaches a `reply_reference` chip ("Replying to step 2 · “add a backoff helper”") to the composer. The run gets the quoted excerpt.
  - The server resolves the excerpt from the stored message and never trusts client text.
- **R4 Plan mode.**
  - A composer toggle (⇧Tab) sends `interactionMode: "review"`, labelled "Plan mode", when the instance supports it.
  - The chat header shows the pill "Plan mode · Matrix plans first and asks before changing anything".
  - A finished plan shows "Approve plan" (⌘↵), which sends a follow-up in `default` mode. (Not drawn in 34.12; see open questions.)
- **R5 `/btw` side chats.**
  - `/btw <question>` opens the side panel ("/btw side chat · Doesn't interrupt the main plan") with the question already sent. The side chat reads the main chat and never interrupts it.
  - "Fork side chat" (⌘⇧F) seeds a side chat at a chosen turn. It shows "forked from turn N" and the placeholder "Ask on the side…".
- **R6 Terminal session → chat.**
  - "From terminal session" turns an idle or waiting Claude or Codex agent tab into a chat that resumes the same native session. The terminal tab then shows "Continued in chat".
  - A working agent is refused with "Wait for the agent to finish or stop it".
- **R7 Restore files on rewind.**
  - When the run's execution root is a git worktree, a checkpoint is captured before each turn.
  - Rewind offers "Also restore files", with a diff stat confirm. Without a checkpoint the copy says "Files are not changed".
- **R8 Model picker and context row (3b.2, 3034:335, 3034:346).**
  - The trigger is compact: harness mark, model, then effort in muted text ("Opus 5 · High").
  - The menu has "Search models", groups by access source ("Matrix AI", then each own account such as "Claude · your account", "Antigravity · your Google account"), shows a route badge ("Included", "Credit", "Max") and puts an effort segmented control (Low · Medium · High) at the bottom.
  - Unavailable routes stay visible but disabled with their reason ("Sign in to use", "Install to use"). They are never hidden.
  - The context row under the composer shows where the chat runs: project · branch · computer · permission ("fix-ci · Ask before commands").
  - Provider V3 is the only source of truth.
- **R9 Transcript parity with 3b.3–3b.5 and 4.2.**
  - Tool calls are grouped under one work-log header ("Working for 48s · 4 steps"). A running row spins; a failed row is red text, not a red block.
  - Send becomes Stop while a run is active, and typing then queues ("Queue a follow-up…"). Steer is ⌘↵ and lands at the next tool boundary; Queue is ↵.
  - Diffs show as an inline card (path, +/−, hunk). The approval sits above the composer with "Approve", "Approve for this chat" (`approve_for_session`, shown only when the harness supports it) and "Deny", plus "in <project> · <computer>"; ⌘↵ approves. The same request is published as `needs_you` chat row status and through the chat-attention `InboxSource`, so WS-3 and WS-4 show it in the sidebar, tab, toast and Activity.
  - Errors appear inline under the last turn as one sentence ("The model stopped before finishing. Your message is saved.") with Retry, never with provider names or raw errors, and the draft is kept.
  - Dark mode tokens apply (user bubble `#1f1f1f`, diff tints and the needs-you border legible). This builds on the ENG-559 AI Elements stack.
- **R10 Dictation (18.2).**
  - Every chat composer has a mic next to Send (⌘E). Hold ⌘E to talk and release to stop, or tap to toggle. While listening it shows "Listening · 0:07", "Release ⌘E to stop · Esc to cancel", a waveform, and the engine label from WS-14 (for example "Parakeet EN · on device").
  - Settled words show in normal ink and the forming guess in faint ink.
  - Nothing sends until Enter. Esc cancels and leaves the draft as it was before dictation.
- **R11 Master chats (5.1).**
  - The server ensures exactly one master chat per scope (`global`, `computer:<id>`, `project:<id>`).
  - The chat header reads "Master chat · sees every computer and project" (or one computer / one project), with a "Sees" row of counts: computers, projects, agents, and connected tools.
  - In-chat "needs you" cards come from the WS-4 inbox and carry the item's own action (Jump, Approve, Answer, or the agent's suggested choice).
  - Handing work to a running agent shows a chip "Delegated → <session> · <harness>" and an optional follow ("Ping on preview ready"); delivery goes through WS-4 `agents.sessions.send`.
- **R12 Chat row menu (L10.1).**
  - Items in this order: Rename (↩), Pin, Move to project › (submenu of projects plus "New project…"), Fork, Share…, Archive, Delete (⌫).
  - Opens on right-click, ⇧F10 and the hover ⋯. Registered through WS-3 `registerSidebarRowMenu`.
  - The right-clicked row shows hover; the selection and open state do not move.
  - Fork is hidden while `chats.fork` is unavailable; Share… is hidden while WS-11's `ShareLinkSource` is absent.
  - Delete opens the L11.3 simple confirm (see R13). Archive moves the chat to L11.1.
- **R13 Archive (L11).**
  - One list of archived chats, sessions and projects with the header "Stopped and hidden from the sidebar. Files stay on each computer.", "Search archived", and kind filter chips with counts ("All 6 · Chats 3 · Sessions 2 · Projects 1").
  - Each row shows name, kind and place ("Chat · matrix-os", "Session · Main computer", "Project · build-server") and date, with Restore and "Delete forever".
  - Reachable from the sidebar filter (Show archived), ⌘K "Archived" and Settings · Workspace cleanup (18.11).
  - Restore puts the item back where it was (same project, same computer). The toast reads "Restored “<name>” · Back in <project> on <computer>." with Undo (10 s), Open and Dismiss. Sessions restore stopped; Resume starts the agent again (WS-4).
  - Delete forever only applies to archived items. Sessions and projects need the name typed; chats alone use a simple confirm. The project confirm names what goes with it ("Removes the project from Matrix with its 2 chats and 3 agent sessions. The folder on build-server is not touched. This cannot be undone.").
  - A kind whose provider is absent is hidden, not shown as zero.
- **R14 Memory view (L12.1, L12.4).**
  - 14.0: The view is titled "What Matrix remembers about you · N". It renders inside the Brain app's Memory section (WS-7 spec 2785 P-2 links to it) and as a standalone surface opened from ⌘K "Memory" until WS-7 lands.
  - 14.1: A list with tabs All, Pinned, About you, Work and Rabbits, each with a count. Each row shows its source and date ("Pinned · learned in “Plan my week” · Dec 5", "Learned in Her onboarding · Dec 1", "From the repo README · Nov 28", "Told Matrix in chat · Nov 20") and a scope chip (Everywhere, Project · x, Rabbit · x, Private · never shared). Org-scoped company-brain rows ("Northwind") are drawn but not owned here; see open questions.
  - 14.2: Inline edit with Save and Cancel and the note "Edits apply everywhere this memory is used."
  - 14.3: Pin means "always include".
  - 14.4: Forget (bin) opens a confirm titled "Forget “<memory>”?" that names where it was used ("Used by you in chats and by 2 rabbits: Quill and Scout."). It offers two choices: "Forget this memory" (Matrix may learn it again) and "Forget and don't learn it again" (adds a suppression rule), states "Notes in your brain that mention <x> are not changed.", and has one Forget button.
  - 14.5: "Search memories".
  - 14.6: "Pause memory" stops learning everywhere.
- **R15 Learning in chat (L12.2).**
  - A durable fact is saved only through the `memory_remember` tool. An inline card follows, once per item: "Remembered: “<fact>”", "Used in chats and by <rabbit>. Change it any time in Memory.", Edit and Undo.
  - A fact grounded in the owner's own words is saved as active. Anything else becomes a suggestion with Keep or Dismiss.
  - Nothing is ever saved silently. Rabbits do the same in their own chats (WS-6).
- **R16 Don't remember this chat (L12.3).**
  - A per-chat switch "Remember this chat" in the chat-header ⋯ menu (Rename, Pin, Remember this chat, Share…, Archive, Delete) and in the composer ⋯.
  - When off, the chat shows the header pill "Memory off" and the quiet banner "Matrix won't remember anything from this chat. It can still use what it already knows." with "Turn memory on". Nothing from the chat enters Memory or the Brain, but existing memories are still used.
  - Shared chats default to off.
- **R17 Memory upkeep (34.10).**
  - A nightly pass at 03:00 owner-local time merges duplicates and retires stale facts. It shows "Nightly memory upkeep · 03:00 · N changes", a diff grouped by section (project, People), a one-line summary ("Merged duplicates and removed 2 stale facts."), "Undo this change" per change and "Undo all".
  - "Look around · read-only" lists suggestions with Fix and states "Nothing changed". Fix opens the owning surface; Look around itself never writes.
- **R18 Home chat across contexts (16.3).**
  - When one request acts across computers and tools, each work-log row names its target ("deploy-check terminal on build-server", "to #tech in Slack", "ENG-742 in Linear").
  - The reply ends with "Touched:" and one chip per external system it changed. The list is derived from the run's tool calls, never from model text.
  - The cross-context tools themselves come from WS-2 Core MCP, WS-4 and WS-13; WS-5 only renders them.
- **R19 Chat entry points for other workstreams.** One canonical `chats.create({intent?, prompt?, cwd?, computerId?, projectId?, context?, seedSkill?})` covers the names other specs use: `chats.startTask` (WS-8), `chat.startWithContext` and `chat.send` (WS-9), `chats.create({intent:"build-app"})` (WS-12), and `chats.create` (WS-2 views). Aliases are thin wrappers in `@matrix-os/client/chat`, never separate routes.
- **R20 New chat empty state (3b.2).** "New chat · <project> · <computer>", one question ("What should we build in <project>?"), the composer centred, "or start a chat without a project", and three starters (for example "Fix failing tests", "Explain this repo", "Review my last PR").

## UX rules from the quality bar, applied

- **Perceived latency.**
  - Fork opens the new tab in the same frame, with the parent transcript shown up to the cut point, and replaces it with the server copy when the copy returns.
  - Rewind collapses the hidden messages into the "Rewound N messages · Undo" marker within one frame.
  - Skeletons appear after 150 ms, never sooner. Hovering or focusing a chat row prefetches its first detail page; hovering a memory row prefetches its usages.
- **Optimistic UI.**
  - Pin, rename, archive, move, memory edit, pin and forget apply immediately and reconcile against `revision`.
  - On a 409, the user's version stays visible with "Changed elsewhere · Keep mine / Use theirs". Nothing is reverted silently.
  - Local state clears only after the server confirms.
- **Coyote time.**
  - Archive, forget, rewind and Fork-tab close get a 5 s Undo. Restore gets 10 s (L11.2).
  - Delete forever is irreversible on the server (L11.3), so the client holds the confirmed delete for 5 s with Undo before sending it. If the window closes first, nothing is sent and nothing is lost.
  - The chat stream shows "reconnecting" after 800 ms without a heartbeat, and "offline" after 5 s.
  - Submenus such as "Move to project" tolerate a 300 ms pointer overshoot.
- **Hitstop.**
  - A 70 ms settle plus one accent pulse on Approve plan, on an approval in 3b.4, and on a successful file restore.
  - Never on routine sends. Skipped under reduced motion.
- **Graceful degradation.**
  - A harness without `review` hides the Plan toggle and explains why in a tooltip.
  - When there is no git checkpoint, file restore is not offered.
  - When the speech service is unavailable, the mic shows "Dictation unavailable".
  - When rabbit memory (WS-6) is present but failing, the Rabbits tab shows a retry state while the other tabs still work. When the interface is absent, the tab is hidden.
  - A model route that cannot run stays visible with its reason (R8).
- **Progressive disclosure.**
  - The message action bar appears on hover or focus (long-press on Web Mobile).
  - Effort and harness details live in the model menu.
  - Memory source details and usages sit one click away.
- **Information scent.**
  - Fork tabs and chats carry "Forked from".
  - Memory rows show source, date and scope; tabs and archive filters show counts.
  - Forget names the consumers ("by you in chats and by 2 rabbits: Quill and Scout").
  - Archived rows show kind, place and date. Delete forever names what goes with a project.
  - "Touched:" chips name every external system a run changed (R18).
- **No layout shift.** The action bar, rewind marker, memory card, banner and approval overlay take reserved space or overlay; none pushes the transcript while the user reads.
- **Liveness.**
  - Every fork, rewind, restore and terminal conversion either finishes or surfaces a failure within its timeout (see Failure modes). Upkeep runs carry a status and a heartbeat.
  - A stale `running` upkeep older than 15 min is marked `failed` by the sweeper.
  - Chat row status (`working`, `needs_you`, `failed`, `idle`) carries `updatedAt`, and the renderer marks it stale after 60 s without an update.
- **Deadlock freedom.**
  - Fork, rewind and the memory-learning switch take only the chat row lock (`SELECT … FOR UPDATE` on `chats`). The order is always chat first, then memory.
  - `memory_remember` re-reads `chats.memory_learning` under that lock, so a switch flipped mid-run wins.
  - git, harness cancel and AI calls never run inside a transaction.
- **Linearizability.**
  - Chat state has one writer: the gateway, with `WHERE revision = :base`.
  - Every surface learns about fork, rewind and memory changes from the chat outbox stream, or from `memory.changed`, which shares the same per-owner cursor order.
  - Rewind Undo succeeds only if `chats.revision` still equals the rewind's `revision_after`.
- **Vacuously true.**
  - The Memory view with zero items shows the empty state ("Matrix hasn't learned anything yet"), never "All up to date".
  - Upkeep with zero changes says "No changes tonight", not "4 changes", and hides "Undo all".
  - Look around with no findings says "Nothing to suggest".
  - Restore-files with an empty diff says "Files already match".
  - The Archived view with nothing archived says "Nothing archived", never a zero-count success.

## Data model (gateway Postgres via Kysely, expand → migrate → contract)

The expand steps use `ADD COLUMN IF NOT EXISTS` and nullable or defaulted columns, so the previous host bundle keeps working. Each stack owns its own bootstrap module, so parallel stacks do not edit one file.

**Chat branching expand (Stack A, `chat/branching-database.ts`):**
- `chat_messages.rewound_by TEXT NULL`. Normal reads, exports, share views and search filter on `rewound_by IS NULL`.
- `chat_rewinds(id PK, chat_id FK, owner_type, owner_id, client_request_id, through_seq, revision_after, status 'applied'|'undone', files_restored BOOL, checkpoint_id NULL, created_at, undone_at)`, with a unique index on `(chat_id, client_request_id)`.
- `chat_run_adapter_state.invalidated_at TIMESTAMPTZ NULL`. `getLatestAdapterStateForChat` ignores invalidated rows.
- `chat_turn_checkpoints(id PK, chat_id, turn_id, owner_id, root_fingerprint, git_commit, created_at)`, with a unique index on `(chat_id, turn_id)`.
- `chat_side_threads.forked_from_seq BIGINT NULL`.

**Chat scopes expand (Stack D, `chat/master-chat-database.ts`):** `chats.master_scope TEXT NULL`, with a unique partial index on `(owner_type, owner_id, master_scope)` where it is not null.

**Memory (new, Stack C, owned folder `gateway/src/memory/`):**
- `chats.memory_learning TEXT NOT NULL DEFAULT 'on' CHECK (memory_learning IN ('on','off'))`, added by `memory/chat-learning-database.ts`.
- `memory_items(id PK '^umem_[A-Za-z0-9_-]{8,64}$', owner_type, owner_id, kind 'preference'|'fact'|'instruction'|'episode', content 1..4096 bytes, content_tsv GENERATED, content_hash, scope 'everywhere'|'project'|'private', scope_ref NULL, source JSONB ≤ 6 KB {kind 'chat'|'onboarding'|'file'|'app'|'import'|'legacy_kernel', ref, label}, state 'active'|'suggested'|'forgotten', pinned BOOL, revision BIGINT, legacy_id NULL, use_count, last_used_at, created_at, updated_at, forgotten_at)`.
  - The `umem_` prefix keeps Matrix memories distinct from rabbit `mem_` ids in the federated list, logs and routes.
  - A partial unique index on `(owner_id, content_hash)` where the state is not `forgotten` gives `ON CONFLICT` upserts.
  - A GIN index on the tsv, a partial live index, and a unique index on `(owner_id, legacy_id)`.
- `memory_suppressions(owner_id, content_hash, created_at)`, PK `(owner_id, content_hash)`.
- `memory_usages(memory_id, consumer_kind 'chat'|'rabbit'|'kernel', consumer_id, last_used_at)`, PK on all three ids.
- `memory_settings(owner_id PK, paused BOOL, legacy_import_at TIMESTAMPTZ NULL, revision, updated_at)`.
- `memory_upkeep_runs(id, owner_id, status 'running'|'completed'|'failed'|'undone', heartbeat_at, change_count, started_at, finished_at)`, with a partial unique index on `owner_id` where `status = 'running'` so a run is single-flight.
- `memory_upkeep_changes(run_id, seq, op 'update'|'forget'|'merge', memory_id, before JSONB, after JSONB, revision_after, undone_at)`.

**Migrate:** a one-time, idempotent importer copies kernel SQLite `memories` rows into `memory_items` as `legacy_id`, source `legacy_kernel`, state `active`, using `ON CONFLICT DO NOTHING`. It holds a Postgres advisory lock per owner, records `memory_settings.legacy_import_at` and retries on the next boot if it fails. It reads SQLite asynchronously off the request path.

**Contract (one release later):**
- Stop creating the SQLite `memories` and `memories_fts` tables, and delete the drizzle store.
- The SQLite file itself is not deleted (owner data). The rows stay readable for export until a separate data-lifecycle review.

## Contracts, API, SDK, events

**Zod (WS-5 owned):**
- `packages/contracts/src/chat-branching.ts`: `CanonicalForkChatRequestSchema {clientRequestId, throughMessageId, selection?, title?}`, `CanonicalRewindChatRequestSchema {clientRequestId, baseRevision, throughMessageId, restoreFiles}`, `CanonicalUndoRewindRequestSchema {baseRevision}`, `ChatFromTerminalRequestSchema {clientRequestId, terminal: TerminalRef}`, and the `eventVersion=2` event extensions (`chat-event-v2.ts`).
- `packages/contracts/src/chat-master.ts`: `EnsureMasterChatRequestSchema {scope}` and `ChatCreateRequestSchema` (R19).
- A `reply_reference` input part, added to `canonical-chat-api.ts` behind `inputVersion=2`.
- `packages/contracts/src/memory.ts`: `MemoryItemSchema`, `MemoryListQuerySchema` (limit ≤ 100, cursor, `tab` enum, `q` ≤ 200 chars), `MemoryPatchSchema`, `MemoryForgetSchema {baseRevision, suppress, clientRequestId}`, `MemorySettingsSchema`, `ChatMemoryLearningRequestSchema {baseRevision, learning}`, `MemoryUpkeepRunSchema`, `LookAroundSuggestionSchema`, and `memory: {items ≤ 24, truncated}` added to `ChatRunContextSchema` inside its existing 64 KB cap (`chat-agent-context.ts:43`).
- Every schema uses `.strict()`.

**Operations and routes.** WS-2 has one operation registry (`packages/contracts/src/app-os/operations.ts`, spec 2773). Every route below is registered there with its scope, through a WS-2 contract PR owned by the coordinator, and in `server/route-inventory.ts`. Zod validates params, query and body at the boundary; `bodyLimit` applies to every mutation, including DELETE.
- `POST /api/chats/:chatId/fork` (8 KB)
- `POST /api/chats/:chatId/rewind` (4 KB)
- `POST /api/chats/:chatId/rewinds/:rewindId/undo` (4 KB)
- `GET /api/chats/:chatId/turns/:turnId/checkpoint`
- `POST /api/chats/from-terminal` (4 KB)
- `PATCH /api/chats/:chatId/memory-learning` (4 KB)
- `POST /api/chats/master` (4 KB)
- the existing `POST /api/chats/:chatId/side-chat`, which accepts `{forkedFromMessageId?}` (512 B)
- `GET /api/memory`
- `PATCH /api/memory/:id`, `POST /api/memory/:id/{forget,restore,confirm}` (8 KB)
- `GET /api/memory/:id/usages`
- `GET|PUT /api/memory/settings` (PUT 4 KB)
- `GET /api/memory/upkeep/runs`, `GET /api/memory/upkeep/runs/:runId`, `POST /api/memory/upkeep/runs/:runId/undo`, `POST /api/memory/upkeep/runs/:runId/changes/:seq/undo` (4 KB)
- `POST /api/memory/look-around` (512 B)

**SDK** (`@matrix-os/client/chat` and `@matrix-os/client/memory`, as WS-5-owned modules under WS-2's package):
- `chats.create`, `chats.fork`, `chats.rewind`, `chats.undoRewind`, `chats.checkpoint`, `chats.fromTerminal`, `chats.setMemoryLearning`, `chats.ensureMaster`, `chats.sideChat.{get,create,ask}`, `chats.search`, plus the R19 aliases;
- `memory.list`, `memory.update`, `memory.forget`, `memory.restore`, `memory.confirm`, `memory.usages`, `memory.settings.{get,set}`, `memory.upkeep.{list,get,undo,undoChange}`, `memory.lookAround`.

**Events:**
- Outbox types `chat.forked`, `chat.rewound`, `chat.rewind_undone` and `chat.memory.remembered` are sent only to subscribers that negotiate `eventVersion=2`. Older clients get `chat.updated` with the new revision.
- `memory.changed {memoryId, revision, state}` is published on the same per-owner outbox.
- PostHog events (no memory content, no message text): `chat_forked`, `chat_rewound`, `chat_rewind_undone`, `plan_approved`, `memory_remembered`, `memory_forgotten`, `memory_learning_paused`, `memory_upkeep_undone`.

**MCP:** Matrix Core MCP gains `memory_remember {content, kind, scope}` and `memory_recall {query}`. They are registered additively from `gateway/src/memory/mcp-tools.ts` through `chat/matrix-mcp-launch.ts`.

## Security architecture

**Auth matrix:**

| Caller | Fork | Rewind / undo | Restore files | From terminal | Memory read | Memory write | Master chat |
|---|---|---|---|---|---|---|---|
| Owner session (request-principal helpers) | yes | yes | yes | yes | yes | yes | yes |
| Shared-chat editor | into their own personal chat | no (owner only) | no | n/a | no | no | no |
| Shared-chat viewer | into their own personal chat | no | no | n/a | no | no | no |
| Scoped token `chats.write` / `chats.read` (WS-2 registry) | write | write | no (owner session only) | write | — | — | write |
| Scoped token `memory.read` / `memory.write` (new, added to `app-os/scopes.ts`) | — | — | — | — | read | write | — |
| Apps and views (App OS bridge) | — | — | — | — | `memory.read` only if granted | never (`memory.write` is not grantable to apps or views) | — |
| Share-link guest | no | no | no | no | no | no | no |
| Harness via Core MCP | — | — | — | — | `memory_recall` (scope-filtered: private items never reach shared chats or rabbits) | `memory_remember` (grounded, subject to pause, chat switch and suppression) | — |

| Route | Authorization | Public |
|---|---|---|
| `GET /api/chats/:chatId/runs/:runId/approvals/:approvalId/diff` | Interactive owner of the selected runtime, with Studio Chat enabled and the exact still-pending file approval in an active personal Chat. Shared Chat, delegated tokens and app callers are excluded. | No |

**Validation:**
- IDs use the existing `CanonicalChatIdSchema`, `CanonicalChatMessageIdSchema`, and the `^umem_` regex for memory ids. Path params, cursors, limits and `q` are validated at the route.
- `throughMessageId` must belong to the chat, be committed, and not be rewound.
- `TerminalRef` is validated by WS-1's schema and authorised by WS-1's terminal ACL.
- git paths come only from the resolved execution root (`resolveWithinHome`); no user input reaches a git argument except validated commit ids from `chat_turn_checkpoints`.
- `memory_remember` content is bounded (4,096 bytes) and stored as text; it is never rendered as HTML.
- The approval preview uses the active provider's exact file target and the persisted run's execution-root fingerprint. The caller supplies only the Chat, Run and approval IDs. The gateway revalidates the root and pending approval before returning a private, uncached diff. The existing Source control reader bounds Git execution time and output. A missing target, unmodified file, expired approval or unsupported root leaves the dock's approval controls available without a preview.

**Error policy:**
- Typed errors pass through one mapper and become `CanonicalChatSafeError`: `chat_not_found` 404, `conflict` 409 with the current revision, `rewind_unavailable` 409, `fork_too_large` 413, `rate_limited` 429, `service_unavailable` 503.
- Misconfiguration (repository, git or memory port unavailable) returns 503, never 404.
- No raw git, Postgres, Zod `issues` or provider text reaches clients, and client stores show only allowlisted messages.
- Memory content never goes to PostHog or logs.

**Credentials:** no new secrets. Fork never copies credentials, grants or run events. Upkeep and grounding use the WS-15 funded AI route through its existing credential path.

## Integration wiring

- **Startup.**
  - `bootstrapChatBranching`, `bootstrapMasterChats` and `bootstrapMemory` run after `bootstrapChatDatabase` (`startup/chat-history.ts`).
  - The legacy importer runs once in the background after the kernel dispatcher opens `matrix.db`.
  - The upkeep scheduler, checkpoint GC timer and memory usage-recorder flush start after the listener.
  - Mounts are one line each in `server/collaboration-chat-routes.ts` (chat) and in a new `server/memory-routes.ts`. `server.ts` gets one import and one mount line, and C4 removes the silent-extractor block, so it shrinks.
- **Shutdown drain (in order).** Stop the upkeep scheduler and abort a running pass (its applied changes stay undoable), clear the checkpoint GC timer, abort the legacy importer, flush then close the usage-recorder queue, then let the chat outbox drain its subscribers before Kysely is destroyed.
- **Kernel.** The kernel tools and `prompt.ts` receive a `MemoryPort` (`remember`, `recall`, `forget`, `list`) by dependency injection at registration time, and registration fails closed when it is missing. No `globalThis`.
- **Interfaces consumed:**
  - WS-1 `TerminalRef`, plus `terminals.agentStatus(ref) → {agent, nativeSessionId, state}` and `terminals.markContinuedInChat(ref)`. **Gap:** spec 2772 does not yet produce these two; the coordinator must add them through a WS-1 contract PR before D2.
  - WS-2 `@matrix-os/client` base, the operation registry and scopes (`app-os/operations.ts`, `app-os/scopes.ts`), the OpenAPI generator, the import-boundary lint and the flag API;
  - WS-3 the `packages/ui` primitives (ContextMenu, Toast with Undo, Dialog, Tabs) and the registries `registerTabSurface`, `registerSidebarRowMenu` and `registerStudioCommand` (spec 2781);
  - WS-4 `agents.sessions.listArchived`, `restore`, `deleteForever` and `send`, and the inbox model for R11 cards;
  - WS-3/WS-9 `projects.listArchived`, `restore` and `deleteForever` for L11;
  - WS-6 `RabbitMemoryService` (spec 2784: `client.rabbits.memory.{pin,unpin,edit,forget}`, which wraps `bot_memory_items` and its new `pinned_at`), used for the Rabbits tab and for upkeep;
  - WS-14 `speech.dictation.open(opts) → DictationHandle` (spec 2791), which streams partial and final text;
  - WS-7 the Brain Memory section host and `BrainSearchPort`, which kernel `memory_search` delegates conversation and notes search to (spec 2785);
  - WS-4 the `InboxSource` interface `{source, list(cursor), subscribe(onChange)}`;
  - WS-11 `ShareLinkSource` registration (spec 2789), used by Share…;
  - WS-15 the funded AI route for upkeep.
- **Interfaces produced:**
  - `MemoryPort` (`remember`, `recall`, `forget`, `list`, `suggest`, `recallForConsumer`), used by the kernel, WS-6 rabbits, WS-7 Brain, WS-14 voice and WS-16 chat import (81.11 writes `suggested` items only);
  - `chats.create` (R19), `chats.ensureMaster`, `chats.fork` and `chats.fromTerminal`, used by WS-2 views, WS-3, WS-4, WS-8, WS-9, WS-12 and the CLI `matrix chat fork`;
  - for WS-3 (spec 2781): `ChatTabSurface` (registered through `registerTabSurface`), the chat row status (`working`, `needs_you`, `failed`, `idle`, with `updatedAt`), and the master-chat pinned slot data;
  - for WS-4 (spec 2782): `registerComposerAction(slot)` for race launch (RAC-9), queue/steer for broadcast (BRD-1), the `ArchivedKindProvider` contract, and the chat-attention `InboxSource`, upserted by `(chat, chatId)` from `chats.attention`;
  - for WS-14 (spec 2791): `openChatTab(chatId)` and `resolveDefaultMatrixChat(principal)` (idempotent, server-side), plus the existing `chatAdmission.submitTurn`, `approvals.respond` and `chatEvents.subscribe`, re-exported from `@matrix-os/client/chat` without behaviour changes;
  - for WS-15 (spec 2792): the chat turn boundary event and the `ChatComposer` toast host;
  - for WS-16 (spec 2793): the Chat run-settled hook (tool-call count), composer prefill and the composer banner slot;
  - for WS-11 (spec 2789): the chats `ShareLinkSource`;
  - for WS-13 (spec 2795): `ChatEphemeralContextPort` (run-scoped context held only in memory), `CanonicalChatActivityRetention` (`retention: "run"` scrubbed at run end) and the chat-header origin slot;
  - for WS-7: `client.chats.search` (the existing `GET /api/chats/search`);
  - the `chat.forked`, `chat.rewound` and `chat.memory.remembered` events;
  - the `ArchivedKindProvider` UI contract `{kind, list(cursor), count(), restore(id), deleteForever(id, confirm)}`, which WS-3 and WS-4 implement.

## Failure modes

- **Timeouts.**
  - Fork copy: 5 s statement timeout.
  - Rewind: 3 s statement timeout; the preceding run cancel uses the existing cancel path's timeout and its failure aborts the rewind with a visible error.
  - git checkpoint and restore: 10 s per child process, through async `execFile` with an `AbortSignal`.
  - Terminal conversion: 15 s.
  - Speech: WS-14's own timeouts.
  - Upkeep: 10 min, with a heartbeat every 30 s. Each AI call has `AbortSignal.timeout(60_000)` and runs outside any transaction.
  - Look around: 20 s.
- **Concurrency.**
  - Rewind against a newly admitted turn, a fork against a delete, and two edits to one memory are each settled by the revision check in the write, with a 409.
  - Undo after a new turn returns 409 `rewind_unavailable`.
  - `memory_remember` racing the chat switch or Pause: the write re-reads both under the chat lock; a switched-off chat stores nothing and returns a tool error the model sees.
  - Two upkeep passes for one owner: the partial unique index lets one start; the other exits.
  - Concurrent master-chat ensure: `ON CONFLICT DO NOTHING` then select returns one row.
- **Partial failure.**
  - If the checkpoint capture fails, the turn still runs without a checkpoint, and a warning is logged.
  - When both are requested, files are restored first; the chat rewind commits only if the restore succeeds. If the restore fails, nothing is rewound and the dialog offers "Rewind chat only". If the chat rewind fails after a successful restore, the restore is undone from the pre-restore checkpoint and the error is shown.
  - If terminal conversion fails after the chat was created, the chat stays, its first message says "Not connected to the terminal session", and the terminal is not marked.
  - If an upkeep change fails to apply, the run stops, keeps the changes already applied (each undoable), and is marked `failed` with its count.
- **Crash recovery.**
  - A fork is one transaction.
  - Rewinds are durable rows.
  - An upkeep run left in `running` is marked `failed` by the sweeper, and its applied changes stay undoable.
  - The legacy importer resumes on the next boot (idempotent by `legacy_id`).
- **Offline and reconnect.**
  - Mutations queue locally with their `clientRequestId` and retry after reconnect. Duplicates return the original result.
  - The stream resumes from its cursor.
  - Drafts are never lost.
- **Error propagation.** Fire-and-forget work (usage recording, PostHog, checkpoint GC) catches, logs and counts its failures; nothing is swallowed silently.

## Resource management

| Resource | Cap |
|---|---|
| Fork copy | ≤ 5,000 messages and ≤ 32 MiB of parts, otherwise 413 "Fork from a later reply". Credentials and run events are not copied. |
| Rewound messages | Kept until the chat is deleted |
| Checkpoints | ≤ 50 per chat, 7-day TTL, GC every 6 h (refs under `refs/matrix/checkpoints/`) |
| Memories | ≤ 5,000 active per owner (the oldest unpinned memory is retired, with upkeep visibility) |
| Pinned memories | ≤ 50 |
| Suppressions | ≤ 1,000 per owner |
| Usages | ≤ 50 per memory (LRU) |
| Usage-recorder queue (in memory) | ≤ 1,000 pending writes; on overflow the oldest is dropped and counted |
| Upkeep runs kept | 14 |
| Prompt injection | ≤ 24 memories and 2K tokens |
| Look-around limiter (in memory) | 1 per minute per owner; map capped at 1,000 owners with LRU eviction and a TTL sweep |
| Offline mutation queue (client) | ≤ 100 entries per client; overflow blocks new mutations with "You're offline" instead of dropping |
| Client caches (memory list, archive list) | LRU maps of 500 entries |

**Third-party data flow.** Upkeep merges and grounding checks send memory content to the WS-15 funded AI route (Cloudflare Workers AI by default), never to PostHog. Dictation audio follows WS-14's documented flow. Nothing else leaves the owner's computer.

## Performance budgets (CI)

| Budget | Target | Measured by |
|---|---|---|
| Composer keystroke to paint | < 50 ms p95 | Playwright trace, `tests/perf/chat/composer-input.perf.ts` (Web Desktop, Electron) |
| Fork tab visible | ≤ 1 frame; server p95 < 300 ms for 2,000 messages | Playwright plus a vitest bench against Postgres, `tests/gateway/chat-fork.bench.ts` |
| Rewind applied | ≤ 1 frame; server p95 < 150 ms | `tests/gateway/chat-rewind.bench.ts` |
| Transcript scroll | 60 fps at 5,000 messages (virtualised) | `tests/perf/chat/transcript-scroll.perf.ts` |
| Memory list | 60 fps at 10k rows; search p95 < 100 ms | `tests/perf/memory/list-scroll.perf.ts`, `tests/gateway/memory-search.bench.ts` |
| Archived list | 60 fps at 10k rows (virtualised) | `tests/perf/chat/archived-list-scroll.perf.ts` |
| Memory injection at admission | < 20 ms p95 | `tests/gateway/memory-context.bench.ts` |
| Transient UI layout shift | CLS 0 for action bar, rewind marker, memory card, banner, approval | `tests/perf/chat/transient-layout-shift.perf.ts` |
| Chat tab switch (warm) | < 100 ms | WS-3 harness, chat fixture |

Baselines live in the program perf harness's baseline file (WS-3). A regression of more than 10% against the stored baseline fails the job. Every perf lane asserts at least one sample, and a lane with zero samples fails.

## Kill switches and zero-bug policy

- UI: `studio_v2` && `studio_v2_chat`. Server: `MATRIX_CHAT_BRANCHING=off` makes fork, rewind and from-terminal routes return 503; `MATRIX_MEMORY_LEARNING=off` and `memory_settings.paused` stop all learning; `chat_file_restore` gates R7. Rollback is a flag flip.
- A high bug found in the dev build in a WS-5 area is fixed within 2 days (low: 7 days) or marked won't-fix with a reason. While a WS-5 high bug is open, WS-5 takes no new feature layer; fixes and the open stack's review fixes continue.

## Surface matrix

| Surface | UI | Behavior | State/recovery | Tests | Evidence |
|---|---|---|---|---|---|
| Web Desktop | pass | pass | pass | pass | required |
| Web Canvas | pass (chat windows, same components; `__chat__` already routes in `CanvasWindow.tsx`) | pass | pass | pass | required |
| Electron Desktop | pass | pass | pass | pass | required |
| Web Mobile | Memory, archive (M2.10), fork, rewind, Plan mode, model sheet; action bar by long-press | pass | pass | pass | required |
| Native Mobile | N/A in WS-5: WS-17 owns `apps/mobile`. WS-5 ships the SDK and the pure derivations (menu item builders, memory tab and scope derivation, rewind marker state) in `@matrix-os/client/chat` and `@matrix-os/client/memory` so WS-17 does not duplicate them. M5 frames are not drawn yet. | — | — | — | — |

Parity exceptions (need Hamed's approval):
- **R6 terminal→chat and R7 file restore are desktop-class only** (Web Desktop, Web Canvas, Electron). Mobile shows the result ("Continued in chat", "Files restored") but not the action, because both act on a live terminal or worktree the phone is not driving.
- **Native Mobile chat parity is deferred to WS-17**, which consumes the shared derivations above.

## Acceptance

Journey e2e tests run on Web Desktop and Electron Desktop. Web Canvas and Web Mobile run the subset marked † (Playwright, mobile viewport for Web Mobile).

| Actor and starting state | Action | Observable completion | Failure/recovery | Authority/data boundary | Test |
|---|---|---|---|---|---|
| Owner with a 30-message chat | Fork from message 12 | New tab "Fork · <title>" with 12 messages and "Forked from"; parent revision unchanged after reload | Retry with the same `clientRequestId` returns the same chat | Viewer forks into own chat; token without `chats.write` gets 403 | `chat-fork.e2e` † (34.12, L10.1) |
| Owner mid-run | Rewind to an earlier reply | Run cancelled, marker "Rewound N messages · Undo"; next turn replays without them | Undo after a new turn shows 409 copy | Shared editor cannot rewind | `chat-rewind-undo.e2e` † (34.12, 5.12) |
| Owner in a git worktree | Rewind with "Also restore files" | Files equal the checkpoint; diff stat shown first | Restore failure leaves chat unrewound with "Rewind chat only" | Token cannot restore files | `chat-rewind-restore-files.e2e` (5.12) |
| Owner | Reply to step 2 | Run prompt contains the server-resolved quote | Rewound target gets 409 | Client excerpt ignored | `chat-reply-to.e2e` (34.12) |
| Owner on Claude | ⇧Tab, send, Approve plan | Plan arrives without edits; approval sends in `default` | Harness without `review` hides the toggle | — | `chat-plan-mode.e2e` † (34.12) |
| Owner mid-run | `/btw <q>`; Fork side chat at turn 1 | Side answer arrives; main run never interrupted | Side panel reload keeps the thread | — | `chat-btw-side.e2e` (34.12, 5.12) |
| Owner with an idle Claude tab | From terminal session | Chat resumes the native session; terminal shows "Continued in chat" | Working agent refused; failed hand-off labels the chat | WS-1 terminal ACL | `chat-from-terminal.e2e` (34.12) |
| Owner | Open picker, search, pick a disabled route | Disabled route shows its reason and cannot be chosen | — | V3 projection only | `chat-model-picker.e2e` † (3b.2, 3034:335/346) |
| Owner | Run with a tool approval, then an error | Approve via ⌘↵; error inline with Retry; draft kept | Retry succeeds | No provider text | `chat-stream-approval-error.e2e` † (3b.3–3b.5, 4.2) |
| Owner | Hold ⌘E, speak, Esc; again, Enter | Esc restores the draft; Enter sends the text | Service unavailable copy | — | `chat-dictation.e2e` (18.2, fake speech stream) |
| Owner | Open global master chat | One master per scope after two concurrent ensures; needs-you cards act | — | Scope limits what it sees | `chat-master.e2e` (5.1) |
| Owner | Right-click a chat row, ⇧F10 | Items in L10.1 order; selection does not move | — | — | `chat-row-menu.e2e` † (L10.1) |
| Owner with archived items | Restore, Undo; delete a project forever | Item back in place; project gone after typing its name | Undo within 10 s; delete Undo within 5 s sends nothing | Owner only | `archive-restore-delete.e2e` † (L11.1–L11.3, M2.10) |
| Owner with memories | Edit, pin, forget with suppression | Edits persist after reload; forgotten item not re-learned | 409 keeps the user's text | Token scopes | `memory-page.e2e` † (L12.1, L12.4) |
| Owner | State a durable fact in chat; Undo | Card once; Undo removes it from Memory | — | Private never reaches shared chats | `memory-learn-undo.e2e` (L12.2) |
| Owner | Turn "Remember this chat" off, state a fact | Banner and pill; nothing stored | Switch flipped mid-run wins | — | `memory-chat-optout.e2e` (L12.3) |
| Owner after a seeded upkeep run | Undo one change, Undo all | Memory equals pre-run state | Stale run becomes `failed` | — | `memory-upkeep-undo.e2e` (34.10) |
| Owner editing offline | Rename and edit memory offline, reconnect | Both edits land once | Duplicate requests return the original result | — | `chat-reconnect-no-lost-edit.e2e` (ENG-761 "no edits lost on reconnect") |

## OpenCode supervised approvals (Phase 1 journey check 3)

The same prompt on Claude, Codex, OpenCode and Pi must stream a reply with tool calls and an approval card. Before this change, OpenCode "supervised" ran read-only, so a shell request got "no bash tool" and no card appeared. The spike (OpenCode 1.19.6, `studio-v2-swarm/handoff/ws5-opencode-approvals-spike.md`) proved a live ask/reply round trip.

- **Mode mapping.** Chat `supervised` on OpenCode maps to `approvalPolicy: on_request`, `sandboxMode: workspace_write`. Plan (`review`) mode and setup drafts stay `read_only`. Every other OpenCode mode stays unsupported. Callers that pass `read_only` (setup drafts, the generic thread API, routines) keep today's read-only rule set unchanged.
- **Supervised rule set.** The session is created with these rules, which are last-match-wins:
  - `* deny`;
  - `read`, `glob`, `grep`, `list` and `question` allow;
  - `bash`, `edit` and `webfetch` ask;
  - `matrix_routines` allow, when routines are attached.

  The rules are re-read and verified exactly before any prompt, as read-only sessions already are. The Matrix Core MCP grant stays discovery-only: the bridge does not gate Core tool calls.
- **Event → approval.** Each OpenCode `permission.asked` for this run's own session becomes one `approval.requested`:
  - the `approvalId` and `correlationId` are derived from a hash of the native id;
  - the title is the shared supervised-tool copy plus a bounded subject: `bash` → "Run a command · “echo hi”", `edit` → "Update a file · “path”", `webfetch` → "Open a web page · “host/path”";
  - the risk is taken from that same copy;
  - `allowedDecisions` is `approve`, `decline` and `cancel`.

  A permission name outside bash, edit and webfetch is rejected at once, without a card.
- **Decision → reply.** The owner's decision travels the Codex path: Chat `submitApproval` → thread store → provider → the run's server process → `POST /permission/{id}/reply`.
  - Allow once replies `once`.
  - Decline replies `reject`.
  - Cancel, run Stop, server exit and the 10-minute approval timeout all reply `reject`.
  - `approve_for_session` is never offered: OpenCode's `always` approves the wildcard pattern for every session in the project.

  A native `permission.replied` for a request still pending (OpenCode auto-rejects sibling asks after a reject) emits `approval.resolved` `cancel`.
- **Security.**
  - Matrix replies only to requests that are pending in this run's own session. Native ids must match `^per_[A-Za-z0-9]{1,64}$`; events from other sessions are ignored.
  - The subject shown to the owner is length-bounded, whitespace-collapsed and home-path-redacted. It is dropped whole when it looks like a credential. Edit diffs and raw metadata never leave the gateway.
  - Raw OpenCode errors are logged and never returned to clients.
- **Failure modes.**
  - Server exit and run Stop: pending approvals get a best-effort `reject` with a bounded 2 s timeout, then are cleared. OpenCode leaves asks pending after an abort, so the reject is required.
  - Approval timeout: `reject` plus `approval.resolved` `cancel`.
  - Duplicate, late or unknown decisions: no native reply is sent, and the decision is refused, so the thread store never records a decision that did not reach OpenCode.
  - A decision whose native reply fails is not retried.
- **Resource limits.**
  - At most 16 pending approvals and 128 remembered decisions per run. Past the cap, a new ask is rejected natively at once.
  - Every timer is cleared on decision, Stop and exit.

### Pi supervised approvals

Pi has no sandbox, so Pi Chat used to run with `--tools read,ask_user` only. The spike (Pi 1.6.0, `studio-v2-swarm/handoff/ws5-pi-approvals-spike.md`) proved that an extension `tool_call` handler sees every tool call, nested calls included, and that its `ctx.ui.confirm` reaches Matrix as an RPC `extension_ui_request`.

- **Mode mapping.** Chat `supervised` on Pi maps to `approvalPolicy: on_request`, `sandboxMode: workspace_write`. Plan (`review`) mode and setup drafts stay `read_only`, as do routines and every other non-Chat caller. Every other Pi mode stays unsupported and is refused before spawn.
- **Confinement moves to the extension hook.** Supervised runs add `bash`, `edit` and `write` to `--tools` and load a Matrix-owned permission-gate extension, last, while `--no-extensions` stays on. The gate is default-deny:
  - `read`, `ask_user` and `matrix_routines` (when routines are attached) run without asking;
  - `bash`, `edit` and `write` ask, through a confirm titled `matrix.tool_approval`;
  - every other tool is blocked without asking.

  Confinement therefore depends on the gate, not on the tool allowlist. That holds because every tool call passes the hook, a handler error blocks the call, `--no-extensions` keeps MCP and codemode off, and a gate that fails to load makes Pi exit before the prompt. Read-only runs keep today's tools and do not load the gate.
- **Event → approval.** The gateway routes `matrix.tool_approval` confirms to an approval controller, never to `user_input`. Each becomes one `approval.requested`, with ids hashed from Pi's dialog id. The title is the shared supervised-tool copy plus a bounded subject: `bash` → "Run a command · “cmd”", `edit` and `write` → "Update a file · “path”". `allowedDecisions` is `approve`, `decline` and `cancel`.
- **Decision → reply.** Allow once replies `confirmed: true`. Decline, Cancel, Stop, run exit and the 10-minute approval timeout reply `confirmed: false`, which blocks the call. The gate also passes Pi a slightly longer timeout, so Pi blocks the call itself if the gateway never answers.
- **Security, failure modes, limits.** These match OpenCode:
  - Pi dialog ids must be UUIDs.
  - Subjects are home-path-redacted, credential-dropped and capped.
  - At most 16 pending approvals and 128 remembered ids per run. Past the cap, a confirm is answered `false` at once.
  - Late, duplicate, unknown or mis-correlated decisions are refused without a reply.
  - In a read-only run, an approval confirm is answered `false` without a card.

## Dead code removed

- **Kernel SQLite memory store, removed in the contract layer.**
  - `packages/kernel/src/memory.ts` (`createMemoryStore`);
  - the `memories` and `memories_fts` DDL (`db.ts:62-76`) and `schema.ts:37`;
  - `memory-search.ts`, which is rewritten on top of `MemoryPort` (and loses its sync summaries scan).
- **Unused today** (only tests reference them):
  - `extractMemories` with its `EXTRACT_PATTERNS` (`memory.ts:178-206`, exported at `kernel/src/index.ts:77`);
  - `exportToFiles` (`memory.ts:27,138`);
  - `buildExtractionPrompt` (`gateway/src/memory-extractor.ts:44`).
- **Silent learning:** `extractMemoriesLocal` (`memory-extractor.ts:25`) and its call in `finalizeWithSummary` (`server.ts:1018-1027`) break L12.2. They are replaced by suggestions.
- **Test removal follows `docs/dev/testing-effectiveness.md`:** `tests/gateway/memory-extractor.test.ts` and the `exportToFiles`/`extractMemories` cases in `tests/kernel/memory.test.ts` are removed with the behaviour, recorded as "supported behaviour intentionally removed", and the no-silent-learning obligation is covered by `tests/gateway/legacy-finalize-no-silent-memory.test.ts`.
- **Candidate, needs confirmation:** the legacy `plan` branch in `desktop/src/renderer/src/features/chat/canonical-composer-adapter.ts:384-397`. It is deleted only if the AgentThread composer is unreachable when `studio_v2` is on.
- **Not WS-5:** `ChatMacTerminal*` and `desktop/src/main/chat-mac-terminal/` are being removed by the ENG-602 revert stack (#3778, #3780). R6 must not build on them.

## Risks and open questions for Hamed

1. **Rabbit memory: federate or merge?** This spec federates through WS-6's `RabbitMemoryService`. One table would be simpler later. Is merging allowed in Wave 3?
2. **Terminal → chat ownership.** Once a terminal session becomes a chat, the chat owns the native session and the terminal agent process is stopped, so there are never two writers. Is that acceptable, or must the terminal stay live?
3. **Fork fidelity.** A fork continues through canonical replay (40 messages / 12 KB). Native fork (Claude `--fork-session`, Codex thread fork) needs spike S1 before we promise more.
4. **File restore overwrites edits made outside Matrix since the checkpoint.** Keep it behind `chat_file_restore` until spike S2 proves it is safe on dirty worktrees.
5. **Server flag mechanism.** This spec follows WS-2's pattern (spec 2773): platform `ServerFeatureFlags` for UI plus host env kill switches (`MATRIX_CHAT_BRANCHING`, `MATRIX_MEMORY_LEARNING`). Confirm the coordinator adopts it program-wide.
6. **Ticket placement.** ENG-755 is about the messaging bridge's chat inbox (#4068, `ChatInbox.tsx`), not Canonical Chat, so it should move to WS-13. ENG-714 (#4035, open) and ENG-559 (in progress) are prerequisites for R9.
7. **"Approve plan" is not drawn.** 34.12 shows the plan but no approve control. Add a frame, or approve the button as specified (⌘↵, 70 ms settle)?
8. **Rewind vs Revert copy.** 34.12 says "Rewind"; 5.12 says "Revert to this turn". Keep both labels, or pick one everywhere?
9. **Delete from the row menu.** L10.1 shows Delete on an active chat, while L11.3 says only archived items can be deleted forever. Proposal: Delete on an active chat shows the simple confirm, then archives and deletes forever after the 5 s Undo window. Acceptable?
10. **Org-scoped memories.** L12.1 shows a "Northwind" scope chip (company brain). Should Matrix memory gain an `org` scope, or are those rows a read-only federation from WS-7's company brain?
11. **Scoped tokens and memory.** This spec makes `memory.write` grantable to tokens but never to apps or views, and keeps file restore owner-session only. Confirm.
12. **Native Mobile chat (M5).** The mobile chat frames are not drawn. Is WS-17 expected to ship fork, rewind and memory controls for launch, and who draws M5?
13. **Memory host before Brain.** WS-7 (Brain) is Wave 2; WS-5 is Wave 1. The Memory view ships first as a standalone surface opened from ⌘K, then moves into Brain's Memory section. Acceptable?
14. **Mobile parity exceptions** for R6 and R7 need approval.
15. **WS-1 interface gap.** `terminals.agentStatus` and `markContinuedInChat` are not in spec 2772. D2 is blocked until the coordinator adds them.


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Gap closed:** `terminals.agentStatus(ref)` and `terminals.markContinuedInChat(ref)` are now WS-1 A3 deliverables (2772), before D2.
- **Canonical names:** consumers now call `chats.create(...)` directly (2786, 2787 and 2793 were updated); keep the R19 alias wrappers for one release at most.
- **Archive:** `projects.listArchived|restore|deleteForever` are WS-3 B6.
- **Flags (Q5 answered):** WS-2 F1 `featureGate` is the program mechanism; `MATRIX_CHAT_BRANCHING` and `MATRIX_MEMORY_LEARNING` are this workstream's host kill switches inside it.
- **Ownership:** `gateway/src/chat/local-import/**` is WS-16's; `desktop/.../features/chat/DesktopSpeechInputControl.tsx` is WS-14's; WS-5 owns `packages/kernel/src/ipc-server.ts` (WS-4 and WS-7 add one spread each). ENG-755 moves to WS-13, which owns the messaging-bridge `ChatInbox.tsx`.
- **For WS-13:** `MessageOrigin` lands in `packages/contracts/src/messaging-origin.ts` (WS-5-owned) through the WS-2 contract PR.
- **Moved to Hamed:** rabbit memory federation, terminal-to-chat single writer, fork fidelity, file restore, upkeep funding, copy and mobile parity questions.

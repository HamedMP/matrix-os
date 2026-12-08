# 2782: Agents orchestration (Studio v2 WS-4)

Status: Draft · Owner: Hamed · Ticket: [ENG-760](https://linear.app/matrix-os/issue/ENG-760) (parent ENG-756) · Folds in ENG-743 (fleet inbox backend), ENG-363 (attention delivery), 616, 501/504, 509/510, 570 · Program: [2780](../2780-studio-v2-program/spec.md) · Flags: `studio_v2` + `studio_v2_agents` · Figma `USFVlYYFZ3WKJBAzFZSceC`

## Goal and users

An engineer runs many agents on every computer they own and steps in only at decisions. One Activity inbox shows everything that needs them. Agents (or the user) spawn panes, tabs, spaces and agents on other computers; parents see child cards and approve a child's prompts in place. A race runs one task on 2–4 harnesses side by side and keeps the winner. Nothing waits forever: a watchdog turns stalls into visible states, and a wait graph detects deadlocks.

Users: individual developers (J3 Orchestrate, J4 Monitor, J2 race); later teams (WS-11 reuses the worker tree).

## Verified current state (origin/main e85d1b5e55; re-verified at 1b7603845b on 2026-12-07)

Where code and the gap reports disagree, the code wins. Paths are under `packages/gateway/src/` unless stated.

- **Parent/child already exists** (the gap reports say it does not).
  - `terminal-agent/agent-routes.ts:81-104` has `run` (:81, with `parent`, `outliveParent`, `labels`), `report` (:89) and `wait-children any|all` (:103), mounted under `/api/terminal/agents/*` and allowed for the local token (`terminal-agent/local-token.ts:14-25`, `LOCAL_ROUTES`).
  - `agents.ts:420` `supervise()` ends children with their parent and types blocked/exited notes into the parent, every 5 s with a 1,024-entry cap (`supervisor.ts:3-4`, started from `terminal-agent/services.ts:78`).
  - The sender envelope is `terminalAgentEnvelope` with `sanitizeTag` (`agents.ts:85-92`).
  - Missing: Postgres (the records live in `~/system/terminal-agents.json`, `registry.ts:56`), placement, UI, cross-computer and approvals.
- **Status is display-only.** `PermissionRequest` (Claude/Codex) and `permission.asked` (OpenCode) map to `attention-requested` (`shell/agent-session-bridges.ts:62,70`). The bridge only writes status files, so nothing answers a terminal agent's prompt.
- **An inbox already exists.** `packages/ui/src/desktop-agent-inbox.tsx` (`DesktopActivityInbox`) is mounted in both Desktop top bars (`shell/src/components/desktop/WebDesktopControls.tsx:48`, `desktop/src/renderer/src/features/desktop-shell/DesktopModeControls.tsx:47`). It re-runs its `load` prop every 30 s (`desktop-agent-inbox.tsx:120`); on Web that is `GET /api/coding-agents/summary?include=recentThreads` (`WebDesktopControls.tsx:25-26`). There is no server inbox, no cursor and no cross-computer view. Tailwind sees the file only through explicit `@source` lines (`shell/src/app/globals.css:4`, `desktop/src/renderer/src/design/index.css:3`); `chat/ProjectConversationList.tsx:6-7` and `chat/project-conversations.ts:2` import its model and pill style.
- **Toast hosts differ per surface.** Web uses `shell/src/components/ShellNotificationStack.tsx`/`ShellNotificationPortal.tsx`. Electron has no `ShellNotificationStack`: its one host is sonner's `Toaster` (`desktop/src/renderer/src/App.tsx:73`), and terminal attention already toasts through `features/terminal/use-terminal-attention-toasts.tsx` with `TerminalAttentionCard` from `@matrix-os/ui/terminal-agents`.
- **Attention delivery exists** (ENG-363): `notifications/events-schema.ts:55` (`notification_events`) plus presence routing and push. Its `source` CHECK is `canonical_chat|bot|coding_agent` and a target CHECK requires `chat_id` or `thread_id` (`events-schema.ts:32-41`, ledger v6 in `notifications/schema.ts:96`). **Coding-agent threads already push** through source `coding_agent`.
- **Coding-agent threads** (approvals at `coding-agents/routes.ts:644`) stay in `threads.json` (`coding-agents/thread-store.ts:96`) and are read through a source adapter.
- **Race:** nothing exists. Reuse `worktree-manager.ts` (`createWorktreeManager`, :337) and `project-tasks/work.ts:98` (`start`). Usage parses only claude/codex (`packages/contracts/src/ai-usage/types.ts:1`).
- **Waits** are capped at 90 s per HTTP wait (`terminal-agent/wait.ts:10`).
- **Existing agent-facing surfaces:** kernel tools `terminal_list|templates|run|read|send|keys|interrupt|wait` (`packages/kernel/src/tools/terminal-agents.ts:85-148`); CLI `matrix shell run|label|report|wait-children` (`packages/sync-client/src/cli/commands/shell-orchestration.ts`) and an unrelated `matrix agent auth` (`commands/agent.ts:7`).
- **`packages/client` does not exist on main yet**; WS-2 L1–L2 create it.
- **`server.ts` has 1,970 lines.** Mount everything through the new `server/agents-routes.ts`.
- **`review-control.ts`** has zero production importers (only `tests/gateway/review-control.test.ts`).

## Scope by Figma frame

| Frame (node) | Req |
|---|---|
| 80.1 Spawn picker (3190:157616) | SPN-1..4 |
| 80.2 Agent spawns children, focus stays (3190:158400) | SPN-5 |
| 80.3 Child cards + finished chip (3190:159202) | SPN-6, SPN-7 |
| 80.4 Child blocked, approve in parent (3190:160009) | APR-1..6, SPN-8 |
| 80.5 Spawn on another computer (3191:169752) | XC-1..3 |
| 80.6 Message a child + shared notes (3191:170523) | MSG-1..3 |
| 80.7 Space tree (3191:171311) | SPN-9 |
| 80 section header (3191:163822) | n/a (copy) |
| 39.5 CLI/MCP spawn (3191:163818) | CLI-1, CLI-2 |
| 5.3b Race four panes (3120:68367) | RAC-1..4 |
| 5.3c Compare diffs (3120:69047) | RAC-5 |
| 5.3d Pick winner + benchmark (3120:69733) | RAC-6..8 |
| 5.3e Launch from composer (3120:70463) | RAC-9 |
| 39.3 CLI race (3152:111418) | CLI-3 |
| 5.3 Start a task (3062:19197) | SPN-10 (agent, computer, worktree, ping); account row consumes WS-15 |
| 3c.1 Agents · Running (3039:4549), 4.3 dark (3064:23613) | INB-7 |
| 5.2 Swarm overview (3061:16356) | INB-8 |
| 3c.3 Activity tab (3039:5283), 4.4 dark (3064:23913) | INB-1..4, INB-11 |
| 3c.4 All caught up (3039:5831), L6.1 Agents empty (3185:126455) | INB-5 |
| 90.1 Deadlock cycle (3442:238135), 90.2 dark (3442:238423) (section 90: 3442:238131) | LIV-4 |
| 90.3 Stalled agent (3442:238533), 90.4 dark (3442:238802) (section 90: 3442:238131) | LIV-1, LIV-2 |
| 90.5 Partial inbox · unreachable computer (3442:238902), 90.6 dark (3442:239149) (section 90: 3442:238131) | INB-5 |
| L11.1 Archived · chats, sessions and projects (3186:145936) | SES-2 (agent-session rows only; the view is WS-5) |
| 3c.2 Notification toasts (3039:5102) | INB-9 |
| 5.4 Ping → jump (3062:19688) | INB-10 |
| 34.4 Activity inbox (3147:89277) | INB-1..4, INB-6 |
| 34.5 Desktop notification host (3147:89718) | INB-9 |
| 6.9 Fleet inbox, bound approvals (3072:24161) | APR-2, APR-4, APR-7 |
| 13.1 Settings · Orchestration (3079:28244) | ORC-4 |
| 13.2 Coordinator worker tree (3079:28805) | ORC-1 |
| 13.3 matrix agents skill (3079:29345) | ORC-5 |
| 13.4 Agent reads/drives another (3079:29769) | ORC-6, XC-3 |
| 13.5 Coordinator across computers (3090:46818) | XC-1, ORC-2 |
| 13.6 Handoffs + decision gate (3095:47390) | ORC-2, ORC-3 |
| 34.7 Rabbit workers (3147:90537) | produces `WorkerTree` for WS-6 |
| L10.2 Right-click an agent session (3186:142512) | SES-1 |
| 3c.6 Broadcast to many agents (3096:50432) | BRD-1 |
| 3h.4 Batched review comments to agents (3095:50701) | BRD-2 |
| 3b.4 Chat diff+approval, 3d.x, 34.1-3/6/8-14 | WS-5 / WS-6 (approval items flow in via sources) |
| 22.4, 3c.5, 14.x, 3b.17, 3f.x, 17.3, 5.11, 26.4, 28.2, 6.10, 33.2 | WS-2, WS-1, WS-3, WS-9, 2781/WS-11, WS-17: consumed or produced only by interface |

Every frame in sections J3, J4 and 80, the race frames in J2 and every 34.x frame was listed from the file on 2026-12-07 (`get_metadata`/plugin read of page `3026:2`). Frames that mention agents, approvals or sessions but belong to another workstream are mapped here so none is orphaned. WS-4 provides only the named interface:

| Frame (node) | Owner | WS-4 interface used |
|---|---|---|
| 3b.16 New terminal · choose a computer (3090:46021), 17.4 New workspace · worktree (3084:33877), 25.1 Antigravity one-click install (3127:74396), 3c.5 Search all output (3039:6278), 18.15 Settings · Agent session search (3088:37386), 17.8 Session history · restore (3086:35034) | WS-1 / WS-3 | `ComputerPicker` reuse in SPN-3; race worktrees reuse WS-1 worktree creation |
| 3d.1 (3043:6398), 3d.3 (3043:7531), 34.1 (3147:87614), 34.2 (3147:88213), 34.3 (3147:88703), 34.6 (3147:90009), 34.8 (3148:92974), 34.13 rabbit approval rules (3148:95225), R.10 (3157:106538), R.13 (3157:109237), 10.1–10.3 Agent builder (3076:26032, 3076:26408, 3076:26776), 3e.1–3e.5 Schedules (3045:7290, 3045:7727, 3045:8318, 3045:8842, 3045:9368), 27.1 (3134:76762), 27.2 (3134:77251) | WS-6 | `InboxSource` (source `rabbit`), APR-6 human-only rule, `WorkerTree` |
| 34.10 (3148:93792), 34.12 (3148:94694), 5.1 (3060:17209), 4.2 dark chat approval (3064:23175) | WS-5 / WS-7 | chat attention `InboxSource` |
| 34.9 (3148:93273), 34.14 (3148:95570), 20.3 Browser · agent drives a tab (3114:61836) | WS-9 | none in v1 |
| 34.11 account pool (3148:94294), 3g.1 (3048:9886), 4.5 (3064:24150), L3.1 (3183:122875), 81.4 (3209:183803), 81.5 (3209:184737) | WS-15 / WS-16 | `agents.spawn`, `node.finished` stream event (activation) |
| 22.1–22.3 Connect your agent (3117:66816, 3117:67210, 3117:67662), 29.3 vault audit (3135:78837) | WS-2 / 2781 | scoped token scopes `agents.read|write|approve` (dot form, WS-2 K3) |
| 5.7 Team board (3065:20582), 26.3 Factory · one-tap merge approve (3134:75604), 40.2 Internal tools · release approval steps (3139:85579), 38.9 Agents store (3152:108530), 32.7 (3138:83643) | WS-11 / WS-8 / WS-12 | `ActivityInboxItemSchema`; 26.3 merge approvals are not agent-prompt approvals (open question 9) |
| 31.3 Approvals in Matrix, Slack, email or phone (3136:81387), 41.3 WhatsApp approval links (3140:87956), 81.16 Telegram · agent needs you (3210:189222) | WS-13 / WS-16 | `agents.inbox.list` + `agents.approvals.decide` through a linked human principal (open question 10) |

The deadlock, stalled-agent, and partially-loaded inbox states are designed in Figma section **90 · Agents states · Deadlock, Stalled & Partial Inbox (2782)** (`3442:238131`, right below section 85): `90.1`/`90.2` light & dark (LIV-4 deadlock cycle + `409 wait_cycle`), `90.3`/`90.4` light & dark (LIV-2 watchdog stall + LIV-1 stale dot), and `90.5`/`90.6` light & dark (INB-5 "Caught up on 3 of 4 computers · build-server unreachable" + single-computer fallback), using plush `Mascot/Rabbit 3D` art and Studio Light/Dark tokens. The 34.4 computer row ("Computer is reconnecting for 12 minutes", Restart computer, Move agents) remains the visual reference for LIV-5.

## Requirements

**Inbox (INB)**
- INB-1: `GET /api/agents/inbox` lists open items newest first, paginated (limit ≤ 100, opaque cursor). Filters: `all|agents|rabbits|computers` with counts (34.4).
- INB-2: Item sources are terminal status (blocked/error/done), structured approvals, coding-agent threads (approval/question/failed/stale), watchdog and deadlock items, race results, rabbits (WS-6 `InboxSource`), computer health (WS-3) and chat attention (WS-5). Each source upserts by `(source, sourceRef)`, so it is idempotent.
- INB-3: A row shows avatar, `name · harness · computer`, age, a ≤180-character preview, a pill (Needs you/Failed/Stalled/Done), up to 4 labelled actions and up to 3 suggested replies. Suggested replies come only from structured options or the source; no LLM call in v1. Action types are fixed per source kind (34.4: "Approve push · Show diff · Ask why", "Post review · Edit first · Dismiss", "Send reply · Edit · Snooze 1 day", "Restart computer · Move agents"). "Ask why" sends a question to the agent through the send verb; it never calls a model. The "Policy: …" line uses 2781 `policy.explain` and is hidden when that interface is absent.
- INB-4: Actions (approve, reply, dismiss, snooze 1 day, open) are revision-checked in the write (`UPDATE … WHERE id=:id AND revision=:base`). Dismiss and snooze get a 5 s undo.
- INB-5: The empty state "You're all caught up" shows only when every reachable computer answered and has zero open items. If any computer is unreachable, show "Caught up on 3 of 4 computers · build-server unreachable · Retry". The client fans out to each computer's own gateway through WS-3 `clientFor(id)` (at most 8 requests in flight, 10 s timeout each); a computer that has not answered counts as unreachable, never as empty. Without WS-3's multi-computer store the inbox shows this computer only and says so ("This computer only").
- INB-6: Read state is per item (`read_at`, `read_device`). "Mark all read" sends `upToSeq`. 6.9's "seen on iPhone 2m ago" renders from `read_device` + `read_at`.
- INB-7: The Agents rail page has tabs Running · Rabbits · Activity with counts ("Running 10 · Rabbits 4 · Activity 2") and a header "10 across 3 computers" plus "New agent" (opens SPN-1). Running groups by attention (Needs you → Working → Failed → Done today) through a Status · Machine · Project toggle (4.3). Each row shows `name`, `harness · computer`, age and its last line (`? prompt`, `✻ working…`, `✗ error`, `✓ result`). Running lists terminal agents, chat sessions and rabbits from their sources. The Rabbits tab content comes from WS-6.
- INB-8: The swarm overview groups by computer with Needs you · Working · Done · Idle counts. A question opens inline for answer/approve/reply; ⌘J jumps to the session. Unstructured harnesses show "Waiting for input (no structured approvals: observe or open terminal)" (6.9).
- INB-9: Needs-you items appear in each surface's one notification host (Web: `ShellNotificationStack`; Electron: the sonner `Toaster` in `App.tsx`), newest on top, until handled, with the same suggested replies and a footer "Open the inbox · N" (34.5). The card component is shared (`packages/ui/src/agents/AgentToastCard.tsx`); only the host adapter differs. Done and Failed auto-dismiss into Activity after 6 s. Review jumps to the pane. When `studio_v2_agents` is on, the existing `useTerminalAttentionToasts` alerts for the same terminal are suppressed so one item never shows two toasts.
- INB-10: A ping (toast, OS notification, push via `notification_events`) fires once per item. Click or ⌘J opens the pane scrolled to the prompt with focus on its options. Answering clears the badge on every surface through the stream. Items whose source already pushes (`coding_agent` threads, WS-5 chat, WS-6 rabbits) do not ping again; WS-4 pushes only for terminal approvals, decisions, stalls and deadlocks under a new `notification_events.source='agents'` with an `agent_item_id` target.
- INB-11 (3c.3): Activity is full width. The selected item previews on the right with the waiting prompt tinted; "Open in Studio" jumps to the pane; ⌘⇧A selects the next needs-you item. Needs-you items come first, then finished work and rabbit tasks.
- INB-12: The Agents rail dot and status segment ("4 working · 2 need you") read `agents.inbox.counts`; the dot clears when nothing needs the user (3c.4).

**Approvals (APR)**
- APR-1: Claude Code, Codex and OpenCode (structured harnesses) raise approvals through the bridge in blocking mode. The bridge sends `POST /api/agents/approvals` (local token), then long-polls `…/await` in polls of at most 60 s each (below the 90 s wait cap and proxy idle limits) until `holdMs` (default 120 s) has passed. The installed hook's own timeout is `holdMs + 15 s`, so the harness never kills the hook before the bridge gives up. Pi, Antigravity, Hermes and unknown harnesses get Observe/Open pane only. Terminal output is never parsed into an actionable approval (2735 §4.3).
- APR-1a: `register`, `await` and `applied` bind to the caller: the approval's `nodeId` must equal the node resolved from `TerminalCallerSchema` for the calling tab, so one terminal can neither raise nor read another terminal's approval (403 otherwise).
- APR-2: Every approval carries `{nodeId, requestId, sessionGeneration, actionSummary, actionDigest (sha256), options, expiresAt}`. A decision must echo `actionDigest`, `sessionGeneration`, `revision` (the base revision the surface saw) and `clientRequestId`, and names `decision`. The REST `decision` body and every internal caller use the one port signature in APR-8. The card shows "This answer is bound to this exact prompt · session gen · request · digest prefix · expires in m:ss", and ⌘↵ approves once (6.9). Options map to `allow_once` (Approve), `allow_session` (Approve for this chat) and `deny`.
- APR-3: The state machine is `pending → decided → applied | resolved_elsewhere | stale | expired`. Exactly one decision wins, through `UPDATE … WHERE id=:id AND state='pending' AND revision=:base AND action_digest=:d`. A losing surface shows "Already answered on <device>" with the outcome.
- APR-4: Hold expiry: the hook returns no decision, the TUI prompt shows, and the item changes to "Answer in the pane" with only Open. The UI never shows an Approve button that cannot apply.
- APR-5: Answering in the pane (a `PostToolUse` or turn-started hook for the same request) sets `resolved_elsewhere` and clears every surface.
- APR-6: Approvals are human-only. A local-token or agent principal gets 403 on `decision`. A child can never approve its own or a sibling's prompt (39.5). Coordinator auto-approval is out of scope for v1 (open question 4).
  - "Human" means an interactive owner session: a Clerk browser/Electron/mobile session, or one of the human paths that call `ApprovalDecisionPort` (APR-8: mobile action tokens with device proof, signed single-use channel links, confirmed voice). `agents.approve` is human-only and never grantable to WS-2 scoped tokens, apps or views (2773 A5), so a scoped-token caller gets 403 on `decision`.
  - The CLI login token lives in the same home that agents can read, so in v1 `matrix inbox` lists and opens items but has no approve verb, and the gateway rejects `decision` from the CLI token with 403 (open question 12).
  - Requests that carry the local terminal token, or arrive over loopback from a Matrix terminal tab, are never human.
- APR-7: Lightweight nodes (2735, observe-only) show digest-bound cards. The decision is applied on the node by WS-4's `computerLink` adapter (over WS-2 `client.computer(slot)`), verb `approval.decide`. When the node has remote typing off, the card says "Observe only. Typing is off on <computer>" with the `matrix connect --allow-remote-shell` hint (6.9).
- APR-8: The single writer is `ApprovalDecisionPort.decide({ approvalId, revision, decision, actionDigest, sessionGeneration, clientRequestId, actor: { kind: "human", via: "studio" | "mobile_action" | "channel_link" | "voice" } }) → { outcome, revision, decidedAt, replayed }`, where `decision` is `allow_once | allow_session | deny`. The winning CAS (APR-3) stores `client_request_id` and the result in the same `UPDATE`. A repeat call with the same `(approvalId, clientRequestId)` returns that stored result with `replayed: true` and applies nothing again, so a caller that crashed after deciding can retry safely. Any other caller after the decision gets 409 `stale_approval` carrying the real outcome. Every surface (Studio, mobile actions, channel links, voice) calls this port; none writes approvals directly.

**Spawning and tree (SPN)**
- SPN-1: `POST /api/agents/spawn` takes `{target: split_right|split_below|tab|space|computer, computerId?, harness|template|argv, task?, name, labels ≤32, cwd, background=true, lifetime: outlive|end_with_parent (default outlive), keep=true, pinSide=false, parentNodeId?, spaceId?, clientRequestId}`. It is idempotent on `clientRequestId`.
- SPN-2: The picker opens from a pane's +, ⌘D/⇧⌘D/⌘T or ⌘K "Spawn…". The agent list includes Antigravity per ENG-731.
- SPN-3: The computer step lists every computer with its load and fit (memory, tools present). A full computer queues the spawn; an offline one is shown disabled with its last-seen time.
- SPN-4: Placement is client-side (spec 2772: splits are views). The gateway stores the placement intent; the renderer applies it through WS-3 `studio.openTab({surface, ref, placement: tab|split_right|split_below, focus:false})` (the `placement` and `focus` options are requested from WS-3).
- SPN-5: Agent-initiated spawns never move focus, cursor or selection. The new pane is outlined "spawned by <parent>", and a quiet toast offers ⌘] to jump.
- SPN-6: The parent shows a live strip of child cards (status dot with timestamp, name, labels, where it runs, age). Up to 6 cards are visible; the rest show as "+N".
- SPN-7: Finished children fold into one chip ("2 finished · docs-sync exited 0 · lint done"). Clicking expands or clears it (5 s undo).
- SPN-8: A blocked child surfaces in three places at once: inline in the parent (approvable), as a toast and in the inbox. Notices also cover "exited 0", "failed" and "needs you".
- SPN-9: The space tree (⌘K "Space tree") shows parent→child across tabs, splits and computers, with live status. Selecting a node shows Parent, Where, Folder, Labels, Lifetime and Started, and lets the user approve in place.
- SPN-10: Start a task (5.3, ⌘N from anywhere) is a spawn with `worktree:new`, a computer and a notify preference. The account row and fallback come from WS-15 `accountPool`. The ports and preview toggles render only when the WS-9 preview interface is present.

**Messaging (MSG)**
- MSG-1: "Send to…" from the parent (⌘⇧↩) and focus-and-type both work. Delivered text carries the sender envelope `<matrix from=…>` (existing `terminalAgentEnvelope`), shown as "◆ From fix-ci (parent)". `matrix send --label k=v` (and `matrix.send` with `labels`) sends to every child of the caller with those labels, at most 20 recipients, with a per-recipient outcome (39.5).
- MSG-2: Shared notes per space are append-only. Every child can read them and each other's last output (`matrix read`).
- MSG-3: Notes are capped at 500 entries per space and 2 KiB per entry. Oldest entries are evicted, with a "N older notes" marker.

**Race (RAC)**
- RAC-1: `POST /api/agents/races {projectId, task, baseRef, entries[2..4]{harness, model, computerId}, testCommand?, clientRequestId}` creates one worktree and branch `race/<raceId6>/<harness>` per entry (`race/<raceId6>/<harness>-2` when a harness repeats) and spawns each entry as a child of the race node. It is idempotent on `clientRequestId` (`INSERT … ON CONFLICT DO NOTHING` then select). Worktree creation and spawns run after the race row commits, never inside its transaction; each entry moves `pending → running | failed` on its own.
- RAC-2: Up to 4 live panes appear side by side; fewer than 4 entries reflow.
- RAC-3: Each pane has a comparison bar: time, cost, tokens, tests (passed/total), files, diff (+/−). An unknown value shows "—", never 0.
- RAC-4: Tests run `testCommand` in the worktree when an entry reports done or exits 0. Parsers cover vitest, jest, bun test and pytest; anything else shows the exit code only.
- RAC-5: Compare diffs is per file across racers. The best value per metric is highlighted green only when at least 2 entries have that value.
- RAC-6: "Pick winner → Keep one branch" keeps the winner's branch, removes the other worktrees after a 5 s undo, and keeps losing branches for 7 days.
- RAC-7: "Merge the best parts" builds `race/<id>/merged` from selected hunks. A conflict shows the conflicting hunk and blocks the merge; it is never resolved silently.
- RAC-8: Save as benchmark stores task, base commit, test command and entries. Re-running it creates a new race and shows the scores side by side.
- RAC-9: The composer launcher ("Run on several agents") feeds RAC-1 and enforces a maximum of 4. The suggestion line only states what the data supports ("both pass all 18 tests" requires `testsTotal>0`).

**Orchestration (ORC)**
- ORC-1: The worker tree shows status, harness, worktree, computer, depth and last result. Needs-you workers can be approved in place. A log of dispatch, done and ask events sits on the right.
- ORC-2: A handoff (`matrix agents handoff <to>`) records an event and renders a card naming both computers.
- ORC-3: Decision gate: `matrix agents ask --option A --option B "…"` creates a `decision` item and pauses the run. Picking an option sends the choice to the asker. The gate has a timeout (default 24 h) and then becomes an expired item; it never waits forever.
- ORC-4: Settings → Orchestration shows per-harness coverage of the orchestration skill (Installed/Missing with one-click install) and the five patterns (hand off, worktree handoff, phased, parallel, split PRs).
- ORC-5: Ship `skills/matrix/matrix-agents/SKILL.md` (13.3) through the canonical skill pack.
- ORC-6: `matrix agents list|wait`, `matrix terminal read|send` keep working on the existing verbs. Remote refs (`build-server:soak`) need XC-3.

**Sessions, broadcast, review batches (SES, BRD)**
- SES-1 (L10.2): the agent-session menu is registered through WS-3 `registerSidebarRowMenu`, and the same menu opens from a tab's ⋯ and from Running. Items, in order: Open in new tab, Open to the side, Rename, Pin, Fork session, Copy resume command, Share read-only link…, then below a line Stop agent, Archive, Delete.
  - A needs-you session puts Open first and Stop before Archive.
  - Archive on a running agent asks before stopping it.
  - Rename and Pin are optimistic.
  - Delete confirms and has a 5 s undo.
  - Fork goes through WS-5 `chats.fork`; Share goes through WS-11. Each item is hidden while its interface is absent.
- SES-2: `agents.sessions.{listArchived, restore, deleteForever}` implement WS-5's `ArchivedKindProvider` for agent sessions.
- BRD-1 (3c.6): select up to 20 agents in Running (or on Canvas through WS-9) and send one note. Delivery depends on the session type: terminal sessions use the send verb; chat-backed sessions use WS-5 queue/steer. Each reply lands in that agent's own tab. Failures are listed per agent, and the note is never reported as "sent to all" when it was not. The request carries `clientRequestId`. Each recipient's row moves `pending → sending → delivered | failed`, and `sending` is committed before the send. A retry re-sends automatically only to `pending` and `failed` recipients. A recipient left in `sending` (the gateway stopped after the send started but before `delivered` was saved) becomes `uncertain`: it is listed as "May not have arrived" with a deliberate Send again, never resent automatically, because the terminal `send` verb has no receiver-side request key to detect a repeat. So nobody gets the note twice without the owner choosing it.
- BRD-2 (3h.4): collect diff and markdown comments into a review batch and send it to one or more agents. An agent marks a comment addressed with `matrix review addressed <commentId> --commit <sha>` (CLI/MCP). Each comment then shows "addressed by <agent> in <sha>", and the batch header counts "1 of 3 addressed". The diff surfaces belong to WS-5 and WS-9 and call `agents.reviewBatches.add`.

**Cross-computer (XC)**
- XC-1: A child on computer B keeps its parent link on A. B owns the child (single writer); A stores an `agent_remote_children` row. Cards, notices and approvals show in A's parent.
- XC-2: Output streams over the WS-1 relay; files stay on B.
- XC-3: Agent-initiated cross-computer verbs (spawn/read/send/wait) go only through `computerLink`, a WS-4 adapter (`packages/gateway/src/agents/computer-link.ts`) over WS-2 `client.computer(slot)` with the token transport (WS-2 A3). Without it, the picker disables other computers with the reason "Needs cross-computer link".

**Liveness and deadlock (LIV)**
- LIV-1: Every node has `last_progress_at`, updated on status change, screen-hash change or hook event. Every status dot shows its age; data older than 60 s is marked stale.
- LIV-2: The watchdog runs every 5 s, extending the existing supervisor. "Working" with no progress for 10 min creates a Stalled item (Nudge, Interrupt, Open). An unacknowledged needs-you item older than 30 min re-pings once.
- LIV-3: Every wait (`wait`, `wait-children`, approval, decision gate, worktree lease) is an `agent_wait_edges` row with an owner (the waiter) and a lease that each poll renews (TTL 180 s). Expired edges are swept.
- LIV-4: Each edge insert runs a cycle check (DFS, ≤ 4,096 nodes) inside one transaction that first takes `pg_advisory_xact_lock` on the owner's wait graph, so two concurrent inserts (A→B and B→A) cannot both pass the check. A cycle rejects the new wait with `409 wait_cycle` and returns the cycle (names only). Cycles formed implicitly (status-derived) become a Deadlock item that names the cycle, with "Cancel <wait>" and "Stop <agent>".
- LIV-5: A computer offline for more than 5 min creates "Computer reconnecting for N min · agents on it are paused" (Restart, Move agents later; P2).
- LIV-6: Gateway locks are taken in a fixed order (wait graph → space → node → approval → inbox item → event sequence), with no network call, hook await, `computerLink` call, git command or file write inside a lock or transaction. The event-sequence lock is always last and held only for the `agent_events` insert.

**CLI/MCP (CLI)**
- CLI-1: `matrix spawn|children [--tree]|send [--label k=v]|read [--tail N]|wait --until done,blocked,exit,needs-you|notes append|stop`. Options: `--split right|below --tab --space --computer --background --focus --end-with-parent --keep --pin-side`. The existing `matrix shell run|report|wait-children` commands stay as aliases.
- CLI-2: MCP tools `matrix.spawn/children/send/read/wait/notes/stop` (39.5). There is no approve tool. The kernel IPC tools (`agents_*`) and the existing `terminal_*` tools call the same gateway services; `terminal_run` stays as the compatibility alias of `agents_spawn` with `target: tab`.
- CLI-3: `matrix agents race "<task>" --agents a,b,c --on A,B [--pick <h> --save-benchmark]`, plus `matrix agents ls|stop|logs` and `matrix inbox` (list/open only, APR-6). `matrix agents` is a new top-level command next to the existing, unrelated `matrix agent auth`; help text for both names the other.

**Keyboard and accessibility (KBD)**
- KBD-1: Every action is a ⌘K command (registered through WS-3 `registerStudioCommand`) and has a shortcut: Spawn… (⌘D split right, ⇧⌘D split below, ⌘T tab), Start a task (⌘N), jump to child (⌘]), jump to the question (⌘J), next needs-you item (⌘⇧A), approve once (⌘↵), Send to… (⌘⇧↩), Space tree (⌘K only). Conflicts with WS-1/WS-3 bindings are resolved in WS-3's shortcut registry, not here.
- KBD-2: Focus order follows the frames: row → actions → suggested replies. A spawned pane never takes focus (SPN-5). Approving moves focus to the next needs-you item, or back to the list when none is left.
- KBD-3: New needs-you items are announced once through a polite live region ("ux-pass needs you: wants to push"). Status dots have text labels, not colour alone. Contrast follows `@matrix-os/brand` tokens. Pulses and settles are skipped under reduced motion.

## Screen states (quality bar §3)

Every WS-4 screen implements loading, empty, error and offline. Deadlock, stalled-agent, and partial-inbox frames are in section 90 (`3442:238131`, `90.1`–`90.6`).

| Screen | Loading | Empty | Error | Offline / partial |
|---|---|---|---|---|
| Activity (3c.3, 34.4) | cached rows, skeleton after 150 ms | 3c.4 / L6.1 copy, only per INB-5 | "Activity unavailable · Retry" with cached rows kept | INB-5 partial line; stale rows dimmed with age |
| Running (3c.1, 4.3) | cached rows | L6.1 "Nothing running" + New agent | same | computer group dimmed with "Reconnect" (3f.3) |
| Child strip (80.3) | "starting…" card | no strip | card shows "failed to start · Retry" | "build-server unreachable · last seen 2m" |
| Spawn picker (80.1, 80.5) | computer rows with skeleton | — | inline error, picker stays open with inputs kept | offline computers disabled with last-seen; no link → "Needs cross-computer link" |
| Race (5.3b–e) | per-entry "creating worktree…" | — | per-entry failed + Retry | remote entry "reconnecting"; metrics "—" |
| Space / worker tree (80.7, 13.2) | cached tree | "Nothing spawned yet" | Retry | remote subtrees greyed with last-seen |

## Observability

- PostHog events (no prompt text, paths or command text): `agents_inbox_opened`, `agents_inbox_action` (`kind`, `action`, `surface`, `latency_ms`), `agents_approval_decided` (`harness`, `outcome`: applied/stale/expired/resolved_elsewhere), `agents_spawned` (`target`, `initiator`: user/agent, `cross_computer`), `agents_race_created|picked` (`entries`, `has_tests`), `agents_watchdog_stall`, `agents_wait_cycle`.
- Error tracking: every 5xx and every `stale_approval`/`wait_cycle` is captured with the generic code only.
- SLO dashboard "WS-4 Agents": approval apply success rate ≥ 99.5% of non-stale decisions, stream frame p95 < 100 ms, stalled items per 100 runs, zero-cycle-leak (cycles detected vs cycles left open after 5 min must be 0).

## Zero-bug policy

WS-4 follows the program rule: a high bug found in the dev build is fixed within 2 days (low within 7) or marked won't-fix with a reason, and while WS-4 has an open high bug no new WS-4 feature layer is opened for review. Each WS-4 bug fix adds the regression test that failed before the fix.

## UX rules from the quality bar, applied

- **Perceived latency:** the first frame renders from the per-computer cache, and skeletons appear only after 150 ms. Hovering a row prefetches the target pane (WS-1 warm-attach). Spawn inserts a "starting…" card within one frame.
- **Optimistic UI:** approve, dismiss, snooze, pick and stop apply instantly and reconcile on `revision`. On a 409 the user's choice stays visible next to the new server state ("Prompt changed: review again"). Nothing reverts silently.
- **Coyote time:**
  - "Reconnecting" after 800 ms and "Offline" after 5 s.
  - A 5 s undo on dismiss, clearing the chip, stopping a child and closing losing worktrees.
  - The pin-to-side drop zone accepts drops up to 8 px outside its edge.
  - The agent-session menu (SES-1) and the child-card hover menu keep their submenu open through a 300 ms hover-intent overshoot.
  - A computer that misses one inbox fan-out answer keeps its cached rows (dimmed with age) for 5 s before it counts as unreachable in INB-5.
- **Hitstop:** a 70 ms settle and one accent pulse on approve and on pick winner only. Skipped under reduced motion.
- **Graceful degradation:**
  - Unstructured harnesses show Open pane.
  - Without a computer link, spawning works on the same computer only.
  - Unknown cost shows "—".
  - herdr-core or Zellij both work through `TerminalAgentRuntime`.
  - One unreachable computer never blanks the inbox.
- **Progressive disclosure:** picker defaults are background, outlives, recoverable. The race model and test command sit behind "Advanced".
- **Information scent:** every row, card and chip shows status, computer, age and counts. "Children · 5" gives its breakdown ("2 running · 1 needs you · 2 finished").
- **Liveness and deadlock freedom:** LIV-1..6. Every wait has a timeout and an owner.
- **Linearizability:**
  - One writer per computer, with revision-checked writes.
  - Every view reads one ordered stream per computer (`agent_events.seq`). Sequence order equals commit order (see Data model), so a reader at cursor N never misses an event that commits later with a smaller seq.
  - Approvals apply exactly once (APR-3).
  - Optimistic client state reconciles only against stream events or responses with a newer `revision`; an older event never overwrites newer local state.
- **Vacuous truth:**
  - INB-5, RAC-3, RAC-5 and RAC-9 apply.
  - "Pick winner" stays disabled until an entry has finished with tests run, or the user confirms "No tests ran".
  - Zero children means no strip.
  - Test lanes assert that at least one test executed.

## Data model (gateway owner Postgres, Kysely)

The `bootstrapAgentsDatabase(db)` runner copies the notifications pattern (`notifications/schema.ts:57-96`): an advisory lock, an `agents_schema_migrations` ledger, and additive versions only, so the previous host bundle keeps working. Stacks A, B and C land in parallel, so the runner applies **every missing version in ascending order**, not "everything above the max". A bundle that already applied v6 (race, Stack B) still applies v4 when A4 lands later. Each version belongs to exactly one layer (A1 v1, A2 v2, A3 v3, A4 v4, A6 v5, B1 v6, C5 v7).

**Node identity.** `agent_nodes.id` is the text node key `<computerId>:<workspaceId>:<tabId>:<incarnation>`. A2 approvals and A1 inbox targets use the same key before the `agent_nodes` table exists (v3), so no backfill is needed.

**Event order.** `agent_events` is appended last in each writing transaction, after `pg_advisory_xact_lock(<owner events key>)`, so `seq` order equals commit order. The stream hub reads `WHERE seq > :cursor ORDER BY seq`.

| Ver | Table | Key columns |
|---|---|---|
| 1 | `agent_events` | `owner_id, seq bigint identity, type, subject_kind, subject_id, revision, payload jsonb ≤8 KiB, created_at`; idx `(owner_id, seq)` |
| 1 | `agent_inbox_items` | `id uuid, owner_id, source, source_ref ≤160, kind (approval/question/decision/failed/stalled/deadlock/done/info), state (open/resolved/dismissed/expired/snoozed), revision, title ≤80, preview ≤180, computer_id, target jsonb, actions jsonb ≤4, suggested_replies jsonb ≤3×280, read_at, read_device ≤64, snoozed_until, created_at, updated_at, resolved_at`; UNIQUE `(owner_id, source, source_ref)`; upserts use `INSERT … ON CONFLICT (owner_id, source, source_ref) DO UPDATE SET …, revision = agent_inbox_items.revision + 1` (never check-then-insert) |
| 2 | `agent_approvals` | `id, owner_id, node_id, harness, request_id, session_generation, action_summary ≤240, action_digest char(64), options jsonb, state, decision (allow_once/allow_session/allow_project/deny), decided_by, client_request_id, revision, expires_at, decided_at, applied_at`; UNIQUE `(owner_id, client_request_id)`, `(owner_id, node_id, request_id)` |
| 3 | `agent_nodes` | `id text (node key), owner_id, computer_id, workspace_id, tab_id, incarnation, parent_node_id, space_id, name, labels jsonb, harness, template, placement, pin_side, lifetime, keep, first_message jsonb, noted, state (live/finished/removed), exit_code, last_progress_at, created_by (user/agent), display_name, pinned, archived_at, deleted_at, revision, created_at, finished_at`; normal reads filter `deleted_at IS NULL`, and delete filters already-deleted rows; UNIQUE `(owner_id, workspace_id, tab_id, incarnation)` |
| 3 | `agent_spaces`, `agent_remote_children`, `agent_spawn_requests` | space `(id, owner_id, name, project_id, revision, archived_at)`; remote link `(parent_node_id, child_computer_id, child_node_id)`; spawn idempotency `(owner_id, client_request_id) → node_id` |
| 4 | `agent_space_notes` | `id, space_id, author (node or user), text ≤2 KiB, created_at` |
| 5 | `agent_wait_edges` | `id, owner_id, waiter_kind/id, target_kind/id, reason, lease_expires_at`; UNIQUE `(owner_id, waiter, target, reason)` |
| 6 | `agent_races`, `agent_race_entries`, `agent_race_benchmarks` | race `(client_request_id UNIQUE per owner, task ≤8 KiB, base_ref, base_commit, test_command, state, winner_entry_id, revision)`; entry `(harness, model, computer_id, node_id, branch, worktree_id, state, cost_usd null, tokens null, tests_passed null, tests_total null, files_changed, additions, deletions)` |
| 7 | `agent_review_batches`, `agent_review_comments`, `agent_broadcasts` | batch `(id, owner_id, target_node_ids, state, revision)`; broadcast `(id, owner_id, client_request_id UNIQUE per owner, text ≤4 KiB, outcomes jsonb ≤20)`; comment `(id, batch_id, path ≤512, line, body ≤4 KiB, addressed_by_node, addressed_commit char(40), addressed_at)`; ≤ 100 comments per batch |

**Expand → migrate → contract for `~/system/terminal-agents.json`.**
- Expand (v3): import the file once with `ON CONFLICT DO NOTHING`. `TerminalAgentRegistry` gains a Postgres implementation, which becomes the source of truth.
- Migrate: the file is still written after every committed change (async write-to-temp + rename, outside the transaction, never in a request handler's sync path), so an older bundle reads current facts. A failed file write is logged and retried on the next change; Postgres stays the source of truth.
- Contract (plan C6, at least one stable release later): stop writing the file and delete the file implementation.

Every write of two or more rows is one transaction that also appends its `agent_events` row.

## Contracts

- **Zod:** `@matrix-os/contracts/agents-orchestration` (subpath export), with `inbox.ts`, `approvals.ts`, `spawn.ts`, `race.ts`, `stream.ts`, `wait-graph.ts`, `sessions.ts`, `review.ts`. Action endpoints use discriminated unions keyed by `type` (no generic payload record cast in services). Path params use the `SAFE_SLUG`/uuid/node-key schemas; query params (`cursor` opaque ≤256 chars, `limit` 1–100, `filter` enum, `tree` boolean) are validated at the route boundary.
- **OpenAPI:** registered through WS-2's route registry.
  - `GET /api/agents/inbox`, `POST /api/agents/inbox/:itemId/actions`, `POST /api/agents/inbox/read`
  - `POST /api/agents/approvals` and `GET /api/agents/approvals/:id/await` (local token only); `POST /api/agents/approvals/:id/decision`; `POST /api/agents/approvals/:id/applied` (local token)
  - `POST /api/agents/spawn`, `GET /api/agents/nodes/:id/children?tree=1`, `POST /api/agents/nodes/:id/stop`, `POST /api/agents/nodes/:id/send`
  - `POST /api/agents/spaces`, `GET /api/agents/spaces/:id/tree`, `GET|POST /api/agents/spaces/:id/notes`
  - `POST /api/agents/ask`, `POST /api/agents/handoffs`, `GET /api/agents/wait-graph`, `GET /api/agents/inbox/counts`
  - `GET /api/agents/sessions/archived`, `POST /api/agents/sessions/:id/{rename,pin,archive,restore,stop}`, `DELETE /api/agents/sessions/:id`
  - `POST /api/agents/broadcasts`; `POST /api/agents/review-batches`, `POST /api/agents/review-batches/:id/{comments,send}`, `POST /api/agents/review-comments/:id/addressed`
  - `POST /api/agents/races`, `GET /api/agents/races`, `GET /api/agents/races/:id`, `GET /api/agents/races/:id/diff`, `POST /api/agents/races/:id/{pick,cancel,benchmark}`, `POST /api/agents/benchmarks/:id/rerun`
  - `WS /ws/agents/stream?after=<seq>` (WS-2 S5 cursor convention)
- **SDK (`@matrix-os/client`):** `agents.inbox.{list,counts,act,markRead}`, `agents.sessions.{listArchived,restore,deleteForever,rename,pin,archive,stop}`, `agents.broadcast`, `agents.reviewBatches.{create,add,send,markAddressed}`, `agents.approvals.{get,decide}`, `agents.spawn`, `agents.nodes.{children,stop,send,read,wait}`, `agents.spaces.{create,tree,notes.list,notes.append}`, `agents.races.{create,list,get,diff,pick,cancel,saveBenchmark}`, `agents.benchmarks.rerun`, `agents.ask`, `agents.waitGraph.get`, `agents.stream.subscribe({ after })`, a thin wrapper over `client.computer(slot).subscribe("agents.stream", { after })` that resumes on reconnect and handles `resync_required` (S5).
- **Stream frames:** `resync_required` (WS-2 S5; there is no other recovery frame), `heartbeat` (5 s), `event{seq, type}` where type is one of:
  - `inbox.item.upserted`, `inbox.item.resolved`
  - `approval.requested`, `approval.decided`, `approval.applied`, `approval.expired`
  - `node.spawned`, `node.status`, `node.finished`, `node.removed`
  - `space.notes.appended`, `race.entry.progress`, `race.state`, `waitgraph.cycle`, `watchdog.stall`, `handoff`, `decision.requested`
- **Kernel IPC tools** (bound at registration): `agents_spawn`, `agents_children`, `agents_wait`, `agents_notes`, `agents_ask`.

## Security architecture

| Route group | Principal | bodyLimit | Notes |
|---|---|---|---|
| inbox read/act, approval decision, race pick/cancel/benchmark, benchmark rerun, spaces create, sessions rename/pin/archive/restore/delete, broadcasts, review batches | Owner via request-principal helpers (never `getUserIdFromContext`) | 16 KiB (races 32 KiB) | Approval `decision` requires a human principal (APR-6); the other actions also reject local-token and agent principals (403) |
| race create (`POST /races`) | Owner, or local terminal token for a coordinator agent | 32 KiB | An agent-created race counts against the owner's race cap and its `testCommand` follows the runner rules below |
| `review-comments/:id/addressed` | Local terminal token for a node that is a target of the batch, or owner | 4 KiB | An agent can mark only comments sent to itself |
| spawn, children, send, read, wait, notes, ask, handoff, approvals register/await/applied | Owner or local terminal token (loopback, spec 2692; add to `LOCAL_ROUTES`) | 16 KiB; notes 8 KiB | Caller identity comes from `TerminalCallerSchema`; a child can only act as itself |
| `/ws/agents/stream` | Owner, browser query token (add to `auth.ts` `WS_QUERY_TOKEN_PATHS`, :118) | 4 KiB per client frame | Client frames (`ack`, `resume{cursor}`) validated with bounded Zod schemas after JSON parse; auth and subscription setup are awaited before the first `snapshot`/`event` frame, and failures send a generic error then close |
| Cross-computer | `computerLink` (WS-4 adapter) over a WS-2 owner-scoped access JWT (token transport, 5-minute lifetime) | per verb | The remote gateway re-authorizes; revocation takes effect in under 60 s |
| DELETE and DELETE-like (session delete, stop, clear chip) | Owner | 1 KiB | `bodyLimit` applies even though the body is ignored |

Preview and collaboration principals get 404 (the terminal owner gate pattern, `terminal-agent/routes.ts`).

- **Input validation:** `cwd` is resolved with `resolveWithinHome`; worktree paths come only from `worktree-manager.ts` (`managedWorktreePath`), never from input; labels use the existing `TerminalLabelsSchema`; branch names are built server-side from the race id and a harness enum, never from free text; review comment `path` must be repo-relative (no `..`, no absolute paths).
- **Test runner:** `testCommand` is stored per project and parsed into argv (≤ 32 args, each ≤ 512 chars, no shell, no `&&`/pipes interpreted). It runs inside the entry's worktree with a 15 min timeout, a 1 MiB output cap and an **allowlisted environment** (`PATH`, `HOME`, `LANG`, `CI=1`, `NODE_ENV=test`): gateway secrets (`UPGRADE_TOKEN`, database URLs, provider keys, the local terminal token) are never inherited. It runs in the same resource-limited slice as terminal tabs (WS-1), not in the gateway's. The process tree is killed on timeout, cancel or shutdown.
- **Credential handling:** the local terminal token stays in its 0600 file (`~/.cache/matrix/terminal-agent.token`) and is sent only as a header over loopback; browser stream tokens go in the query string only for the WS upgrade and are redacted from logs; `computerLink` tickets are short-lived and never stored in `agent_*` tables, events or inbox payloads. No secret is ever placed in an event payload, preview or notification.
- **SSRF:** WS-4 makes no server-side fetch of a user-controlled URL. Cross-computer calls go only through `computerLink` to registered computers; there is no URL input. If a later layer adds one, it must follow the repo SSRF rules.
- **Third-party data flow:** push previews (≤ 180 chars) go through the existing ENG-363 push providers; the preview omits command text for approvals ("ux-pass wants to run a command"), so command lines never leave the computer through push.
- **Errors:** responses carry generic codes (`not_found`, `stale_approval`, `wait_cycle`, `rate_limited`, `unavailable`, `forbidden`, `payload_too_large`). Services throw typed `AgentsError`s and one mapper turns them into responses; no raw `Response` is thrown. Missing dependencies (no database, no runtime, flag misconfigured) return 503 `unavailable`, never 404. Harness output, paths, Zod issues and Postgres errors stay in server logs. Client stores show only allowlisted codes mapped to copy; anything else becomes "Something went wrong · Retry".
- **Untrusted text:** text from agents (previews, reports, notes) is treated as untrusted. It renders as text only, and the envelope tag is sanitized (`sanitizeTag`). It can never create actions: actions come from the source type.

## Integration wiring

- **Startup:** `packages/gateway/src/agents/services.ts` `createAgentOrchestrationServices({db, terminalAgents, threads, notificationRouter, worktrees, aiUsage, computerLink?, inboxSources[], now})`. It runs `bootstrapAgentsDatabase`, imports the JSON registry, starts the watchdog (which replaces `startTerminalAgentSupervisor`), then returns `{routes, streamHub, kernelTools, close}`. It is mounted by `mountAgentOrchestration(app, services)` in `server/agents-routes.ts`, called from one line in `server.ts`. `close()` runs in the process-shutdown path, before the owner database is destroyed: stop accepting stream subscribers, send `shutdown` frames and clear the subscriber registry, stop the watchdog and its timers, resolve held approval awaits and waits as timeouts (the bridge then falls back per APR-4), kill running test processes, then release Kysely only if it created it (it never ends the shared owner pool).
- **Wiring details:**
  - `terminal-agent/services.ts:78` stops calling `startTerminalAgentSupervisor` when the agents services are present; the watchdog calls the same `agents.supervise()` pass, so there is one supervision loop, never two.
  - Kernel IPC tools are built from `services.kernelTools` and spread once in `packages/kernel/src/ipc-server.ts`; each tool resolves its gateway client at registration and registration fails loudly if it is missing. No `globalThis`.
  - `packages/ui/package.json` gets an `./agents` subpath export (the `./terminal-agents` pattern) instead of growing `src/index.ts`. `shell/src/app/globals.css` and `desktop/src/renderer/src/design/index.css` each get one `@source "…/packages/ui/src/agents"` line, or Tailwind drops the new classes.
  - Config: caps and the env capability `MATRIX_STUDIO_V2_AGENTS` come from env through `agents/flags.ts`, read once at startup; the feature switch itself is evaluated per request by WS-2 `featureGate` (see Flags); `computerLink` and `inboxSources[]` are injected, never imported.
- **Flags:** every route and the stream pass WS-2 `featureGate("studio_v2_agents")`, whose first check is the env capability `MATRIX_STUDIO_V2_AGENTS=1` (the host kill switch) and whose second is the PostHog flags `studio_v2` and `studio_v2_agents`; the feature is on only when both allow it (env capability AND flag, failing closed on a cold start). When the gate is off, routes return 503 `unavailable`, the stream closes and data is kept. Clients read the same flags through `client.flags.get`. Rollback is a flag flip.
- **Consumes:**
  - WS-2: `@matrix-os/client` core, `defineApiRoute`, dot-form scopes `agents.read|write|approve` (`agents.approve` is human-only), `PUBLIC_API_BINDINGS` lines (MCP tools and CLI commands are generated by WS-2).
  - WS-1: `TerminalAgentRuntime` over herdr-core/Zellij, `terminals.run|children|wait|send|read` (X1-X3), and the warm-attach manager `prefetch(ref)`; cross-computer verbs go through WS-2 `client.computer(slot)` (token transport), never gateway-to-gateway (2780 interfaces.md).
  - WS-3: `client.computers.list()` and the computers store connection state (`useStudioComputers`), plus the WS-3 computer-health `InboxSource`, `useStudioComputers`/`clientFor(id)`/`ComputerPicker`, `registerRailItem`, `studio.openTab` (placement, focus), `registerStudioCommand` (⌘K), `registerTabSurface`, `registerSidebarRowMenu`, `registerStatusSegment`, `packages/ui` primitives.
  - WS-5: the chat attention `InboxSource`, the composer slot for RAC-9, queue/steer for BRD-1, `chats.fork`, and `ArchivedKindProvider`.
  - WS-6: items with source `rabbit` (`rabbit.needs_you`) and `RabbitGallery`, mounted in the Rabbits tab.
  - WS-15: `accountPool.choices(harness)`.
  - 2781: `policy.explain(action)`, optional; the "Policy: …" line is hidden when it is absent.
  - ENG-363: `notification_events` gets one migration (next free version after 6) that adds `agent_item_id uuid`, widens the source CHECK to `canonical_chat|bot|coding_agent|agents`, and replaces the target CHECK so `agents` rows need `agent_item_id` and nothing else. Widening keeps older bundles' writes valid. Kinds map `approval→approval` and `question|decision|stalled|deadlock→question`, so the kind CHECK is unchanged.
- **Produces:**
  - The contracts, SDK, stream and CLI/MCP listed above.
  - UI (subpath `@matrix-os/ui/agents`): `AgentsPage, ActivityInbox, ApprovalCard, AgentToastCard, ChildCardStrip, SpawnPicker, SpaceTree, WorkerTree, RaceView, RaceCompareDiffs, PickWinnerDialog, RaceLauncher, OrchestrationSettings`, built only from `packages/ui` primitives and `@matrix-os/brand` tokens.
  - The `InboxSource` interface `{source, list(cursor), subscribe(onChange)}` and `ActivityInboxItemSchema`, used by WS-5, WS-6, WS-11 and WS-17.
  - `agents.inbox.counts` for WS-3's rail dot and status segment.
  - `agents.waitGraph.register(edge)` for WS-6 rabbit waits.
  - Race benchmark scores for WS-6 `eval_score`.
  - `WorkerTree` for WS-6 (34.7) and WS-11.

## Failure modes

- **Gateway crash:** Postgres holds all state. Pending approvals survive. After a restart the hook's await reconnects within hold, or falls back per APR-4. The watchdog resumes from `last_progress_at`. Race entries left `pending` by a crash between the race commit and worktree creation are reconciled at startup (worktree exists → `running`; missing → `failed` with Retry).
- **Concurrent decisions:** CAS (APR-3). Double-submits and post-crash retries with the same `clientRequestId` return the stored result with `replayed: true` (APR-8).
- **Decision then crash before apply:** an approval in `decided` with no `applied` within the hold is returned again on the next `await`; the bridge applies at most once because the hook process for that `requestId` is the only consumer, and `applied` is CAS-guarded.
- **Concurrent waits:** LIV-4's per-owner advisory lock serialises edge inserts; lease renewal is a single `UPDATE … SET lease_expires_at` by edge id.
- **Broadcast partial failure:** each recipient is marked `sending` before its send and `delivered` or `failed` after it (BRD-1). A retry with the same `clientRequestId` skips `delivered` recipients, resends `failed` ones, and turns any left in `sending` by a crash into `uncertain`, which waits for a deliberate Send again.
- **Stream send failure:** each per-subscriber send is isolated; a failed send is logged and that subscriber is evicted after the broadcast loop.
- **Spawn retries:** the `agent_spawn_requests` row makes them idempotent. A failed register terminates the tab, which keeps the existing behaviour (`agents.ts` run cleanup).
- **Stream gaps:** if the `after` cursor is older than the retained log, the server sends one `resync_required` frame (S5); the client refetches the inbox and nodes, then resumes from the snapshot's `seq`. A subscriber backlog over 1 MiB triggers the same.
- **Partial cross-computer failure:** B unreachable means A's card shows "build-server unreachable · last seen 2m". The parent never ends B's child unless `end_with_parent` and B confirms.
- **Race worktree creation fails for one entry:** that entry shows `failed` with a retry. Others continue. A race with fewer than 2 live entries cannot pick.
- **Timeouts:**
  - External or cross-computer calls: 10 s.
  - Test command: 15 min.
  - Diff: 10 s.
  - Approval hold: 120 s; expiry 30 min.
  - Decision gate: 24 h.
  - Waits: 90 s per poll; approval awaits 60 s per poll.
  - Inbox fan-out per computer (client): 10 s.

## Resource management

- Per owner:
  - stream subscribers ≤ 64, swept by `lastTouched` (60 s);
  - `agent_events` kept 7 days or 100k rows, whichever is smaller;
  - resolved inbox rows swept after 30 days;
  - pending approvals ≤ 256;
  - wait edges ≤ 4,096;
  - races: 3 concurrent, ≤ 4 entries each;
  - held approval awaits ≤ 256 (one per pending approval), each with its own abort signal;
  - open inbox items: soft cap 2,000 (above it the oldest `done`/`info` auto-resolve); hard cap 5,000, above which source upserts are rejected with `rate_limited`, logged, and one pinned "Too many open items" item is shown. Needs-you items are never auto-resolved.
- Spawn is rate-limited (per parent 10/min, burst 20; per owner 60/min), not count-capped (repo rule). Tree depth is ≤ 4 to stop fork loops. Rate-limit buckets live in an LRU map capped at 4,096 keys, idle buckets expire after 10 min, and the map is cleared on close.
- Diffs: ≤ 500 files and ≤ 2 MiB per entry response, paginated by file.
- Watchdog in-memory maps are capped at 1,024 (the existing supervisor pattern) and cleared on close; eviction removes every related entry (progress hash, re-ping marker, timers) for that node.
- Client: the inbox store keeps at most 1,000 rows per computer (paged), and the per-computer stream cursor map is bounded by the computer list.
- Losing worktrees are removed after the undo window; branches are deleted after 7 days with a tombstone event.
- Notes are capped per MSG-3.

## Performance budgets (CI)

| Budget | Test |
|---|---|
| Approve, spawn-picker open, inbox filter: input-to-paint < 50 ms | `tests/e2e/agents/interaction-timing.spec.ts` (Event Timing API, Electron + Web) |
| Agents page and tab switch < 100 ms warm | same |
| 1,000-row inbox and 10k-node Running list at 60 fps (virtualised) | `tests/perf/agents/inbox-scroll.perf.test.tsx` (commit < 16 ms per frame) |
| Source change → stream frame p95 < 100 ms (gateway in-process) | `tests/perf/agents/stream-latency.perf.test.ts` |
| Cycle check, 4,096 nodes, < 5 ms | `tests/perf/agents/wait-graph.perf.test.ts` |
| Child card visible ≤ 1 s after spawn returns | `tests/e2e/agents/spawn.spec.ts` |
| Spawn "starting…" card within one frame (< 16 ms) of the click | `tests/e2e/agents/interaction-timing.spec.ts` |
| No layout shift from toasts, child strip growth or inbox updates (CLS = 0 on these regions) | same, `layout-shift` entries |

Lanes: `tests/perf/agents/**` run in a required `Agents Perf` CI job (selected when WS-4 paths change) on the dedicated CI runner, with the budget as a hard assertion and a fixed warm-up; the Playwright specs run in the existing e2e lane on Web Desktop and in the Electron lane. Every lane fails on zero collected tests or skips.

## Surface matrix

| Surface | UI | Behavior | State/recovery | Automated tests | Real evidence |
|---|---|---|---|---|---|
| Electron Desktop (visual reference) | Studio rail Agents page, inbox, spawn picker, child strip, race, space tree; toasts through sonner `Toaster` | full | stream cursor resume, cached first frame | Playwright Electron lane: every acceptance journey | screenshots + recording per layer on the Mac |
| Web Desktop | built-in `__agents__` in `Desktop.tsx`, top-bar inbox, toasts through `ShellNotificationStack` | full | same | Playwright Web lane: every acceptance journey | preview VPS captures per layer |
| Web Canvas | `__agents__` in `canvas/CanvasWindow.tsx` (never falls through to `AppViewer`); BRD-1 Canvas multi-select when WS-9 provides it | full | Canvas geometry kept per its namespace | Playwright Web lane: journeys 1, 3, 9, 11 on Canvas | preview VPS captures per layer |
| Web Mobile | WS-17 renders inbox list, approve/deny, decision answer, child cards, race read-only, using this SDK | inbox, approvals, decisions | same stream | WS-17 mobile-web lane: journeys 3, 4, 11, 14 | WS-17 captures |
| Native Mobile | WS-17 native screens plus push (33.2) | inbox, approvals, decisions | same stream, push deep link to the item | WS-17 device lane: journeys 3, 4, 14 | real-device recording |

**Proposed parity exception (needs Hamed, open question 2):** Web Mobile and Native Mobile have no spawn picker, no race launch, no compare diffs and no broadcast in v1. Rationale: those flows need a pointer, multi-pane layout and a terminal; phones get read-only race and tree views plus every needs-you action. Web Desktop and Electron Desktop have no exceptions; Web Canvas has none beyond chrome.

## Acceptance (journey e2e; Playwright on Web Desktop + Electron, real gateway + Postgres + terminal runtime, deterministic fake harness `tests/fixtures/agents/fake-harness.mjs` emitting real hooks)

1. Spawn split from the picker; focus stays (80.1, 80.2).
2. Three children, one finishes, the chip folds and undo works (80.3).
3. A child's permission is approved in the parent; the child continues; the inbox and toast clear on both surfaces (80.4, 3c.2, 34.4, 5.4).
4. Concurrent approve from two clients: one applies, the other shows "Already answered" (6.9). The CLI token and a local-token caller get 403 on `decision` (APR-6).
4b. Gateway restart while an approval is held: the hook re-awaits and the decision applies once; with the restart past the hold, "Answer in the pane" (APR-4).
5. Hold expiry leads to "Answer in the pane" (APR-4).
6. Cross-computer spawn on two preview gateways (80.5, 13.5).
7. Send to a child and append notes (80.6).
8. Space tree (80.7) and worker tree (13.2).
9. Race of 3, metrics shown, compare diffs, keep one, exactly one race branch per entry left in the worktree list (5.3b–e, 39.3).
10. Benchmark save and rerun (5.3d).
11. Inbox empty: all computers reachable, then one unreachable (3c.4, L6.1, INB-5).
12. A↔B wait cycle is rejected; implicit cycle leads to a Deadlock item (LIV-4).
13. Stall at fake clock +10 min leads to a Stalled item (LIV-2).
14. Decision gate pick (13.6).
15. Swarm inline reply (5.2).
16. CLI parity script (39.5).
17. Agent-session menu order for a needs-you session; Archive of a running agent asks first; Delete undo works (L10.2).
18. Broadcast to 3 agents with one unreachable: two delivered, one listed as failed (3c.6).
19. Review batch: 3 comments sent, the agent marks one addressed, and the header shows "1 of 3" with the commit (3h.4).

## Dead code removed

- `packages/gateway/src/review-control.ts` and `tests/gateway/review-control.test.ts`: zero production importers (grep over packages, shell and desktop).
- `packages/ui/src/desktop-agent-inbox.tsx`, `agent-inbox-model.ts`, `agent-inbox-pill-style.ts` and their tests (`tests/desktop/desktop-agent-inbox.test.tsx`, `tests/shell/web-agent-inbox.test.tsx`, `tests/ui/agent-inbox-model.test.ts`), after `ActivityInbox` replaces them in both top bars. `threadPlacement` moves to `ui/src/agents/thread-placement.ts` in A1 and `agent-inbox-model.ts` re-exports it, so there is one implementation throughout; `formatInboxTime` and the pill style move the same way for `chat/ProjectConversationList.tsx`. The two `@source` lines for `desktop-agent-inbox.tsx` are removed with the file. Retained coverage is recorded in the PR.
- The 30 s `loadActivity` polling in `WebDesktopControls.tsx` and `DesktopModeControls.tsx`.
- The file implementation of `TerminalAgentRegistry` (contract phase).

## Risks and open questions for Hamed

1. ~~Figma has no frames for the Deadlock, Stalled and "caught up on 3 of 4" states. Add them in the next pass?~~ **Resolved (2026-12-08):** Added in section **90 · Agents states** (`3442:238131`) in Light & Studio Dark with plush `Mascot/Rabbit 3D` art: `90.1`/`90.2` Deadlock (`3442:238135`, `3442:238423`), `90.3`/`90.4` Stalled (`3442:238533`, `3442:238802`), `90.5`/`90.6` Partial inbox (`3442:238902`, `3442:239149`).
2. Approve the mobile parity exception (no spawn and no race launch on phones in v1).
3. Codex hooks: does `PermissionRequest` in `hooks.json` honour a returned decision? It needs a spike. Without it, Codex terminals are observe-only, while Codex chat threads keep app-server approvals.
4. Coordinator auto-approval (13.3: "unless orchestration allows"): keep it human-only in v1?
5. "Space" vs WS-3 tabs: a WS-4 space is a named orchestration group. Its tab group comes from `studio.openTab` (placement, focus). This needs the coordinator to confirm against WS-3.
6. Losing race branches: is 7-day retention then deletion acceptable?
7. Ownership of `terminal-agent/{agents,registry,supervisor,agent-routes}.ts` moves to WS-4, while WS-1 keeps verbs, events and routes. The coordinator must confirm.
8. Risk: "Merge the best parts" (RAC-7) is hard. It ships last (B4) and can slip without blocking the race.
9. 26.3 "Factory · merge cards with one-tap approve" and 40.2 release approval steps are merge/release approvals, not agent-prompt approvals. Do they flow into the Activity inbox as WS-4 items (source owned by WS-11/WS-9), or stay in their own surfaces?
10. Channel approvals (31.3, 41.3 WhatsApp links, 81.16 Telegram): may a linked messaging identity count as a human principal for `decision`, and with what step-up (for example a signed one-time link that expires with the approval)? Until decided, channel cards offer "Open in Matrix" only.
11. `notifications/events-schema.ts`/`schema.ts`: the program links ENG-363 to WS-4, but WS-5 (chat attention) and WS-6 (rabbits) may also add sources there. The coordinator must reserve one ledger version per workstream so their migrations do not collide.
12. Approving from the CLI: the CLI login token is readable by agents in the same home, so v1 gives `matrix inbox` no approve verb. Is that acceptable, or should CLI approval require a device-bound step-up (passkey)?



## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Renamed (consumed):** scopes are dot form (`agents.read|write|approve`); MCP tools and CLI commands are generated by WS-2 from `PUBLIC_API_BINDINGS` (no `registerMcpTool`); computer health is the WS-3 computers store state plus its computer-health `InboxSource` (there is no `computers.health` event); warm attach is WS-1's `prefetch(ref)`.
- **`computerLink`:** a WS-4 adapter (`packages/gateway/src/agents/computer-link.ts`) over WS-2 `client.computer(slot)` with the token transport. C1/C3 now wait on WS-2 A3 (Wave 1), not on WS-1.
- **Added to Produces:** internal `ApprovalDecisionPort.decide({ approvalId, revision, decision, actionDigest, sessionGeneration, clientRequestId, actor: { kind: "human", via: "studio" | "mobile_action" | "channel_link" | "voice" } }) → { outcome, revision, decidedAt, replayed }` (APR-8), the single writer for agent approvals (A2; WS-13 C5, WS-14 B4, WS-17 B1); `HarnessLimitSignal` emission, `session.turnBoundary`, `spawn.queued` and `agents.sessions.pause|resume` (A6; WS-15 E4–E6, F1); `ActivityInboxItemSchema.source` is an open registered set (`chat`, `rabbit`, `computer`, `store`, `files_jobs`, `access_requests`, `discovery`, `messaging`) with kinds namespaced by source (WS-8 used to call this `inbox.items.upsert`; WS-12's four kinds are `discovery.*`).
- **Not produced in v1:** `approvals.policy` / `policy.explain` / `matrix policy` (the "Policy: …" line stays hidden), session move (M2.8), always-allow (open question 10).
- **Ownership (Q7, Q11 answered):** WS-4 owns `gateway/src/terminal-agent/**` except WS-1's `status-source.ts` and `events.ts`, plus `gateway/src/shell/agent-session-bridge{-cli,s}.ts`. CLI files are WS-2's (plan updated). `gateway/src/notifications/**` is coordinator-owned with reserved migration versions (WS-4 first).
- **Q5 answered:** a space is a WS-4 orchestration group; its tab group opens through WS-3 `studio.openTab` with `placement` and `focus`, both already in 2781 §7.
- **Waves:** A3's account row stays hidden until WS-15 E2 (Wave 2); A5's share entry stays hidden until WS-11 B1 (Wave 2).

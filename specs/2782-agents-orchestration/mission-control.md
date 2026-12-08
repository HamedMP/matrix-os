# 2782 addendum: Swarm mission control (Studio v2, WS-4)

Status: Draft · Owner: Hamed · Tickets: [ENG-760](https://linear.app/matrix-os/issue/ENG-760) (WS-4), ENG-756 (program) · Design: Figma `USFVlYYFZ3WKJBAzFZSceC`, Studio page `3026:2`, section **85 · Swarm mission control** (`3313:213851`) and band **82 · Mobile · M17 Mission control** (`3325:219382`). Node ids are listed in "Figma frames".

Running the 17-workstream Studio v2 build swarm on 2026-12-08 showed what Matrix's own agent management lacks. This addendum adds seven pieces to WS-4 (spec 2782). It does not redesign the inbox, approvals, spawn, tree or race that 2782 already specifies; it extends them.

## Goal and users

An owner runs many agents on several harnesses and computers as one program, and steps in only when something needs them. At a glance they can see:
- which goals are on track, stalled or failed;
- what each agent spawned;
- what finished but nobody picked up;
- how much usage is left on each account;
- which computer is overloaded.

Repeated harmless prompts become standing rules, so the owner is not asked the same question twenty times. Work survives a provider limit by moving to another harness.

Users: individual developers running multi-agent projects (J3 Orchestrate, J4 Monitor). This works for any multi-agent project, not just ours. Teams reuse it later through WS-11's worker tree.

**Done when:** every journey under "Acceptance" passes on the surfaces marked for it. In addition:
- a stalled or finished-but-unread child is visible within 60 s;
- a hard-deny command never runs without a human tapping Approve once;
- a standing rule never approves a command its kind does not cover.

## Decisions (Hamed, 2026-12-08)

| # | Decision | Effect |
|---|---|---|
| MC-D1 | **Standing permission rules for an agent or a project.** From an approval card, "Always allow…" creates a rule for **this agent** or for **every agent in this project**. A rule matches a **server-classified command kind**, optionally narrowed by an argv prefix (never a regex). All rules sit in one list. They are revocable and audited, and expire after 30 days unused. | Amends open question 10 ("no always-allow in v1") for structured terminal-agent approvals. Browser routines keep BU-D4. |
| MC-D1a | **Hard denies: approve once only.** Push to main or master, merge a PR, force-push, deploy/publish/release, kill processes by pattern, change secrets or credentials, and spend money can never become a rule. The card offers only **Approve once** and **Deny**, with no "for this chat". | `hard_deny` kinds; the approval `options` exclude `allow_session` and rule creation. |
| MC-D2 | **Move to another harness: manual, plus pool policy.** Every agent has a Move action. When WS-15's pool policy for a harness says **Hand off**, the move happens automatically at the limit. The move keeps the same worktree, branch, brief, status file, labels and children, and carries a handoff summary. The old session stops only after the new one is running, and stays resumable for 7 days. | Replaces "session move (M2.8): not produced in v1" (2782 reconciliation). |
| MC-D3 | **The program board lives in Agents › Board.** Agents tabs become Running · Board · Rabbits · Activity. A program is a WS-4 space; each board row is a goal inside it. | New Board tab; no new rail item. |
| MC-D4 | **Finished results reach the parent at its next idle turn.** A finished child's result is queued and typed into the parent as `◆ From <child>` when the parent goes idle, so it never interrupts a turn. Failures and needs-you items are delivered at once. The result also appears on the Board and in Activity. If the parent has ended, the result goes to Needs you. | New result-delivery queue; extends the supervisor's blocked/exited notes. |
| MC-D5 | **GitHub data comes from `gh` on the computer.** PR, review score, CI and findings are read with a fixed, read-only `gh api graphql` query on the computer that holds the goal's repo, using the gh login the agents already use. The gateway never reads the token. When gh is not logged in, the board shows "Connect GitHub" and `—`. | No platform GitHub dependency in v1. |

Everything else in open question 10 still holds: approvals stay human-only and there is no coordinator auto-approve. A rule is a standing human decision, and the server matcher applies it (see "Approval matching").

## What exists today (2782 at `hamed/studio-v2-program`, WS-4 branch `hamed/ws4-agents`)

| Fact | Where | Gap this addendum fills |
|---|---|---|
| Inbox items with kinds approval/question/decision/failed/stalled/deadlock/done/info | 2782 INB-1..12, `agent_inbox_items` | No `auth`, `out_of_usage` or `maybe_input` kinds; no false-alarm handling |
| Structured approvals, digest-bound, human-only, `ApprovalDecisionPort` | APR-1..8 | No standing rules; no hard-deny list |
| Parent/child tree, child cards, finished chip, supervisor notes | SPN-6..9, `agents.ts:420 supervise()` | Finished results are not routed; a "finished, not picked up" state is missing |
| Watchdog stalls, wait-graph deadlocks, `HarnessLimitSignal`, `session.turnBoundary`, `agents.sessions.pause|resume` | LIV-1..6, A6 | Signals exist but nothing moves the agent |
| Spaces (orchestration groups) | SPN-9, `agent_spaces` | No goals, layers, PR or QA state |
| Usage, account pool, limit policy (Ask / Switch account / Hand off), `system.capacity` | WS-15 LC-16..18 | No per-agent view in Agents, no fleet strip, no heavy-job queue |

## Relation to J2, J3, J4 and section 80

Section 85 reuses what J2, J3, J4 and section 80 already define. It adds only what is new.

| Existing (frame) | What 85 does with it |
|---|---|
| J2 race 5.3b–e (RAC-1..9) | Unchanged. A race is one way to build a goal's layer; the Board shows the race's branch, PR and tests in that goal's row. Race metrics (time, cost, tests per racer) stay in the race view. |
| J3 13.2 coordinator worker tree, 80.7 space tree (SPN-9, ORC-1) | **Reused as is.** 85.3 is a copy of 13.2. It adds only three things: children on other harnesses, the `finished · not picked up` state, and result-delivery entries in 13.2's coordinator log. No second tree view. |
| J3 13.5 across computers, 13.6 handoffs + decision gate (ORC-2, ORC-3, XC-1) | Unchanged. An ORC-2 handoff passes work to **another agent**. Move (MC-4) keeps **the same agent** (same lineage, worktree, rules) on another harness or account. Decision gates surface as Needs-you `question` items. |
| 80.3 child cards + finished chip, 80.4 approve in the parent (SPN-6..8) | **Reused.** Child cards are `Studio/Terminal card`, which gets one new variant, `Status=finished-unread`. The finished chip and approve-in-parent are unchanged. |
| J4 5.2 swarm overview, 3c.1 Running (INB-7, INB-8) | Unchanged. The fleet strip sits above Running and adds computer load and usage left per provider. 5.2 stays the per-computer overview. |
| J4 34.4 / 3c.3 Activity inbox, 6.9 bound approvals (INB-1..11, APR) | **Reused.** The 34.4 row becomes a real component, `Agents/Inbox row`, with the same layout and three new kinds (`auth`, `out_of_usage`, `maybe_input`). Phones reuse `M/Inbox row`, which gets the variants Sign-in, Out of usage, Stalled and Maybe. |

**New in 85:**
- the Board tab: goals × layers, PRs, review, CI, findings and QA, over days;
- the `finished · not picked up` state, on cross-harness children;
- result routing at the parent's idle turn;
- the fleet strip, usage per provider, and Move to another harness;
- standing permission rules with hard denies;
- machine load and the heavy-job queue;
- the agent block model (`block-model.md`, frames 85.14–85.18, M17.6–M17.8).

## The seven pieces

### MC-1 Program board (85.1, 85.2, 85.12, 85.13)

- **MC-1.1** Agents › Board lists the programs (spaces with at least one goal; a Select switches between them). Each goal is one `Mission/Board row` with these columns:
  - goal name, status, agent count, stack and computers;
  - spec;
  - layers done out of planned (a bar plus "3 of 5 layers");
  - PR stack: top PR number, review score `n/5`, CI ✓/✗/running, merged count;
  - open findings by severity (`1 P1 · 2 P2`);
  - visual QA (pass/fail/—);
  - last activity.
- **MC-1.2** Row state is derived on the server, not in the renderer:
  - `failed`: CI failed on the top open PR, or a P0/P1 finding is open for more than 24 h;
  - `needs-you`: an open needs-you item belongs to an agent of the goal;
  - `stalled`: no agent of the goal made progress (LIV-1 `last_progress_at`) for 20 min while one is `working`, or every agent is idle with unmerged layers and no open needs-you item;
  - `done`: every planned layer is merged;
  - `on-track`: otherwise.

  The highest-priority state wins: failed > needs-you > stalled > done > on-track. Stalled rows are tinted and name the stall ("Stalled 42m · ws9-d2 no progress").
- **MC-1.3** The program header counts goals by state ("11 on track · 2 stalled · 3 need you · 1 failed"). The rows sort by the same priority, then by last activity.
- **MC-1.4** Opening a row shows the goal drawer (85.2). It has:
  - a stall banner with Nudge, Move… and Open pane;
  - the spec path, with its last change;
  - layers, each with PR, score, CI and state;
  - open findings with severity, file:line and PR;
  - visual QA per surface (Web Desktop, Electron, Web Canvas, Mobile) with the reporter and time;
  - the goal's agents as child cards (`Studio/Terminal card`, 80.3).

  Every block names its source and time ("from GitHub · 2m ago", "reported by agents · 4m ago").
- **MC-1.5** Goals are created by the owner ("Add a goal") or by a coordinator agent with `matrix agents goal add <title> --space <s> --spec <path> --layers N --repo owner/name`. Agents report with `matrix agents report`:
  - `--goal <id> --layer <n> --state in_progress|review|merged --pr <n>`;
  - `--qa web-desktop=pass,electron=fail`;
  - `--note "<text>"`.

  These map to the same operations in MCP and the kernel IPC tools.
- **MC-1.6** Data honesty:
  - Unknown values show `—`, never 0 or ✓.
  - GitHub columns older than 10 min are dimmed with their time (85.13), and a stale CI result is never shown as passing.
  - An unreachable computer keeps its agents' last reports with their age.
  - An empty program explains what a goal is and offers Add a goal or the CLI command.

### MC-2 Delegate tree (85.3)

- **MC-2.1** No new tree view. The 13.2 worker tree and the 80.7 space tree (ORC-1, SPN-9) gain harness marks for any harness (Claude, Codex, Antigravity, Pi, OpenCode and others) and the `finished_unread` state below. 85.3 is 13.2 with these deltas.
- **MC-2.2** A child has one of five states, derived from `agent_nodes` and the delivery queue:
  - `working`;
  - `blocked`: an open needs-you item;
  - `finished_unread`: finished, result queued and not yet delivered;
  - `failed`;
  - `done`: finished and delivered.

  Each node shows its last line and age. `finished_unread` is outlined green and has Deliver now, in tree nodes and in child cards alike (`Studio/Terminal card`, new variant `Status=finished-unread`).
- **MC-2.3** Selecting a node shows SPN-9's detail. Approvals can be answered in place.

### MC-3 Finished-work routing (85.3 coordinator log, 85.4)

- **MC-3.1** When a child reports done or exits 0, WS-4 writes an `agent_result_deliveries` row (`queued`). The row holds a summary of at most 500 characters and refs: PR number, handoff file path, branch. The summary comes from `matrix agents report --result "<text>" --handoff <path>`, or else from the child's last line.
- **MC-3.2** The row is delivered when the parent reaches `session.turnBoundary` (A6), or when an unstructured parent is idle for 5 s with its prompt ready. Delivery uses the existing send verb with the sender envelope: `◆ From <child> (child) · finished · <summary> · Result: … · Handoff: …`, at most 2 KiB. Failures, `exit ≠ 0` and needs-you items keep today's immediate supervisor notes.
- **MC-3.3** A result still waiting after 15 min becomes an Activity item, "Result waiting for coordinator", with Deliver now.
- **MC-3.4** If the parent has ended or been removed, the row becomes `orphaned` and goes to Needs you with Open result.
- **MC-3.5** Delivery follows BRD-1's rule: commit `delivering` before the send, then `delivered` or `failed`. A row left in `delivering` after a crash becomes `uncertain` ("May not have arrived · Send again") and is never re-sent automatically.
- **MC-3.6** The parent's child strip folds finished children into SPN-7's chip. The Board's "last activity" updates when a result is delivered.

### MC-4 Cross-provider fleet and Move to another harness (85.5, 85.6, 85.7, M17.2, M17.3)

- **MC-4.1** The `Mission/Fleet strip` sits on top of Running and Board. It shows each computer's health (MC-6) and usage left per provider; tapping it opens the Fleet drawer. Data comes from WS-15:
  - `usage.summary` and `accountPool` (5-hour and weekly windows, resets, `observedAt`);
  - `system.capacity` per computer;
  - per-agent attribution (new ask: ai-usage records carry `attribution { kind: "agent_node", id }`; WS-13 B6 added the field).
- **MC-4.2** The Fleet drawer shows:
  - one `Mission/Usage meter` per account (level ok, warn ≥ 80%, critical ≥ 95%, out);
  - Matrix AI credit;
  - each agent's share of its account over the last 5 hours;
  - a run-out projection from the last 30 min of use ("runs out in about 40 min").

  Values older than 10 min are marked stale and are never shown as 0.
- **MC-4.3** Warnings at 80% and 95%. A Needs-you item appears only at `out`, or at 95% when the pool policy is Ask; the earlier levels show only in the strip and the drawer, so they don't add noise. The thresholds are WS-15 settings.
- **MC-4.4** **Move** (MC-D2) can start from:
  - the agent-session menu (SES-1);
  - the Fleet drawer (bulk, up to 10 agents);
  - an out-of-usage item;
  - the goal drawer;
  - Native Mobile and Web Mobile (M17.3).

  The dialog lists harnesses and accounts with usage left, the recommended one first; exhausted ones are dimmed. It says what moves:
  - worktree and branch, including uncommitted changes;
  - brief, status file and labels;
  - the handoff summary;
  - children and the agent's tree position;
  - the agent's permission rules, which follow its lineage.

  Open approvals are cancelled and asked again. A checkbox sets the WS-15 pool policy to Hand off.
- **MC-4.5** Move steps run as one `agent_moves` row, each step committed before the next starts:
  1. `summarizing`: the old harness is asked to write `handoff/<agent>-move.md` within 60 s. If it can't, Matrix writes a bounded transcript excerpt (last 20 turns, ≤ 8 KiB, no model call).
  2. `approvals_cancelled`: pending approvals for the old node become `stale`.
  3. `starting`: a new tab is spawned through WS-1 in the same worktree. It gets the target harness, the account env from WS-15 `resolveHarnessAccountEnv(memberId)`, and a first message of brief + status + summary.
  4. `verifying`: wait for the new node's first hook event or heartbeat, for up to 90 s.
  5. `stopping_old`: in one transaction, re-parent the children and give the new node the same `lineage_id`; then pause and stop the old session, keeping it resumable for 7 days.
  6. `done`.

  Any failure before `stopping_old` terminates the new tab, un-pauses the old node and sets the move to `failed` with a generic code ("Codex is signed out on build-server. Nothing moved"). Nothing moves halfway.
- **MC-4.6** Automatic move: WS-4 emits `HarnessLimitSignal`. When WS-15's policy for that harness is `hand_off`, the next fallback in the pool's order is chosen and the same flow runs with initiator `pool_policy`. A toast reports "Moved ux-pass to Codex · Undo" for 10 min; Undo runs a move back. Auto-move never rotates between two personal consumer subscriptions of the same provider (LC-18 rule).
- **MC-4.7** Cancel move works until `stopping_old` starts.

### MC-5 Standing permission rules (85.8, 85.9, M17.4)

- **MC-5.1** Every structured approval (APR-1) is classified by `CommandKindClassifier`, a pure function tested with fixtures. It reads the harness's structured tool input, never terminal output. The kinds:
  - `run_tests`
  - `build`
  - `lint_format`
  - `install_deps_frozen` (frozen-lockfile installs, `npm ci`)
  - `install_deps`
  - `run_script` (a named package script)
  - `git_read`
  - `git_commit_own_branch`
  - `git_push_own_branch` (a non-default, non-protected branch that belongs to the agent's worktree)
  - `edit_in_worktree`
  - `read_outside_worktree` (read-only, inside the project root)
  - `network_read`
  - `unknown`

  The **hard-deny** kinds:
  - `git_push_protected` (main, master or the repo's default branch)
  - `git_merge_pr`
  - `git_force_push`
  - `deploy_publish` (deploy, release, publish, npm/registry publish, channel promotion)
  - `kill_pattern` (`pkill`, `killall`, `kill` of processes the agent did not start)
  - `secrets_change` (secret stores, credential files, tokens, `.env*` writes)
  - `spend_money` (paid cloud/VPS creation, checkout CLIs)

  Compound commands are classified `unknown`. That covers `&&`, `;`, `|`, subshells, command substitution, redirection outside the worktree, `sudo`, and path traversal or symlinks out of the worktree. `unknown` never matches a rule.
- **MC-5.2** "Always allow…" on a permission card (85.8) opens a menu:
  - For this agent only;
  - For every agent in <project>;
  - Edit the match (argv prefix tokens, shown and editable);
  - a footer: "Also approves this prompt. Expires after 30 days unused. Revoke in Settings › Permission rules."

  Choosing an option creates the rule and decides the current approval `allow_once` in one transaction.
- **MC-5.3** After 3 or more prompts of one kind from one agent within 24 h, Activity shows a hint: "ux-pass asked you 9 times today; 7 were Run tests. Make that a standing rule?". It is suggested from counts only, with no model call.
- **MC-5.4** **Approval matching.** At `POST /api/agents/approvals` (register), inside the same transaction that would insert the pending approval:
  - classify the command;
  - if the kind is hard-deny, store `options = [allow_once, deny]` and pend;
  - otherwise look for an active rule (`revoked_at IS NULL`, not expired) whose scope covers the caller and whose kind and prefix match. The scope is either the caller's `lineage_id` (agent) or its project.
  - On a match, insert the approval as `decided` (`allow_once`) with `decided_by = rule:<id>@<revision>`, increment `use_count`, set `last_used_at`, append an audit row, and return the decision to the hook at once.

  The match runs under the approval lock (LIV-6 order: … → approval → inbox item → event sequence), with `SELECT … FOR SHARE` on the rule row, so a revoke that commits first is always honoured.
- **MC-5.5** `ApprovalDecisionPort.decide` keeps `actor.kind = "human"` for every request path. The matcher is internal and writes `decided_by = rule:<id>` directly in the register transaction. No route, token or agent can name a rule as the actor.
- **MC-5.6** Settings › Permission rules (85.9; WS-4 registers it with `registerSettingsPage`) lists:
  - agent rules and project rules, each with origin, uses, last use, expiry and Revoke;
  - the hard-deny list, locked;
  - the audit log (create, use, revoke, expire), filterable by agent.

  Revoke is optimistic with a 5 s undo, and is committed only after the server confirms.
- **MC-5.7** Rules expire after 30 days without a use; an hourly sweep sets `revoked_at` with reason `expired`. Caps: 64 rules per agent lineage, 256 per owner. Above a cap, Always allow is disabled with "Too many rules · Review the list".
- **MC-5.8** A rule follows the agent's lineage through a Move (MC-4.5). Project rules apply to every agent whose node `cwd` resolves inside the project root.

### MC-6 Machine load awareness (85.10, fleet strip; extended by [`capacity-and-job-computers.md`](capacity-and-job-computers.md): placement, early pressure, one-tap reclaim, temporary job computers, 85.19–85.23)

- **MC-6.1** Each computer's `Mission/Computer health` reads WS-15 `system.capacity`: CPU from 1-minute load over cores, and RAM from MemAvailable. States:
  - `ok`;
  - `busy` (≥ 70%);
  - `saturated`: CPU ≥ 90% for 2 min, or RAM ≥ 90%, with hysteresis (not saturated after 1 min below 80%);
  - `offline` (WS-3 computers store).
- **MC-6.2** While a computer is saturated, **heavy jobs** wait in a per-computer FIFO queue:
  - `agents.spawn` onto it (SPN-3 already queues a full computer);
  - race test runs (RAC-4);
  - project `testCommand` runs;
  - structured commands classified `build` or `run_tests`. Their PreToolUse hook holds through the same await path as an approval, with state `queued_for_capacity`.

  Light work keeps running: reads, edits, chat, approvals.
- **MC-6.3** Each queued job shows its position and an estimate, with Run on <other computer> (spawns only) and Start anyway. A held hook proceeds after 10 min and records "started while saturated", so a held command never waits forever (LIV rule). While the computer recovers, one queued job is admitted at most every 30 s.

### MC-7 One Needs-you list (85.11, M17.1, M17.5)

- **MC-7.1** Every blocked state lands in Activity › Needs you (2782 INB) as an `Agents/Inbox row`, the 34.4 row as a component (`M/Inbox row` on phones). Actions are fixed per kind (INB-3):

| Kind | Source (structured unless noted) | Inline actions |
|---|---|---|
| `question` | ORC-3 decision gate, `matrix agents ask` | Answer field, suggested options, Open |
| `permission` | APR-1 hooks | Approve, Approve for this chat, Always allow…, Deny (hard deny: Approve once, Deny) |
| `auth` (new) | Harness auth failure from structured sources: hook/app-server auth errors, harness exit code, provider readiness V3 `not_authenticated` | Sign in to <harness>, Use another account, Open |
| `out_of_usage` (new) | `HarnessLimitSignal` at `out` (or 95% under policy Ask) | Move to <next>, Switch account, Wait for reset · <time> |
| `stalled` | LIV-2 watchdog | Nudge, Interrupt, Open |
| `deadlock` | LIV-4 wait graph | Cancel <wait>, Stop <agent>, Show cycle |
| `maybe_input` (new, heuristic) | Unstructured harnesses only: screen unchanged ≥ 60 s and the last line ends with a prompt pattern (`(y/n)`, `?`, `Press Enter`, `[Y/n]`) | Open pane, Not blocked |

- **MC-7.2** **False alarms are visibly different.**
  - Structured items say "bound to this prompt" and can act.
  - `maybe_input` items sit apart under **Maybe blocked** with a "Guessed from output" badge. They never ping or push, never count in the rail dot or status segment, and never offer an action that types into the agent.
  - **Not blocked** dismisses the item and suppresses the heuristic for that node for 30 min.
  - A per-harness false-positive counter is kept for telemetry. No model is called.
- **MC-7.3** An item resolves on every surface as soon as its source resolves: the approval is answered in the pane, the agent signs in, usage resets, or progress resumes.

## Journeys

| # | Journey | Frames | Owner |
|---|---|---|---|
| MJ-1 | Open Agents › Board for "Studio v2 launch"; WS-9 shows Stalled 42m; open it, see 2 of 5 layers merged, a P1 finding on #4212, QA pending on Web Canvas; tap Nudge | 85.1, 85.2 | WS-4 |
| MJ-2 | A coordinator spawns 5 children on 4 harnesses; Tree shows one blocked, one finished-unread, one failed | 85.3 | WS-4 |
| MJ-3 | ws9-d1 finishes while the coordinator is mid-turn; the result queues, then is typed in at the idle turn and picked up | 85.3, 85.4 | WS-4, WS-1 |
| MJ-4 | A child finishes after its parent ended; Needs you shows the result | 85.11 | WS-4 |
| MJ-5 | Claude Max reaches 92%; the strip warns; the Fleet drawer projects run-out; Move 3 agents to Codex | 85.5, 85.6, 85.7 | WS-4, WS-15 |
| MJ-6 | Claude Max runs out with policy Hand off; ux-pass moves to Codex automatically; Undo works | 85.7 | WS-4, WS-15 |
| MJ-7 | A move fails (Codex signed out); nothing moves; Sign in, then Move again | 85.7 | WS-4 |
| MJ-8 | Antigravity asks to run tests 7 times; the hint offers a rule; Always allow for ux-pass; the next prompt is auto-approved and audited | 85.8 | WS-4 |
| MJ-9 | An agent asks to `git push origin main`; the card offers Approve once and Deny only | 85.8 | WS-4 |
| MJ-10 | Revoke a project rule in Settings; the next matching prompt asks again | 85.9 | WS-4 |
| MJ-11 | build-server saturates; a race's test runs and a spawn queue; Run on Main computer | 85.10 | WS-4, WS-3, WS-15 |
| MJ-12 | Needs you shows question, permission, sign-in, out of usage, stalled and deadlock inline; a Pi guess sits under Maybe blocked; Not blocked clears it | 85.11 | WS-4 |
| MJ-13 | On a phone: Needs you with the fleet strip, Move from an out-of-usage item, Always allow with Face ID | M17.1–M17.5 | WS-17 |

## States

| Screen | Loading | Empty | Error | Offline / partial |
|---|---|---|---|---|
| Board (85.1) | cached rows; skeleton after 150 ms | 85.13 empty program; no programs: "Group agents into a program to track goals" + Add a goal | "Board unavailable · Retry", cached rows kept | GitHub stale (dimmed + time); computer unreachable (last reports with age); gh not logged in: "Connect GitHub" on the PR column header |
| Goal drawer (85.2) | cached blocks | "No layers yet" / "No findings" / "QA not reported" | per-block Retry | per-block source time |
| Tree (85.3) | cached tree | "Nothing spawned yet" (SPN-9) | Retry | remote subtrees greyed with last-seen |
| Fleet (85.5) | cached meters | "No accounts yet · Connect one in Agents & providers" | "Usage unavailable" (never 0) | stale meters after 10 min |
| Move (85.6, 85.7) | per-step spinner | — | `failed` with a generic reason, nothing moved | target computer offline: option disabled with last-seen |
| Permission rules (85.9) | cached list | "No standing rules. Make one from an approval card." | Retry | — |
| Heavy queue (85.10) | — | hidden when not saturated | — | computer offline: queue paused with reason |
| Needs you (85.11) | cached rows | INB-5 "You're all caught up" (only when every computer answered) | INB error | INB-5 partial line |

## Data sources

| Board column / signal | Source | Freshness |
|---|---|---|
| Goal, spec, planned layers | `agent_goals` (owner or coordinator agent) | live (stream) |
| Layers done, QA, notes | `matrix agents report` → `agent_goal_reports`, `agent_goal_layers` | live |
| PR, review score, CI, findings | `GithubStatusSource` over `gh api graphql` on the repo's computer (MC-D5). The review score is parsed from the latest Greptile summary comment whose "Last reviewed commit" equals the PR head; otherwise `—`. Findings are unresolved review threads; severity is parsed from a leading `P0`–`P3` tag, else "unrated". | polled every 60 s per repo while the Board or a drawer is open, otherwise every 10 min; stale after 10 min |
| Last activity, stall | LIV-1 `last_progress_at`, events | live |
| Usage, accounts, limits | WS-15 `usage.summary`, `accountPool`, `ai.account.*` events | `observedAt`; stale after 10 min |
| Per-agent usage | ai-usage `attribution { kind: "agent_node", id }` (WS-15 ask) | same |
| Computer health | WS-15 `system.capacity` per computer via WS-3 `clientFor(id)` | 15 s while visible |
| Blocked kinds | APR, ORC-3, LIV-2/4, `HarnessLimitSignal`, harness auth signals, `maybe_input` heuristic | live |

## Data model (gateway owner Postgres, Kysely; additive versions after 2782's v1–v7, numbers reserved by the coordinator)

| Table | Key columns |
|---|---|
| `agent_goals` | `id uuid, owner_id, space_id, title ≤80, spec_path ≤512 (repo-relative), repo ≤140 (owner/name), computer_id, planned_layers 0–20, state (active/done/archived), revision, created_by (user/node), created_at, updated_at`; UNIQUE `(owner_id, space_id, title)`; ≤ 64 goals per space |
| `agent_goal_layers` | `goal_id, ordinal 1–20, title ≤120, pr_number, branch ≤255, state (planned/in_progress/review/merged/abandoned), reported_by, updated_at`; UNIQUE `(goal_id, ordinal)`; upsert `ON CONFLICT … DO UPDATE` |
| `agent_goal_reports` | append-only `id, goal_id, node_id, kind (layer/qa/note/result), payload jsonb ≤4 KiB, created_at`; ≤ 500 per goal (oldest evicted with a marker) |
| `agent_goal_pr_status` | `goal_id, pr_number, head_sha char(40), review_score smallint null (0–5), ci (pass/fail/running/unknown), merged bool, findings_counts jsonb, findings jsonb ≤20×{severity, title ≤160, path ≤512, line, source}, observed_at`; UNIQUE `(goal_id, pr_number)` |
| `agent_result_deliveries` | `id, owner_id, child_node_id, parent_node_id, summary ≤500, refs jsonb ≤1 KiB, state (queued/delivering/delivered/failed/uncertain/orphaned), queued_at, delivered_at, attempts ≤3`; UNIQUE `(child_node_id)` |
| `agent_permission_rules` | `id, owner_id, scope (agent/project), lineage_id null, project_root ≤512 null, command_kind, match_prefix jsonb ≤16 tokens × ≤128, created_from_approval_id, created_by_principal, created_via (studio/mobile_action), use_count, last_used_at, revoked_at, revoke_reason (owner/expired/cap), revision, created_at`; partial UNIQUE `(owner_id, scope, coalesce(lineage_id, project_root), command_kind, match_prefix) WHERE revoked_at IS NULL` |
| `agent_permission_rule_events` | audit `id, owner_id, rule_id, kind (created/used/revoked/expired), approval_id, node_id, command_kind, at`; kept 90 days, ≤ 10k per owner |
| `agent_moves` | `id, owner_id, node_id, new_node_id, from jsonb {harness, account_member_id}, to jsonb, initiator (owner/pool_policy), state (requested/summarizing/approvals_cancelled/starting/verifying/stopping_old/done/failed/cancelled), error_code, client_request_id, revision, created_at, finished_at`; UNIQUE `(owner_id, client_request_id)`; at most one active move per node (partial UNIQUE on `node_id` where state not terminal) |
| `agent_heavy_queue` | `id, owner_id, computer_id, kind (spawn/race_test/test_command/command), ref jsonb, position, state (queued/admitted/started_anyway/moved/cancelled/expired), queued_at, admitted_at`; ≤ 64 queued per computer |
| `agent_nodes` (+columns) | `lineage_id uuid` (kept across moves; backfilled = node uuid), `harness_status_kind` for auth signals |
| `agent_inbox_items.kind` (+values) | `auth`, `out_of_usage`, `maybe_input`, `result_waiting`, `result_orphaned` (CHECK widened, older bundles' writes stay valid) |

Every write of two or more rows is one transaction that also appends its `agent_events` row (2782 rule).

## Contracts and operations

- Zod in `@matrix-os/contracts/agents-orchestration`: `goals.ts`, `results.ts`, `permission-rules.ts` (including the `CommandKind` enum and `HARD_DENY_KINDS`), `moves.ts`, `fleet.ts`, `heavy-queue.ts`. Action bodies are discriminated unions.
- Operations, registered through WS-2 so MCP tools and CLI commands are generated:
  - `agents.goals.{list,get,create,update,archive,refresh}` and `agents.goals.layers.upsert`;
  - `agents.reports.append`;
  - `agents.results.{list,deliverNow,sendAgain}`;
  - `agents.permissionRules.{list,create,revoke,audit}`;
  - `agents.nodes.{move,cancelMove}` and `agents.moves.get`;
  - `agents.fleet.get` (composition: WS-15 usage + pool + capacity + attribution);
  - `agents.heavyQueue.{list,startAnyway,moveTo}`;
  - `agents.inbox.notBlocked`.
- REST: `/api/agents/goals[/:id]`, `/api/agents/goals/:id/layers`, `/api/agents/reports`, `/api/agents/results[/:id/{deliver,send-again}]`, `/api/agents/permission-rules[/:id/revoke]`, `/api/agents/permission-rules/audit`, `/api/agents/nodes/:id/move`, `/api/agents/moves/:id[/cancel]`, `/api/agents/fleet`, `/api/agents/heavy-queue[/:id/{start,move}]`, `/api/agents/inbox/:id/not-blocked`.
- Stream events (2782 `agents.stream`): `goal.updated`, `goal.pr.updated`, `result.queued`, `result.delivered`, `rule.created`, `rule.used`, `rule.revoked`, `move.progress`, `node.moved`, `fleet.updated`, `heavy.queued`, `heavy.admitted`.
- CLI: `matrix agents goal add|ls|archive`, `matrix agents report --goal --layer --state --pr --qa --note --result --handoff`, `matrix agents move <agent> --to <harness>[:account]`, `matrix agents rules ls` (read-only; creating and revoking rules is human-only).
- UI (`@matrix-os/ui/agents`):
  - new components: `MissionBoard`, `GoalDrawer`, `FleetStrip`, `FleetDrawer`, `MoveDialog`, `AlwaysAllowMenu`, `PermissionRulesPage`, `HeavyQueue`;
  - extended, not duplicated: 2782's `WorkerTree`/`SpaceTree` (finished-unread state, delivery log entries), `ChildCardStrip` (finished-unread card), `ActivityInbox` (new kinds, via `InboxRow`);
  - row components `MissionBoardRow`, `UsageMeter`, `ComputerHealth`, `InboxRow`, `RuleRow`, built from `packages/ui` primitives and `@matrix-os/brand` tokens.

## Security architecture

| Operation | Principal | bodyLimit | Notes |
|---|---|---|---|
| goals create/update/archive, layers upsert | owner; or local terminal token of a node in the goal's space | 8 KiB | `spec_path` repo-relative (no `..`, no absolute); `repo` matches `^[\w.-]{1,39}/[\w.-]{1,100}$` |
| reports append | local terminal token, caller = node in the goal's space (`TerminalCallerSchema`); or owner | 4 KiB | report text is untrusted, rendered as text, never creates actions |
| results deliver/send-again | owner | 1 KiB | send-again is a deliberate human action (MC-3.5) |
| permission rules create | **human only**: owner Studio session, or the `ApprovalDecisionPort` human paths (`mobile_action` with Face ID device proof) | 2 KiB | 403 for local token, CLI token, scoped tokens, apps, agents. Hard-deny kinds are rejected (422 `not_ruleable`) |
| permission rules revoke, list, audit | owner (revoke human only; list/audit also `agents.read` scoped tokens) | 1 KiB | |
| nodes move / cancel | owner (human); pool-policy initiator is internal only | 2 KiB | target harness enum; account member id must belong to the owner's pool; the worktree path comes from `agent_nodes`, never from input |
| fleet get, heavy queue list | owner; `agents.read` scoped token | — | usage figures only, no account secrets or emails beyond the pool's display label |
| heavy queue start/move | owner | 1 KiB | |
| inbox not-blocked | owner | 1 KiB | |
| `GithubStatusSource` | gateway-internal, runs on the computer that owns the repo | — | see below |

- **Rules cannot widen themselves.**
  - Matching runs on the server's classification of the structured command, never on agent-supplied text.
  - Prefixes are token lists compared after the classifier's argv normalization.
  - `unknown` and compound commands never match.
  - Hard-deny kinds are excluded in the classifier, the create route and the matcher: three independent checks with one shared `HARD_DENY_KINDS` constant and a test for each.
- **Owner scope and audit.** Rules belong to one owner and one runtime. Every create, use, revoke and expiry is an audit event with the approval digest prefix (never the command text) and the node.
- **`gh` reads (MC-D5).**
  - Run as the owner with a fixed argv (`gh api graphql -f query=@<bundled file> -F owner= -F name= -F prs=`), no shell.
  - Allowlisted env: `PATH`, `HOME`, `GH_CONFIG_DIR`, `LANG`. The gateway never reads `hosts.yml` or the token.
  - Limits: 10 s timeout, 1 MiB output cap, at most one in flight per repo, at most one query per repo per 60 s. The process tree is killed on timeout and on shutdown.
  - The output is validated with Zod before storage. On a parse error the old values are kept and marked stale.
  - The repo comes from `agent_goals.repo`. That value is validated, passed as a GraphQL variable and never interpolated.
- **Move.**
  - The new tab's env comes only from WS-15 `resolveHarnessAccountEnv(memberId)`, which injects no provider secret into the transcript or summary.
  - The handoff summary is written inside the worktree, is capped at 8 KiB and is scanned by WS-15's secret redactor before it is typed into the new harness.
  - Personal subscriptions never move onto shared team workers (LC-18).
- **Errors.** Generic codes only: `not_found`, `forbidden`, `not_ruleable`, `rule_cap`, `move_in_progress`, `move_failed`, `github_unavailable`, `unavailable`. `gh` stderr, provider errors and paths stay in server logs.
- **WebSocket.** No new socket; everything rides `/ws/agents/stream` (2782).

## Integration wiring

- **Gateway (WS-4):** `createAgentOrchestrationServices` gains `goals`, `results` (a delivery worker that listens to `session.turnBoundary`), `permissionRules` (classifier + matcher, called inside the approvals register transaction), `moves` (move runner), `heavyQueue` (admission control) and `githubStatus` (the poller). All are injected, never imported. Startup order: database → classifier fixtures self-check → approvals → watchdog → delivery worker → move runner reconcile → heavy queue → GitHub poller → routes. Shutdown stops the pollers and timers, kills `gh` processes, leaves in-flight moves in their committed step for reconcile, resolves held capacity waits as "proceed", and then follows 2782's close order.
- **Crash reconcile at startup:**
  - moves in `starting` or `verifying` → terminate the new tab and set `failed`, then un-pause the old node;
  - moves in `stopping_old` → finish;
  - deliveries in `delivering` → `uncertain`;
  - heavy-queue `admitted` rows older than 15 min → `expired`.
- **WS-1:** spawn in an existing worktree with an env map (`createTabWithEnvironment`, already requested by D30 work); `session.turnBoundary` per tab; send verb for deliveries.
- **WS-15:** `usage.summary`, `accountPool`, `resolveHarnessAccountEnv`, `system.capacity`, the policy `hand_off`, the threshold settings, `attribution` on usage records, and the secret redactor for handoff summaries.
- **WS-3:** `registerStatusSegment` (fleet warning segment), `clientFor(id)` for per-computer capacity, `useStudioComputers` for offline state.
- **WS-17:** M17 frames through `@matrix-os/client` agents operations.
- **Flags:** everything sits behind 2782's `studio_v2_agents` plus a new PostHog flag `agents_mission_control` (env capability AND flag, fail closed). Kill switches: `agents_permission_rules_kill` (the matcher stops auto-approving and every prompt asks), `agents_auto_move_kill`, `agents_github_status_kill`. Rollback is a flag flip; data is kept.

## Failure modes

| Failure | Behavior |
|---|---|
| `gh` not installed or not logged in | PR columns `—`, header "Connect GitHub" opens a Terminal with `gh auth login` (CLAUDE.md auth split) |
| GitHub rate-limited or down | keep last values, dimmed with time; back off to 10 min; never show CI as passing while stale |
| Parent never goes idle | after 15 min, "Result waiting" item with Deliver now (MC-3.3) |
| Crash mid-delivery | `uncertain`, Send again only by the owner (MC-3.5) |
| New harness fails to start during Move | nothing moves; old node un-paused; `move_failed` item with Sign in / Move elsewhere / Keep |
| Gateway crash mid-Move | reconcile at startup (above) |
| Rule revoked while a prompt is matching | the row lock orders them; a revoke that commits first wins, so the prompt asks |
| Classifier bug suspected | `agents_permission_rules_kill` makes every prompt ask; rules are kept |
| Usage data missing | meters show "Usage unavailable"; auto-move needs a fresh `HarnessLimitSignal`, never stale usage |
| Computer health unavailable | treated as not saturated (no queueing); strip shows "load unknown" |
| Saturation flapping | hysteresis (MC-6.1) and admission spacing (MC-6.3) |
| Heuristic false positives | `maybe_input` never pings; Not blocked suppresses for 30 min; counted per harness |
| Two surfaces create the same rule | partial unique index; the second gets the existing rule and the approval decides once (APR-3) |

## Resource management

- Per owner:
  - goals ≤ 64 per space; reports ≤ 500 per goal;
  - rules ≤ 256 (≤ 64 per lineage); rule audit ≤ 10k rows, 90 days;
  - deliveries kept 7 days;
  - moves: ≤ 3 concurrent, bulk ≤ 10 per request;
  - heavy queue ≤ 64 per computer.
- In-memory: the GitHub poller cache is an LRU of 64 repos with a 10 min TTL; saturation windows are per computer and bounded by the computers list; repeated-prompt counters (MC-5.3) are an LRU of 4,096 (agent, kind) keys with a 24 h TTL. All are swept every minute and cleared on close.
- `gh` processes: one per repo, killed on timeout or shutdown; output capped at 1 MiB.
- Handoff summaries: `handoff/<agent>-move.md` in the worktree (owner data); transcript excerpts ≤ 8 KiB.

## Performance budgets

| Budget | Test |
|---|---|
| Board with 64 goals: first paint from cache < 100 ms; row state derivation < 5 ms | `tests/perf/agents/mission-board.perf.test.tsx` |
| Rule match inside register adds < 2 ms p95 (1,000 rules) | `tests/perf/agents/permission-match.perf.test.ts` |
| Classifier: 10k fixture commands < 50 ms | same |
| Result delivered ≤ 1 s after the parent's turn boundary | `tests/e2e/agents/result-routing.spec.ts` |
| Fleet strip: no layout shift on updates (CLS 0) | `interaction-timing.spec.ts` |

## Observability

- PostHog (ids and counts only, no command text): `agents_board_opened`, `agents_goal_state` (`state`), `agents_result_delivered` (`wait_ms`, `outcome`), `agents_rule_created` (`scope`, `kind`), `agents_rule_used` (`kind`), `agents_rule_revoked` (`reason`), `agents_move` (`initiator`, `outcome`, `from`, `to`, `duration_ms`), `agents_heavy_queued` (`kind`, `wait_ms`), `agents_maybe_input` (`harness`, `outcome`: opened/not_blocked).
- SLO additions to the "WS-4 Agents" dashboard: move success rate ≥ 98%, result delivery p95 wait, rule auto-approval share, false-positive rate of `maybe_input` per harness.

## Formal model

Extend WS-4's TLA+ model with `models/MissionControl.tla`, covering result delivery, moves and rule matching. Invariants:
- a result is delivered at most once unless the owner chooses Send again;
- the old session is never stopped before the new node is verified;
- at most one node per lineage accepts input once a move is done;
- an approval decided by a rule always had an active matching rule at its commit;
- a hard-deny kind is never decided by a rule.

Liveness: every queued result is eventually delivered, waiting or orphaned; every heavy job eventually starts or expires. Model-based tests (fast-check) drive the services with the same actions.

## Acceptance (Playwright on a real gateway + Postgres + terminal runtime with `tests/fixtures/agents/fake-harness.mjs`; mobile per WS-17 lanes)

| Journey | Web Desktop | Web Canvas | Electron Desktop | Web Mobile | Native Mobile |
|---|---|---|---|---|---|
| MJ-1 Board + drawer, stall, stale GitHub (fake `gh` on PATH) | e2e `mission-board` | e2e (`__agents__` in CanvasWindow) | Electron lane | read-only Board list | read-only Board list |
| MJ-2/3/4 Tree, idle-turn delivery, orphan | e2e `result-routing` | e2e | Electron lane | Needs you shows orphan | same |
| MJ-5/6/7 Fleet, Move, auto-move + Undo, failed move | e2e `harness-move` (two fake harnesses) | e2e | Electron lane | M17.2, M17.3 | M17.2, M17.3 (device) |
| MJ-8/9/10 Always allow, hard deny, revoke | e2e `permission-rules` + unit matrix for the classifier | e2e | Electron lane | M17.4 | M17.4 with Face ID |
| MJ-11 Heavy queue (fake capacity source) | e2e `heavy-queue` | e2e | Electron lane | strip only | strip only |
| MJ-12 Needs you, all kinds + Maybe | e2e `needs-you-kinds` | e2e | Electron lane | M17.1 | M17.1 + push for structured kinds only |

Every lane fails on zero collected tests. Unit tests cover:
- the classifier: compound commands, protected branches, symlink escape, `sudo`, the hard-deny triple check;
- row-state derivation priorities;
- delivery uncertainty;
- move reconcile per step.

**Parity exceptions (proposed):** Web Mobile and Native Mobile show the Board as a read-only list without the goal drawer, and have no Tree view in v1, following 2782 open question 2's rationale. Everything that needs a human now (Needs you, Move, Always allow, the fleet strip) ships on phones.

## Workstream split

| WS | Builds | Layers |
|---|---|---|
| **WS-4** (ENG-760) | Everything above except what is listed below | New stack `ws4-mission-control` on top of Stack A (needs A2 approvals and A6 signals), five layers: **M1** `feat(agents): program board, goals and agent reports` (goals tables, reports, GitHub status source, Board tab, goal drawer, CLI); **M2** `feat(agents): delegate tree states and finished-work routing` (deliveries, Tree view, results panel, orphan items); **M3** `feat(agents): standing permission rules with hard denies` (classifier + fixtures, matcher in register, Always allow menu, Settings page, audit, TLA+ rules part); **M4** `feat(agents): fleet strip, usage warnings and move to another harness` (moves, auto-move on `HarnessLimitSignal`, Fleet drawer, Move dialog); **M5** `feat(agents): heavy-job queue and every blocked state in Needs you` (capacity admission, `auth`/`out_of_usage`/`maybe_input` kinds, Not blocked). Backend logic goes to Codex or Antigravity through `delegate.sh` (no new Fable); WS-4 keeps the UI. |
| **WS-15** (ENG-769) | `attribution { kind: "agent_node", id }` on usage records for agent sessions; threshold settings (80/95) in AI usage; the `hand_off` policy emitting the chosen fallback member on `ai.account.limit`; `system.capacity` per computer with a 2-min window for the saturation rule; secret redaction for handoff summaries | in the WS-15 E layers, before WS-4 M4 |
| **WS-17** (ENG-773) | M17.1–M17.8: the new `M/Inbox row` kinds, `M/Fleet strip`, the agent page on phones (block-model.md), the Fleet sheet, the Move sheet, Always allow with Face ID; Native Mobile and Web Mobile | after WS-4 M3/M4 |
| **WS-1** | `createTabWithEnvironment` in an existing worktree; `session.turnBoundary` per tab (with WS-4 A6) | already requested (D30) |
| **WS-3** | the fleet warning status segment through `registerStatusSegment`; capacity via `clientFor(id)` | small |

## Figma frames

Section **85 · Swarm mission control** (`3313:213851`, at 32900,64826, right of 84) and **82 · Mobile · M17 Mission control** (`3325:219382`, at 32320,94877). Every frame reuses the Studio shell, Rail `Active=Agents` or `Settings`, Agents tabs, `Studio/Status`, `Studio/Pill`, `Studio/Button`, `Studio/Agent mark`, `Studio/Toast`, `Studio/Pane header`, `Studio/Menu item`, the Settings nav, the M shell and the icon set. Every new piece is a real component bound to Studio tokens, so dark mode is the Studio Dark mode.

**Components:**

| Component | Node | Variants | Text props |
|---|---|---|---|
| `Mission/Board row` | `3313:214023` | State = on-track, stalled, needs-you, done, failed | Goal, Sub, Spec, Layers, PR, Findings, Last |
| `Studio/Terminal card` (existing, 80.3 child cards) | `3031:478` | **new variant** `Status=finished-unread` (default, selected) | Title, Meta |
| `Mission/Usage meter` | `3313:214162` | Level = ok, warn, critical, out | Account, Five, Weekly, Agents |
| `Mission/Computer health` | `3313:214215` | State = ok, busy, saturated, offline | Name, Load |
| `Agents/Inbox row` (the 34.4 row as a component) | `3314:223965` | Kind = question, permission, auth, out-of-usage, stalled, deadlock, guess | Source, Title, Preview |
| `Mission/Rule row` | `3314:224005` | Scope = agent, project, hard-deny | Kind, Meta |
| `Mission/Fleet strip` | `3314:224199` | State = normal, warning | — |
| `M/Inbox row` (existing) | `3212:226785` | **new variants** Kind = Sign-in, Out of usage, Stalled, Maybe | Title, Detail, Time |
| Block model components | see `block-model.md` | `Agents/Result block`, `Agents/Live embed`, `Agents/Breadcrumbs`, `Shared/Mention chip`, `Shared/Mention row`, `Shared/Backlink card` | |
| `M/Fleet strip` | `3325:219624` | State = normal, warning | — |

**Frames:**

| Frame | Node | Builds |
|---|---|---|
| 85.0 Components board | `3313:213855` | — |
| 85.1 Agents › Board · program rows | `3315:280850` | MC-1 |
| 85.2 Board · goal opened | `3315:281487` | MC-1.4 |
| 85.3 Worker tree (copy of 13.2) + cross-harness, finished · not picked up, delivery log | `3332:220886` | MC-2, MC-3 |
| 85.4 Parent pane · result at the next idle turn | `3317:215630` | MC-3 |
| 85.5 Fleet drawer · usage per account and agent | `3319:216104` | MC-4.1–4.3 |
| 85.6 Move to another harness | `3319:216557` | MC-4.4 |
| 85.7 Moving · progress, auto hand-off, failed move | `3322:216934` | MC-4.5–4.7 |
| 85.8 Activity · Always allow, hard deny | `3322:217218` | MC-5.2–5.4 |
| 85.9 Settings › Permission rules | `3323:217505` | MC-5.6 |
| 85.10 Machine load · heavy-job queue | `3323:217966` | MC-6 |
| 85.11 Activity › Needs you · every blocked state | `3324:218308` | MC-7 |
| 85.12 Board · dark | `3324:218764` | — |
| 85.13 Board · stale data, unreachable computer, empty program | `3328:220450` | MC-1.6 |
| 85.14–85.18 Agent pages (block model) | see `block-model.md` | BM-1..6 |
| M17.0 Components board | `3325:219386` | — |
| M17.1 Needs you + fleet strip | `3326:219483` | MC-7 (phones) |
| M17.2 Fleet | `3326:219827` | MC-4, MC-6 (phones) |
| M17.3 Out of usage → Move | `3327:219780` | MC-4.4 (phones) |
| M17.4 Permission → Always allow | `3327:219876` | MC-5.2 (phones) |
| M17.5 Needs you · dark | `3327:219928` | — |
| M17.6–M17.8 Agent page on a phone, mention picker, dark | see `block-model.md` | BM-1, BM-4 |

**Removed as duplicates (reconciled with J3/J4/80):** the first 85.3 tree (13.2 already covers it), an 85 dark Needs-you frame (4.4 covers dark Activity), `Mission/Delegate node` (replaced by `Studio/Terminal card`), and `M/Needs-you row` (replaced by `M/Inbox row` variants). All of these were created in this pass. **Edits to existing components that Hamed should know about:** new variants on `Studio/Terminal card` (`finished-unread`) and on `M/Inbox row` (4 kinds). Both are additive; no existing variant changed.

Not drawn (copy in this spec only): the Tree's empty state, the Fleet empty state, "Result waiting" and orphaned-result items (they use `Agents/Inbox row` with Open result), the audit-log view and the bulk Move sheet.

## Open questions

1. Board on phones: the read-only list is proposed above (parity exception). Confirm, or ship the goal drawer on phones too?
2. Repeated-prompt hint threshold (3 prompts of one kind in 24 h): fine as a default?

# 2782 addendum: Capacity-aware jobs, safe cleanup and temporary job computers (Studio v2, WS-4)

Status: Draft · Owner: Hamed · Tickets: [ENG-760](https://linear.app/matrix-os/issue/ENG-760) (WS-4), ENG-771 (WS-15), ENG-756 · Sibling of [`mission-control.md`](mission-control.md) (extends MC-6) and [`block-model.md`](block-model.md) · Design: Figma section **85** frames 85.19–85.23, band **82 · M17** frame M17.9.

Source: Yuhan's feedback (2026-12-08), relayed by Hamed: "this job orchestration should include machine capacity too."

## Goal

The coordinator plans the work, and Matrix sends each job to a computer with headroom. When no computer has room, the job queues visibly, or Matrix suggests more capacity within the owner's budget. Memory pressure is caught before a computer freezes, and cleanup never touches active or unsaved work. The owner sees results, exceptions and decisions only.

When the owner pays for a temporary computer for one job, they know before it exists exactly what will survive it, where to find it, and how another computer can pick the work up.

**Done when:**
- a fake-pressure e2e pauses placements and raises one reclaim item before swap thrash;
- no reclaim ever touches an active agent, unsaved editor state, an uncommitted worktree or a pinned item;
- a job computer's destroy runs only after its archive is verified, and Resume elsewhere restarts the agents from that archive.

## Decisions (Hamed, 2026-12-08)

| # | Decision |
|---|---|
| CJ-D1 | **Cleanup is suggested, one tap.** Under memory pressure Matrix lists what it could reclaim, how much each item frees and how to undo it, as one Needs-you item. Nothing is reclaimed without the tap. Stopping new placements on a pressured computer is automatic: it changes nothing that exists. |
| CJ-D2 | **Job computer archives are kept 90 days, then you're asked.** Seven days before expiry, a Needs-you item offers Keep, Download or Let it go. Branch/PR and agent pages last as long as the goal; saved lessons and skills are kept. |
| CJ-D3 | **Capacity suggestions only; spending needs an approval card** (program rule, MC-D1a `spend_money`). |

## What survives today (product truth, `matrix-os` main at `931aa156b6`)

| Data on a customer VPS | Today | Source |
|---|---|---|
| Owner Postgres (chats, agents, rabbits, apps data) | `pg_dump` **hourly** to R2 through the platform storage broker (`system/db/snapshots/<ts>.dump` + latest pointer); 24 dumps kept locally | `distro/customer-vps/host-bin/matrix-db-backup.sh`, `matrix-db-backup.timer` (`OnCalendar=hourly`) |
| Home files (`/home/matrix/home`) | Three-way sync VPS ↔ R2 ↔ peers, on by default (`MATRIX_HOME_MIRROR=true` in `matrix-gateway.service`) | spec 066, `docs/dev/vps-deployment.md` §Sync Storage |
| What the mirror skips | `node_modules/`, `.next/`, `.venv/`, `__pycache__/`, `dist/`, `build/`, `.cache/`, `*.sqlite`, `*.db`, `system/logs/`, **`.git/`**, `.trash/` | spec 066 §Default .syncignore |
| Git history, branches, stashes | **Not mirrored** (`.git/` skipped). A worktree's files sync, but its commits survive only if pushed | same |
| Logs | **Not mirrored** (`system/logs/`) | same |
| Recovery | A replacement VPS restores the latest DB snapshot and the home mirror | `packages/platform/src/customer-vps-recovery.ts` |
| R2 retention of DB dumps | Not defined in the backup script (open: ask WS-15 which lifecycle rule applies) | — |

**Today, a destroyed computer keeps:**
- whatever was pushed to GitHub;
- the owner database up to the last hourly dump (on the primary runtime);
- mirrored home files, which exclude git history, logs and build outputs.

**It loses:** unpushed commits and branches, logs, test reports outside the home mirror, and anything written in the last hour of database activity on a non-primary slot without a final dump.

**What this design adds** (CJ-6): a final archive step before destroy. It pushes the branches, writes a git bundle of every worktree (uncommitted work included), uploads logs, test evidence and screenshots, takes a final DB dump, copies lessons and skills to the owner's main computer, and verifies everything before the computer is destroyed.

## Capacity-aware placement (85.19, extends MC-6)

- **CJ-1 Headroom.** Each computer reports, every 15 s while agents run (WS-3 computer health, WS-15 `system.capacity` with a 2-min window):
  - memory: total, available, swap used, swap growth per minute;
  - pressure: Linux PSI `memory some/full avg10`, or the macOS memory pressure level on owned Macs (2707);
  - CPU (load over cores);
  - disk free.

  It also reports a **per-agent footprint**: the RSS of each agent's process tree (cgroup on VPS, process tree on macOS), sampled every 15 s, with peak and p90 kept per job.
- **CJ-2 Estimates.** A job declares an estimate (`matrix spawn --mem 6G`, or a race/test command setting). Otherwise Matrix uses the p90 peak of the last 10 runs of the same job key (harness + template + project + command kind). A first run defaults to 2 GB for agents and 4 GB for builds and tests. The estimate shows as "est ~3.1 GB" with its source.
- **CJ-3 Placement.** The coordinator's plan, or any `agents.spawn` without an explicit computer, is placed by `PlacementService`:
  - It considers computers that are online, not pressured (CJ-4), and have tools present (SPN-3).
  - It picks the one with the most headroom that stays at or above **20% memory free** after the estimate. Ties prefer the parent's computer, then the computer that holds the repo worktree.
  - An explicit computer choice is respected and warns when it breaks the 20% rule.
- **CJ-4 Queue or suggest.** With no fit, the job joins the heavy-job queue (MC-6.2) with position and ETA (from running jobs' expected remaining time). If no single computer could ever fit it, or the wait exceeds 30 min, Matrix suggests capacity in one card. The options are priced by WS-15 against the owner's monthly compute budget (`budgets`):
  - a temporary job computer (CJ-6);
  - wait;
  - resize a computer (support-controlled per CLAUDE.md, shown as a request);
  - add a computer.

  Accepting an option that costs money opens an approval card (CJ-D3).
- **CJ-5 Noise.** Placement decisions, queue moves and estimates show only on the Board's placement plan and the computer's activity. Needs you gets only:
  - "needs capacity" (CJ-4);
  - a reclaim item (CJ-8);
  - a job that failed for lack of memory (OOM killed);
  - an archive expiry (CJ-D2).

## Early memory pressure and safe cleanup (85.20, M17.9)

- **CJ-7 Early detection.** A computer is **pressured** when any of these hold:
  - PSI `memory some avg10` ≥ 10% for 2 min, or `full avg10` ≥ 2%;
  - swap grows ≥ 256 MB/min for 2 min;
  - available memory < 10%;
  - macOS pressure level is `warn` or higher.

  It stops being pressured after 3 min below all thresholds. Matrix then:
  - stops new placements there immediately (automatic, CJ-D1);
  - marks the computer in the fleet strip;
  - holds heavy commands per MC-6.2.

  If the computer reaches `critical` (PSI full ≥ 10%, or swap ≥ 80%), Matrix pauses its queued and new heavy jobs, raises the reclaim item to the top of Needs you and pushes it to the phone. It still kills nothing on its own.
- **CJ-8 Reclaim (suggested, one tap).** One Needs-you item per pressured computer lists **only provably idle, disposable** candidates. Each has its size and an undo:
  - finished agents' process trees (node `finished` for ≥ 10 min, no open needs-you item, result delivered or orphaned). Undo: reopen from its page;
  - orphaned dev servers: a listening process started by an agent or Terminal whose tab and agent are gone, with no request in 15 min and not pinned. Undo: start again from the project;
  - stale build caches (`.turbo`, `.next/cache`, `node_modules/.cache`, `~/.cache/*` build tools) not touched in 24 h. Undo: rebuilt on the next build;
  - finished worktrees where `git status` is clean, every branch is pushed (or its PR merged), no agent uses it and it isn't pinned. They move to the Matrix Trash for 24 h. Undo: restore from Trash, or re-create from the branch.

  The owner taps **Reclaim N GB** (all) or **Choose…** (per item).
- **CJ-9 Never touched.** These are the invariants, each checked again at the moment of reclaim (the state can change after the list was shown):
  - an agent in `working`, `blocked` or `paused`;
  - any process holding a terminal tab the owner has open;
  - an editor buffer with unsaved changes (Files/Code editor dirty state from WS-9/WS-1);
  - a worktree with uncommitted changes, untracked files outside the ignore rules, unpushed commits or stashes;
  - anything the owner pinned (pin on a dev server, worktree, agent or path);
  - owner data under `$MATRIX_HOME` outside the cache allowlist.

  A candidate that fails a re-check is skipped and reported ("ws9-d1 got a new commit, skipped").
- **CJ-10 Audit and undo.** Every reclaim is listed in the computer's activity: what was reclaimed, bytes freed, who tapped it, and the undo action. Trash items purge after 24 h. A reclaim never deletes anything outside the allowlisted cache paths and Matrix-managed worktrees. Paths are resolved with `resolveWithinHome`, symlinks are skipped (`lstat`), and nothing runs as root.

## Temporary job computers (85.21, 85.22, 85.23)

- **CJ-6 Lifecycle.** `requested → approved → provisioning → running → draining → archiving → verified → destroying → destroyed`. Two failure states sit beside it: `archive_failed` holds the computer and asks the owner, and `failed`.
  1. **Create for a goal:**
     - size from WS-15's catalog;
     - region, defaulting to the main computer's;
     - a **hard budget cap** (the computer is drained and archived when the cap is 90% used);
     - **auto-shutdown** when the goal's placed jobs finish or after 30 min with no agent working.

     The retention contract (CJ-11) is shown in the same dialog, and creation needs the approval card.
  2. **Run.** It joins the owner's computers as a job computer (badge "job · ws9-race"), reachable through WS-3. Placement prefers it for the jobs it was created for.
  3. **Drain.** No new placements; running agents finish or hit the cap; open approvals are cancelled with notice.
  4. **Archive** (CJ-12), then **verify**: every manifest item is uploaded and checksummed. The bundle is checked with `git bundle verify`, and the PR head equals the pushed head.
  5. **Destroy** only after verify. If archiving fails, the computer stays up (still bound by the cap) and Needs you asks: Retry, Download what's there, or Destroy anyway (typed confirm).
- **CJ-11 Retention contract**, shown before creation and stored with the job computer:

| What | Kept automatically | Where after destroy | How long |
|---|---|---|---|
| Branch and PR | yes, pushed in drain | GitHub | as long as the repo |
| Agent pages, result blocks, decisions (block model) | yes | owner Postgres on the **main** computer (the job computer's agents write there through `computerLink`; a final DB dump covers anything local) | as long as the goal |
| Worktree as a git bundle, uncommitted work included | yes | owner storage (R2, tenant prefix `archives/<goalId>/<jobComputerId>/`), listed on the goal's Archive | 90 days, then asked (CJ-D2) |
| Logs, test and verification evidence (JSON/JUnit, Playwright traces ≤ 50 MB), screenshots | yes | same archive | 90 days, then asked |
| Lessons and skills the agents saved (`~/agents/lessons`, skills dirs) | yes | copied to the main computer's home (mirrored, spec 066) | kept |
| Files the owner marked Keep | yes | same archive | 90 days, then asked |
| Caches, `node_modules`, build outputs not marked Keep | no | — | deleted with the computer |
| Secrets, tokens, signed-in sessions, browser profiles | never | — | never archived |

  **You save yourself:** anything outside the worktree that you did not mark Keep, and files downloaded on that computer.
- **CJ-12 Archive manifest.** `job_computer_archives(id, owner_id, goal_id, job_computer_id, items jsonb [{kind, path, bytes, sha256}], total_bytes ≤ 2 GB, expires_at, state, created_at)`.
  - Objects are uploaded through the platform storage broker. The computer never holds the bucket credential: the same presigned-capability path as backups.
  - Secrets are excluded with the WS-15 redactor (on logs) and a path denylist (`.env*`, credential files, `~/.config/gh`, browser profiles).
- **CJ-13 Resume elsewhere.** From the goal's Archive, **Resume on <computer>** does the following:
  - places the work (CJ-3) and restores the bundle into a new Matrix-managed worktree (branches and uncommitted work);
  - re-attaches the agent pages (block model; they never left Postgres);
  - restores the status files;
  - restarts each agent on its harness with brief + status + its last handoff summary, the same as Move (MC-4.5).

  Another computer can therefore continue the work, not only see the final result. **Download archive** gives a zip; **Keep forever** removes the expiry.

## Data, contracts, security

- **Tables** (WS-4 ledger, coordinator-reserved versions):
  - `agent_footprints(owner_id, node_id, job_key, computer_id, peak_rss, p90_rss, samples, updated_at)`, ≤ 10 runs kept per job key;
  - `computer_pressure_events(computer_id, level, metrics jsonb, at)`, 7 days;
  - `reclaim_proposals(id, owner_id, computer_id, items jsonb ≤ 50, state, decided_by, decided_at, results jsonb)`;
  - `reclaim_trash(id, owner_id, path, original_path, bytes, expires_at)`;
  - WS-15 owns `job_computers` and `job_computer_archives`.
- **Operations:**
  - `agents.placement.plan|place`;
  - `agents.reclaim.{list, approve, approveItems, dismiss, undo}`;
  - `computers.pressure.get` (WS-3);
  - `jobComputers.{quote, create, get, drain, destroy}` and `archives.{list, get, resume, download, keep, expire}` (WS-15, with WS-4 for resume).
- **Auth:**
  - reclaim approve is human-only (owner session or a Face ID `mobile_action`);
  - job computer create/destroy is human-only, and create goes through an approval card;
  - archives are read by the owner, and by `agents.read` scoped tokens for listing only;
  - resume is owner only;
  - agents can request placement and read their computer's headroom (local token), but cannot approve reclaim or create computers.
- **Validation:** every path in a reclaim item or archive manifest goes through `resolveWithinHome`, the allowlist for caches and the Matrix-managed worktree registry, and is re-checked at execution. `bodyLimit` applies on every mutating route. Error codes: `insufficient_capacity`, `budget_exceeded`, `archive_failed`, `not_reclaimable`, `forbidden`.
- **Resources:**
  - footprint sampling every 15 s, in-memory windows capped per computer (LRU 1,024 nodes);
  - pressure events 7 days;
  - reclaim lists ≤ 50 items;
  - archives ≤ 2 GB each, with ≤ 20 archives per goal before Matrix asks.

## Failure modes

| Failure | Behavior |
|---|---|
| Footprint data missing | default estimates (CJ-2); placement still keeps 20% free |
| Pressure metrics unavailable (old macOS, container) | fall back to available memory and swap growth; strip says "pressure unknown" |
| State changes between the reclaim list and the tap | per-item re-check (CJ-9); skipped items reported |
| Undo after the Trash expired | worktree re-created from the pushed branch; cache rebuilds |
| Job computer hits its budget cap | drain → archive → destroy; work continues by Resume elsewhere |
| Archive upload fails | computer kept, Needs you asks (CJ-6.5); never destroyed with unarchived work unless typed confirm |
| Platform or provider down at destroy | destroy retried with backoff; billing stops at the provider's delete confirm; the job computer shows "destroying" |
| Resume target lacks room | placed by CJ-3, or queued or suggested like any job |

## Acceptance

| Journey | Web Desktop | Web Canvas | Electron Desktop | Web Mobile | Native Mobile |
|---|---|---|---|---|---|
| CJ-A Placement plan places 5 jobs on 3 computers with fake capacity; one queues with ETA; one gets a capacity suggestion (85.19) | e2e `placement-plan` | e2e | Electron lane | — | — |
| CJ-B Fake PSI rise pauses placements before thrash; one reclaim item; Reclaim frees listed items; a re-check skips a newly dirty worktree (85.20) | e2e `memory-pressure` + unit invariants | e2e | Electron lane | M17.9 | M17.9 + push at critical |
| CJ-C Create a job computer (fake provider) only after approval; budget cap drains it; archive verified before destroy (85.21) | integration `job-computer-lifecycle` + e2e | e2e | Electron lane | approve only | Face ID approve |
| CJ-D Resume elsewhere restores the bundle (uncommitted file present), reopens pages, restarts agents (85.22) | e2e `archive-resume` | e2e | Electron lane | read-only archive | read-only archive |
| CJ-E Never-touched invariants: active agent, dirty editor, uncommitted worktree, pinned server all survive a reclaim | unit + integration `reclaim-invariants` (fast-check) | — | — | — | — |

## Workstream split

| WS | Builds |
|---|---|
| **WS-4** (ENG-760) | `PlacementService` (estimates, placement, queue ETA, suggestions), pressure response (pause placements, hold heavy jobs), reclaim proposals and invariants, the Board placement plan, archive resume (with block model). Layer **M6** `feat(agents): capacity-aware placement, memory pressure and one-tap reclaim` and **M7** `feat(agents): resume a goal from a job-computer archive`, after M5. Backend via `delegate.sh` (Codex/Antigravity). |
| **WS-15** (ENG-771) | Job computer catalog, quotes against `budgets`, lifecycle (create, cap, auto-shutdown, drain, destroy), archive manifest and storage through the broker, 90-day expiry with the 7-day ask, the retention contract copy; the R2 retention answer for DB dumps. |
| **WS-3** | Computer health with headroom, PSI and macOS pressure, per-agent footprint sampling, pressure states in the fleet strip and the computers store. |
| **WS-17** | M17.9: reclaim and capacity decisions on phones (Face ID for spending). |

## Figma frames

| Frame | Node |
|---|---|
| 85.19 Placement plan · queue · capacity suggestion | `3371:229490` |
| 85.20 Memory pressure · placements paused · reclaim with one tap | `3371:229867` |
| 85.21 Temporary job computer · retention contract | `3372:296668` |
| 85.22 Goal › Archive · resume on another computer | `3372:296889` |
| 85.23 Temporary job computer · dark | `3372:297595` |
| M17.9 Needs you · reclaim and job-computer suggestion | `3372:297789` |

Prices in the frames ($/h, budget) are placeholders until WS-15 quotes them.

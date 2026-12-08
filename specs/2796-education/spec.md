# 2796: Matrix Academy (Matrix Education)

Status: Draft, proposed workstream · Owner: Hamed · Ticket: ENG-780 (parent ENG-756; related ENG-422 Academy app prototype) · Workstream: WS-18 (proposed) · Flags: `studio_v2` AND `studio_v2_academy` (personal), plus `studio_v2_academy_teams` and `studio_v2_academy_workshops`

Design: Figma `USFVlYYFZ3WKJBAzFZSceC`:
- Studio page, section **86 · Academy (Matrix Education)** (`3349:224665`). It holds frames 86.1–86.16 and the components board 86.0 (`3349:224669`).
- Mobile, section **82 · Mobile · M18 Academy** (`3361:228914`), frames M18.1–M18.5.
- Website page, section **08 · Academy (Matrix Education)** (`3362:57513`). It holds the /academy page, the /academy/teams page, homepage section inserts and `Web/Visual/Academy *` components.

Builds on:
- AI Insights (`ai-insights` on npm, repo `hindsight`; `Report` v1 in `src/schema/types.ts`; ENG-494)
- 651 AI usage (ENG-440, `full-history.md`)
- 2694 team AI usage (ENG-500; branch `spec/team-ai-usage`, spec only)
- 2784 Rabbits (WS-6), 2789 Team (WS-11), 2792 Lifecycle (WS-15)
- Matrix Advent (ENG-621): the lesson format and the points rules
- The public Academy in the site repo (`src/app/academy`, ENG-702)

## 1. Goal and users

Teach people to use AI from how they already use it. One product, named **Matrix Academy** everywhere (decision D5). It has three parts:

- **Personal (free in every plan).** You get an AI skill profile built from your agent history and Matrix usage, personalized tracks whose exercises run on your own projects, your rabbit as tutor, streaks, points and certificates.
- **Academy for teams (Contact us).** Admins and team leads see adoption and skill gaps by team and role, get recommended tracks per role, assign tracks, and follow progress and ROI. All org numbers are aggregates.
- **Workshops and education plans (Contact us).** A facilitator runs a live workshop for a cohort on Matrix computers, with exercises, a stuck-seat view and a live leaderboard. An education plan is a packaged multi-week curriculum with milestones and weekly reporting.

Users:

- **Learner** (Sara, an engineer): wants to get better with coding agents without reading docs.
- **Non-technical professional** (a PM or a commercial lead): starts from a placement, with no history.
- **Org admin or team lead** (Rosa): wants adoption and skills to grow and needs proof for leadership.
- **Facilitator** (Nora): runs a half-day workshop for 24 people.

Non-goals for v1:

- Paid individual courses.
- Third-party course authoring in the product. Educators go through the site's educators program, and content ships as reviewed track packages.
- Grading people for HR.
- Any per-person ranking outside a workshop.

## 2. Decisions (Hamed, 2026-12-08, Q/A in the education pane)

| # | Decision |
|---|---|
| D1 | Org view is aggregate by team and role (groups of 5+). Admins see per-person progress only on tracks they assigned. Each person sees their own full profile. |
| D2 | History source: the user uploads full agent history archives to their own Matrix computer (the ENG-440 full-history path). AI Insights runs there. |
| D3 | Tutor: the user's own rabbit takes a Tutor role. A default rabbit hatches if they have none. |
| D4 | Packaging: personal Academy is free in every plan. Academy for teams, workshops and education plans are "Contact us". Hamed sets prices. |
| D5 | Name: "Matrix Academy" in Studio, mobile and the site (`/academy`). |
| D6 | Exercises run in a throwaway git worktree of the user's real project on their Matrix computer. A sample repo is the fallback. |
| D7 | Certificates are private. The owner can publish a revocable public verify link (`app.matrix-os.com/cert/<slug>`). |
| D8 | Workshop leaderboard points: verified exercise +20, correct quiz answer +10, streak day +5 (Advent rules). Tokens and spend never count. Participants may use a nickname. |
| D9 | Spec number 2796 goes to Education. The bridge spec rename (open question 57) moves to 2797. |
| D10 | Contribution to org totals is on by default for members of an org that has Academy for teams. A member can opt out. |
| D11 | Org admins see the Team tab. A new **team lead** flag on WS-11 groups lets a lead see their own team's totals and assign tracks to it. |
| D12 | Workshop seats can be a temporary workshop pool or the participants' own computers, chosen per workshop. |
| D13 | Academy may use ENG-500 team usage data: in an org that runs ENG-500, adoption and weekly-active numbers read its `member_usage` rows instead of new plumbing. Academy still displays them only as aggregates (D1). Skill states still come from ED-30 contributions, because ENG-500 has no tool or feature data. |

## 3. What exists today

- **AI Insights** (v0.8.0, MIT) reads Claude Code, Codex, Cursor, Gemini CLI, Pi, OpenCode and imported Claude chat history.
  - It keeps numbers, tool metadata and redacted user prompts. It never keeps assistant text or tool output.
  - It computes `FINDING_KINDS` with stable ids, for example `unused_feature:subagents` and `repeated_failed_command:<cmd>`. It also computes feature use (`planMode`, `subagents`, `mcpServers`, `skills`, `webSearch`), `WORK_RATIO_KEYS`, usage and cost (`PRICING_VERSION`), facets, a narrative, and `RunSnapshot` comparisons (resolved, still open, new).
  - `ai-insights report --json` emits `Report` (`REPORT_VERSION=1`). It has no skill levels.
- **ENG-440 (spec 651)** is a POC.
  - `UsageEvent` covers tokens, cost and model per session, but no tool calls.
  - Tables: `ai_usage_sources`, `ai_usage_observations` (owner Postgres), behind `MATRIX_AI_USAGE_HISTORY`.
  - Routes: `GET /api/ai-usage`. `POST /api/ai-usage/ingest` and the archive backup are planned in `full-history.md`.
- **ENG-500 (spec 2694, not on main)** is a named, mandatory per-member usage leaderboard. It excludes tool calls and AI Insights personal stats. Academy does **not** reuse its privacy model (D1); see Q2.
- **Site Academy**: programmes and a syllabus in `src/academy/lib/*`, an AI gym, for-business pilots and an educators program. It has no pricing.
- **Advent**: the lesson schema (`mins`, `body`, `deeper`, `exercise{steps,prompt,matrix{action,where,check}}`, `quiz[3]`), points, streak and unlock rules.
- **WS-6 Rabbits** have templates, skills with evidence levels and routines. They have no tutor role yet.
- **WS-11** has org roles `org:admin` and `org:member` and groups ("teams"). It has no team lead.
- **WS-15** has no seats and no Contact-us path.

## 4. Scope by Figma frame

| Frame | Node | What it requires |
|---|---|---|
| 86.1 Home · in progress | `3354:224753` | Today's lesson (picked from the profile), stat tiles, AI Insights picks, tracks, tutor card, week streak, profile summary. |
| 86.2 Skill profile | `3354:225325` | Skills grouped as never tried, losing time, strong and growing, with evidence. Sources with counts. Time and tokens as context. Persona. "Fix these with lessons". Privacy line. |
| 86.3 Track detail | `3356:225313` | Lessons, with steps already proven by history marked done. Practice project picker with the worktree note. How the lesson is checked. Why it was picked. |
| 86.4 Lesson running | `3356:225769` | Lesson pane plus a real agent session in the exercise worktree. Run check, hints, quiz, Keep (opens a reviewed change in the real checkout). |
| 86.5 First run · upload | `3357:225809` | Detect local history (Electron), pick sources, pick a goal role, consent copy ("what happens" and "what never happens"), progress. |
| 86.6 No usage data | `3357:226223` | Empty meters, a 5-minute placement, starter tracks, Advent link. |
| 86.7 Completed | `3357:226698` | Certificate (private), Create verify link, PDF, before/after from the owner's own runs, next tracks. |
| 86.8 Home · dark | `3357:227143` | 86.1 in Dark mode. |
| 86.9 Team overview | `3358:226683` | Totals, gaps by role, table by team. A team under 5 people shows "Too few people to show". Assign. Export. |
| 86.10 Assign dialog | `3358:227262` | Track, targets (role, team, people), due date, note, "what you will and won't see". |
| 86.11 Assigned + ROI | `3358:227440` | Assignment funnel, per-person rows for this assignment only, ROI medians (5+), workshop upsell. |
| 86.12 Not enabled | `3358:227938` | Upsell with Contact us. Members never see this page. |
| 86.13 Facilitator console | `3359:227677` | Exercise push, seat grid from check results, Needs you (stuck, hand up, idle), leaderboard. |
| 86.14 Participant seat | `3359:228289` | 86.4 plus a workshop bar: timer, rank, nickname, Raise hand, Export to my Matrix. |
| 86.15 Education plan | `3359:228465` | Weeks, milestones, cohort completion, reporting config, offer. |
| 86.16 Console · dark | `3359:228918` | 86.13 in Dark mode. |
| M18.1–M18.5 | `3361:228918`, `3361:229267`, `3361:229572`, `3361:229899`, `3361:230174` | Mobile today, lesson driving, progress, certificate, dark. |
| Website 08 | `3363:59314`, `3363:65072`, `3365:64683`, `3365:68893`, `3364:63751`, `3364:64196` | /academy and /academy/teams on desktop and mobile, homepage section insert, Plans section with Contact us. Built in the site repo (ENG-702). |

New components on board 86.0:
- `Academy/Skill row`, `Lesson step`, `Track card`, `Stat tile`, `Insight card`, `Certificate`, `Team row`, `Leaderboard row`, `Participant tile`, `Week row`, `Progress bar`
- icons `graduation-cap`, `flame`, `award`, `trophy`

The rail gets an **Academy** item after Brain (`registerRailItem`, WS-3 registry). On mobile, Academy sits under More.

## 5. Requirements

### 5.1 History, profile and skills

- **ED-1 Upload.**
  - Electron Desktop detects local history in the same paths AI Insights reads. The user picks sources; nothing uploads before they press Upload.
  - Files go over the authenticated gateway connection into `~/history/<source>/` on the chosen Matrix computer, using the ENG-440 full-history ingest with SHA-256 per file and a resumable checkpoint.
  - Web and CLI: `matrix history upload [--source …]` (WS-2 CLI parity).
- **ED-2 Analyze on the computer.** The gateway runs the AI Insights analyzer (pinned npm version, run in-process or as a child process, no network) over `~/history` plus Matrix chat history. It stores the `Report` and `RunSnapshot` under `~/history/.insights/`. Re-runs happen daily while history changes, and on demand.
- **ED-3 Skill catalog.** `packages/contracts/src/academy/skills.ts` holds a versioned catalog (`SKILL_CATALOG_VERSION`). Each skill maps to AI Insights signals:
  - Plan mode: `planFirstShare`
  - Subagents and parallel work: `unused_feature:subagents`, `parallelism`
  - MCP and tools: `unused_feature:mcp`
  - Skills: `unused_feature:skills`
  - Recovering from failures: `repeated_failed_command`, `tool_error_hotspot`
  - Managing context: `context_resets`, `long_sessions`
  - Tests before done: `no_tests_before_done`
  - Permission profiles: `permission_prompt_load`
  - Session reuse: `cache_miss_cost`
  - Model choice: `expensive_model_for_simple_work`
  - Project instructions: `repeated_instruction`
  - Clear briefs: `correctionsPerSession`, `slow_correction`
  - More than one harness: `single_harness_only`
- **ED-4 Levels.**
  - A level is 0–5 with a state: `strong`, `growing`, `never_tried` or `losing_time`. Levels come only from evidence: feature shares, findings and ratios.
  - **Tokens, cost and volume never change a level** (a property test asserts it).
  - Below 10 sessions the profile shows "not enough data".
- **ED-5 Matrix usage.** ENG-440 `UsageSummary` adds tokens, estimated USD (null when unpriced, never $0), models and active days as context on 86.2.
- **ED-6 Placement.** Users with no history take 6 questions and one small agent task, which seeds levels marked `source: placement`.
- **ED-7 Delete.** Settings › Academy has "Delete history copy" and "Delete profile and progress". Deleting also removes derived data and any contributions (ED-30), and unpublishes certificates.

### 5.2 Tracks, lessons, exercises

- **ED-10 Content.**
  - Tracks are versioned packages under `home/system/academy/tracks/<trackId>/` (OS-owned template files, upgraded by template sync).
  - Each package has `track.json` (id, version, roles, lessons) and one file per lesson. A lesson follows the Advent shape plus `check` and `skills` (the skill ids it teaches).
  - Content is reviewed in the repo. No user or org can inject check scripts in v1.
- **ED-11 Picking.**
  - Today's lesson is the highest-value open lesson: a gap the profile shows, inside a started or assigned track, with assigned tracks first near their due date.
  - A lesson whose skill the history already shows as `strong` is marked "done from your history" and can be redone.
- **ED-12 Exercise run.**
  - Start creates `academy/<trackId>-<lesson>-<n>` as a git worktree of the chosen project on the chosen computer, using WS-1 spawn primitives.
  - It opens a pane with the user's harness through WS-4 spawn and the lesson pane beside it.
  - No project means a sample repo is cloned from the track package.
- **ED-13 Check.**
  - The check runs on the computer inside the worktree: a declared command list with a timeout (60 s default, 300 s max), a cgroup limit, no network and read-only outside the worktree. Results are `passed`, `failed` (with the failed criteria) or `couldnt_run`.
  - `couldnt_run` is never counted as a failure and never awards points.
- **ED-14 Keep.** Keep opens the worktree diff as a reviewed change (branch plus diff card) in the real checkout. Nothing merges automatically.
- **ED-15 Quiz.** 3 questions, scored locally.
- **ED-16 Points and streaks.**
  - Points are written to an append-only ledger with an idempotency key, using `INSERT … ON CONFLICT DO NOTHING`.
  - A streak day counts one lesson or one resolved finding in the owner's time zone.
  - One freeze is earned per 7 streak days, with at most 2 held. Advent days count.
- **ED-17 Tutor (WS-6).**
  - The user's rabbit gets the role `tutor`: a routine plus a skill pack. It can read lesson content, check results and the profile summary. It cannot read raw history.
  - Hints use the owner's selected app-AI route. Without AI access the lesson still works, without hints.
  - Streak nudges go through the rabbit's normal channels and respect quiet hours.

### 5.3 Certificates

- **ED-20** A certificate is issued when every lesson in a pinned track version has passed its check, and the capstone, if any, is reviewed.
- **ED-21** Publish registers `{slug (128-bit random), displayName, trackTitle, trackVersion, issuedAt}` with the platform, served at `app.matrix-os.com/cert/<slug>` (platform pre-VPS surface).
  - Revoke deletes the record. The page then returns 410 "no longer available".
  - No email, owner id or profile data is published.

### 5.4 Academy for teams

- **ED-30 Contributions (D10).**
  - A member's gateway sends one row per period (weekly) to the platform with the idempotency key `(orgId, actorId, period)`. The row holds:
    - a role, and the member's group ids;
    - skill states, coarsened to `never_tried | tried | regular`;
    - adoption flags (active weeks);
    - assigned-track progress;
    - ROI deltas for finished tracks, bucketed.
  - It never holds transcripts, prompts, paths, repo names, session ids, model names, tokens or cost.
  - Opting out stops new rows and deletes past rows. Leaving the org deletes them too.
- **ED-31 Aggregation.**
  - The platform computes totals per org, team and role. Any cell with fewer than **5** contributors is withheld at query time, and a team view also hides complementary cells that would allow subtraction (min group 5 on both the cell and the rest).
  - Contribution rows are never returned by any API.
- **ED-32 Who sees it (D11).**
  - `org:admin` sees the whole org.
  - A team lead (WS-11 group flag `lead`) sees only their groups.
  - Members see nothing until the feature is enabled. After that they see only their own data.
- **ED-33 Assignments.**
  - An admin or lead assigns a track to a role, group or person, with a due date and a note.
  - Each assignee's gateway reports `{state, startedAt, finishedAt, certificateIssued}` for that assignment only. This per-person data is visible to the assigner and to org admins. People see who assigned the track.
- **ED-34 ROI.** For finishers, each person's own before/after (the AI Insights `RunComparison` around the track) is reduced on their computer to bucketed deltas and reported as group medians (5+). The UI labels these numbers as estimates.
- **ED-35 Not enabled.** The upsell (86.12) appears for admins. Enabling is an operator action after a sale: WS-15 entitlement `academy_teams`, no self-serve checkout in v1.

### 5.5 Workshops and plans

- **ED-40 Workshop.**
  - An org entity holds the facilitator(s), track, schedule, seat mode (`pool | own`, D12) and a nickname policy.
  - Pool seats are short-lived Matrix computers, provisioned by the platform only for an entitled org: the operator approves and sets a cost cap. They are destroyed at session end plus 2 h.
  - In own-computer mode, participants join with their account and grant the facilitator time-boxed observe access.
- **ED-41 Console.**
  - Seat state comes from check results and agent status (working, stuck, done, idle). A seat is stuck after 3 failed checks, a raised hand, or 6 min idle.
  - Open a seat is read-only. Take control uses WS-9 Teleport and requires the participant's accept.
- **ED-42 Leaderboard.** Built from the points ledger events of workshop seats (D8). Shown by nickname or name, as each participant chooses.
- **ED-43 Export.** "Export to my Matrix" copies the worktree and progress from a pool seat to the participant's own computer before the reset.
- **ED-44 Education plan.**
  - Weeks contain lessons, live sessions and a milestone.
  - Sponsors receive a weekly email with completion, milestones, attendance and group outcomes (5+).
  - Reports never contain profiles, answers or attempts.

## 6. Privacy and consent

- The first-run consent (86.5) states what happens and what never happens. Upload requires an explicit press, separately for each source. The consent text is versioned and the accepted version is recorded.
- History and profile live in owner storage: the owner's Matrix computer home and the owner Postgres. Matrix servers do not receive transcripts. Nothing trains models.
- The org sees only ED-30 rows through ED-31 aggregates, plus assigned-track progress (ED-33). The Team tab shows a standing privacy line. 86.10 states what the assigner will and won't see.
- Workshops are visible to their cohort: seat state and leaderboard (by nickname if chosen). The facilitator sees seat screens only on Open (read-only) or Take control (accepted).
- Constitution:
  - Principle I (owner data): history and profile are owner data and exportable.
  - Principle VII (org boundary): org tables hold only contributed aggregates-inputs and assignment progress; leaving the org deletes them.
  - The team lead flag is a scoped permission on org-owned resources (groups), which Principle VII RBAC allows.

## 7. Data model

**Owner Postgres (gateway, Kysely, one transaction per multi-row write):**

| Table | Contents |
|---|---|
| `academy_profile` | `owner_id`, `catalog_version`, `report_version`, `computed_at`, `skills jsonb` (≤ 32 KB), `summary jsonb` |
| `academy_progress` | `owner_id`, `track_id`, `track_version`, `lesson_id`, `state`, `attempts`, `passed_at`; UNIQUE (`owner_id`, `track_id`, `lesson_id`); writes use `WHERE revision = :base` |
| `academy_points` | append-only: `event_id` UNIQUE, `kind`, `points`, `workshop_id` null, `created_at` |
| `academy_streak` | `current`, `best`, `freezes`, `last_day`, `tz` |
| `academy_exercise_runs` | `id`, `computer_id`, `project`, `worktree`, `status`, `expires_at` |
| `academy_certificates` | `id`, `track_id`, `track_version`, `issued_at`, `public_slug` null, `revoked_at` |
| `academy_settings` | tutor rabbit id, contribution opt-out, consent version |

History archives and AI Insights output are files under `~/history`. ENG-440 tables hold usage events.

**Platform Postgres (org-scoped, WS-18 module under `packages/platform/src/academy/`):**

| Table | Contents |
|---|---|
| `academy_org_settings` | `org_id`, `enabled`, `entitlement`, `contribution_default` |
| `academy_contributions` | `org_id`, `actor_id`, `period`, `role`, `group_ids`, `metrics jsonb` (≤ 4 KB); PK (`org_id`, `actor_id`, `period`); retained 13 months; no read route |
| `academy_assignments` | `id`, `org_id`, `track_id`, `target jsonb`, `due_at`, `note` (≤ 500 chars), `created_by` |
| `academy_assignment_members` | `assignment_id`, `actor_id`, `state`, `started_at`, `finished_at`, `certificate_issued` |
| `academy_workshops`, `academy_workshop_seats`, `academy_plans`, `academy_plan_weeks` | Workshop and plan entities. |
| `academy_public_certificates` | `slug` PK, `display_name`, `track_title`, `track_version`, `issued_at` |

## 8. Contracts, SDK, routes, events

Contracts live in `packages/contracts/src/academy/` (Zod 4): skills catalog, `AcademyProfile`, `Track`, `Lesson`, `CheckResult`, `Contribution` (strict, with a field allowlist), `Assignment`, `Workshop`, and the WS frame schemas. The SDK is `client.computer(slot).academy.*` and `client.org(orgId).academy.*` (WS-2 layout `packages/client/src/academy/**`). CLI: `matrix history upload` and `matrix academy status|tracks|start <lesson>`.

**Gateway routes (exact runtime owner only; `bodyLimit` on every mutating route, DELETE included; params validated):**

| Route | Purpose |
|---|---|
| `GET /api/academy/home` | Home data (86.1). |
| `GET /api/academy/profile` | Skill profile (86.2). |
| `POST /api/academy/insights/runs` | Start an AI Insights run. |
| `GET /api/academy/insights/runs/:runId` | Run status. |
| `GET /api/academy/tracks` | Track list. |
| `GET /api/academy/tracks/:trackId` | Track detail. |
| `POST /api/academy/lessons/:lessonId/start` | Start an exercise run. |
| `POST /api/academy/runs/:runId/check` | Run the check. |
| `POST /api/academy/runs/:runId/quiz` | Submit the quiz. |
| `POST /api/academy/runs/:runId/keep` | Open the reviewed change. |
| `DELETE /api/academy/runs/:runId` | Remove an exercise run. |
| `POST /api/academy/certificates/:id/publish` | Publish a verify link. |
| `DELETE /api/academy/certificates/:id/publish` | Revoke it. |
| `GET`, `PUT /api/academy/settings` | Tutor, contribution opt-out, consent. |
| `DELETE /api/academy/data` | Delete profile and progress. |

History upload reuses ENG-440 `POST /api/ai-usage/ingest` plus the archive path.

**Platform routes:**

| Route | Who |
|---|---|
| `GET /academy/orgs/:orgId/overview?group=&period=` | Admin or lead. |
| `POST /academy/orgs/:orgId/assignments`, `GET /academy/orgs/:orgId/assignments/:id` | Admin or lead. |
| `POST /academy/orgs/:orgId/workshops`, `GET /academy/orgs/:orgId/workshops/:id` | Facilitator or admin. |
| `GET /ws/academy/workshops/:id` (query-token allowlisted) | Facilitator or participant. |
| `/academy/orgs/:orgId/plans*` | Admin. |
| `POST /internal/academy/contributions`, `POST /internal/academy/assignment-progress`, `POST /internal/academy/certificates` | VPS gateways, with `UPGRADE_TOKEN` + `MATRIX_HANDLE`, the existing pattern. |
| `GET /cert/:slug` | Public. |

**Events** (PostHog, no PII, no skill data): `academy_profile_built`, `academy_lesson_started`, `academy_check_passed`, `academy_certificate_issued`, `academy_assignment_created`, `academy_workshop_started`. Runtime switches use `resolveRuntimeSwitch` and `useFeatureFlag`, and fail closed.

## 9. Security architecture

**Auth matrix:**

| Actor | Can |
|---|---|
| Owner | Everything personal, on their own computer. |
| Org admin | Org overview, assignments, workshops and plans for their org. |
| Team lead | Overview and assignments scoped to the groups where they are lead. |
| Facilitator | Their workshop: console, seat observe after consent. |
| Participant | Their own seat, the workshop leaderboard and their own export. |
| Public | `GET /cert/:slug`. |

Everything else gets a 404 for unknown resources and a 403 for known resources without access, never leaking existence across orgs.

Rules:
- **Validation.** Zod on every body, param and query. Track and lesson ids match `SAFE_SLUG`. Project and worktree paths resolve with `resolveWithinHome`. Notes and nicknames are capped and stripped of control characters.
- **Contribution schema.** The schema is `.strict()` with an allowlist, and the server rejects any unknown field. A test feeds a full `Report` and asserts that no forbidden field crosses.
- **Check isolation.** Check commands come only from reviewed track packages (signature or hash pinned in the host bundle manifest). They run with a timeout, cgroup limits, no network namespace and a read-only bind outside the worktree.
- **Workshop observe.** Observe and take-control reuse WS-9 Teleport consent. The consent token is time-boxed to the session and revoked at the end.
- **Errors.** Clients get generic messages. Provider and path details are logged server-side only. Client stores allowlist error strings.
- **Public certificates.** Rate-limited, `noindex` by default, and the slug is not guessable.
- **Pool seats.** Seats belong to the org and are isolated per participant. Seats cannot read each other. Destroying a seat deletes its disk.

## 10. Integration wiring

1. **Gateway startup.** `startup/academy.ts` registers the routes and the daily insights scheduler (WS-6 Schedules if present, otherwise a local timer cleared on shutdown). It also registers the exercise-run sweeper and the contribution sender. Each depends on the owner Postgres and fails closed (503) when it is missing.
2. **Platform.** The module mounts under the existing auth middleware and adds the cert page to the pre-VPS app shell. Org pages read WS-11 membership and groups.
3. **UI.**
   - `packages/ui/src/academy/**` holds the surfaces. Mounts are single-line: `registerRailItem("academy")` (WS-3), `registerTabSurface("academy")`, `registerBuiltinSurface("__academy__")` for Web Canvas (WS-9), and `registerSettingsPage({id:"academy"})` (WS-15).
   - The tutor uses the WS-6 `rabbits.roles` API. Exercises use WS-1 and WS-4 spawn.
4. **Mobile.** WS-17 adds M18 screens under More, using the same SDK.
5. **Site.** ENG-702 builds the website frames from section 08 in `FinnaAI/matrix-os-site`.

## 11. Failure modes

| Failure | Behavior |
|---|---|
| Upload interrupted | Resume from the checkpoint. A file whose hash mismatches is re-sent. A partial source is marked `incomplete` and is not analyzed. |
| AI Insights run fails or times out (10 min cap) | The last good profile stays, with a "Couldn't refresh, retry" banner. |
| No history and no placement | 86.6. |
| Computer asleep or unreachable | Start offers to wake it, or switch computer. A check never runs on a stale worktree. |
| Worktree creation fails | Offer the sample repo. The failed run is cleaned up. |
| Check couldn't run | No points and no failure count. Shows "Check couldn't run" with a retry. |
| Tutor AI unavailable or out of credit | The lesson continues without hints. |
| Contribution send fails | Retry with backoff using the same idempotency key. Drop after 7 days. |
| Aggregate below 5 | Hidden, never an error. |
| Track version changes mid-track | Progress is pinned to the started version. The user can upgrade explicitly. |
| Concurrent check and quiz | Revision-guarded update. |
| Pool provisioning fails | That seat is unavailable and the facilitator can reassign it. |
| Workshop WebSocket drop | Reconnect, then a snapshot, then deltas. |
| Session end | Seats get export prompts 10 min before reset. |
| Member leaves the org | Contributions are deleted. Assignment rows show "former member". |
| Certificate publish fails | The certificate stays private and the error is shown. |

## 12. Resource management

- **Upload.** ENG-440 limits (2,000 files, 64 MB per file) plus 20 GB per owner, checked before the upload starts. Only one active upload per computer.
- **Exercise worktrees.** At most 10 active per owner, removed after a 7-day TTL. The sweeper uses `lstat` and skips symlinks.
- **Insights runs.** One at a time per owner.
- **Workshop realtime.** At most 500 participants per workshop and 20 workshops live per org. Stale subscribers are evicted by `lastTouched` (60 s). The leaderboard cache is bounded. Subscribers are drained on shutdown.
- **Contributions.** One row per member per week, 13-month retention, deleted on opt-out.
- **Pool seats.** Destroyed at session end + 2 h. A daily reconciler destroys orphans. The operator cost cap is enforced before provisioning.

## 13. Performance budgets

- Academy home renders from cache in under 300 ms (p95 local) and refreshes in the background.
- Profile query: under 150 ms.
- A check result reaches the UI within 2 s of the check finishing.
- Workshop seat state reaches the facilitator within 2 s of the event, p95, at 500 seats.
- Org overview: under 500 ms for 2,000 members.

## 14. Surface matrix and acceptance

| Surface | Scope | Acceptance (Playwright or Detox, plus live evidence) |
|---|---|---|
| Electron Desktop | Everything, including history detection (86.5) and the facilitator console. | First run: detect, upload, profile appears. Start a lesson, check passes, +20, streak +1. Publish and revoke a certificate. Admin sees 86.9 with a hidden under-5 team. Assign, and the assignee's progress appears. Run a 3-seat workshop, see a stuck seat flagged, leaderboard updates. Dark mode. |
| Web Desktop | Everything except local history detection (shows the CLI or Electron path). | Same as Electron minus detection. Upload through `matrix history upload` in a test VPS. |
| Web Canvas | Academy as the `__academy__` window. | Opens from the launcher. Lesson pane and agent pane work in windows. State survives a presentation switch. |
| Native Mobile | M18: today, lesson driving, progress, certificate. Team admin and the facilitator console are **N/A in v1** (desktop-only, recorded limitation). | Start a lesson from the phone, the agent runs on the computer, check result streams in. Certificate verify link. Dark mode. |
| Web Mobile | Same as Native Mobile. | Same flows in the mobile browser shell. |
| Website (site repo) | /academy, /academy/teams, homepage insert. | Matches section 08. Contact us goes to the existing book-demo or lead flow. |

Property tests:
- Levels are invariant to token and cost scaling.
- A contribution never contains forbidden fields.
- An aggregate is never returned for fewer than 5 contributors, including by subtraction.
- The points ledger is idempotent.

## 15. Workstreams and layers

**Proposed WS-18 · Academy** (spec 2796). It owns:
- `packages/contracts/src/academy/**`
- `packages/gateway/src/academy/**`, `startup/academy.ts`
- `packages/platform/src/academy/**`
- `packages/client/src/academy/**`
- `packages/ui/src/academy/**`
- `home/system/academy/**`

Contributions from other workstreams (single-line or small, owned by them):

| WS | Contribution |
|---|---|
| WS-6 | `tutor` rabbit role, routine and skill pack (ED-17). Default rabbit for users with none. |
| WS-11 | Group `lead` flag and its scope check (D11). Membership reads for aggregates. |
| WS-15 | `registerSettingsPage("academy")`. Entitlement `academy_teams` / `academy_workshops`, operator-enabled. Contact-us link. |
| WS-3 | Rail item registration (Academy after Brain). |
| WS-9 | `__academy__` built-in for Web Canvas. Teleport consent reused for workshop take-control. |
| WS-1, WS-4 | Worktree and agent spawn for exercise runs. |
| WS-2 | SDK namespaces, OpenAPI, CLI `matrix history upload` and `matrix academy …`. |
| WS-16 | Advent days count toward streaks. Activation event hook. |
| WS-17 | M18 mobile screens. |
| Site (ENG-702) | Website section 08. |
| ENG-440 | Full-history ingest and archive. WS-18 lands it as layer A1 if ENG-440 hasn't. |

**Stacks (at most 6 layers each):**

| Stack | Layers |
|---|---|
| A · Personal | A1 contracts + skill catalog + content format + history ingest. A2 insights runner + profile. A3 tracks, exercise runner, checks, points and streaks. A4 personal UI 86.1–86.8 + tutor wiring. A5 certificates + public verify. |
| B · Teams + workshops | B1 contributions + aggregation (k ≥ 5) + team lead scope. B2 assignments + progress + ROI. B3 team UI 86.9–86.12. B4 workshops: platform entities, seats, realtime. B5 console + participant bar 86.13–86.16. B6 education plans + weekly report. |

**Proposed wave:** Wave 3, after WS-6 core, WS-11 groups and WS-15 settings land. Stack A can start in Wave 2 behind its flag.

## 16. Risks and open questions for Hamed

- **Q1.** Resolved: ENG-780 was created (Hamed, 2026-12-08).
- **Q2.** Resolved (D13): Academy may read ENG-500 rows for adoption, and shows them only as aggregates. Remaining risk: in an org with ENG-500, members already see named usage there. Academy's "aggregate only" promise covers Academy screens, not the ENG-500 app.
- **Q3.** v1 track catalog. ENG-422 already has a beginner-first curriculum prototype: 9 main courses, 91 lessons, plus 81 optional practice labs (local commit `35d7b81e58`, not pushed). *Recommend:* convert that curriculum into ED-10 track packages first. Then add:
  - Prompting foundations
  - Your first agent (from the AI gym)
  - Agentic coding
  - Connect your tools with MCP
  - AI at work for PMs
  - Agents for data work
  - AI for sales and success
  - Swarms (parallel agents)
  - The Advent syllabus becomes the "Learn AI in 24 days" track.
- **Q4.** Who authors content. *Recommend:* Matrix team plus the educators program, reviewed in the repo, with a revenue share deferred.
- **Q5.** Prices for Academy for teams, workshops, plans and pool seats: Contact us placeholders until Hamed sets them.
- **Risk.** Uploading full history moves transcripts onto the Matrix computer (D2). Mitigation: per-source consent, secret stripping before analysis, a delete control, and owner-only storage.

## Program reconciliation (2780, 2026-12-08)

Added to the 2780 workstream table as **proposed** WS-18. Ticket: ENG-780. It stays proposed until Hamed puts it into a wave. The decision is logged in `design-decisions-log.md`. Open question 57 now points the bridge rename to 2797.

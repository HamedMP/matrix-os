# 2784: Rabbits (life-sim personal agents) and the plush mascot

Status: Draft · Owner: Hamed · Workstream: WS-6 · Ticket: ENG-762 (parent ENG-756; related ENG-612) · Flags: `studio_v2` + `studio_v2_rabbits` · Design: Figma `USFVlYYFZ3WKJBAzFZSceC` sections 75 Rabbits (`3157:126088`), 76 Mascot (`3158:148715`), J2/J3/J4 34.x, L10.5, Mobile M6 Rabbits (`3210:190613`) · Program: `specs/2780-studio-v2-program/`

## Goal and users

People get personal agents by hatching a character, not by configuring a model. Creation follows Purpose → Personality → Skills → Environment → Rabbit. Model, prompt, tools and workflow still exist, but only behind Advanced. A rabbit has:

- traits that shape behaviour;
- skill bars that fill only from measured results;
- need meters that turn into "Needs you";
- a home computer, a daily routine, an autonomy level and a budget;
- optional membership in a warren, which is a team with a shared board and shared memory.

Users:

1. **Individual developers.** They start from the 18 developer templates (34.1).
2. **Non-technical owners.** They use Simple mode (R.12) and the first rabbit from Her onboarding (C7).
3. **Org members.** They see org rabbits next to their own (R.1).

IP rule (decision log): use the life-sim mechanics only. No Sims names, no plumbob, no Simlish, no copied art.

## What exists today (verified on `origin/main` 931aa156b6, 2026-12-07; line numbers re-checked in review)

The gap reports call this workstream WS-5 and spec 2778. The program spec renumbered it to WS-6 and spec 2784; this spec follows the program.

| Fact | Evidence |
|---|---|
| "Bots" are `ChatAgent` definitions stored as files under `~/agents/custom/chat-bots/<ownerKey>/`, with an owner advisory lock in Postgres. There is a cap of 100. | `packages/gateway/src/chat/agent-store.ts:20,88,103` |
| The bot runtime has 161 TypeScript files: tasks, interactions, grants, approvals, memory, routines and operations. | `packages/gateway/src/bots/`; tables in `bots/database-migrations.ts:51-342`; ordered list `BOT_MIGRATIONS` at `:363` (versions 1–18, last at `:383`) |
| Routine schedules are `once`, `interval` and 5-field `cron` + tz. There is no RRULE and no event trigger. | `packages/contracts/src/bots/routines.ts:16-27` |
| Task blocked reasons are an allowlist of 9 codes (including `deadline_reached`). Task status includes `waiting_person` and `waiting_capacity`. This is the raw signal for needs. | `contracts/src/bots/tasks.ts:18-28`, `bots/database-migrations.ts:121-145` |
| Interactions have kinds `question`, `account_choice`, `connect_request`, `approval`, a `blocking` flag and status `pending/resolved/expired/cancelled`. | `bots/database-migrations.ts:179-200`, `contracts/src/bots/interactions.ts:27,84` |
| Tasks carry a `budget.microUsd` field, but **nothing increments it**: it is only initialised to 0 at task creation. The inference broker passes `include_usage` through without recording it. There is no per-bot spend today. | `bots/repositories/tasks.ts:122` (only write); `bots/broker-inference.ts:504` |
| Bot events are per-chat outbox events. There is no owner-level rabbit stream. | `bots/events.ts:16-22,35-50` |
| Memory supports `forget` and `confirm` only. There is no pin and no edit. | `bots/routes.ts:238-250`, `contracts/src/bots/memory.ts` |
| Recipes are a server catalog of 11 entries (plus 1 retained), not the 24 templates in Figma. | `bots/recipe-catalog.ts:78-252` (`RECIPES`), `:253` (`RETAINED_RECIPES`) |
| Avatars are a procedural SVG rabbit with hard-coded hex palettes, keyed by `avatarSeed`. | `packages/ui/src/chat-agents/RecipeRabbit.tsx:6-15`; `contracts/src/bots/bot.ts:34` |
| **Migration trap:** the bot runner throws `newer_schema` when the database holds a version the code does not know. Adding v19+ to `BOT_MIGRATIONS` would break bots after a host-bundle rollback. | `bots/database.ts:316` |
| `server.ts` is 1,970 lines, just under the 2,000-line `large-file` failure. | `packages/gateway/src/server.ts` (startBots at `:1531`) |
| The owner lock is `lockChatAgentOwner` inside a Kysely transaction. | `chat/agent-store.ts:103-106`, `chat/agent-owner-lock.ts` |
| Bot routes take the principal from an injected `getPrincipal` and apply a shared body `limit`; memory routes are `POST /api/chat-agents/:agentId/memory/:itemId/{forget,confirm}`. The gateway helper is `requireRequestPrincipal`. | `bots/routes.ts:240-251`, `request-principal.ts:170` |
| Chat-led creation proposals (`bot.creation.propose`, `bot.settings.propose`) are in open stack #3614/#3616 (ENG-85/ENG-711), not on main. ENG-209's #2600–#2603 have been stale since 2026-10-14. | `gh pr view` |

## Scope by Figma frame

Every frame in sections 75 and 76 is listed, plus the rabbit frames that sit in other sections. A frame owned by another workstream is listed with that owner. WS-6 then supplies the interface it uses.

| Frame (node) | Requirement |
|---|---|
| R.1 Your rabbits `3154:115928`, R.1d dark `3173:136577` | FR-1, FR-2, FR-40 ("The rabbit" pinned first) |
| R.2 Rabbit profile `3154:116976`, R.2d dark `3173:136736` | FR-3, FR-4, FR-5 |
| R.3 Hatch 1 Purpose `3154:117914` | FR-6, FR-7 |
| R.4 Hatch 2 Personality `3154:118871` | FR-6, FR-8 |
| R.5 Hatch 3 Skills `3154:119773` | FR-6, FR-9 |
| R.5b Hatch 4 Environment `3157:147228` | FR-6, FR-10 |
| R.5c Hatch 5 hatches `3157:147914` | FR-11 |
| R.5d Traditional vs Matrix `3157:148553` | FR-12 |
| R.6 Warren `3157:102858` | FR-20 |
| R.7 Daily routine `3157:103790` | FR-21 |
| R.8 Relationships `3157:104722` | FR-22 |
| R.9 World `3157:105679` | FR-23 |
| R.10 Needs you `3157:106538` | FR-14, FR-15 |
| R.11 Autonomy `3157:107429` | FR-16 |
| R.12 Simple mode `3157:108311` | FR-13 |
| R.13 Rabbit states `3157:109237` | FR-17 |
| 76-A Hero poses `3158:148718` | FR-30 |
| 76-B Rabbit family `3158:149666` | FR-30, FR-31 |
| 76-C Flat 2D set `3158:152576` | FR-31 |
| 76-D 3D set `3160:128728` | FR-30 |
| 76-E Usage `3160:126193` | FR-11 (egg), FR-17 (empty), FR-32, FR-8 (look customiser "Rosie"), FR-33 (light/dark check). Its "Floating rabbit on the Desktop" (72 px 3D head, state ring, waiting count) is WS-14's overlay, which consumes `RabbitAvatar` and `rabbit.status`. Its "Website hero idea" is the site repo (ENG-702), which consumes the exported renders. |
| 76-F Style guide `3161:110034` | FR-31, FR-33 |
| 76-G Plush family `3165:111861` | FR-30, FR-34 |
| 76-H Plush heads `3177:121347` | FR-32 |
| Components `Studio/Rabbit avatar` `3153:138049`, `Mascot/Rabbit flat` `3158:152966`, `Mascot/Rabbit 3D` `3160:128731`, `Mascot/Rabbit avatar` `3179:121562` | FR-30–FR-32 |
| 10.1–10.3 Agent builder `3076:26032/26408/26776` | FR-7 (chat-led mode of the same draft) |
| 34.1 Template gallery `3147:87614` | FR-24 |
| 34.2 Builder does one real piece first `3147:88213` | FR-25 |
| 34.6 Triggers and schedules `3147:90009` | FR-26 |
| 34.7 Workers and PR back `3147:90537` | FR-27 (consumes WS-4) |
| 34.8 Share and import a template `3148:92974` | FR-28 |
| 34.9 Teach a task `3148:93273` | FR-29 (consumes WS-9) |
| 34.3 Runs 24/7, take-over `3147:88703` | FR-18 (live pane from WS-9) |
| 34.13 Settings: approval rules, who can ask `3148:95225` | FR-16 (WS-15 mounts it) |
| 3d.1 Agents: Rabbits tab `3043:6398` | FR-2 (WS-4 mounts `RabbitGallery`) |
| 3d.3 Rabbit detail: run history `3043:7531` | FR-19 |
| 3e.1–3e.4 Schedules: empty, list, new, runs `3045:7290/7727/8318/8842` | FR-39 (**proposed** WS-6; WS-3 spec 2781 open question 4 asks who owns it) |
| M6 · Rabbits (Mobile page) `3210:190613` | Section header only: "Gallery, life-sim profile, hatch flow and the one-tap Needs you fix." No frames drawn yet. WS-17 renders it from WS-6's shared model (see surface matrix) |
| L10.5 Right-click a rabbit `3186:144528` | FR-35 |
| Owned elsewhere: 34.4/34.5 inbox (WS-4), 34.10 memory upkeep (WS-5), 34.11 (WS-15), 34.12 (WS-5), 34.14 (WS-9), 18.5/18.7/24.1 overlay (WS-14), 41.0–41.4 WhatsApp/Telegram and 42.0–42.4 Slack boards (WS-13; they address rabbits by handle, FR-37), 81.16 Telegram needs-you (WS-13), C7 Her (WS-7; draft `source: onboarding`), 78.28 discovery bridge (WS-12; draft `source: discovery`), 81.11 chat-import suggested rabbits (WS-16; draft `source: import`), 38.9 Agents store (WS-8), 27.1/27.2 factory triggers (WS-11; reuses WS-6 `TriggerService` for webhook and poll sources, to confirm), 3e.5 Tasks from Linear and GitHub (WS-4 spawn), L10.6 sidebar row menu (WS-3) | Produced interfaces in "Integration wiring" |

The Mobile page has a section M6 · Rabbits (`3210:190613`) with only its header so far; it names gallery, profile, hatch flow and the one-tap Needs you fix. No mobile rabbit frames are drawn yet. See the surface matrix.

Figma notes that disagree, and what this spec follows:

- The 76-D frame text says "Use 40 px+" for 3D, while the 76-D note (`3173:136562`) says "64 px and up" and 76-H says heads cover 24–48 px. This spec follows 76-H and the 76-D note (FR-32).
- 76-E says "Customisation happens after it hatches", while R.4 puts the look inside Personality. This spec follows R.4 and also allows look edits on the profile after hatching.
- R.13 draws 6 states (empty, hatching, working, needs you, paused, offline). `idle` and `error` have no frame; they reuse the R.13 card with the dot mapping in FR-17.

Design check: every frame in sections 75 (18 frames + 18 notes) and 76 (8 groups + 8 notes) and every rabbit frame in J2, J3, J4, J·Matrix agent, 53, 61, 62, 77, 78 and 81 was listed with `get_metadata` on 2026-12-07 and is mapped above.

## Requirements

**Gallery and rail**

- **FR-1** Rabbits gets its own rail item (`icon/rabbit` `3153:137832`), placed in the same order as every rail variant (Apps, Rabbits, Brain). The sidebar sections are:
  - Your rabbits;
  - Warrens (with member count);
  - Org rabbits;
  - Templates ("Rabbit templates · 24").

  Each row shows avatar, name, role · computer, a status dot and today's cost. "New rabbit" opens Hatch; "hatch by chat" opens the chat-led mode.
- **FR-2** The gallery (R.1) has a card per rabbit with:
  - avatar, name and role line;
  - status pill;
  - computer chip with live health;
  - "Today $x.xx", read from `rabbit_spend_daily` for the owner's local day (see "Spend attribution"). Own-account runs that Matrix cannot price show "Paid through <account>" instead of a dollar figure;
  - one Needs bar, which is the minimum of the non-null meters.

  Org rabbits are grouped separately. The same `RabbitGallery` component renders the Agents page Rabbits tab (3d.1).

**Profile**

- **FR-3** The profile (R.2) shows:
  - identity: name, pronouns, career pill, live status pill, autonomy pill;
  - traits: chips plus 4 sliders;
  - Needs, Skills, Aspirations;
  - Inventory: grants and connections from `BotAuthorityView`, the home computer, the workspace folder and handles;
  - Memories, Life events;
  - actions: "Teleport to its computer" and "Edit".
- **FR-4** Every edit is optimistic and revision-checked:
  - identity, traits, look, career, aspirations and environment;
  - on conflict, keep the user's value visible and offer "Use mine / Use theirs";
  - edit by chat opens the rabbit's direct chat with `bot.settings.propose`.
- **FR-5** The memories timeline supports pin, edit and forget. Pin and edit are new; forget reuses the existing route. Each item shows its source and date. Life events are derived: shipped, merged-count milestones, first week, level up.

**Hatch**

- **FR-6** Hatch is a 5-step flow with a persistent live preview card: Purpose, Personality, Skills, Environment, Hatch.
  - Each step autosaves to a server draft (debounced at 400 ms, optimistic). A draft records its `source`: `blank`, `template`, `chat` (10.1–10.3), `onboarding` (C7, WS-7), `discovery` (78.28, WS-12) or `import` (81.11, WS-16). Other workstreams create drafts only through `rabbits.drafts.create`; they never write rabbit tables.
  - Back and forward never lose input.
  - Advanced ("model, prompt, tools, workflow · Hidden by default") is collapsed by default on every step.
- **FR-7** Purpose (R.3): a free-text "What is your rabbit for?", aspirations as chips, a Career select, and template quick picks. Chat-led mode (10.1–10.3) fills the same draft through `bot.creation.propose`. There is one draft, not two.
- **FR-8** Personality (R.4) has:
  - trait chips (at most 5);
  - 4 sliders with integer values 0–100: Careful↔Bold, Concise↔Thorough, Asks first↔Just does it, Formal↔Casual;
  - a voice (voice id from WS-14);
  - a look: Colour × Eyes × Ears × Accessory, from the section 76 sets.

  Traits shape instructions only. They never grant authority.
- **FR-9** Skills (R.5):
  - Skill-area bars start at Level 1 with the caption "Bars start at level 1 and fill only from measured results".
  - The inventory picker lists connectors and tools from the integration catalog. Missing connections show as "Connect".
- **FR-10** Environment (R.5b) sets:
  - home computer (from WS-3 computers, with a "sleeps at night" hint for local machines);
  - warren;
  - routine;
  - autonomy (4 steps);
  - daily budget, in USD with a $0.50 step, default $5.
- **FR-11** Hatch (R.5c) is a summary, then **Hatch**.
  - The commit is idempotent on `clientRequestId`. It reuses the `bot_operations` reserve → file_created → active machine in `bots/instantiation.ts`.
  - The egg animation (76-E) runs while the operation is pending.
  - On success, "Pixel is ready" leads to a first small task with read-only effects, so the user sees it work.
- **FR-12** R.5d appears as an explainer card in an empty Hatch and on the empty gallery. It is static.

**Simple mode, needs and autonomy**

- **FR-13** Simple mode (R.12) is the default profile layout when the owner's non-technical preference is on. It shows "How it behaves" (2 sliders) and "What it needs". Advanced reveals the real compiled configuration: model and fallback, tools, runs on, schedule, policy.
- **FR-14** Needs (Information, Permissions, Budget, Access) are computed on the server by the pure function `deriveRabbitNeeds()` (defined below). Each meter carries `asOf`.
- **FR-15** When a meter hits a blocking condition, the rabbit raises one "Needs you" item:
  - It shows a title, a cause and exactly one primary fix action (R.10). Fix kinds: `answer`, `approve`, `grant`, `raise_budget`, `connect`, `start_computer`, `retry_task`.
  - The item is published to the WS-4 inbox and to WS-13 channels ("Also in your inbox, Slack and phone").
  - Applying a fix refills the meter only after the server confirms.
- **FR-16** Autonomy has 4 levels: `ask_all`, `ask_risky`, `act_report`, `full`.
  - Per-action overrides cover these action classes: `merge_pr`, `push_main`, `push_code`, `spend_over_daily` (threshold in micro-USD, R.11 "Spend over $5 in a day"), `spend_money` (optional per-action threshold, 78.28 "amount over $1k"), `message_external`, `send_message`, `post_github_comment`, `use_saved_passwords`, `edit_path:<glob>`.
  - Free-text "Asks you when…" conditions (78.28) compile into instructions only. They are soft guidance and never replace a server-enforced rule.
  - The owner's approval rules (34.13) and the "who can ask my rabbits" allowlist act as a ceiling.
  - The server enforces the effective rule `resolveActionRule()` at the effect boundary. An `ask` creates a `bot_approvals` interaction.
  - Approving, granting, raising a budget, changing autonomy or approval rules, and rotating a webhook key are **human-only**: they need an interactive owner session (Clerk browser or Electron device credential). A WS-2 API token, MCP client or another rabbit can never perform them, even with `rabbits.admin` (same rule as WS-2's `chats.approve`). A token attempting one gets `forbidden`.

**States, activity and context menu**

- **FR-17** States (R.13):
  - The states are `hatching`, `working`, `needs_you`, `paused` ("until <date>"), `offline` ("<computer> stopped responding N min ago"), `idle`, `error`, and the empty gallery ("Make your first rabbit" / 76-E "No rabbits yet").
  - Precedence: hatching > paused > offline > needs_you > error > working > idle.
  - A Matrix free computer that went to sleep after 6 h idle (program decision) is `offline` with the copy "<computer> is asleep" and the fix `start_computer` ("Wake"), never `error`.
  - Avatar status dot (`Mascot/Rabbit avatar` has 5 statuses): idle and paused → None; hatching and working → Working; needs_you and error → Needs you; offline → Offline; Done shows for 5 s after a task completes, then returns to the derived state. Status is always also given as text (pill or `aria-label`), never by colour alone.
- **FR-18** Every rabbit names where it runs ("Runs on your Matrix computer · 24/7" or "Local · sleeps at night"). When a run hits SSO or a CAPTCHA, the needs item opens WS-9's live browser pane, then hands control back (34.3).
- **FR-19** The Activity tab (3d.3) lists runs: started, took, trigger, result. A selected run shows its tool steps and any pending approval. The list is paginated, 50 per page.
- **FR-35** Right-clicking a rabbit (L10.5) opens a menu with the same verbs as the profile, in this order: Open, Open chat, Teleport, Autonomy ▸ (4 steps), Pause/Resume, Move to warren, Share template, Duplicate, then a separator, then Retire. Pause keeps memory and schedules. Retire archives the rabbit with a 5 s Undo. The menu also opens with ⇧F10 and from the ⋯ button.

**Warrens, routine, relationships, world**

- **FR-20** A warren (R.6) is a named team of rabbits and people.
  - Its board has four columns: Up next, Doing, Waiting on people, Done today.
  - It has shared memory and a members list.
  - Warren memory is added to member rabbits' run context, capped at 4 KB.
- **FR-21** The daily routine (R.7) is a day timeline per rabbit in the owner's time zone, built from routines and triggers. Dragging or editing a block edits the underlying routine, with a revision check. RRULE input is accepted for the subset that compiles to 5-field cron + tz. Anything else is rejected with "This schedule can't repeat that way yet".
- **FR-22** Relationships (R.8) is a graph of rabbits and people with four edge kinds: `works_with`, `hands_off_to`, `reviews`, `reports_to`.
  - Dragging between two nodes adds an edge.
  - A `hands_off_to` edge becomes a routing rule: when A's task completes with a hand-off, a child task goes to B, using the existing `parent_task_id` and `coordinator_bot_id`.
  - An edit that would create a cycle in `hands_off_to` or `reports_to` is rejected.
- **FR-23** World (R.9) shows computers as places, with each rabbit placed on the computer of its live run (or its home computer). Each place shows a health dot and offline duration. "Open as Canvas" opens the same view as the built-in path `__rabbits-world__`.

**Templates, triggers, workers, teach**

- **FR-24** The template gallery (34.1) has 24 templates. The 18 developer templates come from the frame, in its groups:
  - Coding: PR Reviewer, CI Failure Triage, Bug → Repro → Fix PR, Dependency Updates;
  - Planning: Issue / Linear Triage, Daily Standup, Unreviewed Agent Work, Agent Looper;
  - Releases: Release Notes, Deploy Watch, Preview Smoke Tester;
  - Support: Error-Spike Investigator, Replies You Owe, Docs Upkeep;
  - Ops and personal: Security Audit, Usage & Cost Watchdog, Repo Briefing, Stack Research Digest.

  The 6 non-technical ones are Inbox triage, Daily brief, Invoice matcher, Support replies, Chores and Birthdays (to confirm, open question 8). Each template carries a preset purpose, career, traits, look, skill areas and inventory. Schedules start off. The catalog is server-owned and versioned like `recipe-catalog.ts`; a client never supplies template content except through import (FR-28).
- **FR-25** Choosing a template starts a draft and runs one dry-run task with `authorizedEffects: ["read"]` and a 120 s timeout. The builder shows the result, then asks behaviour questions (34.2). An empty result shows "Nothing to do yet", never success.
- **FR-26** Triggers (34.6):
  - Sources: GitHub check failed, Linear label, Slack mention (from WS-13), Gmail filter (from WS-16), a webhook with HMAC-SHA256 and key rotation, and a schedule.
  - Each trigger has Test (a dry run), a run history and the next run time.
- **FR-27** A rabbit hands coding to workers in worktrees through WS-4 spawn. Workers are listed under the rabbit, and their PRs come back as task results (34.7).
- **FR-28** Share a template by link, public or team (34.8).
  - The export is `RabbitTemplateV1`. It includes instructions, triggers and approval rules. It strips the computer, logins, grants, memory and history.
  - Import accepts a Matrix template link or a JSON/YAML document of at most 64 KB.
- **FR-29** Teach a task (34.9): a recording of up to 10 min from WS-9 becomes a skill file plus an inventory entry for the chosen rabbit. "Save as skill" in Chat does the same from a transcript.

**Mascot**

- **FR-30** 3D plush renders are exported from `Mascot/Rabbit 3D` (38 variants). This covers the hero rabbit in 8 poses (including Head) and the family and plush combinations, as transparent WebP at 1x/2x, used at 64 px and above. "The rabbit" always wears the coral bow tie.
- **FR-31** The flat set is exported as an SVG part library (Ears 7, Eyes 7, Accessory 7) composed in code over 15 colours × 5 states.
  - States are idle, working, needs-you, done, offline.
  - Offline locks grey fur, droop ears and sleepy eyes. Done locks happy eyes.
  - On light surfaces, Cream sits on a forest chip (`#0E3422`).
- **FR-32** `RabbitAvatar` picks the asset with a total function `resolveMascotAsset(look, pose, size)` for every integer size 12–512 px:
  - below 24 px: the flat set (76-C), state-locked parts per FR-31;
  - 24–48 px: the plush head (76-H) of the look's colour, with a status dot. A face never changes to show status. A look whose ears, eyes or head accessory differ from the rendered head uses the flat set instead;
  - above 48 px: the 3D full body (76-D) when a render exists for the exact look and pose; otherwise the same choice as 24–48 px, scaled: the matching plush head, else the flat set (76-F: "only combos with a render exist");
  - the floating overlay uses the 3D head at 72 px (76-E, WS-14).
- **FR-33** Colours come from `@matrix-os/brand` mascot tokens (the 15 fur colours plus forest, nose coral, stage light/dark and offline). There are no ad-hoc hex values.
- **FR-34** A new rabbit's default name and look come from the plush family (76-G: Pixel, Scout, Coco, Bolt…), matched to its career. A name is never reused among the owner's live rabbits.

**Copy**

- **FR-36** User-facing copy says "rabbit", never "bot" ("Your rabbits", "New rabbit", "Rabbit profile", "Rabbit templates"). A copy test scans the rabbit surfaces and `chat-agents` render output. Code names (`bots/`) stay.

**Identity, keyboard and the Matrix rabbit**

- **FR-37** Every rabbit has a handle `@<slug>` (`SAFE_SLUG`, ≤ 32 chars), derived from its name and unique among the owner's live rabbits (unique index on `(owner_id, handle) WHERE archived_at IS NULL`). Renaming offers to keep the old handle as an alias for 30 days. WS-13 (Slack, WhatsApp, Telegram) and WS-14 (overlay) resolve a rabbit only through the `rabbits.resolveHandle` operation. Handles are never shown to people outside the owner or org.
- **FR-38** Keyboard and accessibility (quality bar §5):
  - ⌘K commands through WS-3 `registerStudioCommand`: New rabbit, Hatch by chat, Open rabbit… (fuzzy by name and handle), Pause/Resume <rabbit>, Open World, Open Needs you. The Rabbits rail item has a shortcut from WS-3's shortcut map.
  - Hatch steps move forward with ⌘↵ and back with ⌘[. Sliders take arrow keys (1) and Page Up/Down (10), with `aria-valuetext` set to the band phrase ("Mostly careful").
  - Need meters are `role="meter"` with a text value; the Needs bar on a card reads "Needs: Permissions 5%, blocking".
  - Focus order and rings follow the frames. Every icon-only control has a label. Cream fur on light surfaces sits on the forest chip (FR-31) so contrast holds.
- **FR-39** (**Proposed**, pending WS-3 open question 4.) The Schedules rail page (3e.1–3e.4) is the list view over the same routines as the daily routine (FR-21):
  - empty state with "Start from a template" and "Start from scratch" (3e.1);
  - a dense table with on/off, name and target, cadence, the computer, last result and next run; failed rows say why, paused rows recede, and schedules on This Mac warn that they run only while it is awake (3e.2);
  - New schedule (3e.3): what, project, runs on, agent or rabbit, repeat (Once/Hourly/Daily/Weekly/Cron), time zone, a plain-words preview of the next three runs, "Run once now" and "Notify me when it needs me or fails";
  - runs across schedules and rabbits, newest first; opening one opens its terminal or chat tab where it stopped (3e.4).

  A schedule that targets a harness rather than a rabbit is a routine owned by the built-in Matrix rabbit (FR-40), so there is one scheduler.
- **FR-40** "The rabbit" (Matrix's own assistant, "Your assistant · everywhere" in R.1 and L10.5) is a real rabbit record for every owner, created by the backfill and pinned first in the gallery. It always wears the coral bow tie and the Cream look. It cannot be retired, duplicated or moved into an org; its context menu hides those verbs. Its personality and autonomy are editable like any rabbit.

### Needs derivation (exact)

`deriveRabbitNeeds(input) → { information, permissions, budget, access }`. Each meter is `{ value: 0..100 | null, blocking: boolean, asOf }`. A blocking meter shows `min(value, 10)`.

| Meter | Value | Blocking when |
|---|---|---|
| Information | 100 − 35 × open blocking questions − 15 × open non-blocking questions, floor 0 | Any blocking `question` interaction is open |
| Permissions | 100 − 20 × grants expiring within 24 h, floor 0 | An `approval` is pending, or a task is blocked with `grant_revoked` or `policy_denied` |
| Budget | 100 × (1 − spentToday / dailyBudget); **null ("No daily limit")** when there is no budget | A task is blocked with `budget_exhausted` or `funds_unavailable` |
| Access | 100 × usable inventory items / all items; **null** when the inventory is empty | A task is blocked with `root_unavailable`, `tool_unavailable`, `model_unavailable` or `capacity_unavailable`; an `account_choice` or `connect_request` is open; or the home computer has been offline for 5 s or more with queued work |

Every blocked reason in `BotBlockedReasonSchema` maps to exactly one outcome, and a contract test fails when a new code is added without a mapping. `deadline_reached` fills no meter: it raises a Needs you item with the `retry_task` fix. A `failed` task sets the `error` state and is listed in Activity; it does not raise a needs item. Only `pending` interactions count; `expired` and `cancelled` ones do not.

### Spend attribution (exact)

Nothing records per-bot spend today (see "What exists today"). WS-6 adds it:

- The inference broker (`bots/broker-inference.ts`) already asks for `include_usage`. At the end of each stream, the final usage chunk is priced with the Matrix AI model price table (WS-15 owns prices) and written, in one transaction, to the task's `budget.microUsd` and to `rabbit_spend_daily` (`INSERT … ON CONFLICT DO UPDATE SET micro_usd = micro_usd + excluded.micro_usd`).
- A stream with no final usage records nothing, and the run shows "Cost unknown". It never records zero as if it were free.
- Runs paid through the owner's own account ("Paid through", provider settings) record tokens with a null price. They do not count toward the daily budget, which covers Matrix-funded spend only (open question 10).
- The owner's local day comes from the owner's time zone at write time; the row keeps that `tz`.
- `budget_exhausted` is raised by the effect boundary when a funded call would push today's spend past `daily_budget_micro_usd`; it never cuts a stream midway.

### Skill levels (exact)

Evidence kinds and points:

| Evidence kind | Points | Verified by |
|---|---|---|
| `pr_merged_clean` | 3 | merged; no revert and no follow-up fix PR linked within 7 days |
| `review_accepted` | 2 | |
| `review_reverted` | −2 | |
| `tests_passed` | 1 | from CI of the rabbit's own PR |
| `docs_pr_approved` | 2 | |
| `task_accepted` | 1 | owner approved the output |
| `eval_score` | ⌊score/25⌋ | WS-4 race benchmark |

Each kind is mapped to one or more skill areas by the template's skill map.

- Level thresholds: L1 at 0; L2 at 10; L3 at 25; L4 at 50; L5 at 90; L6 at 140; L7 at 200; L8 at 280; L9 at 380; L10 at 500.
- The caption quotes the most recent qualifying run, for example "+1 level: 12 PRs merged without fixes".
- With zero evidence the bar reads "Level 1 · No measured results yet" and has no fill.
- There is no manual XP path; no route accepts client-supplied points.

## UX rules from the quality bar, applied

- **Perceived latency.**
  - Cards and sidebar rows prefetch the profile on 150 ms hover or focus intent.
  - Skeletons appear only after 150 ms.
  - Hatch steps and the live preview update from local draft state within one frame.
  - Opening a warm profile takes less than 100 ms.
- **Optimistic UI.** These apply immediately and reconcile with `revision`: rename, slider and trait changes, look, pause/resume, autonomy, moving a warren card, adding an edge, a routine block, pin/edit/forget memory. On a conflict, the user's version stays visible.
- **Coyote time.**
  - Computer health shows "reconnecting" after 800 ms and "offline" after 5 s.
  - Retire, remove a member, delete an edge, forget a memory and delete a card each get a 5 s Undo. The item hides at once; the server call is sent when the window closes (or on navigation away), and the item comes back with an error toast if the server rejects it. Local state is cleared only after the server confirms.
  - Warren cards and graph edges accept drops within 8 px outside a target.
  - The autonomy submenu tolerates a 300 ms overshoot.
- **Hitstop.** Only on three moments, and all are skipped under reduced motion:
  - Hatch commit: a 70 ms settle, the egg wobble → crack → land sequence (≤ 1.2 s, skippable with click or Esc), one accent pulse on the new card.
  - Level-up: one pulse on the bar.
  - A needs fix confirmed: the meter refills with one pulse.
- **Graceful degradation.**
  - An offline home computer queues work (`waiting_capacity`) and shows the rabbit as Offline. It never shows the work as failed.
  - No AI credit empties the Budget meter, with the fix "Use your own key" (WS-15).
  - A failed 3D asset falls back to flat.
  - If WS-3 computers are unavailable, World falls back to a list.
  - An unreachable org computer marks only the Org rabbits section as stale.
  - Signed-out Studio shows "Sign in to hatch rabbits".
- **Designed states.** Every screen (gallery, profile, Hatch, warren, routine, relationships, World, triggers, schedules) implements loading (skeleton after 150 ms), empty, error (generic copy, Retry) and offline/stale states, using the R.13 and 76-E frames where drawn. A partial failure never blanks the whole screen.
- **Progressive disclosure.** Traits, needs and skills come first. Model, prompt, tools and workflow sit behind Advanced on Hatch and on the profile (R.12).
- **Information scent.**
  - Rows and cards show role, computer, status, cost and needs.
  - Section headers show counts.
  - Template cards show "schedules start off".
  - Trigger rows show the next run and the last result.
  - An empty warren column says what is missing ("Nothing finished today").
- **Liveness.**
  - Status and needs carry `asOf`. Anything older than 60 s renders as stale.
  - Watchdogs:
    - a hatch operation stuck past `expires_at` turns into "Hatch didn't finish · Retry";
    - a webhook delivery pending for more than 5 min is marked failed;
    - a dry run is cut off at 120 s.
  - Every needs item has an owner and a fix.
- **Deadlock freedom.**
  - Hand-off and reports-to cycles are rejected at write time.
  - Runtime hand-off depth uses the existing task budget `depth`.
  - Rabbit waits (questions, hand-offs, worker children) register in WS-4's wait graph.
  - Lock order: owner advisory lock (`lockChatAgentOwner`) → `rabbit_profiles` row → `rabbit_warrens` row.
  - No network call runs inside a transaction.
- **Linearizability.**
  - The gateway is the single writer of the profile, with `UPDATE … WHERE revision = :base`.
  - Status derives from the task and interaction state machines, which are already single-writer.
  - All surfaces read `rabbit.*` events from the WS-2 ordered stream of each record computer, with a resume cursor per computer. One rabbit's events come from exactly one computer, so two surfaces never disagree about it.
  - A needs fix applies exactly once through the interaction `resolve` idempotency key.
- **Vacuously true.**
  - No bar fills at zero evidence. Aspirations with no measurement show "Not measured yet".
  - A null Budget meter reads "No daily limit".
  - A trigger Test with no matching event says "No events matched".
  - A dry run with zero actions says "Nothing to do yet".
  - The gallery never says "All rabbits healthy" when there are no rabbits.

## Where rabbits live (multi-computer model)

A person can have several computers (WS-3: This Mac, SSH machines, Matrix computers). Only Matrix computers run a gateway with Postgres.

- **Record computer.** A rabbit's record (profile, needs, evidence, warrens, triggers) lives in the gateway Postgres of one Matrix computer, its record computer. The default is the owner's main Matrix computer. Org rabbits live on the org computer (WS-11).
- **Home computer.** `home_computer_id` is where its runs execute, and can be any `StudioComputerId`. When it differs from the record computer, the record computer dispatches runs through WS-4 `agents.spawn({computerId})` (which uses WS-1's computer link). It never copies the record.
- **Gallery and World.** Renderers fan out `rabbits.list` to every signed-in Matrix computer through WS-3 `clientFor(id)`, at most 6 in flight (the WS-3 boot rule), and merge the results. Each computer's slice carries its own `asOf`. One unreachable computer marks only its rows stale; the rest render.
- **Health of a home computer.** The record computer learns the health of local and SSH home computers from WS-3/WS-1 heartbeats (the WS-3 computers store connection state and `studio.computerSummary`). If no heartbeat source exists for a computer, Access shows "unknown" (null), never "healthy".
- **Account-free first run** (This Mac only, no Matrix computer): there is nowhere to store a rabbit, so Rabbits shows "Sign in to hatch rabbits".
- Moving a rabbit's record to another Matrix computer is out of scope for v1 (template export and import covers the need).

## Data model

Rabbit tables live in the owner gateway Postgres. They use a **separate ledger**, `rabbit_schema_migrations`, with its own runner, `packages/gateway/src/rabbits/migrations.ts`.

- The runner tolerates recorded versions newer than the code: it logs and runs read-compatible. That keeps a host-bundle rollback safe, unlike `bots/database.ts:316`.
- Every change to an existing `bot_*` table is additive and nullable, and goes through this ledger, never `BOT_MIGRATIONS`.

Expand → migrate → contract:

1. **Expand:** new tables and nullable columns.
2. **Migrate:** a backfill writes a `rabbit_profiles` row for each existing live `ChatAgent`. The look derives deterministically from `avatarSeed`, and career is "Assistant". It runs idempotently with `ON CONFLICT DO NOTHING`.
3. **Contract:** `avatarSeed` reads are removed after two host releases.

The agent definition file (identity, instructions) stays the canonical role file, as today. `rabbit_profiles` is canonical for character and environment and is included in the owner data export (section 77 export).

| Table | Key columns (all carry `owner_id`; every unique index includes it) |
|---|---|
| `rabbit_profiles` | `rabbit_id` (= `bot_…`), `handle` (FR-37, partial unique per owner on live rows), `is_matrix_rabbit` (FR-40, at most one per owner), `pronouns`, `career`, `purpose` (≤ 1 KB), `aspirations` jsonb (≤ 8), `trait_chips` text[] (≤ 5), `sliders` jsonb (4 ints), `look` jsonb, `voice_id`, `home_computer_id`, `autonomy`, `action_overrides` jsonb (≤ 32), `daily_budget_micro_usd`, `paused_until`, `scope` (personal/org), `template_ref`, `revision`, `created_at`, `updated_at`, `archived_at` |
| `rabbit_hatch_drafts` | `draft_id`, `step`, `payload` jsonb (≤ 32 KB), `source` (blank/template/chat/onboarding/discovery/import), `client_request_id` (unique per owner, so a retried create returns the same draft), `revision`, `expires_at` (30 d) |
| `rabbit_spend_daily` | (`rabbit_id`, `day`, `tz`), `micro_usd`, `unpriced_tokens`. Written in the same transaction as the task budget increment (see "Spend attribution") |
| `rabbit_skill_evidence` | `evidence_id`, `rabbit_id`, `area`, `kind`, `points`, `source_ref` jsonb, `dedupe_key` UNIQUE, `observed_at` |
| `rabbit_skill_levels` | (`rabbit_id`, `area`), `points`, `level`, `last_evidence_id`. Rollup, so pruning keeps levels |
| `rabbit_life_events` | `event_id`, `rabbit_id`, `kind`, `payload`, `dedupe_key` UNIQUE, `at` |
| `rabbit_warrens`, `rabbit_warren_members`, `rabbit_warren_cards` (`column`, `rank`, `assignee_ref`, `revision`), `rabbit_warren_memory` | Members are `{kind: rabbit \| person, ref}` |
| `rabbit_relationships` | `from_ref`, `to_ref`, `kind`, UNIQUE (owner, from, to, kind) |
| `rabbit_triggers` | `trigger_id`, `rabbit_id`, `source` jsonb (discriminated), `routine_id` nullable, `status`, `hook_id`, `key_current_enc`, `key_previous_enc` (AES-256-GCM envelopes bound by AAD to owner + trigger, same pattern as `integrations/custom-mcp/crypto.ts`), `key_previous_expires_at`, `key_rotated_at`, `last_polled_cursor`, `revision` |
| `rabbit_trigger_deliveries` | `delivery_id` UNIQUE (provider id or hash), `trigger_id`, `status`, `task_id`, `received_at`. 30 d / 500 per trigger |
| `rabbit_approval_rules` | one row per owner: `rules` jsonb, `who_can_ask` jsonb, `revision` |
| `bot_memory_items` (alter) | `+ pinned_at TIMESTAMPTZ NULL`. Edits reuse `revision`. Older bundles ignore the column |

Webhook keys are needed in plaintext to verify an HMAC, so they cannot be stored as hashes. They are stored encrypted at rest with a per-runtime key from the host environment (`MATRIX_RABBIT_HOOK_KEY`; a missing key makes webhook triggers `unavailable` with 503, never plaintext storage). The plaintext is shown once at rotation; the previous key stays valid for 24 h.

## Contracts, API, SDK and events

Contracts live in `packages/contracts/src/rabbits/*.ts`, exported as `@matrix-os/contracts/rabbits` (an additive subpath). Main schemas:

- `RabbitIdSchema` (re-exports `ChatAgentIdSchema`), `RabbitLookSchema`, `RabbitTraitsSchema`;
- `RabbitSummarySchema`, `RabbitProfileSchema`, `RabbitPatchRequestSchema` (`baseRevision` + partial);
- `RabbitStatusSchema`, `RabbitNeedsSchema`, `RabbitNeedFixSchema` (a discriminated union on `kind`);
- `RabbitAutonomySchema`, `RabbitActionClassSchema`, `RabbitApprovalRulesSchema`;
- `HatchDraftSchema`, `HatchCommitRequestSchema`;
- `RabbitSkillAreaSchema`, `RabbitSkillEvidenceSchema`;
- `WarrenSchema`, `WarrenCardSchema`, `RabbitRelationshipSchema`;
- `RabbitTriggerSourceSchema`, `RabbitTemplateV1Schema`, `RabbitWorldSchema`;
- `RabbitEventSchema`.

Pure functions: `deriveRabbitStatus`, `deriveRabbitNeeds`, `resolveActionRule`, `skillLevel`, `compileRabbitInstructions` (≤ 2 KB, sha256 pinned per revision), `compileRruleSubset`.

**Operations (WS-2 registry).** Each route below is one named operation in `APP_OS_OPERATIONS` with a `PUBLIC_API_BINDINGS` entry (spec 2773 A1), named `rabbits.<noun>.<verb>` (for example `rabbits.list`, `rabbits.drafts.hatch`, `rabbits.needs.fix`) and `triggers.<verb>` for the trigger group, as WS-2 expects (`rabbits.*`, `triggers.*`). That gives:

- the generic `POST /api/v1/<operation>` endpoint and the OpenAPI entry, through the one App OS dispatcher, so validation and ownership have one implementation;
- MCP tools filtered by token scope;
- the CLI groups `matrix rabbits` and `matrix triggers` (WS-2 plan C4 builds them from our `cli` bindings).

Bindings: read operations are `grantableTo: ["app","view","token"]`; mutations are `["token"]`; the human-only operations in FR-16 are grantable to nothing. The friendly REST paths below are thin aliases over the same dispatcher, kept for the first-party renderers and the webhook.

REST routes (aliases):

- **Gallery and profile:**
  - `GET /api/rabbits` (cursor, limit ≤ 100)
  - `GET|PATCH /api/rabbits/:id`
  - `POST /api/rabbits/:id/{pause,resume,archive,unarchive}` with `{baseRevision}`
- **Read views on a rabbit:** `GET /api/rabbits/:id/{needs,skills,activity,life-events,workers}`
- **Needs fix:** `POST /api/rabbits/:id/needs/fix` (`RabbitNeedFix`)
- **Memory:**
  - `POST /api/rabbits/:id/memory/:itemId/{pin,unpin}`
  - `PATCH /api/rabbits/:id/memory/:itemId`
- **Hatch drafts:**
  - `POST /api/rabbits/drafts`
  - `GET|PATCH|DELETE /api/rabbits/drafts/:draftId`
  - `POST …/:draftId/dry-run`
  - `POST …/:draftId/hatch`
- **Templates:**
  - `GET /api/rabbits/templates`
  - `POST /api/rabbits/templates/import`
  - `POST /api/rabbits/:id/template-export`
- **Warrens:**
  - `GET|POST /api/rabbits/warrens`
  - `GET|PATCH|DELETE /api/rabbits/warrens/:wid`
  - `POST|DELETE …/members`
  - `POST|PATCH|DELETE …/cards/:cardId`
  - `GET|POST|PATCH|DELETE …/memory/:itemId`
- **Relationships:** `GET|POST /api/rabbits/relationships`, `DELETE …/:relId`
- **Routine and schedules:**
  - `GET /api/rabbits/routine?date&tz`
  - `PATCH /api/rabbits/:id/schedules/:routineId`
- **Triggers:**
  - `GET|POST /api/rabbits/:id/triggers`
  - `PATCH|DELETE …/:tid`
  - `POST …/:tid/test`
  - `POST …/:tid/webhook-key/rotate`
  - `GET …/:tid/deliveries`
- **World:** `GET /api/rabbits/world`
- **Handles:** `GET /api/rabbits/resolve-handle?handle=` (FR-37; used by WS-13 and WS-14)
- **Approval rules:** `GET|PUT /api/rabbits/approval-rules`
- **Webhook ingress (public):** `POST /api/rabbits/hooks/:hookId`

SDK in `@matrix-os/client`, reached per computer as `client.computer(slot).rabbits` (spec 2773 S1); `useRabbits()` in `packages/ui` wraps the fan-out across computers. The namespace is `list`, `get`, `update`, `pause`, `resume`, `archive`, `unarchive`, plus these sub-namespaces:

| Namespace | Methods |
|---|---|
| `needs` | `get`, `fix` |
| `memory` | `list`, `pin`, `unpin`, `edit`, `forget` |
| `drafts` | `create`, `get`, `update`, `dryRun`, `hatch`, `discard` |
| `templates` | `list`, `import`, `export` |
| `warrens` | `list`, `create`, `get`, `update`, `remove`, `members.*`, `cards.*`, `memory.*` |
| `relationships` | `list`, `add`, `remove` |
| `routine` | `day`, `updateSchedule` |
| `triggers` | `list`, `create`, `update`, `remove`, `test`, `rotateKey`, `deliveries` |
| other | `world()`, `resolveHandle()`, `approvalRules.get`, `approvalRules.put` |

Events go on the WS-2 owner stream of the record computer (`client.computer(slot).subscribe("rabbits.events", { after })`, WS-2 S5). Each is validated by `RabbitEventSchema` on publish and on receipt, and carries IDs and allowlisted state only; clients refetch the details:

- `rabbit.updated{rabbitId,revision}`
- `rabbit.status{rabbitId,status,asOf}`
- `rabbit.needs_you{rabbitId,need,itemId}`
- `rabbit.needs_resolved{rabbitId,itemId}`
- `rabbit.hatched{rabbitId,operation}`
- `rabbit.level_up{rabbitId,area,level}`
- `warren.updated{warrenId,revision}`
- `rabbit.trigger.delivered{triggerId,deliveryId,status}`

The bot outbox events (`bots/events.ts`) stay as they are. The rabbit projector subscribes to them after commit and re-emits the owner-level events above.

## Security architecture

**Auth matrix**

| Route | Auth | Authorization |
|---|---|---|
| All `/api/rabbits/**` and `/api/v1/rabbits.*`, `/api/v1/triggers.*` except hooks | `requireRequestPrincipal` (`request-principal.ts:170`: Clerk session through the platform, Electron device credential, or a WS-2 scoped token) | Owner only. Tokens need the scope `rabbits.read` for reads and `rabbits.write` for mutations; triggers need `rabbits.admin`. These scopes are added to `packages/contracts/src/app-os/scopes.ts` in WS-2's dot style. The FR-16 human-only operations (approve, grant, raise budget, autonomy, approval rules, webhook key rotation) reject every token with `forbidden`. On org computers, WS-11 decides: members read; org admins and the rabbit's creator write. |
| Rabbit runtime acting on rabbit data (warren memory, hand-offs) | Server-internal, bound to the rabbit's owner at dispatch | A rabbit can read only warrens it belongs to and write only cards assigned to it. It can never call the routes above. |
| `POST /api/rabbits/hooks/:hookId` (reachable only from the platform relay over internal auth) | HMAC-SHA256 over `${timestamp}.${rawBody}`, skew ≤ 300 s; the current or the previous (≤ 24 h) key; compared in constant time | The hook maps to exactly one trigger. Duplicate `delivery_id` returns 200 with no new task. Bad signature returns 401 and is recorded as a failed delivery. |
| Platform relay `POST https://hooks.matrix-os.com/b/:hookId` (path as drawn in 34.6; `packages/platform/src/rabbit-hooks/`) | Public | Format-checks `hookId` (`^hk_[A-Za-z0-9]{24}$`), looks it up in the platform table `rabbit_hook_routes(hook_id, owner_id, runtime_slot, created_at, revoked_at)`, and forwards to that runtime over the existing platform→VPS internal auth. The VPS registers and revokes routes through an internal platform endpoint when a webhook trigger is created or deleted. The relay holds no key and stores no payload. Unknown or revoked hooks return 404. It returns 202 only after the VPS acknowledges, otherwise 503 so providers retry. |

**Validation**

- Every route has `bodyLimit`: 64 KB generally, 256 KB for hooks (relay and VPS), and DELETE included.
- The relay forwards only an allowlist of headers (`content-type`, the provider signature, timestamp and delivery-id headers). Its forward target comes from the platform database, never from the request, so there is no SSRF surface. It rate-limits per hook (60/min) and per client IP (300/min) with capped LRU maps (4,096 entries each).
- Zod covers path params (`RabbitIdSchema`, `wrn_…`, `trg_…`), query params (cursor ≤ 512 B, limit ≤ 100, `date`, IANA `tz`) and per-action discriminated unions (`RabbitNeedFix`, trigger sources, card moves).
- Template import:
  - a link must match `https://matrix-os.com/t/<slug>` and resolves through the WS-8 store API, with no arbitrary fetch (no SSRF surface);
  - YAML uses `yaml` 2.8.3 with `maxAliasCount: 0` and 64 KB.
- Skill files written by Teach go through `resolveWithinHome` with the `SAFE_SLUG` regex.
- `edit_path` globs must stay relative and contain no `..`.
- Free text that becomes instructions (purpose, aspirations, "asks you when" conditions, warren memory) is length-capped, stored as data, and fenced as untrusted content inside `compileRabbitInstructions`. It can never set tools, grants or autonomy.
- Imported templates are validated by `RabbitTemplateV1Schema` and then re-derived on the server: imported autonomy is capped at `ask_risky`, and imported triggers and schedules start off.

**Errors.** A typed `RabbitError` uses the codes `invalid_request | not_found | conflict | capacity | forbidden | unavailable | disabled`. One mapper handles them. Responses never include Zod issues, provider names, paths or SQL. Misconfiguration returns 503, never 404.

**Credentials.** Webhook keys are 32 random bytes, stored only as AES-256-GCM envelopes (see Data model), shown once and never logged. Rabbits never hold raw OAuth tokens; they use existing grants. Templates strip all account and connection IDs. The relay uses the platform's existing internal credential from its environment; no secret appears in a URL.

## Integration wiring

**Startup.**

- `packages/gateway/src/startup/rabbits.ts` exports `startRabbits({ ownerDb, chats, bots: BotServices, agentStore, getPrincipal, featureGate, registerOperation, computers })`.
- It runs after `startBots` (`server.ts:1531`), and this order is required.
- What it does:
  1. Takes an advisory lock and runs `runRabbitMigrations`.
  2. Constructs `RabbitRepository`, `RabbitStatusProjector` (subscribes to the bot outbox), `RabbitEvidenceIngestor`, `TriggerService` (pollers), `DraftSweeper` and `RabbitRoutes`.
- `server.ts` gets exactly two single-line additions: the call and `app.route("/", rabbits.routes)`. Operations are registered from `startRabbits` into WS-2's registry (dependency injection, no `globalThis`).
- **Config injection:** `MATRIX_FEATURE_RABBITS`, `MATRIX_RABBIT_HOOK_KEY` and the platform internal URL come from the host env (`/opt/matrix/env/host.env`) into `startRabbits` options. The relay base URL shown in the trigger UI comes from `RABBIT_HOOKS_PUBLIC_URL` on the platform; there is no hard-coded hostname in gateway code.
- **Bot runtime hooks** (additive calls, injected at `startBots` time, no import cycle): `actionPolicy.check()` before effects in `bots/tool-dispatcher.ts` and `bots/broker-actions.ts`; the spend write at stream end in `bots/broker-inference.ts`; the profile insert in the `active` transition of `bots/instantiation.ts`.
- Shutdown happens in `startup/bot-services-close.ts`:
  1. stop the pollers and sweepers (all timers `unref`);
  2. drain in-flight deliveries (≤ 5 s);
  3. unsubscribe from the stream.

**Flags.**

- Client: `studio_v2 && studio_v2_rabbits` (WS-2 `featureGate` (server) and `client.flags.get` (client), PostHog via platform `ServerFeatureFlags`) hides the rail, routes, menus and ⌘K commands.
- Server: the same flag read through WS-2, with the env fallback `MATRIX_FEATURE_RABBITS`. When the flag is off, `/api/rabbits/**` and the `rabbits.*`/`triggers.*` operations return `disabled` (503), and pollers and the projector do not start. The bot runtime keeps working unchanged.
- Kill switches: `studio_v2_rabbits_webhooks`, `studio_v2_rabbits_triggers_poll`, `studio_v2_rabbits_world`.
- Rollback is a flag flip; tables stay.

**Consumes** (interface names, to be confirmed with each owner):

- WS-2:
  - `createMatrixClient`, `client.computer(slot)`, `client.computers.list()`;
  - `client.computer(slot).subscribe("rabbits.events", { after })` (WS-2 S5);
  - `APP_OS_OPERATIONS` + `PUBLIC_API_BINDINGS` (OpenAPI, MCP and CLI generation);
  - scopes in `app-os/scopes.ts`;
  - `featureGate` (server) and `client.flags.get` (client);
  - the `view-import-boundary` lint (`check:patterns` §10): rabbit renderers call only `@matrix-os/client`, never `/api/` literals.
- WS-3:
  - `registerRailItem`, `registerSidebarPane` (the Rabbits pane), `registerSidebarRowMenu` (L10.5 on sidebar rows), `registerStudioCommand` (⌘K);
  - `useStudioComputers`, `clientFor(id)`, `ComputerPicker`, the computers store connection state;
  - `studio.openTab`;
  - Teleport: open a computer (name to confirm; WS-3 does not list it yet);
  - a "New…" create-menu registry: **not in WS-3's spec**; requested from WS-3, with the fallback of a "New rabbit" button in the Rabbits pane header plus the ⌘K command;
  - `packages/ui` primitives (menu, dialog, slider, virtual list).
- WS-4:
  - the `InboxSource` interface `{source, list(cursor), subscribe(onChange)}` and `ActivityInboxItemSchema`, source `rabbit`;
  - `agents.spawn({target:"computer", computerId, parent})` with a rabbit parent (to confirm the parent shape with WS-4);
  - `agents.waitGraph.register(edge)`;
  - race benchmark scores for `eval_score`;
  - `WorkerTree` (34.7);
  - the Agents page tab slot.
- WS-5: `memory upkeep` over `RabbitMemoryService`.
  - A3 provides `memory.list({ rabbitId, cursor?, limit? })` over the owner-scoped `RabbitMemoryService`. It returns an opaque cursor and at most 50 live memories. Chat's Rabbits tab and upkeep use the same permission check and paged reader.
- WS-8: store listing kind `rabbit_template`.
- WS-9:
  - the Canvas context-menu host (L10.x on Canvas; Stack A uses WS-3's row menu instead);
  - the Canvas built-in path mount;
  - `browser.stream.open`;
  - `browser.recordings.start|stop|get`.
- WS-11: org roles, `PersonRef`, the employee ↔ rabbit link.
- WS-13: the `slack.mention` event and needs-you delivery to channels.
- WS-14: `voice.capabilities().talk.personas`.
- WS-15: the Settings section slot, the own-key prompt, the Matrix AI price table (spend attribution), waking a sleeping free computer, computer provisioning.
- Gmail triggers: no WS-16 event (2780 interfaces.md). The B6 Gmail source is a WS-6 `TriggerService` poller over the existing platform-owned integrations proxy (`/api/integrations`, Pipedream stays on the platform).
- WS-1: the computer link used by `agents.spawn` to run on a home computer, and its heartbeat for local and SSH computers.

**Produces:**

- `@matrix-os/contracts/rabbits`;
- the `rabbits.*` and `triggers.*` operations (REST, OpenAPI, MCP, CLI) and `client.computer(slot).rabbits.*`;
- the `rabbit.*` and `warren.*` events;
- `RabbitAvatar`, `RabbitStage`, `RabbitGallery`, `RabbitProfileView`, `HatchFlow`, `RabbitApprovalRulesSection`, `rabbitContextMenuItems`, `RabbitWorldView`;
- `@matrix-os/brand` `mascot` manifest + `resolveMascotAsset(look, pose, size)`;
- `RabbitEvidenceIngestor.record()`, an internal API for the factory's "merged clean" outcomes (WS-11);
- `rabbits.resolveHandle` for WS-13 and WS-14;
- `rabbits.drafts.create({source})` for WS-7 (C7), WS-12 (78.28) and WS-16 (81.11);
- the `InboxSource` implementation for source `rabbit`;
- PostHog `rabbit_hatched`, `rabbit_first_task_completed`, `rabbit_needs_fixed`, `rabbit_hatch_failed`, `rabbit_trigger_delivery_failed` (IDs and enums only, no names or purpose text).

**Observability (quality bar §6).**

- Server errors go to PostHog error tracking with the `RabbitError` code and no user text.
- One SLO dashboard "Rabbits": hatch success rate (target ≥ 99%), blocked-task → needs-item p95 (< 2 s), webhook delivery success (≥ 99.5% of valid signatures), poller lag p95 (< 2 min), and draft-sweeper failures (0).

## Failure modes

- **Timeouts.**
  - Integration polls (GitHub, Linear) and template link resolution: 10 s.
  - Relay → VPS: 10 s.
  - Dry run: 120 s.
  - Hatch operation: existing `expires_at`.
  - Every `fetch` has `AbortSignal.timeout`.
- **Concurrency.**
  - All mutations are revision-checked in the `UPDATE`.
  - Hatch is idempotent (`bot_operations`, unique `client_request_id`).
  - Evidence and life events are deduped by unique keys with `ON CONFLICT DO NOTHING`.
  - Spend increments the ledger with `INSERT … ON CONFLICT DO UPDATE` in the task transaction.
  - Webhook deliveries are deduped by `delivery_id`.
- **Crash recovery.**
  - A partial hatch (file created, profile row missing) resumes through `managed-custom-recovery` + the profile backfill.
  - Triggers resume from `last_polled_cursor` after a restart.
  - Pending deliveries are retried at most 3 times with backoff, then marked failed and shown.
- **Offline and reconnect.**
  - Clients resume the event stream from their cursor.
  - Mutations made while offline queue locally (capped at 50) and replay with `baseRevision`. Conflicts follow the conflict UX.
  - Work on an offline home computer waits as `waiting_capacity`.
- **Partial failure.** If the profile commits but adding to the warren fails, the hatch still succeeds and the warren needs item is shown. A template import that fails validation leaves no draft.
- **Sleeping or unreachable record computer.** A webhook for a sleeping free computer gets 503 from the relay and a wake request (WS-15 wake API). Providers that retry deliver later. GitHub does not retry webhooks, so GitHub and Linear triggers also keep a poller that catches up from `last_polled_cursor` after wake; the delivery history shows "Caught up after wake". The relay stores no payload (open question 11).
- **Projector failure.** The status projector reads the bot outbox after commit. If it crashes, it resumes from its stored outbox cursor on restart; derived status is recomputed from task and interaction rows, so a missed event can delay a status change but never leave it wrong once the projector catches up. A projector lag over 60 s marks status stale (liveness rule).
- **Error propagation.** Webhook handlers return 2xx only after the delivery row commits, 4xx for bad input or signature, and 5xx on internal failure. Background jobs (pollers, sweeper, projector, evidence ingestor) log the error class and increment an SLO counter; none has an empty catch.
- **Shutdown.** Pollers, sweepers and the projector stop first; in-flight deliveries drain for up to 5 s; then the rabbit operations are unregistered and the event subscriptions closed, before the owner pool closes (the bot services' close path). The relay drains in-flight forwards for up to 5 s on platform shutdown.

## Resource management

- **Per-owner caps:**
  - rabbits 100 (the agent cap, `agent-store.ts:20`);
  - live drafts 10, swept hourly after their TTL. A create beyond the cap returns `capacity`; the UI lists unfinished drafts with "Resume" or "Discard". Other workstreams' draft creates (onboarding, discovery, import) count toward the same cap;
  - warrens 32;
  - members per warren 24;
  - open cards per warren 200 (Done kept 30 d);
  - warren memory 200;
  - relationships 400.
- **Per-rabbit caps:**
  - triggers 16;
  - evidence 5,000 (pruned after 365 d; the rollup keeps levels);
  - life events 500;
  - action overrides 32.
- **In memory:**
  - profile/needs LRU of 256 entries with 60 s TTL;
  - webhook rate limiter of 1,024 hooks (LRU, 60 requests/min each);
  - relay (platform): per-hook and per-IP limiters of 4,096 entries each (LRU, swept every minute) and a hook-route cache of 4,096 entries with a 60 s TTL;
  - the client gallery cache holds at most 10 computers' slices (the WS-3 socket cap);
  - the poller set is bounded by the trigger cap.

  All are cleared on close.
- **Client:**
  - lists virtualise above 50 rows;
  - activity loads 50 per page;
  - the offline mutation queue holds 50.
- **Assets:** mascot rasters total 2.5 MB or less, lazy-loaded with fixed dimensions (no layout shift). A plush head is 8 KB or less; a 3D full body is 60 KB or less at 2x.
- **Third-party data:** template links go to the WS-8 store; trigger polls go to GitHub and Linear through the platform integration proxy. No Slack history is stored (program decision).

## Performance budgets (CI)

| Budget | Target | Measured by |
|---|---|---|
| Rabbits tab switch (warm) | < 100 ms | `tests/e2e/rabbits/rabbits-perf.e2e.test.ts` (Playwright trace) |
| Profile open (warm, prefetched) | < 100 ms | same |
| Hatch input-to-paint (slider, text, look) | < 50 ms | same, Event Timing API |
| Sidebar with 10k synthetic rows | 60 fps (p95 frame < 16.7 ms) | same |
| `GET /api/rabbits` with 100 rabbits | p95 < 150 ms | `tests/gateway/rabbits/rabbits-list.perf.test.ts` (real Postgres) |
| Blocked task commit → needs item visible | p95 < 2 s | `tests/gateway/rabbits/needs-propagation.test.ts` |
| World with 50 computers × 100 rabbits | frame < 16 ms | perf e2e |
| Mascot asset sizes and no CLS | budgets above, CLS = 0 | `tests/brand/mascot-assets.test.ts` |
| Hatch commit → card visible in gallery | p95 < 1 s (excluding the egg animation, which never blocks input) | `tests/e2e/rabbits/rabbits-perf.e2e.test.ts` |
| Gallery with 10 computers, one unreachable | first rows paint < 300 ms; the unreachable slice marks stale after its 5 s timeout without blocking others | same, with a fault-injected computer |
| Webhook relay → VPS ack | p95 < 500 ms | `tests/platform/rabbit-hooks/relay.perf.test.ts` |

All perf tests run in the existing CI perf lane on every PR that touches WS-6 paths. A regression beyond the target fails the PR. Each lane asserts that at least one test executed (a zero-test run fails), so a budget can never pass vacuously.

## Zero-bug policy and quality weeks

- A WS-6 bug found in the dev build is fixed within 2 days (high) or 7 days (low), or marked won't-fix with a reason in ENG-762.
- While a high WS-6 bug is open, no new WS-6 feature layer is opened for review; fix layers only.
- Each bug fix lands with a test that fails on the original bug for the intended reason (testing-effectiveness).
- The quality week after each wave covers the R.x and 34.x journeys on Web Canvas, Web Desktop and Electron Desktop, with a recorded walkthrough.

## Surface matrix

| Surface | Scope | Exception |
|---|---|---|
| Web Canvas | Full (gallery, profile, Hatch, warrens, routine, relationships, World as a Canvas window) | none |
| Web Desktop | Full | none |
| Electron Desktop | Full; the visual ground truth | none |
| Web Mobile | Gallery, profile, Hatch (all 5 steps), one-tap Needs you fix, pause/resume, autonomy, as named by Figma M6 (`3210:190613`). WS-17 renders it from WS-6's shared contracts, `useRabbits`, `use-hatch-draft` and derivations; no business logic is duplicated. | **Proposed, needs Hamed's approval:** the relationships graph, the World map, warren drag, the daily routine editor and trigger editing are read-only lists on mobile, because M6 names none of them and they are pointer-heavy. Mobile frames for M6 are not drawn yet (open question 7). |
| Native Mobile | Same as Web Mobile (WS-17, `apps/mobile`) | Same as Web Mobile. Web Mobile evidence never counts for Native Mobile. |

Shared rules for all five surfaces: the same states (loading, empty, error, offline, stale) from the same derivations; the same copy (FR-36); evidence captured per surface. Web Canvas opens World as a Canvas window (`__rabbits-world__`), and Web Desktop and Electron Desktop open it as a tab.

## Acceptance: journey e2e tests (Web Desktop + Electron, Playwright)

| Test | Frames | Completion |
|---|---|---|
| `hatch-from-blank` | R.3 → R.4 → R.5 → R.5b → R.5c, R.5d | The rabbit is persisted (file + profile row), appears in the gallery, and its first task runs read-only. Replaying the request returns `replayed`. |
| `hatch-from-template-dry-run` | 34.1, 34.2 | The dry run shows a real result or "Nothing to do yet"; schedules are off |
| `chat-led-hatch` | 10.1–10.3 | Chat answers fill the same draft |
| `gallery-and-states` | R.1, R.1d, R.13, 76-E empty | The empty state appears, then all 7 states via fixtures on a real gateway |
| `profile-edit-conflict` | R.2, R.2d | Two clients edit; the loser keeps its value and resolves |
| `needs-you-fix` | R.10, R.2 | A blocked grant raises an inbox item; the one-click grant refills the meter after confirmation |
| `autonomy-enforced` | R.11, 34.13 | `act_report` + "merge: ask" creates an approval, and nothing merges |
| `simple-mode-advanced` | R.12 | Advanced shows the compiled config |
| `measured-skills` | R.2 skills | Recorded evidence raises the level; zero evidence shows "No measured results yet" |
| `warren-board` | R.6 | A card moves across columns; shared memory reaches a member's run context |
| `routine-edit` | R.7 | A block edit changes the routine's `next_fire_at`; an unsupported RRULE is rejected |
| `relationships-handoff` | R.8 | A `hands_off_to` edge routes a child task; a cycle is rejected |
| `world-live` | R.9 | Taking a computer offline shows the place offline after 5 s; Open as Canvas works |
| `triggers-webhook` | 34.6, 3d.3 | A signed delivery creates a run; a bad signature is listed; rotation keeps the old key valid for 24 h |
| `template-share-import` | 34.8 | The export strips the computer, logins and history; import creates a draft |
| `workers-pr` | 34.7 | Spawned workers are listed under the rabbit (WS-4 fixture) |
| `teach-task` | 34.9 | A recording becomes a skill in the inventory (WS-9 fixture) |
| `context-menu` | L10.5 | Every verb works; Retire can be undone within 5 s |
| `mascot-render` | 76 A–H | Size thresholds pick head, flat or 3D; fallback to flat; reduced motion |
| `schedules-page` (if FR-39 is confirmed) | 3e.1–3e.4 | Empty state, a new schedule shows its next three runs, "Run once now" creates a run, runs open their tab |
| `handle-addressing` | 41.2, 42.1 (WS-13 fixture) | `@pixel` resolves to Pixel; a retired rabbit's handle no longer resolves |

Journey matrix for the core journeys (testing-effectiveness format). Every lane is a required lane that fails on zero executed tests.

| Actor and starting state | Action | Observable completion | Failure/recovery | Authority/data boundary | Surface and lane |
|---|---|---|---|---|---|
| Signed-in owner, no rabbits | Hatch from blank through 5 steps | Rabbit file + profile row persist; card shows after reload; first read-only task completes | Gateway restart after `file_created` resumes to `active`; replayed commit returns `replayed` | Owner only; first task `authorizedEffects: ["read"]` | Web Desktop, Electron Desktop: `hatch-from-blank` (e2e lane); Web Canvas: same test with the Canvas host |
| Owner with a rabbit blocked on a grant | One-click grant from the Needs you card | Meter refills after the server confirms; task resumes; inbox item clears | Replayed fix is a no-op; fix while offline queues and replays with `baseRevision` | Human-only fix; a token call gets `forbidden` | Web Desktop, Electron Desktop: `needs-you-fix`; gateway: `needs-fix.test.ts` (real PG) |
| Rabbit at `act_report`, override "merge: ask" | Rabbit tries to merge a PR | An approval appears; nothing merges until approved | Approval expires → task blocked, needs item raised | Org rule ceiling beats owner override | gateway: `autonomy-enforcement.test.ts` (real dispatcher, real PG); e2e `autonomy-enforced` |
| Two clients on one profile | Both edit traits at the same revision | One wins; the loser keeps its value and resolves | Network drop during PATCH retries with the same `baseRevision` | Owner only | `profile-revision.test.ts` (two PG connections); e2e `profile-edit-conflict` |
| Webhook trigger configured | Provider posts a signed delivery | One run appears in history | Duplicate delivery creates none; computer asleep → 503, poller catches up | HMAC; relay holds no key | platform `relay.test.ts` + gateway `webhook.test.ts`; e2e `triggers-webhook` |
| Previous host bundle after rollback | Boot the older gateway against a DB with rabbit tables and `pinned_at` | Bots run; no `newer_schema` | Re-upgrade resumes the rabbit ledger | n/a | `tests/gateway/rabbits/rollback-compat.test.ts` (real PG, previous `BOT_MIGRATIONS`) |
| Native Mobile owner with a needs item | One-tap fix from M6 | Same as Web | Same | Same | WS-17 device lane (Native Mobile evidence only from a device) |

## Dead code removed

| Item | Evidence | When |
|---|---|---|
| `packages/ui/src/chat-agents/RecipeRabbit.tsx` | Replaced by `RabbitAvatar`. Hard-coded hex at lines 6–15 breaks the brand-token rule. Importers on `origin/main`: `chat-agents/AgentAvatar.tsx`, `chat-agents/AgentRecipesPanel.tsx`, `get-started/recipe-bots.tsx`, and on mobile `apps/mobile/lib/agent-mascot.ts` (production) plus `apps/mobile/__tests__/agent-mascot.test.ts` | Stack A L2 for the `packages/ui` importers; the file itself is deleted only after WS-17 switches `apps/mobile/lib/agent-mascot.ts` (until then a re-export shim with a `pattern-allow` expiry) |
| `packages/ui/src/chat-agents/agent-inspirations.generated.ts` (1,799 lines), its mobile twin `apps/mobile/components/agents/agent-inspirations.generated.ts`, and `scripts/generate-chat-agent-inspirations.mjs` | Superseded by the 24 rabbit templates. Importers: `AgentRecipesPanel.tsx`, `recipe-handoff.ts`; mobile `agent-gallery.ts`, `InspirationSheet.tsx`, `NewAgentScreen.tsx`, `app/(drawer)/(tabs)/agents/new.tsx`, `dev/design-preview/agents/AgentsFrames.tsx`. Tests that assert on it: `tests/contracts/chat-agent-inspirations-generation.test.ts`, `tests/contracts/xai-marketplace-inventory.test.ts`, `tests/ui/agent-gallery-mobile-parity.test.ts`, `tests/ui/recipe-handoff.test.ts`, 4 files in `apps/mobile/__tests__/`. Also `docs/dev/mobile-shell.md` and `scripts/ci/test-durations.json` | Stack B L5 for the `packages/ui` copy and the script, after WS-17 switches mobile. Each listed test is deleted only with recorded proof per testing-effectiveness (behaviour removed, or equivalent retained coverage named, e.g. `xai-marketplace-inventory` moves to the template catalog test) |
| "Bot" copy in `AgentRecipesPanel.tsx:153-156` ("Loading bot recipes…", "Bot recipes are temporarily unavailable.", "Retry bot recipes") and `agents-providers/BotUseAuthorizationPanel.tsx:29-43` ("Use in Bots", "Enable for Bots" and similar) | FR-36 | Stack C L4 |
| Open PRs #2600–#2603 (ENG-209, stale since 2026-10-14) | Superseded by #3614/#3616 chat-led creation | Recommend closing; Hamed decides (not WS-6 branches) |

Kept on purpose: `matrix-recipes.generated.ts` (it pins website recipe links), `v9-compatibility.ts` and the bot migrations (needed by deployed databases).

## Risks and open questions for Hamed

1. **Ownership overlap.** WS-6 claims `packages/gateway/src/bots/**`, `contracts/src/bots/**` and `ui/src/chat-agents/**`, which together are the rabbit runtime. Spec 2733 (Agents window, stack #3615, ENG-711) edits the same files and is in flight. Proposal: WS-6 Stack A rebases on #3615 after it lands, and until then touches those paths only additively.
2. **AI Employees (ENG-612, spec 2730) vs rabbits.** Proposal: an AI Employee is a rabbit with a dedicated computer and factory roles, linked by `rabbitId` (WS-11). One record, two views.
3. **Public webhooks** need a platform relay (`hooks.matrix-os.com`). That is new platform code under WS-6, and a pre-VPS platform deploy (Hamed).
4. **RRULE.** Only the subset that compiles to cron ships in v1, which keeps old bundles safe. Is that acceptable?
5. **Uploaded avatars** (decision log) have no Figma frame. Deferred? The 76-F customiser covers looks.
6. **R.4 "Hoodie" outfit** is not in the 76-F accessory set. Following 76-F; confirm with the designer.
7. **Mobile parity exception** (above) needs approval. Figma M6 names gallery, profile, hatch and Needs you fix but has no frames yet: who draws them, and before which wave?
8. **Template count.** The sidebar says 24 (18 developer + 6 non-technical). Confirm the 6.
9. **Teach a task** depends on WS-9 recording (Wave 2–3). If WS-9 slips, ship "Save as skill from chat" first.
10. **Daily budget scope.** Proposal: the daily budget and the Budget meter cover Matrix-funded spend only; own-account ("Paid through") runs show tokens but no dollars and are not capped. Agree?
11. **Webhooks to a sleeping free computer.** Proposal: the relay stores no payload; it wakes the computer and returns 503, and pollers catch up GitHub and Linear. The alternative is a bounded platform-side buffer (payloads on the platform, a new data store). Which?
12. **Schedules page (3e.1–3e.4).** Proposal: WS-6 owns it (FR-39), since rabbit routines are the only scheduler, and harness schedules become routines of "the rabbit". This answers WS-3's open question 4. Agree?
13. **Where rabbit records live.** Proposal in "Where rabbits live": on a Matrix computer (default the main one), with runs dispatched to the home computer. Rabbits on This Mac therefore need a Matrix computer, and the account-free first run has no rabbits. Agree?
14. **"The rabbit" as a record** (FR-40): it gets a profile, autonomy and needs like any rabbit, but cannot be retired. Agree?
15. **Factory triggers (27.1/27.2)** look like rabbit triggers with ticket write-back. Proposal: WS-11 reuses WS-6's `TriggerService` rather than a second webhook and poller engine. Confirm with WS-11.


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Renamed (consumed):** `client.events.subscribe` → `client.computer(slot).subscribe("rabbits.events", { after })`; `isFeatureEnabled` → `featureGate` / `client.flags.get` (`MATRIX_FEATURE_RABBITS` is the F1 host kill switch); `computers.health` → the WS-3 computers store connection state and `studio.computerSummary`; `client.voice.voices.list` → `voice.capabilities().talk.personas`.
- **Gmail triggers:** there is no WS-16 `gmail.message` event. The B6 Gmail source is a WS-6 `TriggerService` poller over the existing platform-owned `/api/integrations` proxy. The Slack source (`slack.mention`, WS-13) stays hidden until WS-13 Stack B lands in Wave 3.
- **Now produced by others:** WS-3 `registerCreateAction` (New… menu) and `studio.openComputer` (Teleport); WS-8 listing kind `rabbit_template` (2786 S-A1/S-A4).
- **Added to Produces:** `rabbit.routine.completed { rabbitId, routineId, runId, outcome }` (B2; WS-13 C4); `rabbit.hatched` carries `draftId` (A4; WS-12); `rabbits.list({ default: true })` returns "The rabbit" (A1; WS-10, WS-14); server-side `rabbits.tasks.run(rabbitId, { input, outputSchema, authorizedEffects, timeoutMs })` in C6 (WS-12 analysis jobs, WS-7 drafts).
- **Not produced in v1:** WS-9 `browser.recordings.*`, so C3 "Teach a task" waits on open question 28.
- **Schedules (FR-39):** the coordinator assigns the Schedules page to WS-6 C5, pending Hamed's product answer (open question 29).

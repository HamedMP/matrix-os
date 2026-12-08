# 2787 addendum: Agent browser use (Studio v2)

Status: Draft · Owner: Hamed · Tickets: ENG-765 (WS-9, browser broker and live view), ENG-756 (program) · Design: Figma `USFVlYYFZ3WKJBAzFZSceC`, Studio page, section **84 · Browser use** and band **82 · Mobile · M16 Browser runs** (node ids in "Figma frames").

This addendum extends WS-9's Browser (spec 2787 B-1 to B-14) from "a person browses through a computer" to "every actor that runs work can use a browser". It does not redesign what ships today (spec 627 and its follow-ups). It adds one run model, one live view, one approval policy and one card, then mounts them in Chat, Rabbits, the rabbit, swarms and mobile.

## Goal and users

- **Chat agents** of any harness (Claude, Codex, Pi, OpenCode, Hermes, OpenClaw) use the browser in a Chat. The owner watches live, approves risky steps, takes control and hands back, or stops the run.
- **Rabbits**, personal and Employee (one record, design-decisions-log "Rabbits and AI employees merged"), have Browser as a Skill. They browse on their home computer, in their scheduled runs too, and every run shows up in Activity.
- **The rabbit** (Matrix's own assistant, 2784 FR-40) takes quick browser tasks from the composer, the overlay, voice and the phone ("book this", "check this page").
- **Swarms** (WS-4) browse in parallel across computers, and each tile shows which computer's browser it uses.
- **Mobile** owners watch a run, approve, and take control.

**Done when:** every journey in "Acceptance" passes on the surfaces marked there, a risky step never runs without a human decision or a matching pre-approval, and a password, code or card number never reaches a model.

## Decisions (Hamed, 2026-12-08)

| # | Decision | Effect |
|---|---|---|
| BU-D1 | **Ask on risky steps.** The broker, not the prompt, classifies each action. Reading and browsing run freely. Sign-in, submit, purchase/payment, send/post, download, upload, delete and permission changes always ask. Anything the broker cannot classify asks too. "Ask before every action" stays as a stricter setting (today's Supervised behaviour), and "Allow in this chat" stays. | Replaces "every action is gated" (627 supervised broker) as the default. |
| BU-D2 | **Parallel runs in windows, capped per computer.** One Agents profile per computer. Runs use separate windows of it, in parallel, up to a cap set by the plan: **Starter 2, Builder 4** (Builder, 32 GB, is the top plan; 64 GB is "Contact us"). Proposed in this spec (not part of the decision): the free cloud computer gets 1, and owner-supplied and self-hosted machines are sized by RAM, `clamp(floor((ramGb − 4) / 4), 1, 4)`. Extra runs wait in a visible queue. | Replaces today's single active run per Chrome (`browser_busy`). |
| BU-D3 | **Rabbits share the Agents profile** of their home computer. They are signed in wherever the owner signed the Agents profile in. An Employee rabbit with its own dedicated computer gets that computer's Agents profile, so it has its own sign-ins. An optional per-rabbit site list ("Only these sites") narrows where it may go. | No per-rabbit profile store in v1. |
| BU-D4 | **Routines may pre-approve risky steps.** When the owner creates or edits a routine, they may allow named risky steps for it ("May submit forms on concur.com"). This amends open question 10 ("no always-allow in v1") **for scheduled routines only**: each pre-approval is bound to one routine at one revision, one site and one step kind, with an optional amount cap for purchases. Sign-in, 2FA and CAPTCHA can never be pre-approved. | New `routine_browser_preapprovals` table (WS-6). |

Interactive approvals keep the rest of open question 10: human-only, no coordinator auto-approve, signed single-use channel links, Face ID on the Lock Screen, and voice asks for a tap when its confidence is below 0.8. A purchase from voice always asks for a tap.

## What ships today, and the gaps

Read from `matrix-os` main at `931aa156b6`. These are the facts this addendum builds on.

| Today | Where | Gap this addendum closes |
|---|---|---|
| Two stacks: the legacy headless `mcp__matrix-os-browser__browser` (Playwright, own profiles, `evaluate`) and the **shared Chrome broker** `mcp__matrix_shared_browser__shared_browser`, which drives the visible owner Chrome on the computer. | `packages/mcp-browser`, `packages/gateway/src/shared-browser/` | Studio v2 agents use **only** the shared broker. The legacy tool stays off by default and is not exposed to Rabbits or the rabbit (§Security). |
| Broker actions: `status, tabs, snapshot, navigate, tab_new{context?:"public"}, tab_switch, click, type, select, wait, download`. The model sees a DOM text snapshot (≤16 KB, ≤100 refs), never a screenshot, cookie or password. Password/OTP/2FA fields return a handoff instead of content. | `contracts/src/shared-browser.ts:18-30`, `cdp-dom.ts:28-30` | Kept. Adds owner-only step thumbnails (§Watching). |
| One broker per owner; **one active run per Chrome**; a lease is owner + Chat + run + harness, 30 min TTL; 12 owned tabs per run. | `broker.ts`, `runtime.ts` | Window leases and parallel runs (BU-D2). |
| Supervised mode gates **every** action except `status`. Decisions `allow_once / allow_in_chat / not_now / cancel`; the grant is per Chat; a challenge expires after 5 min. Approval needs the platform-signed owner proof. Risky final steps are prompt guidance only. | `broker.ts:188-193`, `approval-policy.ts:15`, `browser-chat-approval.ts:30`, `browser-admin/SKILL.md:62-64` | Server-side risk classes (BU-D1), routine pre-approvals (BU-D4), unattended holds. |
| Approval card `BrowserPermissionCard` shows a fixed description ("Allow this browser action in the Chrome profile…", `risk:"medium"`). | `packages/ui/src/browser-permission/`, `browser-approval-control.ts:119` | Per-action what, where and why (§Approval card). |
| `BrowserSurface` live view: Take control, Pause agent, Take over, Resume agent, Stop agent, Reconnect, Restore Chrome; phases `idle, agent, pausing, paused, human, resuming, unavailable`. | `packages/ui/src/browser/BrowserSurface.tsx`, `automation-state.ts:18-27` | Per-window view, follow mode, tiles (§Watching). |
| No browser step trail. No browser access for Rabbit bots or routines. No mobile browser viewer. No parallel browsing. | 627 open items; 536 M4 spike plan | All four are added here. |
| `url-policy.ts`: http/https only, blocks private and reserved ranges and `.local`/`.internal`, revalidates redirects. **No DNS pinning; no WebRTC policy.** | `shared-browser/url-policy.ts` | Closed in WS-9 layer D1 (§Security). |

## Model

**Actor.** Whoever started the run: `{ kind: "chat_agent", chatId, turnId, harness } | { kind: "rabbit", rabbitId, routineId?, routineRevision?, chatId?, turnId? } | { kind: "matrix_rabbit", rabbitId, chatId, turnId } | { kind: "swarm_child", nodeId, parentNodeId }`. `chatId` + `turnId` tie a run to the turn that started it, so a surface (a Chat tab, the overlay) shows only its own runs with `browser.runs.list({ chatId })`. The rabbit is a rabbit with `is_matrix_rabbit` (2784 FR-40); it gets its own kind only so copy and defaults can differ. Its browser runs use WS-9's approvals directly (its autonomy shows as "Ask before risky steps" and is not editable), and its Browser tab is read-only plus "Sign in" (coordinator, WS-6 A1).

**Browser.** Each Matrix computer's Chrome, driven by its shared broker. The **Agents profile** is today's owner Chrome profile on that computer (`~/.local/share/matrix-browser-lab/chrome`, outside the synced home). It is what streamed tabs show on Web (PE-1), so the owner signs agents in by browsing there. On Electron the owner's own routed tabs use the Mac partitions (B-3) and are not the Agents profile; the remote agent driving a routed tab on This Mac (83.2, in v1) is a separate path that WS-9 C2 owns and it inherits the approval policy below.

**Run.** `BrowserRun { runId, ownerId, computerId, actor, windowId, state, stepCount, startedAt, endedAt?, result? }`, stored in the computer's gateway Postgres. A run holds a **window lease**: it may open, read and drive only the tabs of its own window (at most 12, today's limit). Two runs never drive the same window. Runs share cookies because they share the profile (BU-D3).

**Capacity.** `capacity(computer)` comes from BU-D2. A run that cannot get a window joins the computer's queue: interactive actors (chat agents, the rabbit) go ahead of unattended ones (routines, swarm children), FIFO within each class. The queue is capped at 32 per computer; past that, `browser.open` returns `rate_limited` ("Too many browser tasks waiting on <computer>").

## States

One state machine, used by the card, the live view, Activity, the inbox and mobile. `phase` is the broker's existing per-window phase, so nothing is renamed.

| State | Entered when | Broker phase | Card (84.0) | Leaves to |
|---|---|---|---|---|
| `first_use` | First browser action on a computer where agent access was never answered | — | "First browser task" + Allow / Not now | `queued` (Allow), `stopped` (Not now) |
| `queued` | No free window | — | "Waiting for a browser · 2 of 2 windows busy on Main computer" | `browsing`, `stopped` |
| `browsing` | Window leased; agent acting | `agent` | "Browsing" + Watch / Take control / Stop | any |
| `waiting_approval` | A risky step with no grant or pre-approval | `paused` | "Needs your approval" + Review | `browsing` (allowed), `browsing` with "skipped" (Not now), `stopped` (cancel), `expired` |
| `handoff` | Sign-in, password, OTP/2FA, CAPTCHA or a `[data-matrix-owner-handoff]` element | `paused` | "Sign-in needed" / "Verification needed" + Take control | `owner_control`, `expired` |
| `owner_control` | Owner pressed Take control | `human` | "You have control" + Hand back | `browsing` (via `resuming`), `stopped` |
| `done` | Agent finished | `idle` | "Done · N steps · time" + result + Open in Browser / Steps | — |
| `failed` | Unrecoverable error (`browser_unavailable`, three load failures, second unsafe target) | `unavailable` or `idle` | "Stopped" + one line on what did not happen + Retry | — |
| `stopped` | Owner pressed Stop, or the actor's run ended | `idle` | "Stopped by you" | — |
| `expired` | Approval or hand-off hold ran out | `idle` | "Waited 5 min for you" (chat) / "Waited 30 min for you" (routine) + Retry | — |

The empty state belongs to the surface, not the card: the right-panel Agent browser tab with no run says "No agent is browsing · Agents open pages here when a task needs the web" (not drawn; uses `Studio/Empty state`), and Settings shows "Agents haven't used the browser on this computer yet".

Every state has a dark-mode rendering (84.17, M16.7). Status is never shown by colour alone: each pill carries its text.

## Approval policy

### Risk classes (BU-D1)

The broker classifies each action at its effect boundary, from the DOM it already holds (target element, its form, field types and `autocomplete` tokens, the page URL and frame tree). The model's arguments cannot lower a class.

| Class | Triggers (any) | Pre-approvable (BU-D4) |
|---|---|---|
| `sign_in` | Submitting a form with a password field; a click on a control labelled sign in/log in inside an auth form; an OAuth consent page | no (hand-off) |
| `credentials` | `type` into a password, OTP or 2FA field, or a card-number/CVC field (`autocomplete` `cc-*`, `one-time-code`, `current-password`) | never: the agent may not type these; it is always a hand-off |
| `purchase` | A click that submits a form with card or payment fields, a known payment iframe in the frame tree, or a control labelled pay/buy/place order/book/confirm purchase; the amount is read from the page when present | yes, with `maxAmountMinor` + currency |
| `submit` | Any other form submission (a submit button, Enter in a form, `form.requestSubmit`) | yes |
| `send` | A submit on a compose, comment, message, post or reply form; a click on send/post/publish/reply | yes |
| `download` | The `download` action, or a click on a link with `download` or a non-HTML response | yes |
| `upload` | A file-input interaction (not exposed to agents in v1: always a hand-off) | no |
| `delete` | A control labelled delete/remove/cancel subscription/close account, or a form whose submit says so | yes |
| `permission` | A browser permission prompt (camera, location, notifications), or a site settings page that changes sharing or access | no |
| `unknown` | The classifier cannot decide (custom JS control that triggers a navigation with a POST, a cross-origin frame it cannot read) | no; it asks |

Everything else (navigate, open a tab, scroll, read a snapshot, click a link or a non-submitting control, select in a filter, type into a search box) runs without asking. Navigating still goes through the URL policy (§Security).

The labels list is a versioned, server-owned table (`browser-risk-rules.ts`, in every locale the shell ships). A rule change ships with the bundle and never needs a model change. False negatives are the dangerous direction, so every rule has a fixture page in `tests/gateway/shared-browser/risk-fixtures/`, and an unclassifiable form submission is `unknown`, which asks.

### Modes

| Where | Setting | Effect |
|---|---|---|
| Chat permission mode | **Supervised** (default) | Risk classes ask; the rest runs. |
| | **Ask before every action** | Today's Supervised behaviour: every action except `status` asks. |
| | **Full access** | Nothing asks except `purchase`, which still asks once per purchase, and hand-offs (Hamed, open question 1). |
| Rabbit autonomy (2784 FR-16) | `ask_all` | Every action asks. |
| | `ask_risky`, `act_report`, `full` | Risk classes ask unless a routine pre-approval matches. Autonomy never auto-approves a browser risk class in v1. |
| Rabbit action overrides | `use_saved_passwords` | Stays off and unused: agents never fill credentials (class `credentials`). |
| The rabbit | follows its rabbit autonomy (default `ask_risky`) | Same as any rabbit. |

### Decisions

- **Interactive** (chat agents, the rabbit, a rabbit run started by hand): the existing `BrowserDecisionSchema` `allow_once | allow_in_chat | not_now | cancel`, mapped to WS-4 APR-8 `allow_once | allow_session | deny`. `allow_in_chat` covers the same class on the same site for the rest of that Chat; it is never offered for `purchase`, `delete` or `unknown`. The hold is today's 5 min.
- **Unattended** (a scheduled routine run): if a pre-approval matches, the step runs and the run's Activity records "Ran under pre-approval: submit on concur.com". If not, the run pauses with the page held, raises Needs you (WS-4 inbox, phone push, WS-13 channel), and waits **30 min**. Then it stops cleanly as `expired` with Retry in Needs you.
- Every decision goes through WS-4 `ApprovalDecisionPort.decide` with `actor.kind: "human"` and `via` `studio | mobile_action | channel_link | voice`; the action digest is today's `sha256("matrix-browser-action:v1\0"+JSON(action))`. Scoped tokens, MCP clients, apps, views and other rabbits can never decide (`forbidden`).

### Routine pre-approvals (BU-D4)

`RoutineBrowserPreapproval { id, ownerId, rabbitId, routineId, routineRevision, origin, actionClass, maxAmountMinor?, currency?, createdBySession, createdAt, revokedAt? }`.

- **Created** only from an interactive owner session (the routine editor, 84.11), never by a token, a rabbit or a model. It is shown on the routine, on the rabbit's Browser tab and in Settings → Browser.
- **Matches** only when the run is a scheduled run of that routine at that revision, the page origin equals `origin` exactly (scheme + host + port; no subdomain wildcard), and the class is equal. A purchase also needs a parsed amount at or below the cap; if the amount cannot be read, it asks.
- **Voided** when the routine's instructions, target rabbit or schedule change (the revision moves), when the rabbit's home computer changes, or when the owner revokes it. A voided pre-approval is listed as "Needs re-approval" on the routine.
- Caps: 16 per routine, 256 per owner.

### The approval card

One component, `Browser/Approval` (84.0), used in the chat composer slot, the rabbit's Needs you, the WS-4 inbox and `M/Approval card` on mobile. It always shows:

- **What:** "codex wants to submit a form" / "Pixel wants to buy 1 ticket · $412.30".
- **Where:** the site origin with its favicon, the computer and "Agents profile".
- **Details:** the field **names** it filled, with the values of sensitive fields shown as "hidden"; for a purchase, the amount and merchant as read from the page; for a download, the file name and size and where it is saved; a thumbnail of the page (owner-only, §Watching).
- **Why:** the agent's own one-line reason, labelled "the agent says".
- **Actions:** Approve (⌘↵) · Approve for this chat (classes that allow it) · Not now · and "Take control" to do the step yourself.

## Watching and control

- **Live view.** Watching uses a per-window CDP screencast (`Page.startScreencast`, JPEG, 15 fps focused, 2 fps in tiles and cards, ≤ 1280 px wide), relayed by the gateway over `WS /ws/browser/runs/:runId/view`. Take control switches that window into the KasmVNC stream with input enabled for that window only, as `BrowserSurface` does today. Hand back runs today's `resuming` path and gives the agent a fresh snapshot.
- **View socket messages (WS-9 D2 owns the schema in `@matrix-os/contracts/browser`; each frame is Zod-validated, at most 4 KB of JSON).**
  - Server → client: `{ t: "meta", runId, windowId }` once; then per frame `{ t: "frame", seq, cssWidth, cssHeight, scrollX, scrollY, ts }` followed by one binary JPEG message; `{ t: "state", state, phase }` on every run change; `{ t: "stale" }` when the screencast stalls for 5 s.
  - Client → server, accepted only while this principal holds `owner_control` of the run: `{ t: "tap", seq, x, y }` and `{ t: "scroll", seq, x, y, dx, dy }`, where `x`, `y` are **normalized 0–1 within the frame named by `seq`** and `dx`, `dy` are CSS pixels clamped to ±2000; `{ t: "text", text }` (≤ 256 characters); `{ t: "key", key }` from an allowlist (Enter, Tab, Backspace, Escape, the arrows). The relay maps normalized points to CSS pixels with that frame's metadata and calls CDP `Input.dispatch*`, so clients never deal with device-pixel ratio. A `seq` older than the last 4 frames is rejected; at most 30 input messages per second.
  - Desktop take control keeps KasmVNC (full keyboard and pointer); phones use these input messages on the same socket, so Native Mobile and Web Mobile need no VNC client.
- **Follow.** In a Chat, the first browser step opens the right panel's **Agent browser** tab (84.1) and follows the active run. The owner can pin a run, promote it to a full Browser tab (⌘↵, the B-14 gesture), or close the panel; closing never stops the run.
- **Step trail.** Each step is a `Studio/Tool call`-style row in the chat work log (WS-5 R8) with a thumbnail: verb, target ("click “Search flights”", "open united.com/…"), time and state. Selecting a row shows its screenshot. Thumbnails are captured by the broker after each step for the owner only. They are **not** sent to the model, and the capture is skipped (a grey "hidden: sensitive page" tile instead) while a password, OTP or card field is visible.
- **Stop** ends the run, closes its window and releases the lease. A step already sent to the page is not undone; the result line says what did and did not happen.
- **Teleport** into an agent's browser (5.8) and WS-6 FR-18's take-over pane open this same view through `browser.stream.open({ computerId, runId? })`.

## Journeys

| # | Journey | Frames | Owner WS |
|---|---|---|---|
| BJ-1 | In a Chat, ask Codex to find flights. The run card appears in the thread, the right panel follows the page live, and steps fill the work log. It finishes with a result card and "Touched: united.com" (2783's "Touched" chips, derived from steps). | 84.1, 84.6, 84.17 | WS-5 (thread), WS-9 (view) |
| BJ-2 | The agent reaches the booking form. The composer approval card names the site, the fields (values hidden) and the reason. Approve, or Approve for this chat. | 84.2 | WS-5, WS-9 |
| BJ-3 | Purchase: "Pixel wants to buy 1 ticket · $412.30". Approve once only; no "for this chat". | 84.3 | WS-5, WS-9 |
| BJ-4 | Take control in the right panel or a Browser tab, fix a seat choice, Hand back; the agent continues from the new page. | 84.4 | WS-9 |
| BJ-5 | The site asks for a 2FA code. The run pauses in `handoff`; the card says only you can enter it. Take control, enter it, Hand back. Same for CAPTCHA and sign-in. | 84.5 | WS-9, WS-5 |
| BJ-6 | The page won't load three times: the run stops, says nothing was submitted, and offers Retry. | 84.7 | WS-9 |
| BJ-7 | First browser task on a computer: "Let agents use the browser on Main computer?" with what it means (Agents profile, risky steps ask). Allow or Not now; the answer is saved per computer in Settings → Browser. | 84.8 | WS-9, WS-15 (Settings mount) |
| BJ-8 | Hatch a rabbit: Skills (3) shows **Browser** in the inventory, on by default for templates that need it, with "Uses the Agents profile on <home computer>" and an optional "Only these sites" list. | 84.9 | WS-6 |
| BJ-9 | Rabbit profile → Browser: home computer and profile, sites, pre-approvals, recent runs, and "Sign in on <computer>" (opens a streamed tab of the Agents profile for the owner to sign in). | 84.10 | WS-6, WS-9 |
| BJ-10 | Routine editor: "While it runs, it may…" adds pre-approvals (site + step kind + amount cap), with the human-only confirmation. | 84.11 | WS-6 |
| BJ-11 | Rabbit Activity: a scheduled run shows its run card, step trail with thumbnails, pre-approved steps marked, and any pending approval. | 84.12 | WS-6 |
| BJ-12 | A routine run hits 2FA at 07:00: Needs you on the Mac, phone and Slack; "Take control" opens the live view; after 30 min unattended it stops with Retry. | 84.13, M16.4 | WS-6, WS-4, WS-17, WS-13 |
| BJ-13 | The rabbit: "check this page" from the composer with the current page as context, or "book a table for 2 at 8" in the overlay. The overlay shows a small live view and the same approval card. | 84.14 | WS-14 (overlay), WS-5, WS-6 |
| BJ-14 | Swarm: four agents browse on two computers. The Agents view shows them as live tiles grouped by computer (Herdr pane/tab model: split, tab, or a space), one queued with "Waiting for a browser on build-server". Approving from a tile works the same way. | 84.15 | WS-4, WS-9 |
| BJ-15 | Settings → Browser → Agent access per computer: on/off, windows in use / cap, the Agents profile sign-ins (sites, Clear data), the approval mode, routine pre-approvals, and the egress rules shown as plain words. | 84.16 | WS-9 (section), WS-15 (mount) |
| BJ-16 | Mobile: watch a run (live, steps), approve a risky step with Face ID, take control (tap, type, scroll), hand back; a hand-off push opens straight into the live view; share a Safari page to "Ask the rabbit". | M16.1–M16.7 | WS-17 |

## Surfaces and mounts

- **Chat (WS-5).** The run card renders inline as a work-log item (`Browser/Run card`), the approval in the existing composer approval slot, and steps as tool-call rows. WS-5 registers nothing new; WS-9 exports the components and the `browser.runs.*` client.
- **Right panel (WS-3 registry, content WS-9).** WS-9 adds the **Agent browser** tab with `registerRightPanelTab` next to B-14's Browser preview. It reuses the `Studio/Right panel` `Tab=Browser` chrome.
- **Rabbits (WS-6).** Browser is an inventory tool in Skills (FR-9). The profile gains a Browser tab. Routines gain "While it runs, it may…" (BU-D4). Needs you gains fix kind **`take_control`** (FR-15) for hand-offs, and `approve` covers browser approvals. Activity (FR-19) lists browser runs with the card.
- **The rabbit (WS-14 overlay + WS-6).** The overlay renders the run card in compact form; `openMatrixAgent({ context: [{ kind: "page", url }] })` carries the page.
- **Agents and swarms (WS-4).** Spawned children inherit the browser capability of their harness. The Running view gets a "Browsers" filter and the tile grid; `browser.queued` joins `spawn.queued` as an inbox-visible queue state. The computer step in the spawn picker (SPN-3) shows "browser windows free".
- **Inbox (WS-4).** Browser approvals and hand-offs arrive through the existing chat-attention and `rabbit` `InboxSource`s, with kinds `chat.browser_approval`, `chat.browser_handoff`, `rabbit.browser_approval` and `rabbit.browser_handoff`.
- **Mobile (WS-17).** Native and Web Mobile render the live view and approve with the WS-4 APR-8 fields. Take control on a phone sends taps, typed text and scroll through the same window-input path; there is no routed browser on phones (program decision).
- **Messaging (WS-13).** Approval links in WhatsApp, Telegram and Slack use the existing signed single-use `/approve/:token`, which renders the same card.

## Data model and contracts

Owner Postgres on the browsing computer (Kysely):

| Table | Key | Cap |
|---|---|---|
| `browser_runs` | `run_id`; `(owner_id, computer_id, state)` index | 10k per owner; finished runs pruned after 30 days |
| `browser_run_steps` | `(run_id, seq)`; `verb, target_label ≤ 200, risk_class, decision_ref, thumb_ref, at` | 500 per run |
| `browser_window_leases` | `(computer_id, window_id)` UNIQUE; `run_id`, `lease_expires_at` | = capacity |
| `browser_run_queue` | `(computer_id, priority, enqueued_at)` | 32 per computer |
| `routine_browser_preapprovals` | as in §Routine pre-approvals; partial unique `(routine_id, origin, action_class) WHERE revoked_at IS NULL` | 16 per routine, 256 per owner |
| `browser_agent_access` | `(owner_id, computer_id)`; `state: unset | allowed | denied`, `mode: risky | every_action`, `revision` | 1 per computer |

The existing `browser_chat_leases/challenges/grants/decisions` stay the chat approval store; unattended approvals go through WS-4 `agent_approvals`.

Contracts in `@matrix-os/contracts/browser-runs` (WS-9): `BrowserRunSchema`, `BrowserRunStateSchema`, `BrowserRiskClassSchema`, `BrowserRunStepSchema`, `RoutineBrowserPreapprovalSchema`, `BrowserAgentAccessSchema`, `BrowserRunEventSchema`. Every browser approval (chat store and WS-4 inbox payload) carries the server-set `riskClass` and, for purchases, `amountMinor` + `currency`, so voice, mobile and channel paths apply class rules (purchases: once only, always a tap by voice) without calling the classifier.

Operations (WS-2 registry; REST, SDK, CLI and MCP share each):

- `browser.runs.list({ computerId?, actor?, state?, cursor, limit ≤ 100 })`, `browser.runs.get`, `browser.runs.stop`, `browser.runs.takeControl`, `browser.runs.handBack`, `browser.runs.steps({ runId, cursor })`, `browser.runs.thumb({ runId, seq })`;
- `browser.stream.open({ computerId, runId? })` (extends B-9);
- `browser.agentAccess.get|set({ computerId, state, mode })`;
- `rabbits.routines.preapprovals.list|create|revoke` (WS-6 owns the table and routes).

Events on WS-2's ordered stream: `browser.run { runId, computerId, actor, state, stepCount }`, `browser.run.step { runId, seq }`, `browser.queue { computerId, depth }`.

## Security architecture

| Route / op | Principal | Scope (token path) |
|---|---|---|
| `browser.runs.list|get|steps|thumb` | owner session | `browser.read` |
| `browser.runs.stop` | owner session | `browser.write` |
| `browser.runs.takeControl|handBack`, `browser.stream.open` | owner session only | never token-reachable (input to a signed-in profile) |
| `browser.agentAccess.set` | owner session only | never token-reachable |
| `rabbits.routines.preapprovals.create|revoke` | owner session only (human-only, like 2784 FR-16) | never token-reachable |
| approvals | WS-4 `ApprovalDecisionPort` human paths only | never token-reachable |
| `WS /ws/browser/runs/:runId/view` | owner; browser query token, so the path is added to `WS_QUERY_TOKEN_PATHS`; plus a 60 s single-use view ticket bound to principal and run | — |
| broker agent action | the run's lease token (opaque, 43 chars, today's) bound to owner + actor + run + window | — |

- **Owner scope.** Profiles, sign-ins, runs, steps and thumbnails belong to the computer's owner. Org rabbits (WS-11) browse only on the org computer, in its Agents profile; a member never sees another member's runs. The broker rejects any `ownerId` other than the computer's owner (today's check).
- **Secrets never reach a model.** Snapshots keep today's handoff for password, OTP and 2FA fields and add card fields; the `credentials` class forbids `type` into them; typed values are never stored in steps or approval copy; thumbnails skip sensitive pages; cookies, storage and raw CDP never leave the broker.
- **Window isolation.** A run's lease token can address only its own window's targets. A `tab_switch` or `snapshot` naming another window's target fails `invalid_action`. Swarm children never share a window with their parent.
- **Egress and SSRF (open question 12, accepted).** The URL policy stays: http/https only; no credentials in URLs; private, reserved, link-local and metadata ranges, `localhost`, `.local`, `.internal` blocked; redirects revalidated. WS-9 D1 adds what is missing today:
  - **DNS pinning:** the broker resolves once, checks every address against the deny list, and Chrome connects to that address through the computer's egress proxy, so DNS rebinding cannot reach a denied range;
  - **WebRTC:** `webrtcIPHandlingPolicy: "disable_non_proxied_udp"` on the Agents profile;
  - a cap of **50 new connections per second per owner** (open question 12);
  - Matrix system ports on loopback (gateway, shell, sync-agent, herdr-core, 5432, KasmVNC, CDP 9222, 8730) are always denied to agent navigation.
  The `public` context (443-only, no sign-in, no downloads) stays for untrusted research.
- **Legacy tool.** `mcp__matrix-os-browser__browser` (with `evaluate`) is never offered to Rabbits, the rabbit or swarm children, and stays behind `browser.enabled` for chat agents. It is listed for removal once the broker covers PDF and console (open question 3).
- **Third-party data flow.** A run's snapshots go to the actor's model provider, as today. Thumbnails stay on the computer. The approval card's "Why" is model text and is labelled as such.
- **Error policy.** Clients get generic codes only (`browser_busy` becomes `queued`, plus `browser_unavailable`, `approval_unavailable`, `no_access`, `rate_limited`, `unavailable`, `stale_approval`), rendered from WS-2's error table. No URLs, page text, paths or provider errors appear in errors, logs or PostHog properties.

## Integration wiring

- **Gateway (WS-9).** `registerWs9Browser(...)` adds `BrowserRunService` (runs, steps, queue, leases), `BrowserRiskClassifier` (pure, fixture-tested), `RoutinePreapprovalMatcher` (reads WS-6's table through its port), the view relay, and the window-lease change in `shared-browser/broker.ts`. Startup order: database → broker → run service → routes. Shutdown drains view sockets, stops screencasts, releases leases and closes the pool.
- **Bot runtime (WS-6).** `browser.action` (`packages/bot-runtime/src/tools.ts:68`) becomes available to rabbits whose inventory has Browser. It opens a run with `actor.kind: "rabbit"` and routine context, so the matcher can see the routine id and revision.
- **Harnesses.** Codex, Claude and Pi keep today's bootstrap (`--allowedTools mcp__matrix_shared_browser__shared_browser`, Codex `approval_mode="approve"`); the broker gate decides. OpenCode, Hermes and OpenClaw use the same MCP server or RPC; harnesses without a structured approval path still get broker approvals, because the gate is in the broker, not the harness.
- **Flags.** `studio_v2` + `studio_v2_ws9` + `browser_agent_runs` (WS-2 `featureGate`, fail closed). Kill switches: `browser_agent_runs_kill` (stops new runs, finishes none), `browser_parallel_kill` (capacity falls back to 1), `browser_preapprovals_kill` (pre-approvals are ignored and steps ask). The existing `MATRIX_SUPERVISED_BROWSER_APPROVALS_ENABLED` and `MATRIX_BROWSER_LAB` stay as installed-capability gates.

## Failure modes

| Failure | Behaviour |
|---|---|
| Chrome or the broker restarts mid-run | The run goes `failed` with "Browser restarted · nothing after step N ran"; uncertain effects are never replayed (today's `effect_unknown`). Leases are released by TTL and a startup sweep. |
| Gateway restart with a pending approval | The approval stays in Postgres; the hold clock continues; the run resumes `waiting_approval` when the broker reattaches, or `expired`. |
| Approve on two devices | WS-4 CAS: one wins; the other shows "Already answered on Mac". |
| Owner takes control while an action is in flight | Today's `pausing` waits for the action's 30 s deadline, then `human`. |
| View socket drops | The card shows the last frame as stale after 5 s with Reconnect; the run continues. |
| Computer offline | Runs on it go `failed` ("Main computer stopped responding"); queued runs stay queued with "Main computer is offline · Wake". |
| Queue full | `rate_limited` with "Too many browser tasks waiting on <computer>". |
| Classifier error | Treated as `unknown`: it asks. |
| Thumbnail capture fails | The step shows without a thumbnail; the run continues. |
| Pre-approval voided mid-run | The next matching step asks; the run is not stopped. |
| Two runs log the shared profile into different accounts on one site | Possible by design (BU-D3); the second sign-in is a hand-off the owner sees. Recorded as a known limit. |

## Resource management

- Capacity per BU-D2; each window's tab cap stays 12; one screencast per watched window, at most 8 view sockets per owner, idle sockets closed after 60 s; screencast frames are never buffered past 2 per socket (drop oldest).
- Thumbnails: JPEG ≤ 60 KB, ≤ 500 per run, stored under `data/browser-artifacts/runs/<runId>/`, deleted with the run after 30 days and on owner request; a sweep runs hourly, skips symlinks (`lstat`), and is cleared on shutdown.
- In-memory registries (view sockets, active screencasts, lease cache) are capped with LRU eviction, swept by `lastTouched`, and drained on shutdown.
- Downloads keep today's cap (64 per run) and recovery folders (8).

## Performance budgets

- First live frame within 800 ms of opening the view on the same region; card state change visible within 150 ms of the event.
- Classifier: p95 ≤ 15 ms per action, run inside the broker's existing 30 s action deadline.
- A queued run starts within 1 s of a window freeing.

## Observability

PostHog events, with no URLs, origins, page text or field names in properties: `browser_run_started {actorKind, computerKind}`, `browser_run_finished {state, steps, durationBucket}`, `browser_risk_asked {riskClass, actorKind}`, `browser_risk_decided {riskClass, decision, via}`, `browser_preapproval_used {riskClass}`, `browser_handoff {kind}`, `browser_take_control {surface}`, `browser_queue_wait {bucket}`.

## Acceptance (per surface)

| Check | Web Desktop | Web Canvas | Electron Desktop | Web Mobile | Native Mobile |
|---|---|---|---|---|---|
| BJ-1 run card + right panel follow + step trail | e2e `browser-run-chat` | ✓ (Chat window) | ✓ | card + watch | card + watch |
| BJ-2/3 approval card, ⌘↵, purchase once-only | e2e `browser-risk-approve` | ✓ | ✓ | ✓ | ✓ + Face ID |
| BJ-4 take control / hand back | e2e `browser-agent-control` (extends 2787) | ✓ | ✓ | ✓ touch | ✓ touch |
| BJ-5 2FA/CAPTCHA hand-off; no password in any model request (request log assertion) | e2e `browser-handoff` | ✓ | ✓ | ✓ | ✓ |
| BJ-6 failure copy, no replay after restart | integration `broker-restart` | — | — | — | — |
| BJ-7 first-use per computer, persisted | e2e `browser-first-use` | ✓ | ✓ | read-only notice | read-only notice |
| BJ-8–11 Browser skill, profile tab, pre-approvals, Activity | e2e `rabbit-browser` | ✓ | ✓ | read-only (2784 mobile rule) | read-only |
| BJ-12 unattended hold 30 min then `expired`; matched pre-approval runs; voided one asks | integration `routine-preapproval` (fake clock) | — | — | push opens view | push opens view |
| BJ-13 the rabbit quick task | e2e `rabbit-quick-browse` | ✓ overlay | ✓ overlay | composer | composer + share sheet |
| BJ-14 parallel runs to the cap, queue order, window isolation (cross-window `snapshot` fails) | integration `broker-parallel` + e2e `swarm-browsers` | ✓ | ✓ | watch tiles | watch tiles |
| BJ-15 Settings → Browser → Agent access | e2e `browser-settings-agent-access` | ✓ | ✓ | — | — |
| Risk classifier fixtures: every class has a page that must ask and a look-alike that must not | unit `browser-risk-rules` | | | | |
| DNS rebinding to a denied range is blocked; WebRTC leaks no private address | integration `browser-egress` | | | | |

**Parity exceptions:** none new. PE-1 (routed browser is Electron-only) still holds for the owner's own tabs; agent runs use the computer's Chrome on every surface, so the live view is the same everywhere. Rabbit editing on phones follows 2784's mobile rule (read and fix Needs you; Hatch read-only).

## Formal model (quality bar §9)

WS-9 owns `specs/2787-desktop-files-browser/models/BrowserRuns.tla`: window leases, the queue, take-control/hand-back and approvals. Invariants: a window has at most one run; a risky step is executed only after `allowed` or a matching, unrevoked pre-approval at the current routine revision; `owner_control` never overlaps agent input; every queued run eventually starts or is stopped (liveness under fair capacity). Model-based tests (fast-check) drive `BrowserRunService` with the same actions.

## Which workstream builds what

| WS | Builds | Layer (proposed) |
|---|---|---|
| **WS-9** (ENG-765) | Window leases and parallel runs in the broker; queue; `BrowserRiskClassifier` + fixtures; `browser_runs*` tables and `browser.runs.*` ops; screencast view relay; step thumbnails; `Browser/Run card`, `Browser/Step`, `Browser/Approval`, `Browser/Control bar`, `Browser/Live tile` in `packages/ui/src/browser` (WS-17 builds `M/Browser live view` on the same client); right-panel Agent browser tab; Settings → Browser → Agent access; DNS pinning, WebRTC policy, connection cap; the TLA+ model | New Stack D `ws9-agent-browser` on top of C4 (agent tabs, Observe / Take control): **D1** `feat(browser): window leases, parallel agent runs and the risk classifier` (broker, queue, classifier + fixtures, DNS pinning, WebRTC, connection cap, TLA+ model); **D2** `feat(browser): agent runs, live view and run components` (tables, `browser.runs.*`, screencast relay, thumbnails, the five components, right-panel Agent browser tab); **D3** `feat(browser): Settings › Browser › Agent access and routine pre-approval matching` (with WS-6's table). C5 and C6 keep their current content. |
| **WS-5** (ENG-761) | Render the run card in the thread and steps in the work log; route browser approvals into the composer approval slot with the new card; "Touched" chips from browser runs; Chat permission modes gain "Ask before every action" | after WS-9 D2 |
| **WS-6** (ENG-762) | Browser in the Skills inventory; rabbit Browser tab; routine "While it runs, it may…" and `routine_browser_preapprovals`; `take_control` fix kind; Activity rows; `browser.action` enabled for rabbits; the rabbit's quick-task defaults | after WS-9 D2 |
| **WS-4** (ENG-760) | Inbox kinds for browser approvals and hand-offs; `browser.queued` in the queue states; Running "Browsers" filter and the tile grid; spawn picker "browser windows free" | after WS-9 D2 |
| **WS-14** (ENG-770) | Overlay compact run card and approval; `openMatrixAgent` page context; voice decisions (tap below 0.8, always for purchases) | after WS-9 D2 |
| **WS-17** (ENG-773) | M16 frames: watch, approve with Face ID, take control by touch, hand-off push, share sheet → the rabbit, dark | after WS-9 D2 |
| **WS-15** (ENG-771) | Mount Settings → Browser → Agent access (WS-9 content) | with WS-9 D3 |
| **WS-13** (ENG-769) | Nothing new: approval links render the new card through the existing page | — |

## Figma frames

Section **84 · Browser use** (`3272:204870`, Studio page `3026:2`, at 26480,64826 next to 83) and **82 · Mobile · M16 Browser runs** (`3287:213315`, at 28280,94877). Every frame reuses the Studio shell (Titlebar, Rail, Sidebar with the right row selected, Tab bar, Status bar) or the M shell, and every new piece is a real component bound to Studio tokens, so dark mode is the Studio Dark mode.

**New components** (board 84.0 `3272:204874`, M16.0 `3287:213319`):

| Component | Node | Variants | Text properties |
|---|---|---|---|
| `Browser/Run card` | `3272:205142` | State = running, needs-approval, you-control, needs-you, queued, failed, done, first-use | Title, Where, Last step, URL |
| `Browser/Step` | `3273:205019` | State = done, running, needs-you, failed, hidden | Verb, Target, Meta |
| `Browser/Approval` | `3273:205296` | Kind = submit, purchase, sign-in, download, send, delete | Title, Why |
| `Browser/Control bar` | `3274:205179` | Mode = agent, you, waiting, handoff, ended | Message |
| `Browser/Live tile` | `3274:205245` | State = browsing, needs-you, queued, done | Name, Last step, Computer |
| `M/Browser live view` | `3287:213394` | Mode = watching, you-control, handoff, waiting | Message, URL |

State copy is set per instance (the table in §States); variants carry layout and tone.

**Frames:**

| Frame | Node | Journey | Builds |
|---|---|---|---|
| 84.1 Chat · an agent browses · run card + right panel follows | `3275:205290` | BJ-1 | WS-5, WS-9 |
| 84.2 Chat · risky step · submit a form asks first | `3275:206042` | BJ-2 | WS-5, WS-9 |
| 84.3 Chat · purchase · the rabbit asks once, with the amount | `3277:207185` | BJ-3, BJ-13 | WS-5, WS-9 |
| 84.4 Browser tab · you have control · hand back | `3276:206450` | BJ-4 | WS-9 |
| 84.5 Chat · sign-in, 2FA or CAPTCHA · hand to the owner | `3277:207893` | BJ-5 | WS-9, WS-5 |
| 84.6 Chat · finished · result, step trail with screenshots | `3278:208369` | BJ-1 | WS-5, WS-9 |
| 84.7 Chat · failed, stopped and queued runs | `3278:208948` | BJ-6, BJ-14 | WS-9, WS-5 |
| 84.8 First browser task on a computer · allow agents | `3278:209493` | BJ-7 | WS-9, WS-15 |
| 84.9 Hatch · 3 Skills · Browser in the inventory | `3279:210015` | BJ-8 | WS-6 |
| 84.10 Rabbit profile · Browser · profile, sites, sign-ins, pre-approvals | `3281:210343` | BJ-9 | WS-6, WS-9 |
| 84.11 Routine · "While it runs, it may…" · pre-approve risky steps | `3281:210897` | BJ-10 | WS-6 |
| 84.12 Rabbit Activity · a scheduled run that browsed | `3282:211009` | BJ-11 | WS-6 |
| 84.13 Needs you · an Employee rabbit's run is waiting on 2FA | `3282:211552` | BJ-12 | WS-6, WS-4, WS-9 |
| 84.14 The rabbit · quick browser task from the overlay | `3283:211691` | BJ-13 | WS-14, WS-6, WS-5 |
| 84.15 Swarm · agents browsing in parallel · tiles by computer, with a queue | `3283:211915` | BJ-14 | WS-4, WS-9 |
| 84.16 Settings › Browser › Agent access | `3285:212360` | BJ-15 | WS-9, WS-15 |
| 84.17 Dark · an agent browses | `3285:212765` | BJ-1 (dark) | WS-5, WS-9 |
| M16.1 Watch an agent's browser run | `3287:213395` | BJ-16 | WS-17 |
| M16.2 Approve a risky browser step · Face ID | `3288:213497` | BJ-16 | WS-17 |
| M16.3 Take control by touch · hand back | `3287:213493` | BJ-16 | WS-17, WS-9 |
| M16.4 Hand-off push · a rabbit needs a verification code | `3288:213731` | BJ-12, BJ-16 | WS-17, WS-6 |
| M16.5 Share a page to the rabbit · "check this page" | `3289:213702` | BJ-13, BJ-16 | WS-17, WS-6 |
| M16.6 Run finished · result on the phone | `3289:213777` | BJ-16 | WS-17 |
| M16.7 Watch a run · dark | `3289:213856` | BJ-16 (dark) | WS-17 |

Not drawn (copy in this spec only): the empty right-panel Agent browser tab, the `expired` card, and the Web Mobile layout (it renders the M16 frames at browser width).

## Open questions (answered by Hamed, 2026-12-08)

1. **Full access and purchases:** purchases still ask once in Full access; Full access skips every other class. Hand-offs always reach the owner.
2. **Site list default:** "Any site" for every rabbit, Employee rabbits included. "Only these sites" is an owner choice per rabbit, never a default.
3. **Legacy browser tool:** hide `mcp__matrix-os-browser__browser` from Studio v2 chats, Rabbits, the rabbit and swarms now; remove it once the broker covers PDF and console output (a WS-9 follow-up).
4. **Risk-rule locales:** accepted for v1. Labels in the shipped locales, structural signals everywhere, and anything unclear asks.

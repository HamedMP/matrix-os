# 2793: Launch and growth (Studio v2 WS-16)

Status: Draft · Owner: Hamed · Ticket: ENG-772 (parent ENG-756) · Program: `specs/2780-studio-v2-program` · Flags: `studio_v2` + `studio_v2_growth`
Design: Figma `USFVlYYFZ3WKJBAzFZSceC`: section 81 "Launch & growth" (`3208:183512`, frames 81.1–81.16), journey board row J15 (`3210:190548`), section 77 hand-offs (`3177:121479`), and 3g.7 (`3049:11861`).
Folds in: ENG-704, ENG-275, ENG-640, ENG-208, ENG-637, ENG-638, plus ENG-701 and ENG-159 **subject to Q0** (the program table lists both under WS-15).

## 1. Goal and users

Take a person from first visit to their agent's first finished task, then to the upgrade, and measure every step.

- **New individual developer** (primary). Signs up, gets a free Matrix cloud computer (or joins the waitlist), starts an agent with no keys, sees it finish a task, imports old chats, shares the result.
- **Returning free owner.** Hits low credit or the daily limit and gets four clear ways forward.
- **Visitor of a shared page.** Sees what someone's agent did and signs up through a referral link.
- **Platform staff.** Watch free capacity, pace waitlist invites, review abuse.
- **Growth owner (Hamed).** Reads one funnel: visitors → sign-up → computer ready → agent started → task completed → week-2 return → paid, by source and plan.

## 2. Current state (verified against `origin/main` 1b7603845b, 2026-12-07)

The gap reports predate most of this; the code wins where they disagree.

- **Free cap exists, but it is global, and the waitlist is an invite gate.** `MATRIX_FREE_TIER_MAX_RUNTIMES` (`packages/platform/src/free-tier/config.ts:32`) is one global ceiling. Admission takes the account-deletion owner lock, then the capacity advisory lock (`provision-free-runtime.ts:146`), and counts owners against the ceiling (`:199`). A full plan returns `503 busy` with `Retry-After` (`provision-free-route.ts:43-45`), and the copy says "Try again in a few minutes" (`packages/contracts/src/free-plan-copy.ts:23`). "Waitlisted" means "no unredeemed invite" (`provision-free-runtime.ts:192`), backed by `free_tier_invites` (`free-tier/invites.ts`) and the `free-tier-invite-required` flag (`feature-flags/server-flags.ts`). There is no email, position, hold or pacing. `metal_hosts` has no region column (`database/migrations/metal-hosts.ts:12-26`).
- **Free AI policy contradicts Figma.** Code grants $5 per UTC day, capped at $20 per month, and **no starter credit** (`free-tier/funded-policy.ts:8-21`). Figma 81.2, 81.4 and 81.8 show a **$5 starter credit** and a **$1.00 per day** free cap. See Q1.
- **Starter campaigns are env-configured**, not authoritative: `AI_FUNDED_PROMOTIONAL_GRANT_*` (`ai-funded-policy-routes.ts:109-123`), granted while a runtime reads its funding summary (`:348`, `:553`, `:717`). There is no total budget, no claim cap and no pause (ENG-275).
- **Sleep** is 60 min idle with a 6 h guard (`substrates/metal-sleeper.ts:37-38`). WS-15 plan A2 moves it to config with a 6 h default. WS-16 reads the value; it does not change it.
- **No trial.** Hamed decided "no trial of any kind" (design log, section 81). Figma 81.7 is now "Starter active · always on", after a paid checkout.
- **Attribution is half done.** First touch is stored client-side and passed to Clerk `unsafeMetadata` (`shell/src/lib/first-touch-attribution.ts:119-134`). `packages/observability/src/events.ts:8` names `matrix_user_signed_up`, but nothing in this repo emits it. There is no "signup attributed" event, no Electron identify, no activation event and no funnel dashboard. `scripts/observability/setup-posthog-alerts.mjs` is the idempotent dashboard pattern to copy. WS-15 plan C1 already adds `lifecycle_attribution` and `lifecycle_signup_attributed` (see Q0).
- **Agent status is pull-based.** Per-tab `idle|working|done|blocked|error` (`packages/contracts/src/herdr-terminals.ts:23`) is read through `TerminalAgentStatusSource.list/get` with a 750 ms TTL (`gateway/src/terminal-agent/status-source.ts:4-14`), which also records `sentAt` for prompts sent by terminal verbs. `TerminalEventHub` (`terminal-agent/events.ts:87`) fans status out to subscribers. Nothing turns it into "task completed".
- **Chat sharing exists, but it is wrong for a growth page.** The gateway stores 7-day snapshots, 10 per chat, up to 256 KiB (`gateway/src/chat/sharing.ts:12-14`). The platform proxies each view live to the owner's VPS (`platform/src/chat-share-proxy.ts:12`), so a viewer would wake a sleeping free computer. `matrix.page` is already served by the edge worker (`packages/edge-router/src/sites.ts`, route allowlist) in front of the platform. There is no referral code anywhere.
- **Chat import** covers Codex and Claude Code transcripts only: jobs under `/api/chats/imports/local` (`gateway/src/chat/local-import/routes.ts:30-58`), the shared `ChatImportPanel` (`packages/ui/src/chat-import/ChatImportPanel.tsx:24-26`), Electron discovery (`desktop/src/main/files/local-chat-discovery.ts`). Upload parts go to the **sync R2 bucket** through presigned URLs (`local-import/jobs.ts:29,103`; mounted with `storage: options.syncR2`), which contradicts the 81.10 copy "never sent to Matrix servers". There is no ChatGPT, Claude or Gemini export import, and no onboarding entry.
- **Gmail** is built (spec 551, #3912 and #3926 merged) but limited to a pilot cohort (`platform/src/pilot-cohort-access.ts`). It asks for one scope, `gmail.modify` (`gateway/src/integrations/native-gmail/types.ts:1`). Figma 81.14 asks for read-only first and send as a second grant. Verification and CASA are not submitted (ENG-638).
- **Email.** The platform has a mailer *interface* (`platform/src/sites/invitation-mailer.ts:17`) but no provider adapter; spec 2691 email delivery is deferred. There is no transactional sender (Q14).
- **Abuse**: tenant SMTP port 25 is dropped (`distro/metal-host/nftables-tenant.conf:18`). Nothing else exists. Host and VM metrics land with the fleet-admin stack (#3900–#3903, open).
- **Composition roots and large files**: `gateway/src/server.ts` 1970 lines, `platform/src/auth-pages.ts` 1538, `platform/src/main.ts` 1069, `platform/src/ai-funded-metering-repository.ts` 1031. WS-16 adds one line to each composition root and no behaviour to the 1000+ line files (see plan "Shared files").
- **Ownership overlap with WS-15 (spec 2792).** WS-15 LC-5 also specifies 81.1–81.3 (its own `free_tier_waitlist` table, `/billing/free/waitlist*`, `/internal/admin/free-capacity`), and its C1 owns attribution. WS-15 owns `platform/src/free-tier/**` and `auth-page-free-plan.ts`. This was Q0. **Resolved (2780 reconciliation):** 2792 LC-5 now gives 81.1–81.3 to WS-16 and keeps only the `FreeOfferSlot`, the free admission and attribution (C1), so WS-16 owns the waitlist, holds and admin capacity.

## 3. Scope by Figma frame

Section 81 holds 16 frames, each with a note. The J15 "Launch funnel" row is on the journey board (`3210:190548`) and lists 81.1–81.16.

| Frame | Node | Requirement | Owner |
|---|---|---|---|
| 81.1 Free plan at capacity · join the waitlist | 3209:183576 | R-WL-1..4 | WS-16 (Q0) |
| 81.2 Waitlist · you're in | 3209:183623 | R-WL-5..8 | WS-16 (Q0); claim → WS-15 L4.3 provisioning |
| 81.3 Admin · free plan capacity and waitlist | 3209:183742 | R-ADM-1..5, R-AB-4 | WS-16 (Q0) |
| 81.4 First run on the free cloud computer · start an agent | 3209:183803 | R-FR-1..5 | WS-16 (card), WS-3 (slot) |
| 81.5 Activation · your agent finished its first task | 3209:184737 | R-ACT-1..6 | WS-16 |
| 81.6 Free computer asleep · wake up or keep it always on | 3209:185657 | R-FUN-4 (events only) | WS-15 builds the UI |
| 81.7 Starter active · always on | 3209:186550 | R-FUN-4 (events only) | WS-15 builds the UI |
| 81.8 Starter credit · low credit and daily limit reached | 3209:187568 | R-CR-4..7 | WS-16 |
| 81.9 Abuse block · free computer paused | 3210:184900 | R-AB-3, R-AB-5, R-AB-6 | WS-16 |
| 81.10 Chat import · bring your ChatGPT or Claude history | 3210:185006 | R-IMP-1..4, R-IMP-7 | WS-16 |
| 81.11 Chat import · what I learned, suggested rabbits and apps | 3210:185972 | R-IMP-8 | WS-16 (mount), WS-7 (extraction, C5/C6 components) |
| 81.12 Public share page · what my agent did | 3210:186937 | R-SHR-1..5 | WS-16 |
| 81.13 Referral · give a friend $5 of credit | 3210:187000 | R-REF-1..4 | WS-16 (row), WS-15 (Settings · Billing frame) |
| 81.14 Gmail in Chat · connect and consent | 3210:187690 | R-GM-2, R-GM-4 | WS-16 (with WS-10 for Gmail internals) |
| 81.15 Gmail in Chat · first inbox summary | 3210:188533 | R-GM-5 | WS-16 (card), WS-5 (Chat slot) |
| 81.16 Telegram · agent needs you, approve or reply | 3210:189222 | R-HO-1 (hand-off) | WS-13 (spec 2795 R-W7) + WS-4 approvals |
| J15 Launch funnel (journey row) | 3210:190548 | §14 journey tests, R-FUN-2 | WS-16 |
| 3g.7 Settings · Import chats | 3049:11861 | R-IMP-1..6 | WS-16 (panel), WS-15 (Settings frame) |
| L2.1 Sign up (attribution source) | 3182:120976 | R-ATT-1 | WS-15 |
| L3.1 First terminal · start your first agent | 3183:122875 | R-FR-5 (the signed-out variant) | WS-3 |
| L4.1 Get a Matrix computer · plan and region | 3183:123715 | R-WL-1 (Free card swaps to 81.1 when full) | WS-15 |
| L4.3 Provisioning progress | 3183:123887 | R-WL-6 (claim lands here) | WS-15 |
| L4.4 Computer ready · choose where to start | 3183:123970 | R-FR-1 (card appears after this) | WS-15 |
| L9.1 Share an app (dialog pattern) | 3186:134649 | R-SHR-2 (reuse) | WS-11 |
| L12.1 Memory · view, edit, pin and forget | 3187:142047 | R-IMP-8 (only kept items become memory) | WS-7 |
| L13.2 Export your data / L13.3 Delete account | 3187:146361 / 3187:147102 | R-PRIV-1 | WS-15 (frames), WS-16 (growth rows) |
| C3 Onboarding · connect tools with consent | 3164:111150 | R-GM-2 | WS-7 |

## 4. Requirements

Each requirement is testable. "Owner" means the authenticated Clerk user who owns the computer.

**Capacity and waitlist (ENG-701, subject to Q0)**
- **R-WL-1** When the owner's region is full or closed, every free-plan entry point (WS-15 L4.1 Free card, the pre-VPS setup step in `auth-page-free-plan.ts`, and the Electron L4.1 flow) shows `WaitlistCard` (81.1) instead of an error. Own machines and paid plans are never capped. The card shows "Start now on your own machines · free" and "Skip the line with Starter · $20/month, always on". The Email field shows the verified account email, read-only.
- **R-WL-2** Joining needs a signed-in, verified primary email. Each owner has at most one active entry per region; a repeat join returns the same entry (`INSERT … ON CONFLICT DO NOTHING`, then select).
- **R-WL-3** The card shows the owner's position ("You would be #N") and an ETA band ("Usually under 3 days · Europe"). The ETA comes from the last 7 days of claims in that region. With fewer than 20 claims in that time it reads "We'll email you": never a made-up number.
- **R-WL-4** "What will you use it first for?" offers a fixed enum: coding, automation, personal assistant, team, other, with no preselection. The Figma placeholder "Most recent" is a design bug.
- **R-WL-5** An invite creates a 48 h **hold** (48 h confirmed by Hamed) and a `free_tier_invites` row in the same transaction, so the existing redeem path admits the owner. A hold counts against the region cap, so "You're in" can never turn into "busy". The invite goes out by email from a durable outbox (Q14), plus a push when WS-17 registers a device.
- **R-WL-6** `/claim/:token` (81.2) shows the live countdown ("Held for you for 47 h 12 min"), the region, the starter credit amount from the active campaign, and the sleep threshold from WS-15 config. Claim calls the existing free provisioning admission, so there is no payment step, then hands over to L4.3.
- **R-WL-7** An expired or already-used hold shows the expired state with "Join again" and keeps the old position plus 0. An unclaimed hold is released to pacing within 60 s of expiry (after the 2 min grace in §5).
- **R-WL-8** Pacing per region is either `fixed N/day` or `auto`. Auto invites as holds free up, keeping awake capacity under 90%.

**Starter credit, caps and abuse (ENG-275, ENG-701)**
- **R-CR-1** Postgres owns campaigns: amount per owner, total budget, maximum claims, state (active/paused/ended), validity window, credit lifetime and revision. Claim admission, the counter update and the ledger grant commit in one transaction. Concurrent claims can never exceed the budget or the claim cap.
- **R-CR-2** One claim per owner per campaign across all runtimes. A retry after an ambiguous response is idempotent. Consumed grants are never restored, and historical owners are never bulk-granted.
- **R-CR-3** The env campaign is migrated into a row whose counters are backfilled from existing `promotion:` ledger entries. The env path stays read-only for one release, then is deleted.
- **R-CR-4** A free-plan daily owner cap (default $1.00 per UTC day, per Figma) is enforced inside the existing owner-wide funded reservation admission and applies **only to promotional credit** (starter, referral). Purchased add-on credit lifts the cap ("Add $10 of credit · Lifts today's cap"). The global daily fuse `MATRIX_FREE_TIER_DAILY_FUNDED_SPEND_MICROUSD` stays. Own keys and plans are never capped by Matrix.
- **R-CR-5** The low-credit banner (81.8 top) shows when the remaining starter credit is under the larger of $1.00 and 15% of the grant. Dismissing it hides it until the balance falls a further 50%.
- **R-CR-6** The daily-limit dialog offers four actions: Wait (live countdown to the reset, shown in local time), Add $10 (existing AI credit checkout), Use your own key or plan (deep link to Agents & providers), and Upgrade to Starter (WS-15 checkout, showing the Starter cap from the billing catalog). "Credit never expires" shows only when the add-on ledger says so.
- **R-CR-7** The first-run card's "covers about N small tasks" uses the median cost of completed tasks over the last 7 days. It is hidden below 50 samples.

**Her onboarding allowance (WS-16 producer, program Q22, Brain O-2)**

- The Matrix-funded `her_onboarding` campaign has a **100,000 micro-USD ($0.10) cap per authenticated owner** across all Her turns, sessions, computers and credential changes. Admission must atomically enforce `settled spend + outstanding reserved ceilings + requested ceiling <= 100_000` for that owner. Campaign-wide budget and claim counters apply independently.
- For a new turn, the producer must persist a reservation locator in the same transaction as admission. Its unique identity is the campaign, authenticated owner and canonical Brain turn (`session UUID:revision`). Retrying that identity returns the same locator and durable state. The gateway must bind dispatch and settlement to that locator and verify its owner. Only the trusted handler that acquires the reservation may dispatch. A retry or a second computer must never create another execution for the same turn.
- Confirmed pre-dispatch failure releases the ceiling once. Exact settlement replaces the ceiling with actual campaign spend and frees the remainder. Uncertain dispatch or usage keeps the liability counted until reconciled. The funded route may debit only this campaign. When it cannot reserve and dispatch against the same locator, Brain uses local rules if the owner has no chosen route.
- **R-AB-1** Sign-up defences: a disposable-domain denylist (vendored list, refreshed per release), one free computer per normalized verified email (lower-cased; dots and `+tag` removed for known providers) stored as an HMAC with a platform secret, never a plain hash, and an admission rate limit of 5 per hour per IPv4 /24 or IPv6 /64 and 30 per hour per ASN. The client IP comes only from the trusted edge header; ASN comes from a vendored IP-to-ASN dataset, with no external lookup. Each refusal is recorded in `free_tier_admission_refusals` with a new reason.
- **R-AB-2** Runtime signals open an abuse case and auto-pause (fenced suspend, never delete):
  - CPU over 90% for 30 min on a free VM (from WS-11 metric samples);
  - outbound connections to more than 200 distinct hosts in 10 min;
  - hostd nft counters showing SMTP bursts (including dropped port-25 attempts).
  The kill switch is `growth-abuse-autopause`.
- **R-AB-3** A paused owner sees 81.9 at `/computer/paused` and as the computer's status in Studio: when it was paused, the reason as a human summary of the evidence ("2,400 emails in 10 minutes from port 25"), what still works (own machines, files and chats), "Verify with your phone to resume", "Appeal: tell us what happened" and the fair-use link. Nothing is deleted.
- **R-AB-4** The 81.3 abuse queue lists open cases (keyset pages of 50). Staff Release or Ban with a revision check, and every decision is audited.
- **R-AB-5** "Verify with your phone to resume" is offered on a first case only. A phone number verified through Clerk that is not already linked to another free computer releases the case and resumes the computer (revision-checked; at most once per 30 days per owner). Q15 decides whether phone verification ships at launch; without it the button is hidden and the appeal is the only path.
- **R-AB-6** The appeal takes at most 2,000 characters, is stored on the case and shows in the staff queue. A second case within 90 days closes the free computer (fenced stop; data kept for export for 30 days, Q16). Own machines are never affected.

**Admin (81.3)**
- **R-ADM-1** Show the stats:
  - Free → Starter this week;
  - median idle before sleep;
  - credit spent per free user per day;
  - abuse blocks this week.
  Each one computes from Postgres and carries a computed-at time; anything older than 15 min is marked stale. With no data a stat shows "—" and "No data yet", never 0%.
- **R-ADM-2** One row per region: cap bar, awake, asleep, waitlist, invites/day, and an action ("Invite next 200", "Settings" or "Open region").
- **R-ADM-3** "Free signups open" is a switch backed by the existing `free-tier-enabled` flag. "Raise caps…" edits caps under optimistic concurrency; on 409 the staff member's values stay visible with "Changed by someone else · Keep mine / Use theirs".
- **R-ADM-4** Access uses fleet-admin staff auth (spec 2789, WS-11): `viewer` reads, `operator` invites, and `owner` changes caps, opens regions and bans.
- **R-ADM-5** "Invite next N" is capped at 1,000 per action and at whatever cap minus admitted minus holds allows.

**First run and activation (ENG-704)**
- **R-FR-1** On a free cloud computer with no activation yet, after L4.4, Studio, Web Desktop and Web Canvas show `FirstAgentCard` (81.4). It shows the credit chip and three rows:
  - OpenCode · Matrix AI (the primary action; no keys);
  - Claude Code (sign in with your plan, or use credit);
  - Codex (sign in with ChatGPT).
  The sleep sentence uses WS-15's configured threshold.
- **R-FR-2** Start opens a canonical `__terminal__` tab in the `main` workspace, running the harness command with the Matrix AI route set up. The tab appears optimistically within one frame. A harness that is not installed installs in a visible tab, the same flow as 25.1.
- **R-FR-3** Example prompts ("Fix the failing test…", "Make me a habit tracker app") prefill the composer or terminal; they never auto-send.
- **R-FR-4** Dismiss hides the card for that owner, durably. ⌘K "Start an agent" reopens it.
- **R-FR-5** On own machines or signed out, the card is not shown. L3.1 (WS-3) covers that.
- **R-ACT-1** A **task completed** event requires all four of:
  1. a user prompt in the session (terminal `sentAt` or input activity, or a Chat user message);
  2. a `working` state of at least 15 s, or at least one completed tool call (Chat);
  3. a following `done` or `idle`, not `error` or `blocked`;
  4. no user interrupt in that turn.
  It is never emitted for a zero-length, errored or unobserved turn. Terminal evidence comes from `TerminalEventHub` subscriptions; the detector never polls the runtime itself.
- **R-ACT-2** Harness id is one of opencode, claude, codex, pi, hermes, antigravity or other, taken from the agent detection cache (`gateway/src/agent-detection-cache.ts`).
- **R-ACT-3** The platform records milestones once per owner (`activated`) and counts later ones. The response says `firstTime`.
- **R-ACT-4** The celebration (81.5) appears once per owner, only after the platform confirms `firstTime`. It shows "{Harness} {summary} in {duration}". The cost clause ("It used $0.12 of your credit") shows only when settled funded reservations fall inside the session window; otherwise it is left out. Later completions go to the WS-4 inbox toast and never trigger this dialog.
- **R-ACT-5** The next actions are: Give it a bigger task (WS-4/WS-5 composer), Hatch a rabbit that does this every day (WS-6 hatch with the task prefilled; hidden while WS-6's flag is off), and Share what it did (R-SHR).
- **R-ACT-6** Week-2 return is an `active_day` milestone (at most one per UTC day) from gateway activity. `week2_return` is set when an `active_day` falls on days 8–14 after sign-up.

**Attribution and funnel (ENG-159, subject to Q0)**
- **R-ATT-1** First-touch storage and `lifecycle_signup_attributed` come from WS-15 C1. WS-16 adds the `ref` key to that contract (through a WS-2 contract PR) and reads it for referrals. Keys are `utm_*`, the referring domain, the landing path and `ref`, each at most 256 characters; the first write wins.
- **R-ATT-2** Electron identifies at sign-in (the same distinct id as shell). Internal-org members and test accounts get the person property `matrix_internal=true`.
- **R-FUN-1** Server-side events go to PostHog with distinct id = Clerk user id. Capture is fire-and-forget through the bounded `OwnerTelemetryCapture` (`platform/src/owner-telemetry-runtime.ts`).
- **R-FUN-2** `bun run observability:posthog-funnel` idempotently creates the "Matrix launch funnel" dashboard (J15). It has the 7-step funnel by `utm_source` and by plan (Free / Starter $20 / Builder $100), the activation rate, time to first task (p50 and p90), and week-2 retention, all with `matrix_internal != true`.
- **R-FUN-3** A synthetic journey test reconciles each step's server events with the platform tables. The counts must match one for one, duplicate retries count once, and the test fails if it saw zero owners.
- **R-FUN-4** The funnel uses WS-15's events for sign-up, computer ready, sleep, wake, checkout and plan change (81.6, 81.7). There is no trial step. WS-16 adds none of those UI paths.

**Public share page and referral (ENG-208)**
- **R-SHR-1** "Share what it did" builds a **run snapshot** on the gateway:
  - task title;
  - harness;
  - outcome;
  - duration;
  - steps (at most 20, each at most 280 characters);
  - test counts, when they were parsed from output;
  - the number of files changed.
  It is scrubbed for paths, repository names, person names known to the computer (git authors, contacts, org members), emails, tokens, hostnames, IPs and anything with Google or Drive markers (reusing `redactAssistantParts` and `hasRestrictedMaterial`). Each removal leaves a typed placeholder ("file path removed", "repository removed").
- **R-SHR-2** A review step uses the L9.1 share-dialog pattern. It shows the placeholders as labelled chips and a count ("3 paths, 1 repository, 2 names"), lets the owner remove any further step, and has a "Show my name" switch for the byline. Nothing is public until Publish.
- **R-SHR-3** The published snapshot is stored **on the platform** (at most 64 KiB), so viewing never wakes the owner's computer. Pages are `noindex` by default. Revoking is immediate: no CDN caching.
- **R-SHR-4** The page lives at `matrix.page/s/<slug>-<10 random base62>` (81.12 shows `matrix.page/s/…`; the random part keeps it unguessable). It renders static HTML under a strict CSP with OG title and description, the byline ("Ava · with OpenCode on Matrix · Dec 7", or "Someone" when the name is off), the numbered steps, the removal summary, and "Get your own agent computer", which carries `?ref=<code>`. When the referral reward is active it adds "{Name} gave you $5 of extra credit".
- **R-SHR-5** The edge worker allowlist gains `/s/:id` (GET only, no query forwarding); `s` is reserved as a site id.
- **R-REF-1** Each owner has one referral code (random, `^[a-z0-9]{3,12}-[A-Za-z0-9]{3}$`; the handle prefix in Figma's `ava-7Q2` is opt-in, Q17). The link is `matrix-os.com/r/<code>` (site repo, ENG-702), which redirects to sign-up with `ref` in the first touch. A sign-up whose first touch has a valid `ref` creates a referral; self-referral and referrals from the same email HMAC are rejected.
- **R-REF-2** "Give $5, get $5": the friend gets $5 of extra credit when their free computer is ready (confirmed by Hamed); the referrer gets $5 when the friend is **activated**. Both go through the `referral` campaign (R-CR-1) with no expiry. The referrer is capped at $50 per calendar month (81.13). The referrer amount and cap follow Figma until Q4 says otherwise.
- **R-REF-3** Settings · Billing (81.13, below Plan) shows the link with Copy and Email, and three exact counts: Invited (sign-ups with your code), Joined (of those, computer ready) and Earned (sum of rewards granted). Email opens the person's own mail client (`mailto:`); Matrix sends no referral email.
- **R-REF-4** A reward is granted at most once per referee, never for a deleted or banned referee, and never after the campaign is exhausted.

**Chat import (ENG-640)**
- **R-IMP-1** The 3g.7 panel and the 81.10 dialog share `ChatImportPanel` v2. Every source row says where it looks or where to export from, and what it found ("Found 214 sessions in ~/.codex"; "Settings › Data controls › Export data"). Sources: Electron discovery for Codex and Claude Code, plus uploads for the ChatGPT export (`.zip`), the Claude export (`conversations.json` or `.zip`) and the Gemini Takeout export (R-IMP-7).
- **R-IMP-2** Exports import as private chats. The limits:
  - parsing streams;
  - at most 2 GiB per upload and 10,000 conversations per job;
  - jobs are resumable and cancellable;
  - re-importing the same file is idempotent, keyed by the source hash.
- **R-IMP-3** Imports go to the Main computer only, and the panel says so. Export files upload straight to that computer's gateway and are staged on its disk; they are never stored in Matrix's object store, so "read on your free computer, never sent to Matrix servers" is true. A begin with too little free disk fails with `import_disk_full`.
- **R-IMP-4** Entry points: the first-run card's secondary link ("Bring your chats"), the 81.10 day-one dialog (Skip for now / Continue), the WS-7 Her onboarding step, ⌘K "Import chats", and the CLI `matrix chats import --from chatgpt|claude|gemini <file>`.
- **R-IMP-5** Finishing reports "Imported N, skipped M (duplicates), failed K", with Retry for failures only. Zero imported is never shown as success.
- **R-IMP-6** The `matrix handoff` PRs (#2595, #2597, #2701) are closed as superseded (Q11).
- **R-IMP-7** Gemini: a Google Takeout "Gemini Apps" archive imports like the others. It is user-supplied data, not Google API data, so the Gmail restricted-scope rules do not apply; it is still never sent to PostHog or the platform.
- **R-IMP-8** After an import, 81.11 "Here's what I learned from N chats" shows candidate facts (keep or forget, each with its basis: "asked for help 31 times") and suggested rabbits and apps. Nothing is saved until Add; kept facts become memory (L12.1). Extraction, candidates and the C5/C6 components come from WS-7 (spec 2785 O-4, O-5); WS-16 starts it with the import job id and mounts the result. Suggestions use WS-6 hatch and the L7.2 "New app" flow. Who pays for extraction is Q18.

**Gmail (ENG-637, ENG-638)**
- **R-GM-1** A Gmail-in-Chat journey (connect, read, search, summarise, draft) passes on Web Desktop and Electron against a fake Google at the provider boundary in CI. It also gets a recorded live check on a preview VPS with the current Claude Code.
- **R-GM-2** `gmail-public-access` gates non-pilot owners. While it is off they see a "Gmail is in limited beta" state (Connect apps and C3), never an OAuth error. A platform counter fails closed at 90 grants, below Google's 100-user cap for unverified apps.
- **R-GM-3** ENG-638 deliverable: `specs/2793-launch-growth/gmail-verification.md` (public-safe). It lists each missing item of evidence, the assessor step and its owner. Choosing and paying a CASA assessor needs Hamed.
- **R-GM-4** 81.14: Chat asks for Gmail in context, from the request that needs it ("Connect Gmail to read your inbox"). The first grant is read-only; drafting and sending need a second, explicit grant. This replaces the single `gmail.modify` scope (Q19). The line "Matrix OS passed Google's restricted-scope verification" shows only when platform config says verification is approved.
- **R-GM-5** 81.15: the first summary renders as an `InboxSummaryCard` with three groups (Needs a reply, Waiting on others, FYI), at most 10 items per group, a newsletter count, and two next steps: draft replies (asks for the second grant) and a morning routine (WS-6 hatch). The card's data is a bounded tool result; it never reaches the platform or PostHog.

**Hand-offs and privacy**
- **R-HO-1** 81.16 (Telegram check-in for a blocked child agent) is built by WS-13 (spec 2795 R-W7) on WS-4 approvals. WS-16 only adds it as the last step of the J15 journey test. The coordinator adds 81.16 to spec 2795's frame table.
- **R-PRIV-1** Account deletion erases waitlist entries, holds, milestones, referral codes and referrals, abuse-case evidence (keeping an anonymised audit row) and revokes shares, inside the existing `account-deletion/cleanup-data.ts` transaction. L13.2 export includes milestones, referral summary and active shares.

## 5. UX rules from the quality bar, applied

- **Perceived latency.** Waitlist Join, Claim, Start, Share, Publish, Copy link and Dismiss respond within one frame with a pressed or pending state. Skeletons appear only after 150 ms: the region table, the position, the 3g.7 counts, the referral counts. Hovering Claude Code or Codex prefetches its sign-in status; hovering "Share what it did" prefetches the snapshot preview.
- **Optimistic UI.** Dismissing the first-run card, dismissing the low-credit banner and revoking a share apply instantly. On refusal they come back with an inline error; nothing reverts silently. Join, Claim, Publish, Resume and every admin mutation are *not* optimistic, because a position, hold or public page must be true; they show a pending state instead.
- **Coyote time.** The credit state refreshes on each run. The banner appears only after two consecutive low reads 5 s apart, so a settling hold never flashes it. Revoking a share gets a 5 s Undo. An expired hold has a 2 min grace for a claim already in flight. Reconnect banners follow WS-3 (800 ms, then 5 s).
- **Hitstop.** The 81.5 celebration gets one 70 ms settle and one accent pulse on the mascot. Nothing else in this workstream gets one, and reduced motion skips both.
- **Graceful degradation.** PostHog down: nothing user-visible changes. Platform unreachable: the celebration is deferred, never faked. A free computer asleep: share pages still load. No credit: the four-way dialog appears, never a raw 402. An import source missing: its row says "Not found on this computer" with the expected path. Email provider missing: the waitlist still works and 81.2 is reachable from the in-app notice. Phone verification off: the appeal is the only resume path.
- **Progressive disclosure.** 81.4 leads with OpenCode; harness choice is secondary. The 81.3 abuse evidence sits behind "Open queue". The share review shows the removal summary first and the per-step chips one click away.
- **Information scent.** Every number carries its basis: position and region, hold countdown, credit left, the reset time, "Found N sessions", "1,240 chats", "asked for help 31 times", the removal count. Nothing says "Ready" without a count.
- **Liveness.**
  - Every hold, invite email, import job, insight extraction, share publish and milestone report has a timeout and a visible terminal state.
  - Stats carry `computedAt` and are marked stale after 15 min.
  - A watchdog fails import jobs that make no progress for 10 min, and abuse cases left open for 48 h page the staff on-call.
- **Deadlock freedom.**
  - Lock order is fixed: account-deletion owner lock → billing owner lock → capacity advisory lock → campaign row. The free daily-spend lock is only taken inside reservation admission, which never claims a campaign.
  - No email, PostHog, Clerk or hostd call runs inside a transaction.
- **Linearizability.**
  - Holds, campaigns, abuse cases and region settings use revision-checked writes (`WHERE revision = :base`).
  - Milestone "first" is decided by one `INSERT … ON CONFLICT … RETURNING (xmax = 0)`.
  - All surfaces read `growth.*` from WS-2's ordered event stream, so the banner, dialog and status bar never disagree.
- **Vacuously true.** "All imported" with 0 items, an ETA without samples, "covers about N tasks" without data, a stat with no rows, "0 removed" before the scrub ran, and a celebration without a verified completed turn are all forbidden. Each of those cases has its own empty state.
- **No layout shift.** The low-credit banner, first-run card and celebration overlay their slot; they never push the composer or terminal (CLS 0, §12).
- **Keyboard and accessibility.** ⌘K has "Start an agent", "Import chats", "Share last run" and "Invite friends". Dialogs trap focus, close on Escape and return focus to the trigger. The celebration is announced once through a polite live region; countdowns announce at most once a minute. All copy meets WCAG AA contrast.

**States per frame** (each implemented and screenshot-compared):

| Frame | Loading | Empty | Error | Offline |
|---|---|---|---|---|
| 81.1 | position skeleton after 150 ms | no ETA samples → "We'll email you" | `capacity_unavailable` generic + Retry | join disabled, "Reconnect to join" |
| 81.2 | countdown skeleton | — | expired / used hold → "Join again" | countdown keeps running from `expiresAt`; Claim disabled |
| 81.3 | table skeleton | region with no rows → "—" | 409 keep mine / use theirs | stale badge |
| 81.4 | chip skeleton | < 50 samples → chip without "about N tasks" | harness install failed → visible tab with Retry | Start disabled with reason |
| 81.5 | — | never shown without a confirmed `firstTime` | report failed → nothing shown, retried | deferred until confirmed |
| 81.8 | — | — | checkout unavailable → that action disabled with copy | last known state, marked stale |
| 81.9 | — | — | resume refused → reason + appeal | read-only |
| 81.10/3g.7 | per-row count skeleton | "Not found on this computer" + path | typed import error + Retry failed only | upload paused, resumes |
| 81.11 | "Reading your chats…" with count | "Nothing to suggest yet" | extraction failed → chats stay imported, Retry | — |
| 81.12 | static page | revoked → 404 page | — | — |
| 81.13 | count skeleton | zero counts are true zeros | — | stale counts marked |
| 81.14/81.15 | Google consent is Google's | inbox empty → "Nothing new since yesterday" | limited beta / grant cap → beta state | Chat offline rules (WS-5) |

## 6. Data model (Postgres/Kysely; expand → migrate → contract)

The platform migration file is `packages/platform/src/database/migrations/growth.ts`. All tables are new (expand); the one exception is `metal_hosts.region`. Every table below is added to `account-deletion/cleanup-data.ts` (R-PRIV-1).

| Table | Key columns | Notes |
|---|---|---|
| `growth_free_regions` | `region_id` PK (`^[a-z]{2}-[a-z0-9-]{1,30}$`), `label`, `cap`, `open`, `invite_mode` (`fixed`/`auto`), `invites_per_day`, `revision`, `updated_by`, `updated_at` | Seeded with `eu-de` from the current env cap |
| `metal_hosts.region` | nullable TEXT, backfilled to `eu-de` | Contract: NOT NULL a release later |
| `growth_waitlist_entries` | `id` uuid, `region_id`, `clerk_user_id`, `email_hmac`, `use_case`, `seq` bigserial, `status` (`waiting`/`invited`/`claimed`/`expired`/`removed`), timestamps | Partial unique `(region_id, clerk_user_id)` WHERE status IN (`waiting`,`invited`). No plain email: the sender reads it from Clerk at send time |
| `growth_waitlist_holds` | `id`, `entry_id`, `token_hash` unique, `expires_at`, `claimed_at`, `released_at`, `revision` | Holds count against the cap; a `free_tier_invites` row is written with each hold |
| `growth_outbox` | `id`, `kind` (`waitlist_invite`/`hold_expiring`), `entry_id`, `generation`, `attempts`, `next_at`, `sent_at` | At most 5 attempts; delivered rows deleted after 30 days |
| `ai_funded_promotion_campaigns` | `campaign_id` PK, `audience` (`free`/`paid`/`referral`), `amount_microusd`, `budget_microusd`, `max_claims`, `claimed_count`, `claimed_microusd`, `state`, `valid_from`, `valid_until`, `credit_ttl_days` (null = never expires), `revision` | CHECK claimed ≤ budget and count ≤ max |
| `ai_funded_promotion_claims` | PK (`campaign_id`, `clerk_user_id`, `reason_key`), `ledger_entry_id` unique, `amount_microusd`, `claimed_at` | `reason_key` is `''` for starter claims and the referee id for referral rewards |
| `growth_free_ai_policy` | singleton, `daily_owner_cap_microusd`, `starter_campaign_id`, `revision` | |
| `growth_abuse_cases` | `id`, `clerk_user_id`, `machine_id`, `signal`, `evidence` jsonb (≤ 4 KiB), `summary` (≤ 200 chars, shown on 81.9), `status`, `auto_paused`, `pause_failed`, `appeal_text` (≤ 2,000 chars), `resume_method` (`phone`/`staff`), `revision`, `decided_by`, `decided_at` | Partial unique open case per (owner, signal); audit rows in WS-11's fleet audit |
| `growth_owner_milestones` | PK (`clerk_user_id`, `milestone`), `first_at`, `last_at`, `count`, `harness` | Milestones: computer_ready, agent_started, agent_task_completed, activated, active_day, week2_return, run_shared, referral_signup, chats_imported |
| `growth_run_shares` | `id` (slug + 10 base62), `clerk_user_id`, `snapshot` jsonb (≤ 64 KiB), `show_name`, `ref_code`, `indexable`, `created_at`, `revoked_at`, `view_count` | At most 50 active shares per owner |
| `growth_referral_codes` / `growth_referrals` | `code` PK, `clerk_user_id` unique / `referee_clerk_user_id` PK, `code`, `referrer`, `signed_up_at`, `computer_ready_at`, `activated_at`, `reward_state`, `reject_reason` | Monthly cap counted from `ai_funded_promotion_claims` |
| `growth_gmail_grants` | `clerk_user_id` PK, `granted_at` | At most 90 public grants under one advisory lock |

Attribution has no WS-16 table: it lives in WS-15's `lifecycle_attribution` with the added `ref` key (Q0).

On the gateway (bootstrapped like `bootstrapChatSharing`), `growth_milestone_outbox` holds at most 256 rows with dedupe key `(milestone, runRef)`. Import jobs reuse the local-import tables, with a new `source_kind` and a `staging_path` under `$MATRIX_HOME/.cache/imports/<jobId>/`.

**Contract phase (Hamed approval, at least one release later):**
- drop the `AI_FUNDED_PROMOTIONAL_GRANT_*` env path;
- drop the free daily allowance code, if Q1 picks Figma; existing grants expire naturally;
- make `metal_hosts.region` NOT NULL.

## 7. Contracts, API and SDK

- **Zod.** Everything lives under the subpath `@matrix-os/contracts/growth`: `FreeCapacitySchema`, `WaitlistJoinRequestSchema`, `WaitlistEntrySchema`, `HoldClaimRequestSchema`, `CampaignSchema` / `CampaignPatchSchema` (with revision), `CreditStateSchema`, `FirstRunStateSchema`, `MilestoneReportSchema`, `MilestoneEventSchema`, `RunShareSnapshotSchema`, `RunShareReviewSchema`, `ReferralSummarySchema`, `AdminCapacitySchema`, `AbuseCaseOwnerViewSchema`, `AbuseAppealSchema`, `AbuseDecisionSchema` (a discriminated union on `action`), `ImportSourceSchema` (a union on `kind`: `codex_local`, `claude_local`, `chatgpt_export`, `claude_export`, `gemini_takeout`), and `InboxSummaryCardSchema`. Every one is a `strictObject` with bounded strings and arrays.
- **OpenAPI** is generated from these schemas through WS-2's generator. The paths are in §8.
- **SDK** (`@matrix-os/client`):
  - `growth.{getFreeCapacity, joinWaitlist, getMyWaitlist, leaveWaitlist, claimHold, getFirstRun, dismissFirstRun, getCreditState, listMilestones, onMilestone, getReferral, getPausedState, appeal, resumeWithPhone}`;
  - `runShares.{preview, publish, list, revoke}` (list is keyset-paginated, 20 per page);
  - `imports.{listSources, begin, uploadPart, complete, cancel, get, insights}`;
  - `@matrix-os/client/admin`: `growthAdmin.{getCapacity, updateRegion, inviteNext, setSignupsOpen, listAbuse, decideAbuse}`.
  Shared derivations (`deriveFirstRunState`, `deriveCelebration`, `deriveCreditBanner`) live in the client so every surface, including Native Mobile, uses one implementation.
- **Realtime.** `growth.milestone` and `growth.credit` go on WS-2's ordered event stream, resumable from a cursor. Each frame is parsed with its Zod schema on receipt; invalid frames are dropped and logged. WS-15 refers to the credit event as `credit.starter.state`; the name is `growth.credit` (coordinator to align).
- **PostHog** (additive in `packages/observability/src/events.ts`; one owner per event name, no duplicates with WS-15's LC-23 list):
  - `matrix_waitlist_joined`, `_invited`, `_claimed`, `_hold_expired` (or WS-15's `lifecycle_waitlist_*` if Q0 gives WS-15 the waitlist);
  - `matrix_agent_started`, `matrix_agent_task_completed`, `matrix_activated`, `matrix_week2_return`;
  - `matrix_credit_low_shown`, `matrix_daily_limit_reached`, `matrix_daily_limit_action`;
  - `matrix_run_share_published`, `matrix_run_share_viewed`;
  - `matrix_referral_signup`, `matrix_referral_rewarded`;
  - `matrix_chat_import_started`, `matrix_chat_import_completed`, `matrix_import_insights_kept`;
  - `matrix_abuse_case_opened`, `matrix_abuse_resumed`;
  - `matrix_gmail_connected` (scope tier only).
  Properties are ids, enums and counts only. They never carry prompts, file names, emails, names, subjects or repo names.

## 8. Security architecture

| Route | Auth | Body limit | Notes |
|---|---|---|---|
| `GET /api/growth/free-capacity` (platform) | Clerk session | n/a | Region from the query string, validated by Zod |
| `POST/GET/DELETE /api/growth/waitlist[/me]` | Clerk session, verified email | 2 KiB (DELETE included) | 10 per minute per owner |
| `POST /api/growth/waitlist/claim` | Clerk session; owner must match the entry | 1 KiB | Token hashed; compared in constant time |
| `GET /claim/:token`, `GET /computer/paused` (pages) | Clerk session | n/a | Token shape checked by Zod before lookup |
| `GET /api/growth/paused`, `POST /api/growth/paused/appeal`, `POST /api/growth/paused/resume` | Clerk session, owner of the case | 4 KiB / 1 KiB | Resume requires a Clerk-verified phone; 3 per hour per owner |
| `GET /api/growth/referral` | Clerk session | n/a | |
| `/api/admin/growth/*` | Fleet-admin staff (spec 2789) + role | 4 KiB | Every mutation is audited |
| `/internal/ai-funded/campaigns` | Operator bearer (existing pattern) | 4 KiB | |
| `POST /internal/growth/runtimes/:handle/milestones` and `/run-shares[/:id]` | Runtime bearer (`authenticatedRuntimeMachine`) | 8 KiB / 80 KiB | Handle checked against the bearer's machine |
| `POST /internal/growth/runtimes/:handle/gmail-grant` and `/gmail-grant/release` | Runtime bearer (`authenticateRuntime`) | 1 KiB | Handle and slot select the owner. Public acquisition requires the owner's Gmail flag. Release is allowed while acquisition is paused. |
| `GET matrix.page/s/:shareId` (edge → platform) | Public | n/a | Per-source limiter of 60 per minute (`createBoundedRateLimiter`); CSP `default-src 'none'; img-src 'self'; style-src 'self'`; `X-Robots-Tag: noindex` unless `indexable`; `Cache-Control: no-store` |
| `matrix-os.com/r/:code` (site repo) | Public | n/a | Redirect only; code validated by regex; unknown code redirects without `ref` |
| Gateway `GET /api/growth/{first-run,credit-state,milestones}`, `POST /api/growth/first-run/dismiss`, `POST /api/agent-runs/:runRef/share[/publish]`, `DELETE /api/run-shares/:id` | Request-principal owner helpers | 2 KiB (DELETE included) | Zod on params; `runRef` matches `^[A-Za-z0-9_-]{1,64}$` |
| Gateway `POST /api/chats/imports/exports`, `PUT …/:jobId/parts/:n`, `POST …/:jobId/complete`, `DELETE …/:jobId` | Request-principal owner helpers | 2 KiB; parts 8 MiB each via `bodyLimit`, streamed to the staging file | Part number 1–256; job id Zod; staging path built from the job id only, resolved with `resolveWithinHome` |

- **Input validation.** Zod at every boundary: route params, query strings, bodies and realtime frames. Uploaded archives are at most 2 GiB compressed and 10,000 conversations, and are parsed with entry-count, per-entry size (checked against the declared size while inflating), total inflated size (at most 20× the compressed size, under a hard 4 GiB ceiling, checked while streaming; real JSON exports compress 10-15×) and path checks; any `..` or absolute entry path fails the job (`import_invalid_archive`); a zip bomb fails with `import_too_large`. No user-supplied URL is fetched anywhere in WS-16, so there is no SSRF surface; the share page never fetches the owner's computer.
- **Error policy.** Clients get stable codes (`capacity_full`, `waitlist_full`, `hold_expired`, `campaign_exhausted`, `daily_limit`, `abuse_paused`, `resume_refused`, `import_too_large`, `import_disk_full`, `import_invalid_archive`, `gmail_limited_beta`, `unavailable`) and generic messages. Missing dependencies (mail provider, Clerk, the import staging directory, PostHog key) return 503 `unavailable`, never 404. Provider names, Postgres errors and Zod issues stay in server logs. Store error strings shown in the UI are checked against an allowlist.
- **Secrets and config.** The email provider key, the claim-token secret, the email-HMAC secret, the edge secret and the PostHog keys stay platform-only, are loaded by `loadGrowthConfig(env)` (Zod) at startup and are never logged. Claim tokens are 32 random bytes; only their sha256 is stored.
- **Third-party data flow.** PostHog receives ids, enums and counts. The email provider receives the recipient address and the claim link (Q14). Clerk is read for verified email and phone. Google receives the OAuth request only. The IP-to-ASN dataset is vendored, so no IP leaves the platform. Imported chats stay on the owner's computer; insight extraction runs on the owner's computer through the selected AI route (Q18).

## 9. Integration wiring

- **Startup (platform).** `loadGrowthConfig(env)` runs in platform startup. `registerGrowthRoutes(app, deps)` and `startGrowthWorkers({ db, mailer, metal, flags, clock })` are each one line in `platform/src/main.ts`. The workers are the hold sweeper (60 s), invite pacer (5 min), outbox sender (30 s), stats rollup (5 min), abuse evaluator (60 s) and staged-share cleanup (1 h). Each runs only when `PLATFORM_ROLE=worker`, is single-flight across instances through an advisory lock, is registered with `createPlatformStartupWorkerCleanup`, and is drained at shutdown before the pool closes.
- **Startup (gateway).** One line, `registerGrowth(app, deps)`, in `server.ts` (30 lines of headroom). It creates the activation detector (subscribed to `TerminalEventHub` and the WS-5 Chat run-settled hook), the milestone outbox (bootstrapped like `bootstrapChatSharing`), the share routes and the export-import routes, and registers their unsubscribe/stop functions with the gateway shutdown path.
- **Flags.**
  - Umbrella flags: `studio_v2` and `studio_v2_growth`.
  - Server kill switches, added to `PLATFORM_FEATURE_FLAGS`: `growth-waitlist`, `growth-starter-campaigns`, `growth-abuse-autopause`, `growth-first-agent`, `growth-activation`, `growth-run-shares`, `growth-referrals`, `growth-export-imports`, `growth-import-insights` and `gmail-public-access`. Each fails closed when unknown.
  - Turning a switch off restores today's behaviour.

**Cross-workstream interfaces** (each one named in the consuming and producing spec; the coordinator owns the WS-2 contract PRs):

| Interface | Producer | Consumer | Shape | Needed by |
|---|---|---|---|---|
| `@matrix-os/client` module registration, OpenAPI generator, ordered event stream, import-boundary lint | WS-2 | WS-16 | module + `client.computer(slot).subscribe(name, { after })` (S5) | A1 |
| Studio overlay/card slot, toasts, ⌘K registry, status bar slot, `packages/ui` Studio components (Button, Input, Select, Pill, Settings row, Composer, Toast, Status bar, Mascot) | WS-3 | WS-16 | React slots; not on main yet | A1, A4, B2, B3 |
| `node.finished` on `agents.stream.subscribe({ cursor })` (WS-4 has no `agent.run.settled`), the `AgentToastCard`, approvals | WS-4 | WS-16 | event + toast API | B2 |
| Chat run-settled hook (tool-call count), composer prefill, credit banner slot, Chat card slot | WS-5 | WS-16 | hook + slots | A4, B2, E1 |
| `rabbits.drafts.create({ source: "growth", prefillTask })` then `rabbits.drafts.hatch` | WS-6 | WS-16 | SDK call | B2, D4, E1 |
| Her onboarding step registry; `brain.onboarding.learnFromImport({ jobId })` + C5/C6 components | WS-7 | WS-16 | registry + SDK call (to be added to spec 2785 O-4/O-5) | D1, D4 |
| Gmail integration internals | WS-10 | WS-16 | code owner review on `integrations/native-gmail/**` | E1 |
| Staff auth `fleetPermissions(role)`, fleet audit log, VM metric samples (#3900–#3903) | WS-11 | WS-16 | not on main yet | A5, A6 |
| 81.16 Telegram approvals | WS-13 | J15 test | spec 2795 R-W7 | B4 (journey only) |
| L4.1 Free-card swap, free admission capacity port, L4.3, checkout, sleep/wake/plan events, Settings frame, sleep threshold config, attribution with `ref` | WS-15 | WS-16 | per Q0 | A1, A2, B1, C2 |
| Push registration, mobile slots, deep links | WS-17 | WS-16 | SDK + routes | A2, C3 |
| `matrix-os.com/r/:code` redirect | Site repo (ENG-702) | WS-16 | 302 with `ref` | C2 |

- **Produces:** `@matrix-os/contracts/growth`; the `client.growth`, `client.runShares` and `client.imports` modules; the UI components `WaitlistCard`, `ClaimHoldCard`, `FirstAgentCard`, `ActivationCelebration`, `CreditLowBanner`, `DailyLimitDialog`, `PausedNotice`, `ChatImportPanel` v2, `ImportInsightsStep`, `RunShareDialog`, `ReferralRow`, `GmailConnectCard` and `InboxSummaryCard` (all in `packages/ui/src/growth`, except `ChatImportPanel`); the events in §7; the campaign API, which WS-15 uses for paid plans; and the `activated` milestone, which WS-15 uses for upgrade timing and WS-12 for analytics.

## 10. Failure modes

- **Timeouts.**
  - The email provider gets 10 s.
  - Clerk Backend API reads get 10 s.
  - Gateway → platform milestone and share calls get 5 s.
  - PostHog API calls in the dashboard script get 10 s.
  - Every hostd read gets 10 s.
  - Insight extraction gets 10 min per job, then fails visibly with the chats still imported.
- **Concurrency.**
  - A claim race resolves with `UPDATE holds SET claimed_at … WHERE claimed_at IS NULL AND expires_at > :receivedAt AND now() < expires_at + interval '2 minutes' RETURNING`, where `:receivedAt` is the server time the claim request reached the route (never a client value). Only a claim that started before expiry gets the 2 min grace (§5); a claim started after the countdown ends is refused with `hold_expired`.
  - Cap plus holds is checked under the existing capacity advisory lock.
  - A campaign claim inserts the claim row first, then runs a guarded counter `UPDATE … WHERE state='active' AND revision=:r AND claimed_count < max_claims AND claimed_microusd + amount <= budget`. If that update touches zero rows, the transaction rolls back.
  - Resume-with-phone and staff decisions both write `WHERE revision = :base`; the loser gets 409 and the current state.
- **Crash recovery.**
  - Outboxes are durable on both platform and gateway.
  - The hold sweeper is idempotent.
  - Import jobs resume from the parts that were acknowledged; staged parts are written to a temp file and renamed on acknowledge.
  - The milestone outbox replays with dedupe keys, and the platform upsert is idempotent.
- **Offline and reconnect.**
  - If the platform is unreachable, the gateway queues milestones for up to 24 h with exponential backoff; the celebration waits for confirmation.
  - The UI resumes `growth.*` events from WS-2's cursor.
  - The 81.2 countdown is computed from the server's `expiresAt` and the client clock offset.
- **Partial failure.**
  - An email that cannot be sent leaves the hold valid; staff see `attempts`, and the owner sees the hold in-app.
  - If provisioning fails after a claim, the hold stays `claimed` and the error shows at WS-15's failing step with Retry.
  - Abuse auto-pause failing to suspend still opens the case, flagged `pause_failed`, and pages staff.
  - A referral reward that loses the campaign race is recorded `rejected` with no ledger write.
- **Shutdown.** Workers stop taking work, in-flight sends finish or are left to the outbox, gateway subscriptions to `TerminalEventHub` and the run hook are removed, then the DB closes.

## 11. Resource management

- **Gateway.**
  - The detector's per-tab Map is capped at 1,024 entries with LRU eviction and a 6 h TTL; eviction clears its timers.
  - The outbox holds at most 256 rows; the oldest non-`activated` rows are dropped first.
- **Platform.**
  - Rate limiters use `createBoundedRateLimiter` (`platform/src/request-admission.ts:14`).
  - Per-owner caps: 50 active shares, one waitlist entry per region, $50 of referral rewards per month, one open case per signal.
  - Each region is capped at 10,000 waitlist entries; beyond that the waitlist shows "Waitlist full, check back".
  - Admin lists are keyset-paginated at 50 rows.
- **Retention.**
  - `growth_outbox`: 30 days after delivery.
  - Expired holds: 90 days.
  - Abuse evidence and appeals: 180 days.
  - Shares are revoked on account deletion.
- **Imports.** Staged files expire after 24 h; a recurring sweeper (hourly, `lstat`, skips symlinks, timer cleared on shutdown) deletes them. At most 2 staged jobs per computer. Parsing memory is bounded at 64 MiB per job.

## 12. Performance budgets (each with a CI test)

| Budget | Target | CI measurement |
|---|---|---|
| Input to paint (Join, Claim, Start, Share, Publish) | < 50 ms; pressed state in the next frame | Playwright Event Timing (`PerformanceObserver('event')`) in `tests/e2e/growth/*.e2e.test.ts` |
| Start → terminal tab visible | < 100 ms (warm) | Same e2e |
| Layout shift from banner, card, celebration | CLS 0 | Same e2e, `layout-shift` entries |
| Task done → celebration | p95 < 2 s | Integration test with a real gateway, real platform test server and a scripted status source, real clock, 50 runs |
| Waitlist join API | p95 < 300 ms | `tests/platform/growth/perf.test.ts` with 200 concurrent joins on CI Postgres |
| Campaign claim under contention | 500 concurrent claims, 0 over-grants, p95 < 500 ms | Same file |
| `/s/:id` TTFB | p95 < 150 ms | Platform route bench (Hono `app.request`, 1,000 requests) |
| Admin capacity load | < 1 s with 100k entries | Seeded test; rollup query plan asserted |
| Import parsing | 10k-conversation ChatGPT export in < 60 s, RSS < 256 MiB | `tests/gateway/imports/chatgpt-export.perf.test.ts` |

A regression fails the PR. Each perf test asserts it measured at least one sample.

## 13. Surface matrix

| Surface | UI | Behavior | State/recovery | Automated tests | Real evidence |
|---|---|---|---|---|---|
| Web Canvas | pass (81.4, 81.5, 81.8, 81.10, 81.11, 81.14, 81.15, share dialog) | pass | pass | pass | pass |
| Web Desktop | pass (81.1–81.5, 81.8–81.15, 3g.7) | pass | pass | pass | pass |
| Electron Desktop | pass (all of Web Desktop, plus 3g.7 local discovery) | pass | pass | pass | pass |
| Web Mobile | pass (81.1, 81.2, 81.8, 81.9, 81.12, 81.13, 81.15) | pass | pass | pass | pass |
| Native Mobile | pass (81.2 via push and deep link, 81.8 and 81.15 in mobile Chat, 81.9 notice, through WS-17) | pass | pass | pass | pass |

**Recorded parity exceptions** (each needs reviewer approval):
- 81.3 is a staff tool: Web Desktop only.
- 81.4 and 81.5 on Native Mobile render through WS-17, using the shared `deriveFirstRunState`/`deriveCelebration` from `@matrix-os/client`.
- 3g.7 local discovery is Electron only, because browsers cannot read `~/.codex`. Web offers upload instead.
- 81.10 upload is not offered on Native Mobile or Web Mobile (multi-GB files on a phone); they show "Import from a computer" with the CLI and desktop paths.
- 81.12 is a public web page; it has no app surface.
- 81.16 is WS-13's.

## 14. Acceptance

**Acceptance matrix** (per `docs/dev/testing-effectiveness.md`):

| Actor and start | Action | Observable completion | Failure/recovery | Authority/data boundary | Surface and lane |
|---|---|---|---|---|---|
| Signed-in owner; region at cap | Join, staff invites, claim | Entry stored; hold row; computer provisioning starts | Hold expires → "Join again"; 20 concurrent claims → 1 winner | Owner only; staff role | Web Desktop, Electron · e2e (PR) |
| Free owner, no activation | Start OpenCode, finish a task | Milestone row `activated`; celebration once; not after reload | Platform down → deferred; error/interrupt → nothing | Runtime bearer | Web Desktop, Electron, Web Canvas · e2e (PR) |
| Free owner at $1.00 today | Run another prompt | 81.8 dialog; each action routes | Add-on credit present → no cap | Own keys never capped | Web Desktop, Electron · e2e (PR) |
| Owner with a finished run | Share, review, publish; visitor signs up with `ref`; visitor activates | Public page has no path/email/name; both rewards granted once | Revoke → 404 immediately; campaign exhausted → `rejected` | Public read; reward ledger | Web Desktop + public page · e2e (PR) |
| Free VM sending mail | Burst detected | Case open, VM paused, 81.9 shown | Suspend fails → `pause_failed`; phone resume; second case closes | Staff decisions audited | Web Desktop · integration (PR) |
| Owner with a ChatGPT export | Upload, import, review insights | Chats open; only kept facts in memory | Cancel mid-upload; resume after restart; zip bomb → typed error | Owner's computer only, never R2 | Electron, Web Desktop · e2e (PR) |
| Non-pilot owner | Ask Chat to summarise inbox | Limited-beta state; with flag on, read-only consent then summary card | Grant counter at 90 → beta state | Google at the fake boundary | Web Desktop, Electron · e2e (PR); live preview VPS (scoped lane) |
| Synthetic owners | Every funnel step | Event counts equal table counts | Duplicate retries count once | `matrix_internal` excluded | integration (PR) |

**Journey e2e tests (J15).** All run on Web Desktop and Electron (Playwright), with fakes only at external boundaries: metal provisioner, email, PostHog, Clerk phone and Google.

1. `waitlist-full` (81.1 → 81.2): region at cap → card → join → staff "Invite next" → email outbox → claim → provisioning starts. Expired-hold variant included.
2. `admin-capacity` (81.3): role gating, raise cap with a stale revision returns 409 and keeps the edit, invite pacing, abuse release.
3. `first-agent` (81.4 → 81.5): a fake OpenCode emits working (20 s) → done. The celebration appears once; after a reload it does not.
4. `no-vacuous-activation`: error-ended, zero-duration and interrupted turns never activate.
5. `credit-limit` (81.8): low banner → daily cap → each of the four actions routes correctly; add-on credit lifts the cap.
6. `share-referral` (81.12, 81.13): share → review removals → public page has no path, repository, name or email → visitor signs up with `ref` → computer ready (friend credit) → activates (referrer credit) → reward granted once.
7. `abuse-paused` (81.9): seeded SMTP burst → paused page → appeal stored → phone resume → second case closes.
8. `chat-import` (3g.7, 81.10, 81.11): Electron counts and a Web ChatGPT `.zip` fixture → open the imported chat → keep one fact, forget one → only the kept fact is in memory.
9. `gmail-chat` (81.14, 81.15): connect read-only (fake Google), read, search and summary card; draft asks for the second grant; the limited-beta state when the flag is off.
10. `funnel-reconcile` (integration): synthetic owners through every step; event counts equal the table counts.
11. `launch-funnel` (J15 end to end): sign-up → waitlist → first agent → activation → import → sleep → keep it on (WS-15 fake checkout) → share and refer → Telegram approval (WS-13 fake bot).

Every lane asserts that at least one test ran, and fails on skips or missing configuration.

## 15. Dead code removed

These are deleted in this workstream, each with evidence.

1. **The orphan Codex import chain.**
   - Files:
     - `packages/gateway/src/chat/codex-import-routes.ts`
     - `packages/gateway/src/chat/codex-importer.ts`
     - its mount in `gateway/src/server/collaboration-chat-routes.ts:24,27,113-116`
     - `packages/contracts/src/codex-chat-import-client.ts` and its `./codex-chat-import-client` export (`packages/contracts/package.json:14`)
     - `packages/sync-client/src/cli/codex-chat-import.ts` and `packages/sync-client/tests/unit/codex-chat-import.test.ts`
     - `tests/gateway/codex-chat-import{,-routes}.test.ts`
   - Keep `packages/contracts/src/codex-chat-import.ts`: `packages/ui/src/chat-import/preview.ts` uses its parser.
   - Evidence: no command or UI imports the client or the CLI module; local-import jobs (spec 541) replace them.
   - `tests/gateway/google-data/provenance/model-history.test.ts:4` **does** import `CodexChatImporter`. Before deleting, move that classification check onto the local-import publication path and record the equivalent-coverage proof.
2. **Env promotional grant path** (`ai-funded-policy-routes.ts:109-123, 348, 553, 717`), after R-CR-3's contract release.
3. **Free daily allowance** (`free-tier/funded-policy.ts` daily and monthly grant code), only if Q1 picks Figma, after a one-month expiry.
4. **Copy:** `FREE_PLAN_COPY.capacityFull` ("Try again in a few minutes") and `morePlans`, replaced by the waitlist and WS-15 upgrade copy.
5. **Candidates for Hamed and the WS-15 owner to decide (Q10):**
   - The onboarding widget first-run task flow: `packages/ui/src/onboarding-widget`, `desktop/.../onboarding-widget`, `shell/.../onboarding-widget`, mounted at `desktop/src/renderer/src/App.tsx:69`.
   - The Getting started pill and progress files: `packages/ui/src/getting-started-*.tsx`, `get-started/`.
   - The open Getting started PRs #2973, #2975 and #2979.
   These are superseded by 81.4 and WS-15/WS-7 onboarding. Delete them only once `growth-first-agent` is at 100%.

## 16. Zero-bug policy and observability

- A WS-16 bug found in the dev build is fixed within 2 days (high) or 7 days (low), or marked won't-fix with a reason. With an open high bug, WS-16 takes no new layer.
- Error tracking: every route and worker reports to PostHog error tracking with the stable code, never user content.
- **SLO dashboard "WS-16 growth"** (created by the same funnel script): milestone report success ≥ 99.5% within 5 min; outbox lag p95 < 2 min; invite email delivered ≥ 99% within 10 min; `/s/:id` availability ≥ 99.9%; import job success ≥ 98%; abuse cases decided within 48 h.

## 17. Risks and open questions for Hamed

- **Q0 Ownership of the waitlist, admin capacity and attribution. RESOLVED by the 2780 reconciliation as recommended below (2792 LC-5 already matches).** WS-15 (spec 2792 LC-5, C1) and WS-16 both specify 81.1–81.3 and attribution, and WS-15 owns `free-tier/**`. Recommendation: WS-16 owns regions, waitlist, holds, invite email, pacing, 81.1–81.3 and abuse, through a `FreeCapacityPort` that WS-15 exposes in `provision-free-runtime.ts`. WS-15 keeps the L4.1 swap, L4.3, attribution capture and storage (adding `ref`), and drops `free_tier_waitlist`, `/billing/free/waitlist*` and `/internal/admin/free-capacity`. WS-16 owns `free-tier/funded-policy.ts` for credit policy.
- **Q1 Free AI.** Code gives $5 per day, capped at $20 per month, with no starter credit. Figma gives a $5 starter credit and a $1 daily cap. Recommendation: Figma, with a free campaign of $5 × 1,000 claims, which fits ENG-701's budget of about $5k.
- **Q2 Sleep.** Resolved: 6 h (program decision); WS-15 plan A2 makes it config.
- **Q3 Starter trial.** Resolved: no trial of any kind (Hamed, design log). WS-15 LC-6 is updated to match (no trial).
- **Q4 Referral reward.** Friend $5 is confirmed. Confirm the referrer's $5 after activation and the $50-per-month cap shown in 81.13.
- **Q5 Share domain.** Figma shows `matrix.page/s/…`. Recommendation: use it, through the existing edge worker.
- **Q6 Regions at launch.** Only EU metal exists today; L4.1 and 81.3 show US East as open.
- **Q7 Waitlist sign-in.** Recommendation: the waitlist needs sign-in (81.1 shows a signed-in user).
- **Q8 Signed-out activation.** Account-free and own-machine activations are not reported until sign-in.
- **Q9 Launch timing.** ENG-701 and ENG-159 are 15 Dec must-haves, but the program puts WS-16 in Wave 2. The plan pulls A1–A3 and B1–B2 into Wave 1, which needs coordinator agreement and depends on Q0.
- **Q10 Old first-run code.** Delete the onboarding widget and Getting started app?
- **Q11 Handoff PRs.** Close #2595, #2597 and #2701?
- **Q12 CASA assessor.** This spends money and needs Hamed.
- **Q13 Missing Figma.** The waitlist invite email, the "Join again" expired state of 81.2, the closed-computer state after a second case, the share review dialog (uses L9.1 until drawn), and Web Mobile variants of 81.9, 81.12 and 81.13. Until they exist, those layers use existing components and the human Figma check is waived only for them.
- **Q14 Email provider.** There is no transactional sender. Pick one (this spends money); until then invites are in-app and push only.
- **Q15 Phone verification.** 81.9's resume path needs Clerk SMS (a paid add-on). Ship it at launch, or appeal only?
- **Q16 Closed free computer.** How long is data kept after a second abuse case? Default: 30 days for export, then deleted with notice.
- **Q17 Referral code.** Figma's `ava-7Q2` exposes the handle. Default: a random code, with the handle prefix opt-in.
- **Q18 Import insights cost.** Does 81.11 extraction spend the owner's starter credit, or is it free on Matrix AI like the Store privacy scrub?
- **Q19 Gmail scopes.** Splitting `gmail.modify` into read-only plus a send grant changes the scopes under CASA review and existing pilot grants. Confirm with the WS-10 owner.
- **Risk: composition-root size.** `gateway/src/server.ts` has 30 lines of headroom; WS-16 adds exactly one line.
- **Risk: abuse false positives on legitimate builds.** Mitigations: the CPU signal needs 30 min sustained, release is one click, phone resume, and the kill switch.


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Q0 resolved:** WS-16 owns the waitlist, holds, 81.3 admin capacity and `free-tier/funded-policy.ts`; WS-15 keeps `FreeOfferSlot`, free admission, `auth-page-free-plan.ts` and attribution (2792 LC-5 already matches). **Q9 accepted:** A1–A3 and B1–B2 are Wave 1.
- **Renamed (consumed):** `agent.run.settled` → `node.finished` on WS-4 `agents.stream.subscribe({ cursor })`; `rabbits.hatch({ prefillTask })` → `rabbits.drafts.create({ source: "growth", prefillTask })` + `rabbits.drafts.hatch`; `stream.subscribe(channel, cursor)` → `client.computer(slot).subscribe(name, { after })` (and platform `client.subscribe`).
- **Path:** SDK modules move to `packages/client/src/{growth,run-shares,imports,admin}/**`.
- **Now produced by others:** WS-7 `registerOnboardingStep` (7B-L2) and `brain.onboarding.learnFromImport({ jobId })` (7B-L4); WS-11 shepherds ENG-623 #3900–#3903 for `fleetPermissions`, the fleet audit and VM metrics.
- **Added to Produces:** the campaign claim API also serves WS-7's free onboarding allowance (campaign `her_onboarding`).
- **Ownership:** WS-16 owns `packages/ui/src/getting-started-*` and the onboarding-widget first-run flow (deletion after open question 33).
- **Moved to Hamed:** Q1, Q4–Q8, Q10–Q19 (open questions 16, 20–24, 33, 50, 55).

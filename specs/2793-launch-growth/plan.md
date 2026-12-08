# 2793 plan: Launch and growth (WS-16)

Spec: `./spec.md` · Ticket: ENG-772 (one shared ticket for all stacks) · Flags: `studio_v2`, `studio_v2_growth`, plus the per-feature kill switches in spec §9.
Worktrees: `../matrix-os-ws16-<stack>`, one per stack, created with `git worktree add -b ws16-<stack>-l1 ../matrix-os-ws16-<stack> origin/main`. Stacks use GitHub native stacks (`gh stack`).

Every layer is a vertical slice that works behind its flag. Each one runs the same sequence:
1. contract
2. platform and/or gateway
3. `@matrix-os/client` module
4. `packages/ui` component and surface mount
5. tests, written first and failing (red), then green

Tests follow `docs/dev/testing-effectiveness.md`: each names the user outcome and the fault it catches, exercises production code, keeps the failing boundary real (independent Postgres connections for races, the real gateway route for HTTP, the real component with the real client derivation for UI), and records red/green evidence. Fakes sit only at external boundaries (metal provisioner, email provider, PostHog, Clerk, Google, Telegram). Every required lane asserts at least one executed test.

The gates per layer: `typecheck`, `check:patterns`, `test`, react-doctor (when `.tsx` changed), `build:shell:production` (when shell or shell-facing platform changed), a Figma side-by-side for the named frame ids (agent, then human), live evidence per affected surface (preview VPS for Web, the Mac for Electron, WS-17 device for Native Mobile), the Slack #tech post, and Greptile 5/5. Hamed approves merges; agents never merge, publish or deploy.

**Zero-bug policy.** A high bug in a merged WS-16 layer stops new layers until it is fixed (2 days high, 7 days low). The quality week after Wave 2 is bugs, perf and polish only.

## Ownership

**Exclusive to WS-16 (new paths):**
- `packages/contracts/src/growth/**`
- `packages/platform/src/growth/**`
- `packages/platform/src/database/migrations/growth.ts`
- `packages/gateway/src/growth/**`
- `packages/gateway/src/imports/**`
- `packages/client/src/modules/{growth,run-shares,imports}.ts`
- `packages/client/src/admin/growth.ts`
- `packages/ui/src/growth/**`
- `scripts/observability/setup-posthog-funnel.mjs`
- `tests/{platform,gateway,client,ui,shell,desktop,integration,scripts}/growth/**`, `tests/edge-router/sites-share-route.test.ts`
- `tests/e2e/growth/**`
- `docs/dev/growth-funnel.md`
- `specs/2793-launch-growth/**`

**Exclusive to WS-16 (existing paths taken over):**
- `packages/gateway/src/chat/local-import/**` (WS-5 reads `canonical-projection.ts`; its exports stay stable)
- `packages/contracts/src/local-chat-import/**`
- `packages/ui/src/chat-import/**`
- `desktop/src/main/files/local-chat-{discovery,import}.ts`
- `desktop/src/main/ipc/local-chat-import.ts`
- `desktop/src/shared/local-chat-import-ipc.ts`
- both `ChatImportSection.tsx` wrappers
- `packages/sync-client/src/cli/commands/local-chat-{import,discover}.ts`
- the promotion functions in `packages/platform/src/ai-funded-policy-routes.ts` (`loadPromotionalGrantConfig`, `grantConfiguredPromotion`)
- `packages/platform/src/free-tier/funded-policy.ts` (credit policy only; Q0 is resolved for WS-16, see 2780 `ownership.md`). Everything else under `free-tier/**`, plus `auth-page-free-plan.ts` (WS-16 adds one `WaitlistCard` mount line) and `auth-pages.ts`, stays WS-15's.

**Shared files, additive only (one line or new keys; each change named in the PR):**
- `packages/contracts/package.json`: subpath exports.
- `packages/platform/src/main.ts`: one line (file is 1069 lines; no behaviour added).
- `packages/platform/src/platform-startup.ts`: worker registration, one line.
- `packages/platform/src/db.ts`: table interfaces.
- `packages/platform/src/database/migrate.ts`: one line.
- `packages/platform/src/account-deletion/cleanup-data.ts`: growth table erasure (R-PRIV-1).
- `packages/gateway/src/server.ts`: one line (30 lines of headroom remain).
- `packages/observability/src/events.ts`: new keys.
- `packages/platform/src/feature-flags/server-flags.ts`: new keys.
- `packages/platform/src/ai-funded-metering-repository.ts` (1031 lines): one call into `growth/free-ai-policy.ts` inside the existing admission; the predicate lives in the new file. Coordinated with WS-15.
- `packages/platform/src/free-tier/provision-free-runtime.ts` and `admission-refusals.ts`: **WS-15 makes these edits** (the `FreeCapacityPort` and new refusal reasons), from a WS-16 contract PR. WS-16 does not edit `free-tier/**` directly unless Q0 says otherwise.
- `packages/contracts/src/free-plan-copy.ts`: new keys only, until the contract phase.
- `packages/edge-router/src/sites.ts`: the `/s/:id` allowlist entry (C1).
- `shell/src/lib/first-touch-attribution.ts`: the `ref` key (C2), coordinated with WS-15 C1.
- Root `package.json`: one script line.

## Stack A: `ws16-capacity` (ENG-701, ENG-275) · 6 layers

### A1: Region capacity and join the waitlist · Wave 1 (2780 waves.md) · Frames 81.1 `3209:183576`, L4.1 `3183:123715` swap
- **Q0 resolved (2780 reconciliation):** WS-16 owns the waitlist, holds and 81.3; spec 2792 LC-5 and its Scope table already give 81.1-81.3 to WS-16 and keep only the `FreeOfferSlot` and free admission.
- **Files:**
  - `contracts/src/growth/{index,capacity,waitlist}.ts`;
  - `platform/src/database/migrations/growth.ts` (`growth_free_regions`, `metal_hosts.region` expand + backfill, `growth_waitlist_entries`);
  - `platform/src/growth/{register,config,regions-repository,waitlist-repository,waitlist-routes,capacity-port}.ts` (implements the `FreeCapacityPort` that WS-15 calls);
  - `client/src/modules/growth.ts` (`getFreeCapacity`, `joinWaitlist`, `getMyWaitlist`, `leaveWaitlist`);
  - `ui/src/growth/{WaitlistCard.tsx,index.ts}`;
  - the mount at `shell/src/app/computer/new` through WS-15's L4.1 slot;
  - account-deletion erasure for the new tables;
  - the server flag `growth-waitlist`;
  - event `matrix_waitlist_joined`.
- **Failing tests first:**
  - `tests/platform/growth/waitlist-repository.test.ts` (independent Postgres connections): 50 concurrent joins by one owner give one entry; positions are dense per region.
  - `waitlist-routes.test.ts` (real Hono app): unverified email returns 403 `email_unverified`; 2 KiB limit on POST and DELETE; Zod-invalid region returns 400 with a generic body; no plain email stored.
  - `capacity-port.test.ts`: cap reached → admission answers `busy` through the real `provision-free-runtime` admission; own-machine and paid paths untouched.
  - `tests/ui/growth/waitlist-card.test.tsx`: position, ETA hidden below 20 samples, enum use cases with no preselection, read-only email.
  - Account deletion erases the entry (real cleanup transaction).
- **Acceptance:** a test owner past the cap sees 81.1, joins, and the entry is stored. With the flag off, behaviour is unchanged (today's "try again").
- **Depends on:** WS-2 (client module, OpenAPI); WS-15 (L4.1 slot and the `FreeCapacityPort` hook; until the slot exists, A1 mounts through WS-15's existing setup step).

### A2: Holds, invites and claim · Frame 81.2 `3209:183623`
- **Files:**
  - `growth_waitlist_holds` and `growth_outbox` in `migrations/growth.ts`;
  - `platform/src/growth/{holds-repository,claim-routes,invite-pacer,hold-sweeper,outbox-sender,growth-mailer,claim-page}.ts` (the mailer implements the `SiteInvitationMailer`-style provider interface; the adapter waits on Q14);
  - `client/.../growth.ts` (`claimHold`);
  - `ui/src/growth/ClaimHoldCard.tsx`;
  - events `matrix_waitlist_{invited,claimed,hold_expired}`.
- **Failing tests first:**
  - `holds-repository.test.ts`: a hold counts against the cap; the hold and its `free_tier_invites` row commit together; 20 concurrent claims of one token give exactly one success; a claim received before expiry but committed within the 2 min grace succeeds; a claim received after `expires_at` is refused with `hold_expired` even inside the grace; any claim is refused after the grace.
  - `hold-sweeper.test.ts`: single-flight across two workers; released within 60 s; idempotent on rerun.
  - `outbox-sender.test.ts`: 10 s provider timeout; at most 5 attempts; no address in logs; missing provider → hold still valid, in-app notice shown.
  - `claim-routes.test.ts`: owner mismatch returns 403; the token is compared by hash.
  - `tests/e2e/growth/waitlist-full.e2e.test.ts`.
- **Acceptance:** staff invite → email (or in-app notice) → claim → the free provisioning admission starts with no payment step and L4.3 shows. An expired hold shows "Join again".
- **Depends on:** WS-15 (free provisioning admission and L4.3); WS-17 (push, optional); Q14 for live email.

### A3: Authoritative starter campaigns and the free daily cap · Frames 81.4 `3209:183803` (credit chip), 81.8 `3209:187568` (cap value)
- **Files:**
  - `ai_funded_promotion_{campaigns,claims}` and `growth_free_ai_policy` in `migrations/growth.ts`, with a backfill reading existing `promotion:` entries;
  - `platform/src/growth/{campaign-repository,campaign-claim,campaign-operator-routes,free-ai-policy}.ts`;
  - the promotion functions in `ai-funded-policy-routes.ts` now call `campaign-claim` (the env campaign becomes a seeded row);
  - the one-line call from `ai-funded-metering-repository.ts` into `free-ai-policy.ts`;
  - flag `growth-starter-campaigns`.
- **Failing tests first:** `tests/platform/growth/campaign-claim.test.ts` (CI Postgres, independent connections):
  - 500 concurrent claims never exceed the budget or the claim cap;
  - multiple runtimes per owner give one claim;
  - pause or revision change committed before admission means no claim;
  - an ambiguous retry is idempotent;
  - no historical bulk grant;
  - $5 and $10 amounts.
  Also `free-daily-cap.test.ts` (through the real reservation admission): the reservation crossing $1.00 of promotional credit per UTC day is refused with `daily_limit`; purchased add-on credit is not capped; own-key sources are never refused.
- **Acceptance:** ENG-275 criteria met. The free cap value comes from `growth_free_ai_policy`. **Q1 gates go-live:** until Hamed decides, the policy row ships with today's values, so there is no behaviour change.
- **Depends on:** WS-15 (agree the reservation-admission call site; WS-15 owns paid-plan caps).

### A4: Low credit and the daily limit · Wave 2 · Frame 81.8 `3209:187568`
- **Files:**
  - `gateway/src/growth/{register,credit-state,credit-routes}.ts`, reading the funded summary through the existing credential manager, cached 5 s;
  - `client/.../growth.ts` (`getCreditState`, `growth.credit` event with frame validation, `deriveCreditBanner`);
  - `ui/src/growth/{CreditLowBanner,DailyLimitDialog}.tsx`;
  - mounts in WS-5's composer banner slot and WS-3's status bar;
  - events `matrix_credit_low_shown`, `matrix_daily_limit_reached`, `matrix_daily_limit_action`.
- **Failing tests first:**
  - `tests/gateway/growth/credit-routes.test.ts`: owner principal; no upstream detail in errors.
  - `tests/client/growth/credit-derivations.test.ts`: the threshold is the larger of $1 and 15%; two consecutive low reads before the banner shows; the reset in local time; "never expires" only from the ledger flag.
  - `tests/ui/growth/daily-limit-dialog.test.tsx`: real component with the real derivation; four actions, focus trap, Escape.
  - `credit-limit.e2e.test.ts`: all four actions route; CLS 0 when the banner appears.
- **Acceptance:** 81.8 matches Figma; no raw 402 reaches any surface.
- **Depends on:** WS-5 (banner slot, composer), WS-3 (status bar), WS-15 (Starter and AI credit checkout).

### A5: Abuse defences and the paused page · Wave 2 · Frames 81.9 `3210:184900`, 81.3 abuse row
- **Files:**
  - `growth_abuse_cases` in `migrations/growth.ts`;
  - `platform/src/growth/{signup-defences,disposable-domains.json,ip-asn.bin,abuse-evaluator,abuse-repository,abuse-pause,paused-routes,paused-page}.ts`;
  - new refusal reasons through WS-15's `admission-refusals.ts` (contract PR);
  - `ui/src/growth/PausedNotice.tsx`, mounted by WS-3 computer status and the `/computer/paused` page;
  - flag `growth-abuse-autopause`;
  - events `matrix_abuse_case_opened`, `matrix_abuse_resumed`.
- **Failing tests first:**
  - `signup-defences.test.ts`: disposable domain refused; one free computer per email HMAC (dot and `+tag` variants collide); IP and ASN limits through `createBoundedRateLimiter`; client IP taken only from the trusted header.
  - `abuse-evaluator.test.ts`: 30 min of CPU over 90% opens one case (partial unique); 29 min does not; suspend failure records `pause_failed`; the kill switch stops pauses but keeps cases.
  - `paused-routes.test.ts`: appeal capped at 2,000 characters; phone resume releases once, only on a first case, 409 on a stale revision; a second case within 90 days closes.
  - `tests/e2e/growth/abuse-paused.e2e.test.ts`.
- **Acceptance:** a seeded mail-burst VM is paused, shows 81.9, and resumes by phone (fake Clerk) or by staff release.
- **Depends on:** WS-11 (VM metric samples and fleet audit log, #3900–#3903); WS-15 (fenced suspend and resume through `MetalProvisioner`); Q15 for the phone path.

### A6: Staff capacity page · Wave 2 · Frame 81.3 `3209:183742`
- **Files:**
  - `platform/src/growth/{admin-routes,stats-rollup}.ts`;
  - `client/src/admin/growth.ts`;
  - `ui/src/growth/admin/{CapacityPage,RegionRow,AbuseQueue}.tsx` (abuse queue keyset-paginated at 50);
  - the staff route mount (the platform app shell at `/admin/capacity`).
- **Failing tests first:**
  - `admin-routes.test.ts`: viewer reads only; operator invites (capped at 1,000 and at cap minus admitted minus holds); owner changes caps and gets 409 on a stale revision; every mutation audited.
  - `stats-rollup.test.ts`: `computedAt` and stale after 15 min; "No data yet" for an empty region; median idle comes from the sleep rows.
  - `admin-capacity.e2e.test.ts`: the 409 keeps the staff member's values visible.
- **Acceptance:** 81.3 side-by-side passes; "Free signups open" toggles the `free-tier-enabled` flag.
- **Depends on:** WS-11 (staff auth `fleetPermissions(role)`, not on main yet).

## Stack B: `ws16-activation` (ENG-704, ENG-159) · 4 layers

### B1: Milestones and identity · Wave 1 if Q9 agreed · No frame (data path)
- **Files:**
  - `growth_owner_milestones` in `migrations/growth.ts`;
  - `platform/src/growth/{milestone-repository,milestone-runtime-routes}.ts`;
  - `gateway/src/growth/{milestone-outbox,milestone-reporter}.ts`;
  - `client/.../growth.ts` (`listMilestones`);
  - `desktop/src/renderer/src/features/signin/growth-identify.ts` (Electron identify at sign-in, `matrix_internal`);
  - events `matrix_agent_started`, `matrix_agent_task_completed`, `matrix_activated`.
  - Attribution is not built here: WS-15 C1 stores it and emits `lifecycle_signup_attributed` (Q0).
- **Failing tests first:**
  - `milestone-repository.test.ts` (independent connections): `firstTime` is true exactly once under 50 concurrent reports.
  - `milestone-runtime-routes.test.ts`: runtime bearer required; handle must match the bearer's machine; 8 KiB limit.
  - `milestone-outbox.test.ts`: at most 256 rows, dedupe, 24 h backoff, survives a gateway restart (real owner-database bootstrap).
  - `tests/desktop/growth/identify.test.ts`: the Electron distinct id equals the shell's for the same Clerk user.
- **Acceptance:** a synthetic owner's milestones reach Postgres and PostHog with one distinct id.

### B2: Activation detector and the celebration · Wave 1 if Q9 agreed · Frame 81.5 `3209:184737`
- **Files:**
  - `gateway/src/growth/{activation-detector,harness-identity,run-window-cost}.ts`, subscribing to `TerminalEventHub` (`terminal-agent/events.ts`) and the WS-5 Chat run-settled hook, using `sentAt` for prompt evidence;
  - `client/.../growth.ts` (`onMilestone`, `deriveCelebration`);
  - `ui/src/growth/ActivationCelebration.tsx`;
  - mounts through WS-3's overlay host in Studio, Web Desktop and Web Canvas;
  - flag `growth-activation`.
- **Failing tests first:**
  - `tests/gateway/growth/activation-detector.test.ts`: the four-part rule as a table; error, blocked, interrupt and zero-duration turns never count; the per-tab map is capped at 1,024 with a TTL and eviction clears timers; unsubscribe on shutdown.
  - `tests/integration/growth/celebration-latency.test.ts`: real gateway, real platform test server, scripted status source, real clock, 50 runs, p95 < 2 s.
  - `run-window-cost.test.ts`: the cost is omitted when no settled reservation falls in the window.
  - `tests/ui/growth/celebration.test.tsx`: shown once; reduced motion skips the hitstop; announced once.
  - `first-agent.e2e.test.ts` (celebration half) and `no-vacuous-activation.e2e.test.ts`.
- **Acceptance:** activation is measured. The celebration appears once per owner, only after the platform confirms.
- **Depends on:** WS-1 (status parity on herdr-core), WS-3 (overlay host, toasts), WS-4 (`node.finished` on the agents stream, later-completion `AgentToastCard`), WS-5 (run-settled hook; Chat completions count once it lands), WS-6 (`rabbits.drafts.create` + `drafts.hatch`; the link hides while WS-6's flag is off).

### B3: "Start an agent" first-run card · Wave 2 · Frame 81.4 `3209:183803`
- **Files:**
  - `gateway/src/growth/{first-run-state,first-run-routes}.ts` (eligibility: free computer, not activated, not dismissed, harness install state from `agent-detection-cache.ts`);
  - `client/.../growth.ts` (`getFirstRun`, `dismissFirstRun`, `deriveFirstRunState`);
  - `ui/src/growth/FirstAgentCard.tsx`;
  - the Start action opens `__terminal__` through WS-1/WS-3 launch helpers with the OpenCode Matrix AI route;
  - ⌘K "Start an agent" through WS-3's registry;
  - flag `growth-first-agent`.
- **Failing tests first:**
  - `first-run-state.test.ts`: hidden on own machines, after activation and after dismiss.
  - `tests/ui/growth/first-agent-card.test.tsx`: credit chip hides "about N tasks" below 50 samples; prompts prefill and never send; dismiss rolls back visibly on refusal.
  - `first-agent.e2e.test.ts` (full journey: a fresh free account reaches a completed task; tab visible < 100 ms; input to paint < 50 ms).
- **Acceptance:** ENG-704 "done when": under 5 minutes on Web Desktop and Electron, with the PostHog event.
- **Depends on:** WS-3 (card slot, ⌘K), WS-1 (terminal launch), WS-15 (free computer ready, L4.4).

### B4: Funnel dashboard, SLOs and reconciliation · Wave 2 · J15 row `3210:190548`; 81.6 `3209:185657`, 81.7 `3209:186550` (events only)
- **Files:**
  - `scripts/observability/setup-posthog-funnel.mjs` (funnel dashboard plus the WS-16 SLO dashboard);
  - a root `package.json` script, `observability:posthog-funnel`;
  - `gateway/src/growth/active-day.ts` (one per UTC day);
  - `platform/src/growth/week2.ts`;
  - `tests/scripts/growth/setup-posthog-funnel.test.ts`;
  - `tests/integration/growth/funnel-reconcile.test.ts`;
  - `tests/e2e/growth/launch-funnel.e2e.test.ts` (J15 end to end, including WS-13's 81.16 step behind its fake bot);
  - `docs/dev/growth-funnel.md`, with metric definitions per GTM-519.
- **Failing tests first:**
  - The script is idempotent against a recorded PostHog API fixture: a second run creates nothing; every call has a 10 s timeout.
  - Reconcile: synthetic owners across all 7 steps give event counts equal to table counts; retries are deduplicated; `matrix_internal` is excluded; zero owners fails the test.
  - Week 2 counts only days 8–14.
- **Acceptance:** ENG-159 "done" (the synthetic journey reconciles to the dashboard). Hamed runs the script; agents do not hold the PostHog personal key.
- **Depends on:** WS-15 (sign-up, computer ready, sleep, wake, checkout and plan events; no trial), WS-13 (81.16 for the journey test only).

## Stack C: `ws16-share-referral` (ENG-208) · 3 layers

### C1: Run snapshot, review and public page · Wave 2 · Frames 81.5 `3209:184737` (Share), 81.12 `3210:186937`, L9.1 `3186:134649` (dialog pattern)
- **Files:**
  - `contracts/src/growth/run-share.ts`;
  - `gateway/src/growth/{run-snapshot,run-scrub,run-share-routes}.ts` (reusing `redactAssistantParts` and `hasRestrictedMaterial`; adds repository and known-name scrubbing with typed placeholders);
  - `growth_run_shares` in `migrations/growth.ts`;
  - `platform/src/growth/{run-share-runtime-routes,run-share-page}.ts`;
  - the `/s/:id` entry in `edge-router/src/sites.ts`, with `s` reserved as a site id;
  - `client/src/modules/run-shares.ts`;
  - `ui/src/growth/{RunShareDialog,RunShareReview}.tsx` (removal chips, count, "Show my name");
  - flag `growth-run-shares`.
- **Failing tests first:**
  - `run-scrub.test.ts`: paths, repository names, known names, emails, tokens, IPs and hostnames become typed placeholders; the summary count matches; Google and Drive material is refused.
  - `run-share-page.test.ts`: CSP, noindex by default, `no-store`, no VPS fetch (the sleeping-owner case), 60 per minute limiter, revoke returns 404 immediately, 64 KiB cap, 50 active per owner, byline "Someone" when the name is off.
  - `tests/edge-router/sites-share-route.test.ts`: GET only, no query forwarding.
  - TTFB p95 < 150 ms.
- **Acceptance:** shares load while the owner's computer sleeps, at `matrix.page/s/…`.
- **Depends on:** Q5.

### C2: Referral codes and rewards · Wave 2 · Frame 81.13 `3210:187000`
- **Files:**
  - `growth_referral_codes` and `growth_referrals` in `migrations/growth.ts`;
  - `platform/src/growth/{referral-repository,referral-routes,referral-reward}.ts`, rewarding through the A3 `referral` campaign (friend at computer ready, referrer at activation);
  - the `ref` key in `shell/src/lib/first-touch-attribution.ts` and WS-15's attribution contract (contract PR);
  - `client/.../growth.ts` (`getReferral`);
  - `ui/src/growth/ReferralRow.tsx`, mounted in WS-15's Settings · Billing below Plan;
  - flag `growth-referrals`.
- **Failing tests first:**
  - Self-referral and same-email-HMAC referrals are rejected.
  - The friend's credit comes at computer ready; the referrer's only after activation; each at most once; the referrer is capped at $50 per calendar month.
  - An exhausted campaign gives `rejected` with no ledger write.
  - Invited, Joined and Earned equal the table counts.
- **Acceptance:** the `share-referral` e2e passes. **Q4 gates the referrer amount and cap; Q17 the code format.**
- **Depends on:** A3, B2, the site repo `/r/:code` redirect (ENG-702).

### C3: Share entry points on every surface · Wave 2 · Frame 81.5 `3209:184737` · Mobile through WS-17
- **Files:**
  - "Share what it did" in the celebration;
  - the run context menu (WS-3 L10.2 `3186:142512` menu registry);
  - the Chat run card (WS-5 slot);
  - ⌘K "Share last run" and "Invite friends";
  - the Web Mobile share sheet (`navigator.share` fallback);
  - Undo revoke (5 s);
  - the `tests/e2e/growth/share-referral.e2e.test.ts` complete journey.
- **Acceptance:** live evidence on Web Canvas, Web Desktop, Electron and Web Mobile; Native Mobile through WS-17's deep link.

## Stack D: `ws16-chat-import` (ENG-640) · 4 layers

### D1: Easy-to-find import with source counts, and dead-code removal · Wave 2 · Frames 3g.7 `3049:11861`, 81.10 `3210:185006` (layout)
- **Files:**
  - `contracts/src/growth/import-sources.ts`;
  - `ui/src/chat-import/{ChatImportPanel,ImportSourceRow,ImportDialog}.tsx` (v2 source list per 3g.7, and the 81.10 day-one dialog with Skip for now / Continue);
  - Electron counts in `desktop/src/main/files/local-chat-discovery.ts`;
  - `client/src/modules/imports.ts`;
  - entry points: the first-run card link, ⌘K "Import chats", and the WS-7 onboarding step registration;
  - **delete** the orphan Codex import chain (spec §15.1), after moving the `model-history.test.ts` classification check onto the local-import path.
- **Failing tests first:**
  - `tests/ui/growth/import-panel.test.tsx`: each row states where it looks and how many it found; missing sources show their expected path; 0 imported is never success.
  - `tests/desktop/growth/discovery-counts.test.ts`.
  - The moved provenance check fails when the classification is removed (fault injection), then passes.
- **Acceptance:** a first-time user imports Codex or Claude Code chats in a few clicks and opens them.

### D2: ChatGPT export import, staged on the computer · Wave 2 · Frame 81.10 `3210:185006`
- **Files:**
  - `contracts/src/growth/chatgpt-export.ts`;
  - `gateway/src/imports/{staging,chatgpt-export-reader,export-jobs,export-routes,staging-sweeper}.ts` (8 MiB parts through `bodyLimit`, streamed to `$MATRIX_HOME/.cache/imports/<jobId>/`, never to R2; a streaming zip reader; reuses local-import jobs and publication with the new `source_kind`);
  - flag `growth-export-imports`.
- **Failing tests first:**
  - `chatgpt-export.test.ts`: a fixture `.zip` maps to canonical chats; a zip bomb, an entry path escape, more than 2 GiB or more than 10k conversations gives a typed error; re-import is deduplicated by source hash; cancel and resume (after a gateway restart) work.
  - `export-routes.test.ts`: part bodies over 8 MiB get 413; the job id cannot steer the staging path; low disk gives `import_disk_full`; no R2 client is called.
  - `staging-sweeper.test.ts`: deletes after 24 h, skips symlinks, stops on shutdown.
  - Perf: a 10k-conversation file in under 60 s with RSS under 256 MiB.

### D3: Claude export and CLI parity · Wave 2 · Frames 81.10 `3210:185006`, 57 CLI map `3152:113319` (`chats discover|import`)
- **Files:**
  - `contracts/src/growth/claude-export.ts`;
  - `gateway/src/imports/claude-export-reader.ts`;
  - `--from chatgpt|claude|gemini` in `sync-client/src/cli/commands/local-chat-import.ts` (gemini enabled in D4);
  - `chat-import.e2e.test.ts`.
- **Acceptance:** R-IMP-1..5. Recommendation for #2595, #2597 and #2701: close as superseded (**Q11, Hamed**).

### D4: Gemini Takeout and import insights · Wave 2 · Frames 81.10 `3210:185006` (Gemini row), 81.11 `3210:185972`
- **Files:**
  - `contracts/src/growth/gemini-takeout.ts`;
  - `gateway/src/imports/gemini-takeout-reader.ts`;
  - `ui/src/growth/ImportInsightsStep.tsx`, composing WS-7's C5/C6 components from `brain.onboarding.learnFromImport({ jobId })`;
  - suggestion actions through WS-6 hatch and the L7.2 "New app" flow;
  - flag `growth-import-insights`;
  - event `matrix_import_insights_kept`.
- **Failing tests first:**
  - `gemini-takeout.test.ts`: a fixture Takeout archive maps to canonical chats; unrelated Takeout folders are ignored.
  - `tests/ui/growth/import-insights.test.tsx`: nothing is saved until Add; forget removes the candidate; each fact shows its basis; extraction failure keeps the chats and offers Retry.
  - The `chat-import` e2e keeps one fact and forgets one, then reads memory through WS-7's API.
- **Acceptance:** 81.10 and 81.11 side-by-side pass. **Q18 decides who pays for extraction.**
- **Depends on:** WS-7 (`learnFromImport`, C5/C6 components), WS-6 (hatch).

## Stack E: `ws16-gmail` (ENG-637, ENG-638) · 2 layers

### E1: Gmail-in-Chat journey, consent and summary · Wave 2 · Frames 81.14 `3210:187690`, 81.15 `3210:188533`, C3 `3164:111150` (WS-7), 3g.4 Connect apps
- **Files:**
  - `tests/e2e/growth/gmail-chat.e2e.test.ts`, with a fake Google OAuth and Gmail API at the boundary;
  - `ui/src/growth/{GmailConnectCard,InboxSummaryCard}.tsx`, mounted in WS-5's Chat card slot;
  - `contracts/src/growth/inbox-summary.ts` (bounded tool result);
  - the read-only/send scope split in existing Gmail paths (`gateway/src/integrations/native-gmail/**`, `gateway/src/chat/claude-gmail-route.ts`), reviewed by the WS-10 owner and gated on Q19;
  - each bug filed under ENG-637.
- **Failing tests first:**
  - Consent asks for read-only first; drafting asks for the second grant; a refusal of the second grant keeps read working.
  - `InboxSummaryCard` renders three groups capped at 10 items each and never sends content to PostHog.
- **Acceptance:** connect, read, search, summary and draft pass on Web Desktop and Electron, plus a recorded live check on a preview VPS with the current Claude Code.

### E2: Public-access gate and verification list · Wave 2 · Frame 81.14 `3210:187690` (verified copy)
- **Files:**
  - flag `gmail-public-access`;
  - `platform/src/growth/gmail-grant-counter.ts` (fails closed at 90);
  - `ui/src/growth/GmailLimitedBeta.tsx`, used by Connect apps and C3;
  - the "passed Google's restricted-scope verification" line, shown only when platform config says verified;
  - `specs/2793-launch-growth/gmail-verification.md` (public-safe evidence list with owners).
- **Failing tests first:** the counter fails closed under concurrency (independent connections); non-pilot owners see limited beta, never an OAuth error; the verified line is absent by default.
- **Acceptance:** ENG-638 "done when" (the list exists; the submission is sent or has a named owner). The assessor spend is **Hamed only (Q12)**.

## Order, waves and size

- **Waves.** The coordinator accepted Q9 and Q0 is resolved for WS-16 (2780 `waves.md`): A1–A3 and B1–B2 are Wave 1, behind WS-2 A1–A2 and WS-15 A1 (the Free-card slot); every other layer is Wave 2.
- **Merge order:**
  - A1 → A2 → A3 → A4 → A5 → A6. A5 and A6 wait for WS-11's #3900–#3903 and staff auth.
  - B1 → B2 → B3 → B4. B2 needs WS-5's run hook for Chat completions; terminal completions work without it.
  - C1 → C2 → C3 (C2 needs A3 and B2).
  - D1 → D2 → D3 → D4 (D4 needs WS-7's `learnFromImport`).
  - E1 → E2.
- **Size:** each layer is planned at 18–40 files and 1,200–2,600 additions. `bun run check:patterns` runs the PR-size check before each push; split a layer that projects more than 50 files or 3,000 additions (A1 and C1 are the likeliest; split A1 into contract+platform and UI+mount, C1 into gateway scrub and platform page).
- **Stacks:** five native stacks, each at most 6 layers (A 6, B 4, C 3, D 4, E 2). All share ENG-772; each PR body links the ticket and its stack.
- **Pre-merge decisions:** Q1 before A3 is switched on in production; Q4 and Q17 before C2; Q14 before live invite email; Q15 before the phone resume ships; Q18 before D4; Q19 before E1's scope change.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering free AI credit, chat import, share pages, referrals, and the Gmail connection. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-16 builder (ENG-772), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_growth` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-772 and from that last layer's PR body.

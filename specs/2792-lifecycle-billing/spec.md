# 2792: Lifecycle, plans, billing, usage and Settings consolidation (WS-15)

Status: Draft for Hamed · Ticket: ENG-771 (parent ENG-756) · Program: `specs/2780-studio-v2-program/spec.md` · Flags: `studio_v2` + `studio_v2_lifecycle` · Design: Figma `USFVlYYFZ3WKJBAzFZSceC` sections 77 (3177:121479), 53 (3102:57488), J9 (3102:57404), 81 (3208:183512), Website `Page · Pricing` (3156:118480), Mobile M1 (3210:190593) and M12 (3210:190637)

Builds on: 2726 (paid metal), 2727 (free to paid, ENG-606: #3872, #3888, #3891, #3892), 639-codex-idle-account-switch, 651-ai-usage, 2707 (owned machines), 2773 (WS-2: themes, MCP status, `@matrix-os/client`), 2793 (WS-16: waitlist, starter credit, abuse), 2791 (WS-14: Voice settings).

Decisions applied (design-decisions-log.md, section 81, 2026-12-07): **no trial of any kind; free plan or paid plan only.** Starter is $20 and always on. The waitlist hold is 48 h. 81.7 in Figma is now "Starter active · always on", the confirmation after paying.

## Goal and users

One smooth path from "Start free" to an always-on Matrix computer, with honest usage and one canonical Settings page per topic.

- **New individual developer:** signs up in one tap, runs agents on their own machines for free, or claims a free cloud computer that sleeps.
- **Free owner:** hits the natural upgrade moment (computer asleep) and upgrades to Starter $20 at checkout.
- **Paid owner:** picks Builder (32 GB) or Max (64 GB), sees usage across harnesses and computers, and pools several subscriptions so a limit never stalls an agent.

Platform admin capacity and the waitlist (81.1-81.3) are WS-16's (2793 R-WL, R-ADM). WS-15 provides the swap point and the free admission they plug into.

## Verified current state (origin/main 1b7603845b; code wins over the gap reports)

| Fact | Evidence |
|---|---|
| The free plan is one free **metal** VM in the primary slot; there is no "free cloud computer" product separate from it | `packages/contracts/src/billing-catalog.ts:60-73`, `packages/platform/src/free-tier/free-entitlement.ts:4-31` |
| The free VM sleeps after **60 min** idle; a 6 h guard overrides known busy reasons. Figma and the program say 6 h; the copy says 60 min | `packages/platform/src/substrates/metal-sleeper.ts:37-38`, `free-plan-copy.ts:15-16`; Figma L4.1 3183:123715, 81.6 3209:185657 |
| Free capacity is one **global** cap (`MATRIX_FREE_TIER_MAX_RUNTIMES`) with invite-only admission; no per-region cap, no waitlist table (`waitlisted` is an invite refusal) | `free-tier/config.ts:10-12, 32-33`, `free-tier/provision-free-runtime.ts:184-192` |
| Free metal runs only in EU (Scaleway has no US zones) | spec 2726 non-goals |
| 5 hosted regions (fsn1, nbg1, hel1, ash, hil). Builder/Max today: EU `cpx42` 16 GB / `cpx52` 24 GB, US `cpx31` 8 GB / `cpx41` 16 GB | `billing-catalog.ts:101-138, 142-152` |
| Free owners are refused paid checkout until ENG-606 ships | `billing-routes.ts:280-290, 550, 665`, `free-tier/free-checkout-guard.ts` |
| Card trials exist (3 days; Starter 14 days) behind `MATRIX_CARD_TRIALS_ENABLED` | `billing/checkout-schemas.ts:10-11`, `billing-status-route.ts:98` |
| Account deletion grace is **five days**; Figma L13.3 says 7 | `account-deletion/page.ts:9` |
| Device flow stores no client metadata and has no Deny; poll results are `pending`, `slow_down`, `expired`, `approved` only. Approval uses an explicit bearer token plus a double-submit CSRF check | `db.ts:709-718` (`DeviceCodesTable`), `device-flow.ts:57-61`, `device-approval-page.ts:41-43` |
| Claude and Codex CLIs expose one active account; multi-account lifecycle fails closed. No account pool exists | `gateway/src/ai-providers/DOMAIN.md:25` |
| `system/theme.json` already has an owner route, `GET|PUT /api/settings/theme` (bodyLimit, atomic write, no revision), plus a legacy `GET /api/theme` that uses sync file I/O in the handler | `gateway/src/routes/settings.ts:586-600`, `gateway/src/server/home-utility-routes.ts:123-130`, consumer `shell/src/hooks/useTheme.ts:259,297` |
| Two Appearance pages: Web (background, dock, `DesignPicker`) and Electron (`@matrix-os/ui/appearance` + zoom, persisted in Electron state only). `DesignPicker` is imported only by the web `AppearanceSection` (`OsSessionHost.tsx:21` mentions it in a comment) | `shell/.../sections/AppearanceSection.tsx:11,164`, `desktop/.../sections/AppearanceSection.tsx`, `desktop/src/renderer/src/stores/appearance.ts:50-60` |
| Brand appearance type | `packages/brand/src/themes/preferences.ts:3` (`AppearancePreferences`) |
| Two MCP UIs: Web nests `CustomMcpServersPanel` (405 lines) and `ShellExternalMcpApprovalsSection` in Connect apps; Electron has a separate `mcps` page | `shell/.../IntegrationsSection.tsx:479-480`, `desktop/.../SettingsView.tsx:69,189` |
| No Voice settings page exists; AI usage is per computer only | `gateway/src/ai-usage/routes.ts:32` |
| Web Settings hides Channels, Skills, Security, Cron and Plugins; their render branches remain | `shell/src/components/Settings.tsx:90-97, 415-436` |
| Gateway owner auth helper | `gateway/src/request-principal.ts:170` (`requireRequestPrincipal`) |
| Legacy golden-snapshot profiles | `platform/src/golden-snapshot-activation.ts:17-22` (`LegacyServerProfiles`) |
| ENG-606 base PR #3872 already changes exactly 50 files (the PR limit); #3888 has 2,100 additions | `gh pr view 3872`, `gh pr view 3888` |
| The Website Pricing frame's Free card still says "No Matrix computer" and has an Annual toggle ("save TBC"); it predates the two-part free plan | Figma 3156:118522, 3156:118514 |
| Mobile M1 Sign in & onboarding and M12 Settings, account & billing sections hold only a header (no frames yet) | Figma 3210:190593, 3210:190637 |

## Scope by Figma frame

"Own" = WS-15 builds it. "Compose" = WS-15 owns the page and mounts components another workstream builds. "Mount" = WS-15 lists the page in the Settings registry; the named workstream owns its content. "Unconfirmed" = assigned here but not yet claimed in that workstream's spec (coordinator follow-up, see Q12). Every frame in sections 77, 53, J9 and 81 is listed; "Note /" frames are design notes, covered by their frame.

| Frame (node id) | Owner | Req |
|---|---|---|
| L2.1 Sign up (3182:120976), L2.2 Verify email (3182:121037), L2.3 Sign in (3182:121111), L2.4 Forgot password / link sent (3182:121179) | Own (entry from 3a.1 Welcome and return to 3a.6 are WS-3 R36) | LC-1 |
| L2.5 CLI device approval (3182:121248); consumes 3a.7 (3041:6490), 3a.8 (3062:17936) | Own | LC-2 |
| 17.2 Mobile pairing (3084:33439) | WS-15 platform and Clerk integration; WS-17 desktop dialog and native phone UI | [Phone sign-in](#phone-sign-in-by-qr-frame-172) |
| L3.1 First terminal, first agent (3183:122875) | WS-3/WS-1 (81.4 card WS-16) | — |
| L4.1 Plan and region (3183:123715) | Own; Free-card swap slot used by WS-16 81.1 | LC-3, LC-4, LC-5 |
| L4.2 Checkout (3183:123794) | Own | LC-7 |
| L4.3 Provisioning and default installs (3183:123887) | Own | LC-8 |
| L4.4 Computer ready, three doors (3183:123970) | Own (doors link to WS-7 C1, WS-3 3b.13, WS-9 8.1) | LC-8 |
| L5.1-L5.4 (3184:122504, 3184:123223, 3184:123857, 3184:124525) | WS-3 | — |
| L6.1 (3185:126455) WS-4 · L6.2 (3185:127144) WS-11 · L6.3 (3185:127840) WS-7 · L6.4 (3185:128734) WS-8 · L6.5 (3185:129585) WS-9 · L6.8 (3185:131478) WS-9 | others | — |
| L6.6 AI usage, no usage yet (3185:130225) | Own | LC-16 |
| L6.7 Settings list empty pattern (3185:130865) | Own (pattern); Skills content WS-8 | LC-12 |
| L7.1-L7.3 (3184:125248, 3184:125891, 3184:126741) | WS-3/WS-9 | — |
| L8.1-L8.5 (3186:132999, 3186:133711, 3186:134386, 3186:134455, 3186:134500) | WS-11; L8.3 reuses LC-1 with `?invite=` | — |
| L9.1-L9.4 (3186:134649 … 3186:136510) WS-11 · L10.1-L10.6 (3186:141825 … 3186:145240) WS-3/6/9 · L11.1-L11.3 (3186:145936, 3186:146674, 3186:147457) WS-3 | others | — |
| L12.1-L12.4 (3187:142047, 3187:143014, 3187:143774, 3187:144639) | WS-5 | — |
| L13.1 Sign out (3187:145629) | Own | LC-21 |
| L13.2 Export (3187:146361) | Own | LC-22 |
| L13.3 Delete account (3187:147102) | Own | LC-22 |
| L13.4 Computer full (3187:147766) | Own (dialog, capacity signal); queue is WS-4 | LC-24, LC-10 |
| 81.1 Free at capacity, waitlist (3209:183576), 81.2 You're in (3209:183623), 81.3 Admin capacity (3209:183742) | WS-16 (2793 R-WL-1..8, R-ADM-1..5); WS-15 provides the L4.1 swap slot and the free admission | LC-5 |
| 81.4 (3209:183803), 81.5 (3209:184737), 81.8 (3209:187568) | WS-16 | — |
| 81.6 Asleep: wake or keep it always on (3209:185657) | Own | LC-6 |
| 81.7 Starter active · always on (3209:186550) | Own | LC-6 |
| 81.9 Abuse block (3210:184900) | WS-16 (R-AB-2..4); WS-15 provides the fenced `pauseFreeComputer` / `resumeFreeComputer` | LC-5 |
| 81.10-81.15 (3210:185006, 3210:185972, 3210:186937, 3210:187000, 3210:187690, 3210:188533) | WS-16 | — |
| 81.16 Telegram check-in (3210:189222) | WS-13 / WS-16 | — |
| J9: 5.5 (3063:19360), 5.6 (3063:19903), 5.6b (3079:27581), 34.11 (3148:94294) | Own | LC-18, LC-19 |
| J9: 11.2 (3077:27160), 18.8 (3086:37078) | Own (data, segment, popover); status bar host WS-3 `registerStatusSegment` | LC-17 |
| J9: 11.3 Budgets (3096:50786) | Own | LC-20 |
| J9: 3b.5 (3036:2554) WS-5 · 3f.4 (3046:9966) WS-3 · 17.8 (3086:35034) WS-4 · 29.2 (3135:78286) WS-4 | others | — |
| J9 pointer 11.1 (3181:123610) | Own (old id redirects to 3g.2) | LC-11, LC-16 |
| 53: 3g.1 Agents & providers (3048:9886) | Own (frame layout reference and page host; Provider V3 content stays as is) | LC-11, LC-25 |
| 53: 18.9 nav checklist (3088:38737) | Own | LC-11 |
| 53: 3g.2 AI usage (3077:27602) | Own | LC-16 |
| 53: 3g.13 Appearance (3050:12976); pointers 3181:123622 and 21.1 (3181:123606, section 51) | Compose: page, mode, default view, material, motion, preview, persistence are WS-15; theme gallery, accent and skins are WS-2 (2773 T5, B2, B4); Terminal block is WS-1 | LC-13 |
| 53: 12.1 Core MCP (3077:28359), 3g.19 Server failed (3062:18339), pointer 3g.5 (3181:123618) | Compose: WS-2 `CoreMcpServers` and `McpServerFailureCard` (2773 M5, M6) | LC-14 |
| 53: 12.2 Connector gallery (3077:29007) | Own until reassigned (2773 says WS-8; 2786 does not claim it; Q12) | LC-14 |
| 53: 24.5 Voice (3127:74000), pointers 18.1 (3181:123614) and 3181:123626 | Mount: WS-14 `VoiceSettingsSection` (2791 plan) | LC-15 |
| 53: 3g.15 Account (3050:14426) | Own (WS-16 `ReferralRow` slot) | LC-21 |
| 53: 3g.16 Billing (3050:15183) | Own | LC-9 |
| 53: 3g.18 System (3050:16681) | Own | LC-26 |
| 53 mounts (claimed by the owner's spec): 3g.3 Messaging (3048:11353) WS-13 · 3g.7 Import chats (3049:11861) WS-16 · 14.3 Task sources (3080:30313) WS-11 · 3g.8 Computers (3049:12637) WS-3 · 3g.10 CLI (3049:14058) WS-2 · 3g.17 Organization (3050:15940) WS-11 · 13.1 Orchestration (3079:28244) WS-4 · 17.6 Plugins & hooks (3086:34247) WS-2 · 29.1 (3135:77928), 29.3 (3135:78837) WS-11 · 18.13 Share skills (3088:36456) WS-11 · 18.14 Shared links (3088:36915) WS-11 · 19.1-19.3 (3113:57957, 3113:58316, 3113:58692) WS-1 · 22.1-22.3 (3117:66816, 3117:67210, 3117:67662) WS-2 · 34.13 (3148:95225) WS-6 | Mount | LC-11 |
| 53 mounts (Unconfirmed): 3g.4 Connect apps (3048:12110), 3g.20 (3062:18780), 3g.6 Skills (3049:11140), 3g.12 Installed apps (3049:15592) WS-8 · 3g.9 Schedules (3049:13350) WS-6 · 3g.11 Shortcuts (3049:14827) WS-3 · 3g.14 Identity (3050:13691) WS-7 · 17.1 Notifications (3084:33005) WS-17 · 17.9 Secrets (3086:35283), 28.1 Autonomy (3135:76947), 18.12 Artifacts (3086:38510), 18.15 Session search (3088:37386) WS-4 · 18.10 Computer use (3086:37571), 18.17 Mobile emulator (3088:38285) WS-9 · 18.11 Workspace cleanup (3086:38033) WS-3 · 18.16 Quick commands (3088:37835) WS-1 | Mount | LC-11 |
| Website Pricing (3156:118480) | site repo (ENG-702); in-app parity test here | LC-3 |
| Mobile M1 (3210:190593), M12 (3210:190637) | WS-17 renders; WS-15 supplies contracts. Frames not drawn yet (Q11) | LC-9 |

## Requirements

**Sign-up and sign-in**
- **LC-1** The platform `/sign-up` and `/sign-in` pages (`auth-pages.ts`, Clerk `mountSignUp`/`mountSignIn`) render the L2 card: Google and GitHub one tap; email goes to a 6-digit code; paste fills all six boxes; a wrong code shakes the row and shows "That code didn't match. Try again or resend."; after 5 attempts the code expires and a new one is sent. Sign-in offers a magic link. Reset and magic-link confirmation copy never reveals whether an email exists. `?invite=<token>` locks the email field and returns to `/join/<token>` after verification (WS-11 L8.3). After identify, the platform records one `lifecycle_signup_attributed` event with the first-touch `utm_*` and referring domain (ENG-159). WS-3 opens this flow through `openSignUp({ returnTo })`; `returnTo` is a same-origin path allowlist, never a full URL.
- **LC-2** `matrix login` shows the same user code in the terminal and the browser. The approval page shows the client kind (CLI, Electron Desktop, Native Mobile), the command label, the computer label, the request time and a coarse IP prefix (IPv4 /24, IPv6 /48). **Approve** continues the client; **Deny** makes the next poll return `denied`, and the CLI prints "Sign-in denied." and exits non-zero.

**Plans and the two-part free plan**
- **LC-3** The catalog changes Builder to 32 GB and Max to 64 GB (see Data model). Plan cards in L4.1, 81.6, Billing and Native Mobile (read-only) render from `billing-catalog.ts` only. A parity test checks the in-app catalog against a checked-in copy of the site's pricing values (prices, RAM, agents estimate, hosting). Annual pricing is out of scope until Q10 is answered; the in-app cards are monthly only.
- **LC-4** L4.1 shows Free, Starter, Builder and Max. Free reads: "Shared · sleeps after 6 h idle · starter AI credit", above "your own machines are always free". The starter credit amount comes from WS-16's active campaign, never a literal. The region defaults to `closestMatrixRegionSlug`. A latency figure ("About 18 ms from you") appears only when a bounded client probe measured it (at most 3 probes, 2 s each); otherwise no number. EU is labelled "EU data residency". The Free card offers EU only, labelled "Runs in Europe".
- **LC-5** The Free card is a slot (`FreeOfferSlot`). When `GET /billing/offers` reports `free.state = full | closed`, the slot renders WS-16's `WaitlistCard` (81.1) instead of the card and never an error. Claiming a WS-16 hold calls the existing free admission (`provisionFreeRuntimeForRequest`) and goes straight to L4.3 with no payment step. WS-15 accepts WS-16's optional `capacity` dependency in `provision-free-runtime.ts` (default keeps today's behaviour) and exposes fenced `pauseFreeComputer(ownerId, reason)` / `resumeFreeComputer(ownerId)` through `MetalProvisioner` for the 81.9 abuse pause. Enrolling your own machines and paid plans are never capped.
- **LC-6** When the free computer is asleep, the asleep page and the Studio computer row show 81.6: **Wake** (free, one click) and **Keep it always on**, which goes straight to Checkout (LC-7) with Starter selected ("$20 / month · never sleeps · 4 GB"; the daily AI cap value comes from WS-16). There is no trial. After payment is confirmed, sleep switches off at once on the current free computer, before and during the ENG-606 move, and 81.7 shows "Starter active · always on · renews <date>". Cancelling Starter returns to the free plan at period end and never deletes data.

**Upgrade, checkout and provisioning**
- **LC-7** Adopt the ENG-606 stack unchanged in behaviour (spec 2727: quote, hold, staged target, move, cutover, rollback). The Studio v2 Checkout is one page with card and summary side by side (Stripe Embedded Checkout on web; Electron opens the hosted page in the system browser, see Surface matrix). A failure keeps the form and shows the plain card-declined reason mapped from an allowlist of Stripe decline codes; anything else shows "Payment didn't go through. Try another card." Upgrade calls to action point to Starter first, with Builder and Max one click away. Success goes straight to L4.3.
- **LC-8** L4.3 shows honest steps with time left from `GET /api/journey`: payment confirmed, computer created, installing Matrix (percent), starting terminals, securing the connection. A failing step stops there with Retry and Contact support. Retry never takes payment twice: it reuses the checkout attempt key. Default installs run after ready and never block it. L4.4 offers three doors (Meet your brain → WS-7 C1, Studio → 3b.13, Desktop → 8.1) and appears only after the gateway health check passes.
- **LC-9** Settings → Billing (3g.16) shows three cards: plan (name, price, computer, RAM, renewal date), payment method (brand, last 4, expiry), and invoices (paginated, 12 per page, including AI credit purchases). Card changes and cancellation open the Stripe portal. Native Mobile shows the plan, computer, RAM, renewal date and upgrade progress with no price, purchase link or purchase copy.
- **LC-10** Paid to paid (L13.4 "Upgrade to Max · prorated today"): Stripe subscription update with proration (the old price id is saved in `plan_changes.from_price_id` first), then the existing `POST /vps/:machineId/resize` primitive with `upgrade_disk: false`. Only same-or-larger local disk moves are allowed, checked before shutdown. Downgrades are out of scope; see Risks.

**Settings consolidation**
- **LC-11** One Settings frame in `packages/ui/src/settings/` is used by Web Canvas, Web Desktop, Electron Desktop and Web Mobile. It has a grouped nav on the left, a 720 px column and grouped cards (3g.1 layout), and follows the 18.9 information architecture. Pages register through `registerSettingsPage({ id, group, label, icon, load, badge? })` (the `SettingsSectionRegistry`); this is the name WS-1, WS-2, WS-3, WS-4, WS-6, WS-11, WS-14 and WS-16 already consume. `HIDDEN_SECTION_IDS` is removed: a page is listed only when its owner registers it. Old section ids (`agent`, `providers`, `services`, `mcps`, `ai-usage`, `voice`, `21.1`) redirect to the canonical id. The Settings nav/row/item components (03 Components 3097:52021, 3032:521, 3032:495) are built in `packages/ui/src/settings` (WS-3 2781 assigns them here).
- **LC-12** Every list page with no items keeps its card title and shows the L6.7 empty state (icon, headline, description, one main action) through `SettingsEmptyCard`. Its known users are Skills, MCP servers, Schedules, Shared links and Tokens.
- **LC-13** Appearance (3g.13) is one page. WS-15 owns the page, mode, default view (Studio, Desktop or Canvas, via `/api/os-view-state`), material (Rex on macOS Electron only), motion (reduce or full), zoom (device-local) and the live preview. It mounts WS-2's `ThemeGallery` (themes, contrast-checked, accent override), WS-2's skins row (`views.list`) and WS-1's Terminal block ("Pin a terminal theme"). `system/theme.json` has **one** writer: WS-2's revision-checked `themes.apply` (2773 B2/T4). WS-15 adds `mode`, `material` and `motion` to that document through a WS-2 contract PR and writes them through the same writer with `baseRevision`; it adds no second route. Electron's local state becomes a cache.
- **LC-14** MCP & connectors is one page (12.1). It composes WS-2's `CoreMcpServers` (live status, tool counts, add by URL, approvals: ask before write tools, auto-approve reads, coordinator approvals) and `McpServerFailureCard` (3g.19: one-sentence cause, last 20 redacted log lines, Retry / Edit config / Copy log). WS-15 builds the 12.2 connector gallery (search, category chips, two-column cards with the provider's logo, Connect/Connected with a green hairline) and removes the two legacy MCP UIs. Add-by-URL SSRF validation stays in the gateway route WS-2 owns.
- **LC-15** Voice (24.5) is listed under its canonical id and mounts WS-14's `VoiceSettingsSection`. The old `voice` and 18.1 ids redirect to it. WS-15 builds no Voice controls.

**Usage and the account pool**
- **LC-16** AI usage (3g.2) has filters (All computers / one computer, all harnesses, date range) and Cost, Tokens and Limits tabs. It shows the total, per-harness share with logos (including Antigravity), daily cost, token totals, cost by type and by speed, and the model breakdown. Each computer is queried once per range. An offline computer's share is shown as stale with its last time. Before any run, the page is L6.6 and the status-bar cost segment is hidden.
- **LC-17** `usage.summary` feeds two status-bar segments registered through WS-3 `registerStatusSegment`: today's spend (11.2; the popover shows today vs 30 days, a sparkline, per-harness spend, Matrix AI credit left and Open AI usage) and per-subscription "Used n% · 6d 20h" (18.8; the popover shows per-account 5 h and weekly bars and the next fallback). Values carry `observedAt` and are marked stale after 10 min.
- **LC-18** Account pool (34.11, 5.5) is a card on Agents & providers: several accounts per harness, each with live 5 h and weekly bars, plus Matrix AI credit and API keys. There is one per-harness policy for what happens at a limit (Ask / Switch account, same model / Hand off to another harness) and a drag-ordered fallback list. Reset-check buttons and auto-continue after a reset are included. Personal subscriptions never run on shared team workers. Auto-switch never rotates between two personal consumer subscriptions of the same provider; targets must be team seats, API keys or Matrix AI credit (program risk: provider terms; Q6). WS-4's spawn picker (5.3) reads `accountPool.choices(harness)`.
- **LC-19** When a limit is hit: if the policy is Switch, the session moves at its next turn boundary (never mid-turn) to the next eligible member with the same model and full context. It shows the 5.6 toast with Undo and Choose another, and emits `ai.account.switched`. If no member is left, it emits `ai.account.exhausted` and shows 5.6b once per session with three ways forward plus "Add an account": hand off to another harness, use Matrix AI credit, or wait (auto-continue at the reset). The session pauses after the current step; nothing is lost.
- **LC-20** Budgets (11.3): caps per owner, project and agent per calendar month, a forecast to month end (linear on the trailing 7 days), and an on-cap action (switch account, pause, or ask once). Threshold events fire at 80% and 100%, once each per period.

**Account and system**
- **LC-21** Account (3g.15) shows identity, the sign-in method and devices with client and version and last active, a slot for WS-16's `ReferralRow`, and Delete account as a quiet secondary action. Sign out (L13.1) is reachable from Account and the avatar menu. It lists unsynced items from `GET /api/account/sign-out-readiness` and offers Wait or Sign out anyway, then says what keeps running and lands on 3a.6 (WS-3).
- **LC-22** Export (L13.2) is available on any plan, and for 30 days after a paid plan is cancelled; files on the user's own machines are never part of it. It reuses `account-deletion/export.ts`. Delete account (L13.3) lists what happens to each owned thing, is blocked while WS-11 `orgOwnership.blockingOrgs(actorId)` is non-empty (handover 23.7), and has a grace period whose length is one shared constant (Q4).
- **LC-23** Lifecycle PostHog events, server-side and fire-and-forget through the bounded `OwnerTelemetryCapture` (no private content): `lifecycle_signup_attributed`, `lifecycle_free_offer_viewed`, `lifecycle_free_computer_slept|woke`, `lifecycle_keep_on_clicked`, `lifecycle_checkout_started|failed|succeeded`, `lifecycle_computer_ready`, `lifecycle_plan_changed`, `ai_account_switched`, `ai_account_exhausted`. WS-16 builds the funnel from these (2793 R-FUN-4) and emits its own `matrix_waitlist_*` events.
- **LC-24** At a memory limit, L13.4 shows: plan, sessions and memory used (n of N GB), queue position (WS-4 `spawn.queued`), Upgrade (LC-10), Run on This Mac, Keep queued (with how many are ahead), and Stop an idle session (idle 1 h or more). It never fails the launch.
- **LC-25** Agents & providers (3g.1) is hosted in the shared frame with today's Provider V3 content (`packages/ui/src/agents-providers`): routes table harness → paid through → model → readiness. The account pool card (LC-18) is added to it. Provider V3 stays the only source of harness, account and readiness state.
- **LC-26** System (3g.18) shows desktop and cloud versions side by side, the update channel (`updateChannel` from `/api/system/info`), diagnostics, and the rare heavy actions behind confirmation.
- **LC-27** Keyboard and accessibility: every Settings page and the actions Upgrade, Keep it always on, Wake, Sign out and Export are in ⌘K (WS-3 `registerStudioCommand`). Focus order follows the frames, every icon-only control has a screen-reader label, and contrast meets the WS-2 validator.

## UX rules from the quality bar

- **Perceived latency:** Settings opens to the last section in one frame from cached state; hovering or focusing a nav item prefetches that page's `load()` and data. Plan cards render from the bundled catalog with no network. Skeletons appear only after 150 ms.
- **Optimistic UI:** Appearance applies CSS variables instantly and reconciles with `system/theme.json` by revision. Pool reorder and policy changes apply instantly with `baseRevision`; on a 409 the user's order stays visible with "Changed on another device · Keep mine / Use theirs". Wake shows "Waking…" at once. Payments, plan changes, Keep-on and account deletion are **never** optimistic: they show progress until the server confirms.
- **Coyote time:** removing a pool member or an MCP server has a 5 s Undo. Provisioning and status polls tolerate 800 ms of lost heartbeat before "reconnecting" and 5 s before "offline". "Confirming payment" waits 2 min before offering support.
- **Hitstop:** only on L4.4 "Your Matrix computer is ready", on 81.7 "Starter active", and on plan-upgrade success: a 70 ms settle, then one accent pulse on the computer row. Skipped under reduced motion. Account auto-switch is routine: a quiet toast only.
- **Graceful degradation:** Stripe unavailable → cards stay visible and the button reads "Checkout is unavailable right now". Free full → WS-16 waitlist card. Usage from an offline computer → stale share, not missing. No pool member left → 5.6b. Native Mobile → read-only billing. WS-14 Voice not registered yet → no Voice nav item (never an empty page).
- **Progressive disclosure:** AI usage opens on Cost and 30 d. Pool fallback order and the team-worker rule sit behind "Behavior". Appearance custom palette sits behind "Custom".
- **Information scent:** nav badges show counts (MCP "1 failed", pool "2 of 3 available"). Plan cards show RAM, estimated agents, always-on or sleeps, and region. Billing shows the renewal date. Every usage figure shows its computer and freshness.
- **Liveness:** every lifecycle wait has a deadline and an owner. Checkout settle: 2 min, then support. Provisioning step: 10 min, then the failing step with Retry. Wake: 2 min, then "Still waking · Contact support". Keep-on sleep exemption: applied within 60 s of the payment webhook. Plan-change resize: 3 retries, then support and refund at 2 h. Pool switch decision: 10 s, then 5.6b. Status dots carry `observedAt`.
- **Deadlock freedom:** platform lock order is owner lock → funding advisory lock → row CAS, the same as ENG-606. Gateway pool lock order is pool row (`FOR UPDATE`) → session binding. No Stripe, Hetzner, hostd or provider call happens inside a transaction or lock.
- **Linearizability:** entitlement and plan-change rows have a single writer each with `WHERE revision = :base`. `system/theme.json` has one writer (WS-2 `themes.apply`). Switch events are idempotent on `(session_ref, limit_event_id)`. All surfaces read pool and usage state from one gateway event stream.
- **Vacuously true:** no "$0.00 spent" before any run (L6.6). No "On track" without a cap and spend. No "All accounts available" with zero members. No "Ready" before the health check. No "Starter active" before the payment is confirmed and the sleep exemption is committed. No "Export complete" with zero artifacts. No "All synced" with nothing to sync.

## Data model and contracts

**Catalog (expand → migrate → contract):**
- Expand: add `ccx33` (8 vCPU, 32 GB, 240 GB) and `ccx43` (16 vCPU, 64 GB, 360 GB) to `MatrixMachineProfile.serverType`. Builder and Max resolve to them in all 5 regions. The A1 spike verifies availability per location with `hcloud server-type list` first; a region without them keeps the plan hidden there.
- Move `cpx42`, `cpx52`, `cpx31` and `cpx41` into `LegacyServerProfiles` (`golden-snapshot-activation.ts:17`), so existing machines keep recovery and golden snapshots. Existing machines keep their recorded `server_type`; recovery already uses the stored type.
- Contract (one stable release later): drop legacy types from checkout validation only.
- Metal (2726): Builder and Max guarantee 32 and 64 GiB, which matches.

**Platform Postgres, migration scope `lifecycle` (`packages/platform/src/database/migrations/lifecycle.ts`):**
- `plan_changes(id uuid PK, clerk_user_id, machine_id, from_plan, to_plan, state, stripe_invoice_id, idempotency_key, attempts, generation, revision, created_at, updated_at)`, with a partial unique index on `clerk_user_id` for open states.
- `lifecycle_attribution(clerk_user_id PK, first_touch jsonb ≤ 2 KB, captured_at)`, insert with `ON CONFLICT DO NOTHING`.
- `device_codes` expand: nullable `client_kind`, `client_label`, `client_host_label`, `request_ip_prefix`, `denied_at`. Older hosts ignore them.
- The free sleeper skips a VM whose owner has a confirmed paid entitlement pending the ENG-606 cutover (read from the entitlement row, no new table). `IDLE_SLEEP_AFTER_MS` becomes config `MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES` (default 360, Zod 15-1440); `free-plan-copy.ts` derives its sleep sentence from the same value.
- No waitlist or trial tables: the waitlist is WS-16's (`growth_*`), and there is no trial.

**Gateway owner Postgres (`packages/gateway/src/ai-accounts/repository.ts`, pattern of `ai-usage/history-repository.ts`):**
- `ai_account_pool_members(id uuid, harness, account_ref, kind CHECK IN (personal_subscription, team_seat, api_key, matrix_credit), position, enabled, revision)` with unique `(harness, account_ref)`.
- `ai_account_pool_policy(harness PK, on_limit, auto_continue, revision)`.
- `ai_account_limit_observations(member_id, window, used_pct, resets_at, observed_at)`, one row per member and window, upserted with `ON CONFLICT`.
- `ai_account_switch_events(id, session_ref, limit_event_id, from_member, to_member, model, outcome, decided_at, undone_at)` with unique `(session_ref, limit_event_id)`.
- `ai_usage_budgets(scope, scope_id, cap_micro_usd, on_cap, revision)` and `ai_usage_budget_events(scope, scope_id, period, threshold)` unique, so each threshold fires once.
- Appearance stays the owner config file `system/theme.json` (Principle I), written only by WS-2's writer (temp + rename, revision).

**Zod contracts (`packages/contracts/src/lifecycle/*`, `ai-accounts/*`, `settings/*`):** `FreeOfferSchema` (`open | full | closed | unavailable`), `PlanChangeStatusSchema`, `DeviceApprovalDetailsSchema`, `AppearanceFieldsSchema` (`mode`, `material`, `motion`; merged into WS-2's theme document), `UsageSummarySchema`, `AccountPoolSchema`, `AccountPoolChoicesSchema`, `AccountSwitchEventSchema`, `HarnessLimitSignalSchema` (emitted by WS-4, see Interface gaps), `BudgetSchema`, `SystemCapacitySchema`, `SignOutReadinessSchema` (≤ 50 items). `MatrixBillingStatusSchema` gains an optional `freePlan`, for backward compatibility with old clients.

**Routes (OpenAPI generated by WS-2 from these schemas):**
- Platform: `GET /billing/offers`, `POST /billing/plan-change`, `GET /billing/plan-change/status`, `POST /auth/device/deny`. Extended: `GET /billing/status`, `POST /billing/checkout` (Starter from 81.6 for a free owner once `free-upgrade-enabled`), `GET /api/journey`.
- Gateway: `GET /api/ai-usage/summary`, `GET|PUT /api/ai/accounts/pool`, `GET /api/ai/accounts/pool/choices`, `DELETE /api/ai/accounts/pool/:memberId`, `POST /api/ai/accounts/pool/:memberId/reset-check`, `POST /api/ai/accounts/switches/:eventId/undo`, `GET|PUT /api/ai/budgets`, `GET /api/system/capacity`, `GET /api/account/sign-out-readiness`. No new appearance route (LC-13).

**SDK (`@matrix-os/client`, subpaths owned here):** `billing.status|offers|checkout|portal`, `billing.planChange.start|status`, `account.signOutReadiness|export|deletion.request|cancel`, `settings.appearance.get|update` (client-side composition over WS-2 `themes.active|apply` and `osViewState`), `usage.summary|history`, `accountPool.get|update|remove|resetCheck|choices`, `aiAccounts.switches.undo`, `budgets.get|update`, `system.capacity`.

**Events (gateway stream, WS-2 channel):** `ai.usage.updated`, `ai.account.limit`, `ai.account.switched`, `ai.account.exhausted`, `ai.account.reset`, `budget.threshold`. Platform → client: `lifecycle.free.asleep` (push via WS-17).

## Security architecture

| Route | Caller | Auth | Notes |
|---|---|---|---|
| `/billing/*` owner routes | Signed-in owner | Clerk session; owner from session only | Native Mobile token: GET only |
| `/billing/webhooks/stripe` | Stripe | Signature (existing) | insert-once gate; 2xx only after the write commits |
| `/auth/device/approve`, `/auth/device/deny` | Browser owner | Clerk session bearer + the existing double-submit CSRF check | the user code is compared, never trusted alone; deny rate-limited to 10 per minute per session |
| gateway `/api/ai/*`, `/api/ai-usage/*`, `/api/system/capacity`, `/api/account/*` | Owner | `requireRequestPrincipal` + `runtimeOwnerId` match | 403 for non-owner |
| External agent tokens (WS-2) | Scoped token | `usage:read` read-only; pool and budget writes need `admin` | |

- Every mutating route (DELETE included) has Hono `bodyLimit` (8 KB).
- Strict Zod on params and query at the route boundary: plan and region enums, UUID ids, `harness` enum, a `position` array with a maximum of 16, cents as bounded integers, date ranges ≤ 90 days.
- `returnTo` (LC-1) is a same-origin relative path matched against an allowlist; device metadata strings are ≤ 64 chars and HTML-escaped.
- Reset-check is rate-limited to once per minute per member; plan change allows one open change per owner (partial unique index).
- Stripe refunds and subscription updates carry an idempotency key from `plan_changes.idempotency_key`; every Stripe/Hetzner call has `AbortSignal.timeout(10_000)`.
- Errors are generic codes only (`capacity_unavailable`, `checkout_pending`, `plan_change_in_progress`, `disk_shrink_refused`, `revision_conflict`, `unavailable`). Stripe, Hetzner, hostd, Postgres and provider text is logged server-side only. Client stores allowlist error codes and fall back to a generic message.
- Account switching never exposes credential material. Profile directories are `0700` under `~/.matrix/ai-accounts/<member-id>`, and paths come from the member id only, through `resolveWithinHome`.

### Phone sign-in by QR (frame 17.2)

**WS-17 approved for a9 design, ENG-771 / ENG-773.** A signed-in owner opens **Settings → Computers → Pair your phone**. The phone scans the QR or accepts the displayed code, confirms the account and completes Clerk sign-in. The owner approves on the issuing desktop by entering the six digits displayed on the claiming phone, or cancels the attempt. Pairing grants a personal Clerk session. Organization membership and access to computers continue through existing authorization. The M19 flow for a phone approving a new computer keeps its own code namespace and endpoints.

**Threat model.** Someone who photographs a QR, guesses a code, receives a forwarded screenshot or uses another session of the same owner must not be able to authorize a phone. An intercepted poll, simultaneous scans, a signed-out desktop, and a crash between Clerk redemption and local registration must not create an untracked usable pairing. The platform and Clerk are trusted. A compromised endpoint or a user who knowingly approves the wrong matching phone is outside the guarantee. The QR contains only a versioned, purpose-specific pairing challenge, encoded as data for the native scanner. Show code exposes an independent random manual alias for the same attempt. Neither grants a Matrix session. Open the scanner through the app; send secrets only in TLS POST bodies. Use `no-store`, `no-referrer`, and exclude request/response bodies, QR contents, aliases, tickets and session identifiers from logging, analytics and crash breadcrumbs.

**Proposed platform contract.** Paths below are relative to `/api/auth/phone-pairings`. Persist only the information needed to verify or revoke an attempt. User, approving device and resulting Clerk session identity come from verified credentials. An untrusted display label is never identity.

| Action | Caller and result |
|---|---|
| `POST /` issue | Recently authenticated desktop owner. Enforce existing Clerk reverification, origin/CSRF checks for cookie callers and the same verified desktop session on subsequent approval. Return an opaque attempt ID, random 128-bit QR challenge, 12-character random base32 manual alias and server expiry. Store keyed digests of the secrets. Reissuing on the same approving device cancels its previous pending attempt. |
| `POST /claim` | Signed-out native phone submits exactly one challenge or alias and signs a fresh server nonce with its installation key. Lock the attempt and bind the first successful claimant key. Return the attempt ID and a uniformly random six-digit matching number to that phone. A repeat from that key can resume. Another key cannot replace it. Release no Clerk ticket or identifying account details before desktop approval. |
| `GET /:id`, `POST /:id/approve`, `POST /:id/cancel` | Only the original owner **and** issuing desktop session may inspect or authorize the claim. Show the phone label and prompt the owner to enter the number displayed on the phone. The desktop read omits the expected number. Approval verifies the number, claim version, issuer and current state atomically. One wrong entry cancels the attempt. Desktop logout, session revocation, replacement or expiry prevents further redemption. |
| `POST /:id/redeem` | The approved phone confirms and proves possession of the bound key using a fresh, single-use, action-bound nonce. Under a row lock, recheck state, issuer session and expiry, then consume the attempt before calling Clerk. Mint one Clerk sign-in token for the verified owner. Set `expiresInSeconds` to the smaller of 60 seconds and the remaining attempt lifetime. Return the ticket only to that phone. Native consumes it with Clerk’s ticket strategy and completes Clerk’s required factors. Never override second-factor verification. |
| `POST /:id/complete` | Verify the new phone’s Clerk session and proof from the bound key. Persist the approved installation, owner and exact new Clerk session identity. An idempotent retry returns the same pairing. A client-supplied session ID, the issuer session, or another same-owner session cannot become the revocation target. |
| `GET /`, `DELETE /:pairedDeviceId` | Signed-in owner lists only their paired phones. Remove requires a recently verified owner session and resolves the revocation target from the stored pairing. The notifications device list may supply display metadata; it cannot establish session ownership. Unknown and foreign pairings have identical responses. |

**Scanner and surfaces.** WS-17 owns the shared pairing dialog and list on managed Web Desktop, Web Canvas and Electron, and the signed-out native scanner reached from M1.1 Welcome (`3221:5450`). M1.4 (`3221:5645`) remains the signed-in LC-2 approval screen for CLI/Electron requests. Use the M1.1 sign-in flow for the new phone confirmation. Web Mobile retains ordinary Clerk sign-in. The scanner accepts exactly `MATRIX-PHONE-SIGNIN:1:` followed by the canonical unpadded base64url encoding of 16 random bytes (22 ASCII characters). Reject input longer than 64 characters before parsing, including URLs and deep links. M19 codes direct the signed-out user to sign in and open Computers. Display the manual Crockford base32 alias as `XXXX-XXXX-XXXX`. Normalize ASCII lowercase, spaces and hyphens, then require exactly 12 valid symbols in a dedicated phone-sign-in parser.

**Phone handshake.** Generate one Ed25519 key per native installation using the OS random source. Use unpadded base64url for the 32-byte raw public key and 64-byte signature. Protect the private key in device-only, unlocked OS secure storage; a software key in Expo SecureStore is acceptable. Exclude it from backup and invalidate stale keys on reinstall. This proves app possession without asserting hardware attestation. `POST /challenges` returns a nonce valid for at most 60 seconds. Sign a versioned canonical transcript covering server origin, action, attempt or challenge digest, nonce, key and action-specific body digest. Consume the nonce atomically with the action. Apply anonymous budgets to initial claim challenges; bound status polls have a per-attempt and per-key budget. Return the next status nonce with each poll. Stop polling in the background and obtain a fresh nonce on foreground. Approval reveals the account to the bound phone and requires phone confirmation before redemption.

**Clocks and recovery.** Return `expiresAt` and `expiresInSeconds` from issue and status. Below 15 seconds remaining, refuse new approval and offer **New code**. Before redeem, persist the attempt ID, owner-independent key reference and current step in device-only secure storage. Keep the ticket in memory. An already signed-in phone can retry `complete` with the bound key for ten minutes from the original redemption, even after the code expires. This window grants no additional mint or ticket lifetime. After that, reconcile and revoke any unregistered session. Return `410 pairing_incomplete` for that bound attempt; sign out only the newly paired phone session, clear the local attempt and show “Pairing didn't finish. Make a new code on your computer.” Clerk controls factor selection. Handle the factors advertised to this sign-in (including authenticator, SMS and backup codes when offered); unsupported requirements return to ordinary Clerk sign-in with a recovery action. Activate only a completed Clerk session.

**List and error responses.** `GET /` returns `{ devices: [...] }`. Each row contains an opaque `pairedDeviceId`, sanitized `label`, `platform` (ios or android), `lastActiveAt` (Clerk timestamp or null), `pushEnabled`, `state` (active, removing or remove_failed), and `current` (verified caller session matches that phone). Join push registration by owner and bound installation on the server. Confirm self-removal with “Remove and sign this phone out?” Show “Removing…” until confirmed and “Couldn't remove yet. Matrix keeps trying.” for a retry. Invalid public codes show “That code didn't work. Make a new one on your computer.” Only the bound claimant may see “Cancelled on your computer.” Use `Retry-After` for the throttling countdown. Keep attempts, proof material and tickets out of Expo route parameters, analytics and error reports. Require synthetic-marker checks on the phone as well as the server.

**Limits and failure handling.** Proposed defaults for review are a five-minute absolute lifetime from issue, three issues per approving session and ten per owner in ten minutes, and ten anonymous claim attempts per trusted ingress address in ten minutes. Limit invalid proofs to five per identified attempt and make nonterminal polling at most once every two seconds per party. Enforce shared server-side counters across workers, validate bounded bodies and return a generic `429` with `Retry-After`. Fail closed when the limiter or session verifier is unavailable. Invalid, reclaimed, expired and cancelled public codes share one response. Keep one active claim per attempt; compare state and expiry in the write. Rate and lifetime limits apply equally to both code forms. Purge expired challenges and code digests within 24 hours. Retain reconciliation records until outstanding revocations finish.

**Session binding and revocation.** Persist the mint intent transactionally, perform bounded provider calls outside DB locks, and record the provider token ID before returning its secret. After an ambiguous mint or response loss, burn that attempt. Never mint a second ticket for it. Reconcile or expire the first before allowing replacement. Remove first records a durable revocation intent and denies the paired session on Matrix surfaces, including existing streams and any derived app sessions. Then revoke the exact Clerk session, invalidate any unused ticket and detach that phone’s notification registration. Retry transient provider failures. Repeated Remove returns pending until revocation is confirmed, then succeeds idempotently. Other sessions and installations keep working.

**Producer proof required before enabling issuance.** Clerk documents one-use tickets and separate token/session revocation. Its sign-in token response alone does not identify the resulting session. The WS-15 integration must demonstrate a server-verifiable association with the intended native Clerk client and the exact session, including recovery if the phone disappears after Clerk accepts the ticket and before `complete`. A phone callback, a latest-session guess or a device name is insufficient. Verify against the installed Clerk SDK before treating this contract as implementable. [Create a Clerk sign-in token](https://clerk.com/docs/reference/backend/sign-in-tokens/create-sign-in-token) · [Token fields](https://clerk.com/docs/reference/backend/types/backend-sign-in-token) · [Revoke a sign-in token](https://clerk.com/docs/reference/backend/sign-in-tokens/revoke-sign-in-token) · [Revoke a session](https://clerk.com/docs/reference/backend/sessions/revoke-session)

**Acceptance.** Use disposable PostgreSQL and a local Clerk test double for the route matrix, two-phone claim and redeem races, expiry at the lock boundary, same-owner wrong desktop, replay, throttling, and interruption on each side of mint and completion. Remove must end the paired phone session while the desktop and a second phone stay signed in. Verify redaction using synthetic markers. WS-17 reviews the claim/confirmation sequence, scanner payload and recovery UX before building layer a9. WS-15 owns the provider proof and mounts the feature behind the lifecycle rollout only after these checks pass.

### Matrix-hosted Headscale for approved compute nodes (ENG-771, ENG-781)

The default private network for lightweight compute nodes is Matrix-hosted Headscale. The owner sees the software to be installed and the network to be joined, then explicitly confirms on the node or uses the scripted installer's `--yes`. Device policy can forbid this step. “Use my own Tailscale” and SSH stay available. An active system tailnet continues to take precedence. Approval records the selected network mode. Existing enrollments without managed-network consent cannot request a managed key. [Decision and client responsibilities](../../../studio-v2-swarm/requests/matrix-node-to-ws1-ws2-ws15-stack2-contracts.md#5-user-space-tailscale-ws-15-reach-ws-2-installer)

**Who can receive a key.** The approval page, QR and public device-code poll return no private network credentials. The ready poll can advertise the configured HTTPS login origin. After local confirmation the node calls `POST /api/compute-nodes/network/key` with an empty JSON object and the existing signed-node headers. The signature covers this exact path and body. Platform verifies time, nonce, Ed25519 key, owner, node and current enrollment revision against durable state. The signed request must correspond to an active, approved, managed-network enrollment. The response is `{loginServer, authKey, expiresAt}` over TLS with `Cache-Control: no-store`. The client feeds the secret to the local daemon by stdin or a private transient file and discards it immediately. Configuration, argv, event streams, response tracing, proxy logs, telemetry and exceptions must exclude it. [Signed request format](../../../studio-v2-swarm/requests/matrix-node-to-ws15-compute-node-wire.md#3-signed-node-requests-heartbeat-delete-apicompute-nodesself)

**Isolation.** Map each personal owner to a distinct immutable Headscale user ID, with uniqueness enforced in both directions. Use an opaque platform-generated name. A shared control plane serves these namespaces. Apply an explicit default-deny policy permitting user-owned nodes to reach only their own user's nodes, using `autogroup:member` to `autogroup:self:*`. Issue untagged keys. Disable route auto-approval, exit nodes and alternate registration methods on this service. Validate the effective policy at startup and before issuance. A missing, permissive or unfamiliar policy disables issuance. Verify the policy against two same-owner nodes and a third node owned by someone else, in both directions. [Headscale ACL semantics](https://headscale.net/0.28.0/ref/acls/)

**Limits and delivery.** Use a maximum two-minute key lifetime and a non-reusable key. Cap requests at 10/minute per trusted source and five issuance attempts per owner per ten minutes across platform workers. Limit each node to one outstanding key. Enforce the node and owner limits in Postgres, independently of source IP. The request body is limited to 4 KiB. Bound control-plane calls to five seconds and reject redirects. The admin endpoint and login origin are server configuration. The admin token is a server secret. Use the existing lifecycle flag and installed capability for rollout. A disabled flag stops new keys while removal and reconciliation continue.

**Concurrency and removal.** Claim an issuance attempt under the owner and node locks with a unique enrollment/revision binding before calling Headscale. Persist its key ID, user ID and expiry before releasing the raw key. Recheck the revision and removal state at delivery. An ambiguous timeout or lost response retains the reservation through expiry. Never retry a create blindly. An unpublished key can expire unused. An issued key is a bearer credential until redemption or expiry, so the platform delivers it only on the signed channel. Resolve a joined node from Headscale's server-reported user and pre-auth key IDs. A client-supplied hostname, IP or node ID cannot select the revocation target.

Owner removal and signed self-removal transactionally retire the Matrix node, disable new work and enqueue cleanup. A bounded, restartable worker expires any unused key by ID and removes the matching joined node. It checks for a registration racing key expiry, keeps retrying during controller outages and treats an already-absent confirmed target as removed. Only report completed network removal after controller confirmation. Preserve the tombstone while work is outstanding. Do not delete the namespace or affect siblings. Store only provider IDs, timestamps, state and coarse failure class. [Key API](https://github.com/juanfont/headscale/blob/v0.28.0/proto/headscale/v1/preauthkey.proto) · [Node binding API](https://github.com/juanfont/headscale/blob/v0.28.0/proto/headscale/v1/node.proto)

**Sizing and cost.** Planning estimate for a single EU coordination-only host is 2 shared vCPU, 4 GB RAM and 40 GB local disk. Budget roughly €6–10/month before tax for the VM, public IPv4 and backups. DERP relay capacity, high availability and production load testing are separate. Measure memory, peer-map propagation, enrollment latency and restore time before selecting production capacity. This is a budget estimate, with provisioning subject to Hamed's separate spend decision. [Instance size](https://www.hetzner.com/de/news/new-cloud-plans/) · [Published regional prices](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/)

**Qualification.** Use a disposable local controller or an injected fake admin transport and isolated Postgres schemas. Cover simultaneous issuance, lost replies, policy drift, misleading upstream errors containing a synthetic key, expiry, consent, bearer-only callers, cross-owner access, two same-owner siblings, removal during issuance and cleanup after restart. Before activation verify real packet isolation and revocation on a local pinned controller. Publish the end-user network choices, confirmation and removal behavior in the site docs.

## Integration wiring

- **Startup:** `loadLifecycleConfig(env)` (Zod) runs in `platform-startup.ts`. Workers run only when `PLATFORM_ROLE=worker`: the plan-change runner (15 s, leased) and the Keep-on sleep-exemption reconciler (60 s). They are registered with `createPlatformStartupWorkerCleanup` and start after migrations and the Stripe, Clerk and hostd clients. The gateway mounts the `ai-accounts`, usage-summary, capacity and sign-out-readiness routes in `server.ts` with one additive line (a `registerLifecycleRoutes` composer, because `server.ts` has ~30 lines of headroom).
- **Flags:** `studio_v2` AND `studio_v2_lifecycle` gate all new UI. Sub-switches through `resolveRuntimeSwitch`, failing closed: `free-upgrade-enabled` (ENG-606), `plan-change`, `account-pool-autoswitch`. Rollback is a flag flip; workers keep finishing work already in flight.
- **Consumes:**
  - WS-2: `@matrix-os/client` core, OpenAPI generator, `computers.list`, `themes.active|apply` and `ThemeGallery`, `views.list` and the skins row, `CoreMcpServers` and `McpServerFailureCard`, scoped tokens, event channel.
  - WS-3: `registerStatusSegment`, `registerStudioCommand`, `useStudioComputers`, the Settings window entry point, the 3a.6 signed-out state.
  - WS-4: `spawn.queued`, `session.turnBoundary`, `HarnessLimitSignal` emission, the session pause API (see Interface gaps).
  - WS-5: chat turn boundary and the `ChatComposer` toast host.
  - WS-11: `orgOwnership.blockingOrgs(actorId)`, the `?invite=` code check.
  - WS-14: `VoiceSettingsSection`.
  - WS-16: `WaitlistCard` and the `capacity` admission dependency, the active starter campaign (credit amount), the Starter daily-cap value, `ReferralRow`.
  - WS-17: push for `lifecycle.free.asleep`; Native Mobile screens for M1/M12.
- **Produces:** `registerSettingsPage` and `SettingsEmptyCard`, `openSignUp({ returnTo })`, `FreeOfferSlot`, `provisionFreeRuntimeForRequest` with the optional `capacity` dependency, `pauseFreeComputer`/`resumeFreeComputer`, `UsageSummary` and the status-bar segments, `AccountPool`, `accountPool.choices(harness)`, `AccountSwitchEvent`, `resolveHarnessAccountEnv(memberId)` for WS-4/5 spawners, `SystemCapacity`, `billing.*` SDK methods, sleep/wake/checkout events (LC-23).

**Interface gaps (must be agreed before the dependent layer starts):**

| Interface | Needed by | Status |
|---|---|---|
| WS-4 `HarnessLimitSignal`, `session.turnBoundary`, pause API, `spawn.queued` | E4, E5, E6, F1 | Not in 2782 "Produces". WS-15 defines `HarnessLimitSignalSchema`; WS-4 emits it. Coordinator to add to 2782 |
| WS-2 theme document fields `mode`, `material`, `motion` | D2 | WS-15 contract PR into WS-2 |
| WS-16 `capacity` dependency and `WaitlistCard` | A1 slot | 2793 A1 consumes the slot; agreed shape `FreeOfferSlot` |
| WS-11 `billing.quoteComputers`, `billing.organizationAccount`, `billing.setOrganizationPayer`, `usage.orgRoi` | WS-11 B/C stacks | Requested by 2789; not in WS-15 scope until Q13 |
| WS-8 "Matrix-absorbed spend policy" for the scrub budget; migrating `get-started/app-gallery-step.tsx` to `client.store` | WS-8 | Requested by 2786; not in WS-15 scope until Q13 |

## Failure modes

| Failure | Handling |
|---|---|
| Stripe timeout (10 s) | checkout button returns to idle with a generic retry; the attempt key stays the same |
| Webhook delayed | "Confirming payment" with the existing settling-attempt check; support after 2 min |
| Keep-on paid, ENG-606 move not finished | sleep is off from payment confirmation; the reconciler re-applies the exemption every 60 s; a rollback (2727) keeps sleep off until the subscription ends |
| Wake fails | "Still waking" after 2 min with Contact support; the sleeper's existing wake retry continues |
| Plan change: Stripe paid, resize fails | 3 retries with the idempotency key, then support; the entitlement stays on the old plan until the resize is confirmed. At 2 h the reconciler reverts in two idempotent steps (`plan_changes.state`: `resize_failed → price_reverted → refunded`): first it sets the subscription item back to the old price saved in `plan_changes.from_price_id` with `proration_behavior: "none"` (no new invoice, no charge; key `<idempotency_key>:revert`), then it refunds the upgrade's proration invoice (key `<idempotency_key>:refund`). Each step is retried until Stripe confirms it, so renewal bills the old plan |
| Plan change runner crash | leased row; the next worker resumes from `state` and `generation` |
| Limit signal during a turn | queued; decided at the turn boundary; 10 s decision deadline → 5.6b |
| Switch target's login revoked | skip the member, mark it `unavailable`, try the next |
| Offline computer during usage aggregation | 5 s per-computer timeout; stale share shown |
| `theme.json` written by two devices | revision 409 from WS-2's writer; UI keeps the local choice with Keep mine / Use theirs |
| Gateway restart mid-switch | `ai_account_switch_events` row is the source of truth; replay is idempotent |
| Gateway shutdown | pending limit decisions are persisted as `deferred` and resumed on boot; timers cleared; event subscribers drained before the pool repository closes |
| Reconnect | event stream resumes from cursor; pool and usage refetch on `resync` |

## Resource management

- Pool: at most 8 members per harness and 16 overall. Switch events are kept 90 days or 10,000 rows (daily sweep). Limit observations: one row per member and window.
- Pending limit decisions: an in-memory map capped at 256 sessions with a 10 s TTL, swept every 5 s and drained on shutdown.
- Usage aggregation: at most 32 computers per query, a 5 s timeout each, and an in-memory LRU of 64 summaries with a 60 s TTL, swept every minute and cleared on shutdown.
- Free metal: a 6 h idle threshold keeps more free VMs awake (8 GiB reserved each); WS-16's capacity gate accounts for awake VMs.
- Invoices: paginated at 12. Sign-out readiness: at most 50 items. Device codes: the existing 10 min expiry sweep.
- Account profile directories are deleted with their member (`lstat`, symlinks skipped).

## Performance budgets (CI, lane `studio-v2-perf`)

| Budget | Measure |
|---|---|
| Settings open and section switch < 100 ms warm; input to paint < 50 ms | Playwright Event Timing in `tests/e2e/studio-v2/lifecycle/perf/settings.perf.spec.ts`, Web Desktop and Electron |
| AI usage page with 90 days and 50k events renders < 100 ms after data | Vitest bench on the shared derivation + Playwright mark |
| Plan cards paint with no network | Playwright with network offline: the cards render |
| Status-bar usage segment: no layout shift | CLS = 0 over a 30 s run |
| Pool decision < 2 s p95 from limit signal | gateway integration test with fake clock |
| Appearance change applied < 1 frame | Playwright: CSS variable changed before the next rAF |
| Wake click to "Waking…" < 1 frame | Playwright Event Timing |

A regression fails the PR.

## Surface matrix

| Surface | Lifecycle (L2-L4, 81.6-81.7) | Billing | Settings pages | Usage and pool |
|---|---|---|---|---|
| Web Canvas | pass | pass | pass | pass |
| Web Desktop | pass | pass | pass | pass |
| Electron Desktop | pass; Checkout opens the hosted page in the system browser (**exception:** Stripe Embedded Checkout is not loaded inside the Electron renderer under the gateway-scoped CSP) | pass | pass (Rex material only here, on macOS) | pass |
| Web Mobile | pass (single-column cards) | pass | pass | pass |
| Native Mobile | sign-in/sign-up through the existing native Clerk screens; Wake works; Keep-on shows plan status only (**exception:** App Store 3.1.3(f), `docs/dev/mobile-shell.md`) | **exception:** read-only, no price or purchase (same rule) | Appearance mode only (**exception:** themes/skins style Desktop chrome that Native Mobile does not have) | read-only summary and pool status (**exception:** pool edits need the harness login on the computer) |

Native Mobile frames (M1, M12) are not drawn yet (Q11); until then the human Figma check is waived for Native Mobile and the device capture is compared with 3g.16.

## Acceptance: journey e2e tests (`tests/e2e/studio-v2/lifecycle/`)

| Test | Frames | Surfaces |
|---|---|---|
| `signup-email-code.spec.ts`: sign up, wrong code, resend, verified | L2.1, L2.2 | Web Desktop, Electron |
| `signin-magic-link-reset.spec.ts` | L2.3, L2.4 | Web Desktop, Web Mobile |
| `cli-device-approve-deny.spec.ts`: real `matrix login` against a preview platform | L2.5, 3a.8 | Web Desktop + CLI |
| `free-claim-to-ready.spec.ts` | L4.1, L4.3, L4.4 | Web Desktop, Electron |
| `free-full-slot.spec.ts`: a full region swaps the Free card for WS-16's card | L4.1, 81.1 | Web Desktop |
| `asleep-wake-keep-on.spec.ts`: wake; Keep-on → Starter checkout → 81.7, sleep off before cutover | 81.6, 81.7, L4.2 | Web Desktop, Electron; Native Mobile wake only (device capture) |
| `free-to-starter-upgrade.spec.ts`: Stripe test mode, staging | L4.1, L4.2, L4.3, 3g.16 | Web Desktop, Electron; Native Mobile read-only (jest + device capture) |
| `builder-to-max.spec.ts` | L13.4, LC-10 | Web Desktop |
| `settings-canonical-pages.spec.ts`: Agents & providers, Appearance, AI usage, MCP, Voice mount, System, redirects | 3g.1, 3g.13, 3g.2, 12.1, 12.2, 3g.19, 24.5, 3g.18, pointers | Web Canvas, Web Desktop, Electron, Web Mobile |
| `ai-usage-empty-and-all-computers.spec.ts` | L6.6, 3g.2, 11.2, 18.8 | Web Desktop, Electron |
| `account-pool-switch.spec.ts`: fake harness hits limit → switch, Undo; all out → 5.6b, wait → auto-continue | 34.11, 5.5, 5.6, 5.6b | Web Desktop, Electron |
| `budgets.spec.ts` | 11.3 | Web Desktop |
| `account-signout-export-delete.spec.ts` | 3g.15, L13.1, L13.2, L13.3 | Web Desktop, Electron |
| `computer-full-queue.spec.ts` | L13.4 | Electron |

Each test names its starting state, action, durable outcome and failure path (`docs/dev/testing-effectiveness.md`), uses the real platform/gateway boundary (fakes only for Stripe test mode, the harness and the clock), and asserts at least one executed step. Required lanes fail on zero collection.

## Observability and the zero-bug policy

- PostHog events per LC-23 and error tracking per route group. A WS-15 SLO dashboard: checkout success rate, time from payment to ready (p50/p90), wake success within 2 min, pool decisions within 2 s, Settings switch p95.
- A bug found in the dev build is fixed within 2 days (high) or 7 days (low), or marked won't-fix with a reason. With an open high bug, WS-15 takes no new feature layer.

## Dead code removed

- Web `AppearanceSection.tsx` and `ThemeSettings.tsx`, plus Electron `AppearanceSection.tsx` → shared page (D2). `DesignPicker.tsx` and `GET /api/theme` are deleted by WS-2 (2773 B4, B2), not here.
- Web `CustomMcpServersPanel.tsx` and the `ShellExternalMcpApprovalsSection` mount in `IntegrationsSection.tsx:479-480`, and Electron `McpServersSection.tsx` / `ExternalMcpApprovalsSection.tsx` → shared MCP page (D4).
- `HIDDEN_SECTION_IDS` and its hidden render branches (`Settings.tsx:90-97, 415-436`). `SecuritySection` is deleted if no owner registers it by the end of Wave 2; `ChannelsSection` is WS-13's and is deleted in 2795 D5 (unreachable since the paid beta).
- Card trials, now decided (no trial of any kind): `MATRIX_CARD_TRIALS_ENABLED`, `trial-policy.ts`, `checkout-schemas.ts:10-11` and the trial branches in `billing-status-route.ts`. Removed in the contract phase, after a query shows no active card trial; entitlement trial columns stay for history.
- Contract phase, one stable release after `free-upgrade-enabled` is on for everyone: `MATRIX_FREE_UPGRADE_UNAVAILABLE`, `FREE_UPGRADE_UNAVAILABLE_RESPONSE`, the refusal branches at `billing-routes.ts:280-290, 550, 665`, and `FREE_PLAN_COPY.morePlans` with its uses in `FreePlanBillingPanel.tsx` and mobile `billing.tsx`.
- Retired shapes in `EU_/US_MACHINE_SHAPES` (moved to legacy profiles).
- Candidate awaiting WS-16: `MATRIX_FREE_AI_CREDIT_UNAVAILABLE` / `FreeAiCreditUnavailableError`.

## Risks and open questions for Hamed

1. **Q1 Sleep threshold.** Figma and your decision say "sleeps after 6 h idle"; the code sleeps at 60 min with a 6 h busy guard. Default here: 6 h idle, configurable. Waking free VMs for 6 h raises metal reservation (8 GiB each). Confirm, or keep 60 min.
2. **Q2 Free region.** Free computers are EU metal only. US users get an EU free computer labelled "Runs in Europe". Acceptable?
3. **Q3 Keep-on before the move.** 81.7 says sleep switches off "at once" after payment. ENG-606 moves the owner to a paid target later. Default: sleep turns off on the free computer at payment confirmation and stays off until cutover. Confirm.
4. **Q4 Deletion grace.** The code has 5 days, Figma has 7. Default: 7. Confirm.
5. **Q5 Builder/Max hardware.** CCX33/CCX43 have dedicated vCPU. Hetzner cost per machine is roughly 2-3x the current CPX shapes, so the $100/$200 margin shrinks; existing EU Builder/Max owners keep larger disks and smaller RAM (no in-place move because local disks cannot shrink). Offer them a scheduled move later?
6. **Q6 Account pool terms.** Auto-switch targets are limited to team seats, API keys and Matrix AI credit (program risk). Figma 5.6 shows personal Max → personal Pro. Confirm the narrower rule.
7. **Q7 Pool context carry-over.** Claude stores sessions under its config directory, so "same model, full context" across profiles needs a transcript copy. This is a spike in stack E. If it fails, the switch falls back to a summary handoff, and the toast says so.
8. **Q8 Waitlist ownership.** The program table lists ENG-701 under WS-15, but 2793 (WS-16) specifies 81.1-81.3 in full. Default here: WS-16 owns the waitlist and admin page; WS-15 owns the slot and the admission. Confirm with the coordinator.
9. **Q9 ENG-159 split.** This spec emits attribution and lifecycle events; WS-16 owns the dashboard. Confirm with the coordinator.
10. **Q10 Pricing page.** The site's Free card still says "No Matrix computer", it has an Annual toggle ("save TBC"), and Starter reads "~1-2 agents" on the cards but "~1 agent" in its own explainer and L4.1. Default: in-app is monthly only and says "about 1-2 agents"; ENG-702 updates the site Free card. Confirm, and say whether annual billing is in scope.
11. **Q11 Native Mobile frames.** M1 and M12 are empty. Native Mobile billing ships from 3g.16 plus the read-only rule until they are drawn. OK?
12. **Q12 Settings page owners.** 12.2 Connector gallery has no claimed owner (WS-15 builds it by default), and 16 mounted pages are assigned but not yet claimed in their owners' specs (table above). The coordinator confirms or reassigns.
13. **Q13 Extra asks from other workstreams.** WS-11 asks WS-15 for org billing (`billing.organizationAccount`, payer, FDE re-billing, `usage.orgRoi`); WS-8 asks for a Matrix-absorbed spend policy. Default: out of WS-15 scope for Studio v2 launch. Confirm.
14. **Risk:** the ENG-606 stack (#3872-#3892) has been unreviewed since 1 Dec and conflicts with main; restacking it is on the Wave 1 critical path for "upgrade to Starter", and #3872 is at the 50-file limit.
15. **Risk:** three Settings pages were specified twice (Appearance and MCP with WS-2, Voice with WS-14). This spec now composes their components; a missed coordination would ship duplicate pages.


## Subscription usage across an owner's computers

Settings shows the windows reported for each authenticated account, including Claude five-hour, weekly and per-model allowances, Codex app-server windows and Gemini CLI model quotas. The selected computer reads its own provider. A collector sends only its authenticated account reference, window identifier, usage in basis points, reset time and observation time to the owner's gateway. The gateway retains the freshest observation per account and window. A missing window stays unknown. Credit amounts require a provider-reported unit. Legacy Provider Settings clients keep their existing summary, and an owner client requests detailed windows explicitly.

Existing logins can be adopted on the computer where they already exist. The encrypted owner vault records each credential's allowed distribution. Claude setup tokens can be shared for use by the Claude binary. Codex requires a device sign-in on each computer. For Gemini, a designated computer refreshes the credential and shares only short-lived access. Raw usage responses and credentials stay outside the usage feed.

Automatic account switching defaults to off for each provider. When the owner enables it and selects an order, crossing 90% in a five-hour or weekly window or encountering a limit error can select the next eligible account for new work. A running session keeps its account. The owner can explicitly resume on a different account.

## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Ownership:** `auth-page-free-plan.ts` is WS-15's (WS-16 adds one `WaitlistCard` mount line); `free-tier/funded-policy.ts` is WS-16's; `ChannelsSection.tsx` and `ChannelCard.tsx` are WS-13's (deleted in 2795 D5), so D5 deletes only `SecuritySection` if unregistered; `apps/mobile/app/settings-detail/{billing,delete-account}.tsx` stay WS-15's (WS-17 links to them).
- **Interface gaps closed:** WS-4 now produces `HarnessLimitSignal`, `session.turnBoundary`, `spawn.queued` and `agents.sessions.pause|resume` (2782 A6); WS-11 builds `billing.quoteComputers`, `billing.organizationAccount`, `billing.setOrganizationPayer` and `usage.orgRoi` with WS-15 review (so Q13 is answered for org billing; FDE re-billing scope is open question 25); WS-16's credit event is `growth.credit`.
- **Renamed (consumed):** WS-2 `themes.get` → `themes.active`.
- **Added to Produces:** an optional `attribution { kind, id }` field on ai-usage records for WS-13 B6 per-requester Slack spend.
- **Waves:** C4 ships an interim org-owner check behind `orgOwnership.blockingOrgs`'s signature until WS-11 A1 lands in Wave 2.
- **Coordinator answers:** Q8 waitlist ownership = WS-16 (LC-5 already says so); Q9 ENG-159 split confirmed (WS-15 emits lifecycle events, WS-16 owns the funnel); Q12 WS-15 builds 12.2 and the other Settings mounts stay with their assigned workstreams.
- **Moved to Hamed:** Q1 (already decided by the program: 6 h), Q2, Q3, Q4, Q5, Q6, Q10, Q11 (open questions 17–20, 22, 27, 27a, 27b, 52).

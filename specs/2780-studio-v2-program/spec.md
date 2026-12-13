# 2780: Studio v2 program (the launch)

Status: Draft · Owner: Hamed · Ticket: ENG-756 · Design: Figma `USFVlYYFZ3WKJBAzFZSceC` (Studio, Website, Mobile pages)

## Goal

Ship Matrix as the best place to run a swarm of agents across all your computers, for individuals first and then teams. "Studio v2" is the launch. Everything in the Figma file must work end to end in a dev build:

- gateway
- Electron Desktop
- Web Desktop, Web Canvas and Web Mobile
- Native Mobile

## Decisions (2026-12-07, Hamed)

- Scope: everything in Figma, including full mobile. Studio v2 replaces the Dec 15 GTM launch as the launch.
- Integration: land on `main` behind `studio_v2`, plus one flag per workstream. The dev build is `main` with the flags on. There is no long-lived integration branch.
- Free plan has two parts:
  - bring your own machines, always free;
  - a free Matrix cloud computer that sleeps after 6 h idle, with starter credit.
- Plans: Starter $20, Builder $100 (32 GB), Max $200 (64 GB). Builder and Max machine shapes change in `packages/contracts/src/billing-catalog.ts`.
- Slack: store only messages sent to Matrix. Spec 540 and the Company Brain stack are amended to match.
- WhatsApp: the rabbit launches for EU/EEA numbers first, behind a kill switch. Telegram is the fallback everywhere.
- Routed browser: Electron only. Web streams the remote browser instead; this is a recorded parity exception.
- Matrix Store:
  - free apps only in v1;
  - automated checks on every listing, plus human review for public apps on first publish;
  - the privacy scrub runs on the creator's computer, using Matrix AI for free;
  - org default: low-risk apps install instantly; broad scopes need admin approval.
- Discover lives under the Team rail. Each programme hatches its own interviewer rabbit. Names are hidden by default. Voice is provider-agnostic.
- Deferred: only the trusted third-party in-process plugin tier.
- Dead code: each workstream deletes the dead code in its own area (see the audit in `linear-coverage.md` and the program notes).

All design decisions are in `design-decisions-log.md`. The quality bar every PR must meet is in `quality-bar.md`.

The December 11 V1 sidebar, terminal, chat, computer, space and project journey follows the [approved prototype and implementation slices](v1-sidebar-implementation.md).

## Workstreams

Each workstream owns its files, has its own flag and its own spec, and ships as native stacks of at most 6 layers. The Spec column is the real folder. Canonical interface names are in `interfaces.md`, path ownership in `ownership.md`, the per-layer schedule in `waves.md`, and the decisions waiting on Hamed in `open-questions.md`.

| WS | Ticket | Name | Spec | Owns (packages/paths) | Existing tickets to link |
|---|---|---|---|---|---|
| 1 | ENG-757 | Terminal engine (herdr-core) + terminal themes/import | `specs/2772-herdr-core-terminals` | terminal-runtime, herdr-core client, gateway terminal routes, host bundle units | ENG-741, ENG-739, ENG-742, ENG-653 |
| 2 | ENG-758 | Client SDK, OpenAPI, scoped tokens, MCP, CLI parity, view/theme registry | `specs/2773-views-and-themes` | contracts (api), `packages/client` (new), gateway API/token/MCP routes, sync-client CLI | ENG-635, ENG-643 |
| 3 | ENG-759 | Studio shell: rail, two-pane computers sidebar, multi-computer store, tabs, `packages/ui` design system, account-free first run | `specs/2781-studio-shell` (builds on 2770) | `packages/ui` studio/*, desktop renderer studio + stores, shell studio | ENG-732, ENG-733, ENG-736 |
| 4 | ENG-760 | Agents: inbox, race, spawning and orchestration, wait graph, swarm mission control (board, fleet, Move, standing rules), agent pages and the block model | `specs/2782-agents-orchestration` (+ `mission-control.md`, `block-model.md`, `capacity-and-job-computers.md`) | gateway agents/inbox/race/spawn, ui agents | ENG-743, ENG-363 |
| 5 | ENG-761 | Chat parity + memory controls | `specs/2783-chat-and-memory` | gateway chat, kernel memory, ui chat | ENG-559, ENG-211, ENG-714, ENG-755 |
| 6 | ENG-762 | Rabbits (life-sim, hatch, warrens, routines) + mascot assets | `specs/2784-rabbits` | contracts rabbits, gateway rabbits, ui rabbits | ENG-612 |
| 7 | ENG-763 | Brain (personal + company), personal apps, Her onboarding | `specs/2785-brain` | gateway brain, kernel index, home/apps personal apps | ENG-276, ENG-164, ENG-369 |
| 8 | ENG-764 | Matrix Store (browse, install with integrations, publish with privacy scrub, review, org store) | `specs/2786-matrix-store` | platform store, gateway store, home/apps/app-gallery | ENG-157 |
| 9 | ENG-765 | Desktop, Canvas, Files, folders, context menus, Browser (routed + streamed), agent browser use for every actor (`browser-use.md`, consumed by WS-4/5/6/14/17) | `specs/2787-desktop-files-browser` (+ `browser-use.md`) | ui desktop/files/browser, desktop main browser-router, gateway files, shared-browser broker runs | ENG-573 |
| 10 | ENG-766 | Office, Mail, Calendar (from the shipped apps) | `specs/2788-office-mail-calendar` | home/apps docs/sheets/mail/calendar, _shared/office-* | ENG-334, ENG-604, ENG-667, ENG-620 |
| 11 | ENG-767 | Team, org, invites, sharing, FDE fleets, internal tools | `specs/2789-team-org-sharing` | platform org/fleet, gateway sharing, ui team | ENG-29, ENG-623 |
| 12 | ENG-768 | Discover & automate (port of finna-discovery) | `specs/2790-discover-automate` | platform discovery, gateway discovery, ui discovery | new |
| 13 | ENG-769 | Messaging: Slack routes, WhatsApp, Telegram, bridge revival | `specs/2795-messaging-v2` (amends 540, 546; bridge spec 2701) | gateway slack/whatsapp/telegram, platform bridge | ENG-535, ENG-85, ENG-746–754 |
| 14 | ENG-770 | Voice ("Her") + rabbit overlay | `specs/2791-voice-overlay` | gateway voice/speech, ui overlay, desktop main speech | ENG-125, ENG-274 |
| 15 | ENG-771 | Lifecycle: signup, onboarding, billing, plans, usage, account pool, Settings consolidation | `specs/2792-lifecycle-billing` | platform billing/onboarding, contracts billing-catalog, ui settings | ENG-606, ENG-701, ENG-159 |
| 16 | ENG-772 | Launch & growth: activation event, funnel, credit caps, chat import, share page + referral, Gmail | `specs/2793-launch-growth` | platform growth, gateway imports, integrations gmail | ENG-704, ENG-275, ENG-640, ENG-208, ENG-637, ENG-638 |
| 17 | ENG-773 | Mobile (Native + Web Mobile), widgets, push, Live Activities | `specs/2794-mobile` | apps/mobile, shell mobile | ENG-703 |
| 18 (proposed) | ENG-780 | Academy (Matrix Education): skill profile from AI Insights + Matrix usage, tracks on your own projects with a rabbit tutor, certificates; Academy for teams (aggregate, 5+); workshops and education plans | `specs/2796-education` | contracts academy, gateway academy, platform academy, client academy, ui academy, home/system/academy | ENG-440, ENG-500, ENG-494, ENG-621 |
| — | ENG-702 | Website (separate repo FinnaAI/matrix-os-site) | — | site repo | ENG-702 |

## Waves

- **Wave 0 (contracts and foundations, days 1–3):**
  - ENG-635 App OS stack #3948–#3953 merged first (every SDK and scope sits on its registry).
  - WS-2 A1–A2: contracts, OpenAPI, flags, the `@matrix-os/client` skeleton and lint boundary.
  - WS-3 A1–A2: `packages/ui` tokens and primitives from Figma 02/03, plus the Studio registries every workstream mounts into.
  - WS-1 S0 and A1: dead Zellij code removed; the engine seam. WS-17 S0: dead mobile modules removed.
  - Everything else starts from these.
- **Wave 1 (core swarm loop):** WS-1, WS-3, WS-4, WS-5, WS-6, WS-15 core (signup, plans, free computer), WS-17 shell, plus WS-13 Stack A (Slack storage compliance) and WS-16 A1–A3/B1–B2 (waitlist, activation).
- **Wave 2:** WS-7, WS-8, WS-9, WS-14, WS-16, WS-17 journeys, WS-1 Stack B and C4–C6, plus WS-11 A1–A3/B1–B2 (team, invites, share dialog).
- **Wave 3:** WS-10, WS-11, WS-12, WS-13, and full CLI parity (WS-2).
- The per-layer order, the dependency waits and the wave fixes are in `waves.md`; where this summary and `waves.md` differ, `waves.md` wins.
- After each wave: a quality week (bugs, perf and polish only) and a recorded walkthrough on every surface.

**Critical path:** ENG-635 (#3948–#3953) → WS-2 A1–A2 client → WS-3 B1 per-computer store and sidebar → WS-4 A1–A2 inbox and approvals → WS-4 A3 spawn → WS-4 B1–B3 race. WS-1 A2 → A3 → X (spawn primitives) joins at WS-4 A3; ENG-739 (#4055) → WS-1 A4 → WS-3 B4 runs alongside and is near-critical. Details in `waves.md`.

## Swarm protocol

- **One coordinator** owns the program board: the wave gates, the merge order, conflicts, and the bug queue for the zero-bug policy.
- **Agents:** one implementation agent per workstream, each in its own manual git worktree (`../matrix-os-ws<N>-<slug>`). Workstreams touch only their owned paths. A cross-workstream change goes through a contract PR in WS-2, owned by the coordinator.
- **Every layer** follows the same sequence:
  - spec task → failing tests → implementation → `typecheck`, `check:patterns`, `test` and react-doctor;
  - Figma frame comparison;
  - live evidence on a preview VPS for Web, plus Electron on the Mac;
  - Greptile 5/5;
  - Hamed approves the merge.
- **Agents never merge, publish or deploy.**
- **Daily integration:** the coordinator rebases the stacks, runs the dev build (main plus flags) on a preview VPS and on Electron, and runs the journey e2e suite. Bugs go to the owning workstream.
- **Shared files** (`contracts/src/index.ts`, `gateway/src/server.ts`, the rail registry) take single-line additive mounts only. Subpath exports avoid conflicts.

## Security, wiring, failure modes, resources

Each workstream spec carries the full checklist from `specs/quality-gates.md`. Program-level rules:

- All new routes use the request-principal helpers, `bodyLimit`, and Zod at the boundary.
- External fetches have timeouts, and user URLs are checked against SSRF.
- Realtime registries are capped, swept and drained on shutdown.
- Postgres/Kysely only. Two or more writes go in a transaction. Optimistic concurrency is enforced in the write.

## Acceptance

- Every Figma journey row (J0–J15, plus the mobile coverage table) has a passing e2e journey test, run on Web Desktop and Electron (and Native Mobile for mobile rows).
- Every performance budget in the quality bar is met in CI.
- There are zero open high-priority bugs.
- A recorded walkthrough exists per surface.

## Risks

- **Scope:** about 17 workstreams. Mitigation: waves, flags, and the quality weeks.
- **Constitution exceptions:** the bridge (Principle I) and per-app roles (Principle VII) need sign-off before WS-11 and WS-13 start their gated layers.
- **Provider terms:** WhatsApp (EU only), account-pool rotation (team seats and API keys only), Slack storage.
- **Mobile:** the Native Mobile release cycle (App Store review) sets the last date.

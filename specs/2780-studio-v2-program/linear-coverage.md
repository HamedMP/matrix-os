# Linear roadmap (I-1) vs the Studio design and build plan

Read-only, 7 Dec 2026.
Key: **C** covered, **P** partial, **N** not covered. Status: BL Backlog, TD Todo, TR Triage, SC Scoping, IP In Progress, RV PR in review, FT Final testing, BK Blocked.
Plan-critical tickets with **no Linear project**: ENG-731, 732, 733, 737, 739, 741, 742, 653.

## 1. Per project

**Growth and activation**. Goal: individual developers get an agent working in their first session, return in week 2, and upgrade to keep it running overnight.
- ENG-704 "Start an agent" first run (BL): **P**. The design's first run is account-free Studio with This Mac, SSH and your own machines (spec 2774/ENG-733). GTM's first run is one screen on a free cloud computer, OpenCode on Matrix AI credit, and a GitHub repo.
- ENG-159 attribution and funnel dashboard (TD): **N**. Spec 2782's analytics cover org ROI, not the sign-up funnel.
- ENG-703 phone and Telegram check-in (BL): **P**. Mobile is "later"; Telegram appears only as the WhatsApp-rabbit fallback.
- ENG-702 homepage (BL): **C** by the Website page, WS-12c and spec 2786. See conflict 1.
- ENG-701 free-plan cap and waitlist (BL): **N**.

**Engineering tooling and CI** (no description). All **N**, out of design scope: 545, 609, 600, 546, 534, 498, 464, 449, 419, 403, 349, 314, 240, 207, 17 (BL); 488, 436, 284 (RV); 432 (SC); 20 (IP).

**Memory and Company Brain**. No description; memory engine and Company Brain.
- **C** by 74 Brain and WS-13/spec 2787: 134 Memory and Use in Chat (RV), 131 contracts (BL), 127 ingestion (RV), 121 owner-local originals (RV), 2 Company OS master agent (SC; also pinned master chats and the overlay).
- **P**:
  - 276 Company Brain (IP) and 277 a teammate's stack (RV): 540-style Slack capture conflicts with the store-only-messages-to-Matrix decision.
  - 133 Library and engine comparison UI (RV): no engine-comparison frame.
  - 130 Apple Notes, Mail and Calendar import (RV): Her onboarding names Gmail, Contacts and Notion, not Apple sources.
- **N**: 138, 137 (TD bugs), 123 Hindsight/OpenViking (RV), 120 benchmarks (RV). The plan does not choose a memory engine.

**Chat, Desktop and collaboration**. Goal: the daily product is fast, consistent and good for teams.
- **C**:
  - 570 team spaces (IP, 80 Spawning plus Team)
  - 635 App OS API (IP) and 658 its follow-ups (BL): WS-9, specs 2732 and 2773
  - 443 Terminal window across all computers (IP, all-computers sidebar)
  - 573 Files redesign (IP, 70 Files, WS-8) and 724 Web Files actions on Electron (FT)
  - 353 Chat folders and Files (BL), 559 AI Elements Chat (IP), 211 and 212 T3-style Project Chat (IP), 229 Desktop cutover (TD), 565 dates (IP), 461 navigation and archive (SC), 566 (TR): J2 and spec 2776
  - 504 and 501 Chat and Terminal agents (BL/RV): terminal→chat, 80 Spawning
  - 517 projects on Web Desktop/Canvas (SC, 77 Lifecycle)
  - 661 replaced-app install action (BL, 50 menus), 607 apps in Settings (BL, 53 Settings), 424 icons (IP, 02 Foundations)
  - 491 and 492 Browser (SC, 71 Browser)
  - 435 apps' scoped Chat access (BL, 2773)
  - 371 runnable bots (FT) and 384 bot models (IP): 75 Rabbits
- **P**:
  - 572 Chat to Figma (IP): built to the old Figma, not Studio
  - 722 Editor (RV): only the Office editor is designed
  - 729 app AI and STT (SC)
  - 515 dictation (IP) and 610, 68 model picker (BL/TR): voice settings and J2 cover the screens, not these fixes
  - Terminal 69, 66, 466, 305, 583: herdr-core may make some of them moot
  - 564 shared-app actions run with the member's own logins (TR)
  - 442 project agent config (FT)
  - 502, 490, 590 sharing and matrix.page (RV): 77 sharing
  - 620 Whiteboard (BL)
- **N**:
  - 412 Getting started app (FT): conflicts with the new first run
  - 422 Academy (IP)
  - 400 "Fix with Matrix" (SC)
  - Chat bugs and perf, to fold into the chat workstream: 12, 51, 113, 62, 555, 557, 556, 529, 617, 518, 404, 430, 540, 331, 475, 507, 109, 575
  - 589, 648, 418
  - Native Mobile: 730, 63, 505, 619, 631, 624, 625, 626

**Integrations and messaging**. Goal: apps and chat services connect and behave the same on every surface.
- **C**: 369 connect Gmail/Calendar and set up Matrix (BL, 74 Her onboarding), 410 Electron Connected rows (BL, 53), 146 briefing jobs (BL, Rabbit routines).
- **P**:
  - 535 bridge (IP): absorbed by the plan, but no frames for linking your own chats
  - 755 inbox races, 734 docs
  - 604 and 667 Outlook (SC): 72 Mail & Calendar
  - 147 PR and feedback reads (BL): PR Reviewer template
- **N**:
  - Bridge hardening 746–754 (BL)
  - About 30 Pipedream replacements: 660–693, 662, 664, 666 (IP/SC/BL). 74 Brain, 78 Discover and 72 assume these connectors exist.
  - 26, 25 (TD)

**Computers, free plan and fleet**. Goal: computers are cheap to run, easy to upgrade and easy for staff to operate.
- **C**: 524 owned machines (IP) and 598 macOS/Windows and roaming (BL): all-computers, `matrix join`, 2707.
- **P**:
  - 743 lightweight nodes, fleet inbox, mobile approvals (SC): inbox in WS-4; mobile approvals are "later"
  - 623 fleet admin (FT): staff ops, not designed; base for the FDE fleet view
  - 606 free→paid (IP): pricing page only, no sleep-guard upgrade moment
  - 423 on-prem/EE (BL): Enterprise deployment options on the website
- **N**: 375, 18, 24, 536, 429, 428, 394, 615, 613 (ops); 511 (RV); 530, 531, 581 self-host; 446 containers (RV); 513; 634 backups; 633 signed updates.

**Set up computers over MCP** (Planned, paused by GTM). Goal: set up a customer's org roles, computers, apps and settings from a coding agent. ENG-643 spec, 645 create computers and roles, 646 install apps and settings (all BL): **P** by WS-2 L4 (MCP on the client), "Connect your agent", and the J10 FDE bulk-provisioning wizard.

**Org admin and employee computers** (Planned, paused). Goal: admins see employees' work computers, chats and context.
- 500 org usage leaderboard (BL): **C** by org analytics and ROI (spec 2782).
- 592 org governs Connect Apps (BL): **C** by layered policies (2781).
- 644 link computers to an org, work vs personal (BL): **P**.
- 642 spec admin access (BL) and 647 admin view of chats and context (BL): **N**. Nothing in the design implements the 2 Dec decision.

**Chat import and analysis** (Planned; GTM: import only, as an onboarding hook).
- 323 CLI chats (BL): **C** by `matrix chat …` in 57 CLI map.
- 641 analysis spec (BL): **P**, since the Brain indexes chats.
- 640 make import easy to find and finish (BL): **N**. It has no place in the first run or Her onboarding.
- 494 usage-insights plugin (BL): **N**.

**Software factory and AI Employees**. Goal: hire an AI Employee, give it a task, and see the PR, cost and outcome in Control Tower.
- **C**: 614 factory (IP) and 744 Phase 2, Ship Card, worker pools (SC): J6 Factory runs, WS-11, 2781. 612 Control Tower (IP): 75 Rabbits, Team, J7. 616 board alerts (BL): Activity inbox.
- **P**:
  - 509 Kanban board (FT): the plan reuses its worktrees, but there is no board frame
  - 508 and 510 message board (IP/SC): Warren board and shared notes
- **N**: 656, 622 deferred findings (BL); 327 factory rollout (TD).

**Local computer access**. Goal: with approval, a Matrix computer runs commands on the owner's desktop.
- **C**: 574 desktop link (IP), 495 cloud controls desktop (SC), 539 machines run commands on each other (BL), 597 link to each computer (BL). These are the Herdr machines model, cross-computer spawn and WS-1.
- **P**: 639 one approach (BL); the plan implicitly picks herdr-core plus direct link.
- **N**: 717, 716 bugs; 602 revert (IP); 588 Mac Verification (BL); 582 arm64 build (BL).

**Gmail connector**. Goal: anyone connects Gmail with Matrix's OAuth app and uses it in Chat.
- 637 live check (BL): **P**. 72 Mail and Her onboarding assume it works.
- 638 Google verification/CASA (BL): **N**; Subscriptions-from-mail depends on it.

**App Gallery launch** (open issues, grouped).
- **C**:
  - Voice: 125 (IP), 274 (TD), 476 (SC), 129, 84 (BL), 135 (FT), 264 (IP), 136 (RV): overlay and Her, WS-7
  - Bots to Rabbits: 209 (IP), 204, 239, 49, 118 (FT), 165 (BL)
  - 342 Desktop rabbit and notch companions (BL): 76 Mascot
  - 126 one Pi conversation across WhatsApp (TD): 61
  - 363 attention notifications (IP): inbox
  - 105 approval details (IP)
  - 183 Desktop master (IP)
- **P**:
  - Store: 157, 245, 170 (SC); 246, 243, 244 (TD); 322, 324, 343, 335, 351, 174, 233 (BL); 333 (IP): 79 Matrix Store, with the trusted third-party tier deferred
  - Collaboration and org: 29, 36, 272 (FT); 338, 319, 336 (IP); 337, 339 (BL); 99, 58 (TD); 237 (RV): 77 Lifecycle and Team
  - Matrix AI and credit: 182, 107, 292 (IP); 257, 387, 413, 268, 206 (FT); 390 (RV); 296, 132, 173 (BL); 259, 201 (TD): J9 Usage
  - 340 browser imports, 399 VPS Computer Use, 290 and 289 agent app access, 341 handoff and MCP observability, 302 `matrix handoff`, 310 account deletion, 431 Support chat
- **N**:
  - Native Mobile: 8, 364, 365, 278, 181, 451, 454, 362, 359, 187, 188, 189, 280, 144
  - Integrations: 91, 85, 104, 382, 376, 380, 162, 23, 261, 260, 252
  - 208 Referral (TD)
  - 372, 128 WhatsApp
  - 74, 316, 293, 288, 330, 92, 287, 414, 16, 19, 232, 313, 321, 325, 460, 250, 253, 172, 97, 101, 80, 95, 78, 96, 87, 103, 77, 286, 161, 156 (superseded by 702)
  - GTM-563, 513, 545, 544, 546, 520, 517, and the 565/566/570/571 Nov 4 summit items: stale

**Oct Launches** (Canceled).
- **C**: 164 personal-brain source sync (RV), 152 journey parity (TD).
- **P**: 299 CLI ready (TD), 171 Chat hooks (SC), 158 public listing (TD), 153 and 154 memory and proactive suggestions (TD).
- **N**:
  - 141 chat-first first task (TD, superseded by 704)
  - 295, 388 (FT); 301 (BL); 81, 75, 79, 86, 88 (IP)
  - GTM-524, 514 (TD)
  - GTM-515 7-day trial (TD): contradicts GTM
  - GTM-519 funnel (TD): duplicates 159

## 2. Not covered, ranked for the 15 Dec launch

1. **ENG-701** free-plan cap and waitlist (a Phase 0 must-have).
2. **ENG-159** (and dup GTM-519): first-touch attribution and the funnel dashboard (must-have).
3. **ENG-704** first run: GTM's "Start an agent" on a free cloud computer with OpenCode and starter credit is not designed. The design's first run is account-free with your own machines.
4. Activation event: detecting "agent completed a task" for each harness. No ticket or workstream.
5. Upgrade moment and pricing: the 6-hour sleep guard → "Keep your agent running overnight", no card trial, every upgrade to Starter $20 (ENG-606, #3872). Not designed.
6. **ENG-703** check-in from Web Mobile and Telegram. The design defers mobile.
7. **ENG-275** starter-credit campaign caps and pause, the daily funded-spend limit, and abuse defenses.
8. **ENG-640** chat import as an onboarding hook (Phase 2), plus `matrix handoff` #2595/#2597/#2701.
9. "What my agent did" public run page plus referral (ENG-208, GTM-563) for the Phase 3 loop.
10. **ENG-637/638** Gmail in Chat and Google verification (initiative "Now"; Her onboarding depends on them).
11. Software factory for individuals, "task tonight, PR in the morning" (GTM Phase 2). The design has it (J6, pass 9), but the plan puts WS-11 in Wave 3.
12. Org admin read access (ENG-642/647): paused, but a recorded decision with no design.
13. Native Mobile backlog, Pipedream replacements, the bridge hardening tickets, and Eng tooling.

## 3. Conflicts

1. **ICP and message.**
   - GTM: individual developers; one job, "Your AI's own computer"; anti-goal "an OS that does everything".
   - GTM non-goals: org admin, employee computers, MCP setup, Company Brain, new integrations, and new surfaces or apps that don't serve the agent computer.
   - Design v1 keeps J11 Discovery, FDE fleets, Office, Mail/Calendar, Company Brain, personal apps, Rabbits life-sim, the Store, internal tools and Slack routes 3–4.
   - Website leads with "Run a swarm of agents across all your computers", individual to enterprise.
2. **Free plan.**
   - GTM: free means a free Matrix cloud computer that sleeps (60 min idle, 6 h guard).
   - Website: "Free forever with your own machines. Matrix computers from $20", plus a FAQ "What happens when the free plan ends?"
3. **Plans.**
   - GTM: Starter $20, Builder $100, Max $200, with every upgrade to Starter.
   - Design: Builder 32 GB and Max 64 GB (code has 16/24 EU and 8/16 US), annual toggle, Starter shown as minor "unless dropped".
4. **Trial.** GTM drops the card trial ("free is the trial"). GTM-515 (7-day trial) is still open.
5. **Launch date and order.**
   - GTM: Phase 0 done by 11 Dec, launch Tue 15 Dec (else 12 Jan), and a frozen launch week.
   - The plan has no dates, starts ~8 workstreams on day 1, and its critical path (#4055 → SDK → Studio → inbox → race) has no Phase 0 item.
   - Initiative "Now" is Gmail, Local access, Factory; the plan's is herdr-core, SDK, Studio.
6. **First run.** GTM: a cloud computer, a repo and OpenCode. Design: account-free Desktop with This Mac/SSH, plus voice-first Her onboarding.
7. **Company Brain.** GTM pauses it, while the design makes Brain v1 scope. The Slack store-only-Matrix-messages decision contradicts the capture in a teammate's stack (ENG-276/277).
8. **Org admin.** The 2 Dec decision (the org owns the work computer and admins read its chats) has no counterpart in the design. Team shows people and AI employees, and internal-tools ACLs cover apps only.
9. **AI Employees.** GTM: "hire employees framing waits". The design puts Rabbits and the Team rail at the centre, and renames Control Tower/AI Employees (ENG-612).
10. **Mobile.** GTM's launch clips and Phase 0 rely on phone check-in. The design says "Mobile: later".
11. **Factory.** GTM wants an individual overnight PR in Phase 2 (Dec–Jan). The design's factory is team-grade (queues, missions, policies) in Wave 3.
12. **Integrations.** GTM: "Telegram check-in only; other connectors paused". The design adds a WhatsApp rabbit with voice, ERP/SQL connectors, Teams, and Slack org routes.
13. **Getting started.** The approved #2973/#2975/#2979 Getting started app (ENG-412) overlaps both new first runs.

## 4. Existing homes per workstream

| Workstream | Home ticket(s) | Fold in |
|---|---|---|
| Terminal engine | **ENG-741** (2772) after **ENG-739** (#4055) | 653 themes/Cmd+K, 742 find any terminal, 574/495/539/597 cross-computer, 69/466/305/583 |
| SDK/API/MCP/CLI/views | **ENG-635** (App OS API), **ENG-643** (MCP spec) | 645/646, 323, 299, 435, 171, 729. Needs a new ticket for `@matrix-os/client`, OpenAPI and scoped tokens |
| Studio + all computers + first run | **ENG-732**, **ENG-733** | 704 (merge or reconcile), 443, 524/598/743, 183, 517 |
| Agents inbox/race/spawning | **ENG-743** (fleet inbox), **ENG-363** | 616, 508/510, 509 worktrees, 501/504, 570. New ticket for the race |
| Chat | **ENG-559**, **ENG-211** | 212, 229, 572, 461, 565, 610, 68, 737, 731, chat bug list |
| Rabbits | **ENG-612** | 209, 371, 204, 239, 165, 146, 384 |
| Brain + apps + Her | **ENG-276**, **ENG-164**, **ENG-369** | 2, 131/127/121/134/133/130, 153/154, 641 |
| Matrix Store | **ENG-157** | 322, 158, 170, 351, 324, 343, 607 |
| Desktop/canvas/files/browser | **ENG-573** | 724, 353, 661, 648, 424, 491/492, 340, 399 |
| Office/mail/calendar | **ENG-334** (Mail, closed stack), **ENG-604/667**, **ENG-620** | 637, 722 |
| Team/org/sharing/FDE/internal tools | **ENG-29** (sharing), **ENG-635** (internal tools), **ENG-623** (fleet → FDE) | 564, 490, 337/339/338, 644/642/647, 592, 645/646, 500, 319 |
| Discover & automate | none | new ticket (spec 2784) |
| Messaging | **ENG-535**, **ENG-85** | 746–755, 734, 126, 128, 372, 703, 688. Slack routes and the 540 amendment need a ticket |
| Voice + overlay | **ENG-125**, **ENG-274** | 476, 129, 135, 84, 515, 342 |
| Lifecycle/billing/settings/usage | **ENG-606**, **ENG-701**, **ENG-159** | 275, 182, 310, 74, 430 (account pool), 500, 410. The account pool needs a new ticket |
| Website/docs | **ENG-702** | 156, 734 |

## 5. Open PRs and stacks from the shipping-order doc (2 Dec snapshot; check GitHub first)

- Close to merging:
  - #3926 Gmail chat (then ENG-637)
  - #3911 free-plan tracking
  - #3925 Homebrew CLI, plus homebrew-tap#1
  - #3602 preview renewal
  - #2973, #2975, #2979 Getting started app (decide against the new first run)
- Stacks, bottom-up:
  1. ENG-509 Kanban (fix #3504/#3506/#3509)
  2. ENG-614 factory from #3831
  3. ENG-524 owned machines #3544, #3560–#3564 (needs a live end-to-end test)
  4. ENG-623 fleet admin #3900–#3903 (fix #3901 at 3/5, #3903 at 4/5)
  5. ENG-606 free→paid, based on #3872 (conflicts)
- Rebase and recheck carry-over: #3658 Chat to Figma (old target) and #3640 Chat dates.
- Decide:
  - Local access ENG-574/495/602 via ENG-639
  - ENG-535 bridge (constitution sign-off)
  - `matrix handoff` #2595, #2597, #2701
- In flight: ENG-635, #3769, ENG-610 (uncommitted), Office file-picker fixes (unpushed), ENG-613 rescue decision.
- Also absorbed by the plan: #4055, #4042–#4058, #4060–#4066, #4056/#4057, #3654–#3656, #3552–#3558.

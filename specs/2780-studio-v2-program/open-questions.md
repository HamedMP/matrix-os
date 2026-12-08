# 2780 Studio v2: open questions for Hamed

Status: 2026-12-07. Deduplicated from the 17 workstream specs. Only questions that need Hamed (merges, money, constitution, scope, product and copy calls, deleting other people's work) are here. Ownership, naming and wave questions were decided by the coordinator and recorded in `interfaces.md`, `ownership.md` and `waves.md`. Each question lists where it came from and a recommended answer. Groups and questions are ordered by impact on the launch.

## A. Unblock the critical path (answer first)

1. **Land the ENG-635 App OS stack (#3948–#3953) in Wave 0?** Every SDK, scope and operation sits on its registry; WS-2 will not fork it. (2773 Q1, 2781, 2790)
   *Recommend:* yes. Approve #3948–#3953 as the first Wave 0 merges; #3954–#3957 can follow in Wave 1.
2. **Land ENG-739 #4055 before WS-1 A4, and restack the ENG-606 stack (#3872, #3888, #3891, #3892) as WS-15 B1–B4 in Wave 1?** Both are on near-critical chains. (2772, 2792)
   *Recommend:* yes to both.
3. **Mobile parity, one rule for all workstreams.** WS-4 (no spawn/race on phones), WS-6 (read-only hatch, graph, world), WS-8 (publishing desktop-only), WS-10 (Office N/A), WS-12 (no admin Discover on Native Mobile), WS-5 (no terminal-to-chat or file restore on mobile) and WS-9 PE-3 (no icon grid on Web Canvas) each ask for an exception; WS-17 proposes following Figma. (2782 Q2, 2784, 2786 Q6, 2788 Q3, 2790, 2783, 2787, 2794)
   *Recommend:* follow Figma where a frame exists: phones get spawn into a tab or another computer, race Pick, hatch, Office/Mail quick views, approvals and needs-you actions. Phones do not get split panes, race launch or compare, broadcast, publishing drafts, admin Discover, terminal-to-chat or file restore. Approve PE-3.
4. **Who draws the missing Figma, and by when?** Empty or missing: mobile M1–M15 (M5, M6, M8, M9, M11, M13–M15 especially), WS-4 Deadlock/Stalled/"caught up on 3 of 4" states, 81.9–81.12 and the J15 row, the bridge "Your chat apps" panel, a Store reviewer console, teleport streams 5.9–5.13, Canvas clusters 5.11, project map 14.4, uploaded avatars, the 34.12 approve control. Frame-gated layers slip a wave if undrawn. (2794, 2782 Q1, 2793 Q13, 2795 Q4, 2786 Q2, 2787, 2784, 2783)
   *Recommend:* designer draws mobile M-sections in wave order (M1–M6 before Wave 1 ends, the rest before Wave 2 ends) and the desktop gaps in the Wave 1 quality week. Cut 5.11 and 14.4 to v1.1; teleport streams go to WS-11 A5.

## B. Constitution, privacy and compliance sign-offs

5. **Principle VII amendment** (app-declared roles, row/field rules, guests on org-owned apps). Blocks WS-11 Stack F and the build-to-audit journey. Who signs off, and when? (2789 Q1)
   *Recommend:* you sign off in Wave 2 so Stack F can start in Wave 3; otherwise Stack F moves post-launch.
6. **Bridge launch audience (Principle I).** Allowlist only, or a new sign-off to widen? (2795 Q8)
   *Recommend:* allowlist only for launch.
7. **Company brain host.** Run v1 on the org's designated brain computer (owner-hosted) until the WS-11 org host exists? (2785 Q1)
   *Recommend:* yes, and ship `brain_company` dark at launch (2785 Q11) since GTM pauses the Company Brain.
8. **FDE org admins reading chats** on FDE-provisioned per-person computers. (2789 Q3)
   *Recommend:* no.
9. **Discover legal review** (GDPR, works councils, AI Act Art. 5(1)(f)). Who owns the DPIA? (2790 Risk 3)
   *Recommend:* you name an owner; `studio_v2_discover` stays internal-only until it is done.
10. **Approvals outside Studio.** (2782 Q4, Q10, Q12; 2794; 2791 Q6)
    *Recommend:* approvals stay human-only (no coordinator auto-approve in v1); channel links (WhatsApp/Telegram/Slack) approve only through a signed single-use link that opens a Matrix page; no CLI approve verb; Lock Screen and Dynamic Island approve with Face ID plus the device proof; voice needs a tap when confidence is below 0.8 or unknown; no "always allow" in v1.
11. **Kill list with no cache and the platform unreachable.** (2773)
    *Recommend:* sandboxed third-party views fail closed; built-ins are unaffected.
12. **Routed browser egress defaults:** allow private ranges and non-system loopback, owner-only, capped at 50 new connections/s? (2787)
    *Recommend:* yes.
13. **Slack scope.** (2795 Q5, Q11, Q12, Q9)
    *Recommend:* @mention only (no thread replies without @Matrix); Slack Connect guests stay "Denied" read-only; at the spend cap, refuse with an "ask an admin" message (Ask-an-admin flow post-launch); amend ENG-85 #3609–#3617 to transient reads rather than closing it.
14. **WhatsApp kill switch off:** send a non-AI pointer to Telegram, or nothing? (2795 Q6)
    *Recommend:* send nothing.
15. **Privacy copy.** C9 says data is "never sent to Matrix's shared servers", but Matrix AI routes pass through the relay; the Store privacy-check copy says the managed route "doesn't keep it". (2785 Q3, Q12; 2786 Q13)
    *Recommend:* say "never stored" and name the route ("Runs on your Matrix computer; Matrix AI requests pass through our relay and are not kept"), after you confirm the managed route's terms allow it.
15a. **Token and app scopes.** `memory.write` grantable to tokens but never to apps or views; file restore on rewind is owner-session only; admin tokens can list and revoke tokens but never create them; Store-installed apps get no spec 2732 risky scopes until 2732 project 6. (2783, 2773 Q6, 2786 Q10)
    *Recommend:* yes to all four.

## C. Money

16. **Free AI policy.** Figma: $5 starter credit + $1/day cap. Code: $5/day up to $20/month. (2793 Q1)
    *Recommend:* Figma; a $5 × 1,000-claim campaign fits the ENG-701 budget.
17. **Free computer is EU-only** (Scaleway has no US zone). Acceptable for US users with "Runs in Europe"? Which regions open at launch? (2792 Q2, 2793 Q6)
    *Recommend:* yes, EU only at launch.
18. **No trials.** Retire card trials (`MATRIX_CARD_TRIALS_ENABLED`) and the 81.6/81.7 no-card trial; the free computer is the trial. (2792 Q3, 2793 Q3)
    *Recommend:* yes.
19. **Builder/Max on CCX33/CCX43** cost 2–3× CPX and existing EU owners cannot shrink disks in place. (2792 Q5)
    *Recommend:* keep the new shapes for new purchases; offer existing owners a scheduled move later.
20. **Transactional email provider** for waitlist invites and trial/lifecycle mail (spends money). (2792 Q8, 2793 Q14)
    *Recommend:* pick one provider behind the spec 2691 adapter in Wave 1; until then invites are in-app and push only.
21. **Google CASA assessor** for Gmail restricted scopes (spends money); split `gmail.modify` into read-only plus a send grant? (2793 Q12, Q19; 2785 Q10; 2788 Q5)
    *Recommend:* start CASA now; split the scopes; Gmail and Mail stay limited to testers until verified.
22. **Matrix-funded background AI** (memory upkeep, Her onboarding analysis, import insights, Store privacy scrub, Discover analysis, live talk minutes). (2783, 2785 Q6, 2793 Q18, 2786 Q4, 2790 Risk 6, 2791 Q8)
    *Recommend:* one Matrix-absorbed ledger run by WS-16 campaigns with per-owner caps: onboarding $0.10, scrub 400k tokens/draft and 2M/day (global $50/day), upkeep 20k tokens/night; import insights and Discover analysis spend the owner's credit; talk is priced per minute against Matrix AI credit with a monthly cap. Deterministic fallback when a cap is hit.
23. **Referrals.** $5 to both after the friend's first completed task, referrer capped at $50/month, random codes (not handle-prefixed)? (2793 Q4, Q17)
    *Recommend:* yes.
24. **Clerk SMS verification** (paid add-on) for "verify with your phone to resume" after an abuse pause. (2793 Q15)
    *Recommend:* appeal-only at launch.
25. **Org billing.** Org host computer = a normal paid computer charged to the org payer? FDE "org pays and re-bills" per-customer Stripe lines in launch scope? (2789 Q2, Q7, Q11; 2792 Q13)
    *Recommend:* org host is a normal paid computer (BYOC allowed); WS-11 builds the org billing operations with WS-15 review; FDE fleets (WS-11 Stack D) and re-billing move post-launch.
26. **Rabbit daily budget** covers only Matrix-funded spend; own-account runs are uncapped and shown without dollars? (2784)
    *Recommend:* yes.
27. **Annual billing toggle and Starter capacity copy** ("about 1–2 agents" vs "about 1"). (2792 Q10)
    *Recommend:* no annual billing at launch; "about 1–2 agents".
27a. **Account deletion grace:** 7 days (Figma L13.3) or 5 (code)? (2792 Q4)
    *Recommend:* 7 days.
27b. **Account-pool auto-switch targets.** Only team seats, API keys and Matrix AI credit, never personal-to-personal subscriptions of the same provider (provider terms), even though Figma 5.6 shows personal Max → personal Pro. If the Claude profile spike fails, the switch falls back to a summary hand-off instead of "same model, full context". (2792 Q6, Q7)
    *Recommend:* yes to both; fix Figma 5.6.

## D. Launch scope

28. **Cut or defer to v1.1:** Slides (2788 Q1); Apple Watch glance (2794); Web Push for the PWA (2794); Teleport "Take control" (2789 Q6); remote agent driving a routed tab on the Mac (2787); browser recordings and 34.9 "Teach a task", shipping "Save as skill from chat" first (2784, 2787); opening a computer, space or project in its own window (2781 Q12); "Rex material" translucent sidebar (2773); plugin contributions 17.6 (2773); software factory frames 26.x/27.x/6.10 (2789 Q13, 2782 Q9); MySQL/Salesforce/NetSuite/SAP connectors (presets later, 2789 Q4); `node` runtime apps in the Store (2786 Q5); uploaded rabbit avatars and the "Hoodie" outfit (2784); Events travel time (2785); Terminal.app theme import if NSColor parsing slips (2772 Q5); session move between computers (2794); Ask-an-admin for Slack caps (2795 Q12).
    *Recommend:* defer all of them. Keep iPad regular width (2794) in v1.
29. **Schedules page.** Who owns 3e.1–3e.5 and 3g.9, and do harness schedules become routines of "The rabbit"? (2781 Q4, 2784 FR-39, 2794)
    *Recommend:* WS-6 owns it (C5); yes, schedules become rabbit routines; mobile More shows it read-only.
30. **"The rabbit" and AI employees.** Is Matrix's own assistant a full rabbit record that cannot be retired, and is an AI employee a rabbit with a dedicated computer (one record, two views)? Where do rabbit records live for the account-free first run? (2784)
    *Recommend:* yes and yes; records live on a Matrix computer; the account-free first run shows "The rabbit" locally and creates the record at sign-in.
31. **WS-10 sharing asks.** Add `sharing.sharedWithMe`, `sharing.openDialog` (and later `org.drive.list`, `team.freeBusy`) to WS-11, or ship Office v1 without "Shared with me", Org, Share and the team free-busy row? (2788 Q9, Q8)
    *Recommend:* WS-11 adds `sharedWithMe` and `openDialog` in B1; org drive and team free-busy are hidden in v1.
32. **Right-panel "Changes" and source control 3h.1.** No workstream builds them. (2781 Q9)
    *Recommend:* WS-4 adds them as a Stack C layer, with C6 (legacy contraction) moving to the quality week.
33. **Retire the standalone Terminal window into Studio** (WS-3 C5, Wave 3) and retire the Getting started pill/app and onboarding-widget first-run flow once `growth-first-agent` is at 100%. (2781 C5, Q3; 2793 Q10)
    *Recommend:* yes to both.
34. **Store review operations.** Who staffs human review (target 1 business day), who writes `docs/store/review-guidelines.md` before public launch, and is the admin API plus `matrix store review` CLI enough without a console? Org-only listings go live after automated checks when the publisher is an org admin? Report threshold 5 distinct reporters in 7 days? (2786 Q1–Q3, Q14)
    *Recommend:* you name a reviewer rotation and a guidelines owner; API + CLI is enough for v1; yes to the org-only rule and the threshold.
35. **Discover content counts.** Write 31 new automation patterns and 5 playbooks to match Figma, or ship finna's 11 and 6? (2790 Risk 9)
    *Recommend:* ship 11 and 6; counts follow the data.
36. **Mail read stack into Wave 2?** (2788 Q7)
    *Recommend:* no; keep Wave 2 for the core journeys.

## E. Terminal engine migration (WS-1)

37. **Echo targets.** CI gates ≤ 5 ms added p50 on loopback; live gateway RTT+10 ms; direct link RTT+5 ms. Amend the quality bar? (2772 Q1)
    *Recommend:* yes.
38. **Zellij fallback.** Keep it for one release after the default flips, then "runtime unavailable · Retry". (2772 Q2)
    *Recommend:* yes.
39. **Moving running work.** May a confirmed "Move now" interrupt a working agent? After the forced 24 h move, re-run busy commands or only print "Was running · <command>"? After 7 days, may a never-idle agent show "Needs you · Move now (relaunches with resume)" so PR Z can ship? Resume by newest session per cwd, or require OSC 7501 to carry the session id? (2772 Q3, Q4, Q7, Q8)
    *Recommend:* allow confirmed Move now; never auto re-run (print only); yes to the 7-day prompt; ask herdr-core for the session id and use the cwd heuristic until then.
40. **Terminal to chat.** May the chat take over the native session and stop the terminal agent (one writer)? (2783)
    *Recommend:* yes, with a confirm.

## F. Product, UX and copy

41. **Shortcut map.** Overlay ⌘J (new thread moves to ⌘⇧J); talk ⌘⇧Space (Brain quick capture moves to ⌘⇧C); the dictation pill shows the dictation shortcut instead of "Fn Fn"; view switching ⌘⌥1–3; ⌘⇧N stays "New folder" (open in new window becomes ⌘⌥N); Ask about this uses one Studio-wide binding (⌘⇧A on Electron, ⌘⇧K on Web). (2791 Q1–Q3, 2773, 2787, 2788 Q10)
    *Recommend:* as listed.
42. **Studio as the default.** With `studio_v2` on, new signed-in Electron accounts open in Studio; Web keeps platform sign-in then 81.4 (the account-free first run is Electron-only). Signed-out Electron loads flags anonymously but sends no events before sign-in. (2781 Q5, Q6, Q8)
    *Recommend:* yes.
43. **One Desktop per owner** stored on the primary computer (oldest Matrix computer, changeable); non-primary Desktops are kept but hidden. (2787, 2772 Q7/Q9)
    *Recommend:* yes.
44. **Studio look.** Rebuild Studio CSS clean from the Figma variables and drop the Orca MIT notice; keep the SSH install path `~/.local/bin` and fix Figma 3a.3; new projects accept GitHub URLs with Empty and Internal tool templates. (2781 Q1, Q2, Q13)
    *Recommend:* yes to all.
45. **Themes and personas.** Add Paper, Midnight, Forest, Sunset and keep the 11 existing themes under "More themes"; voice personas Juniper, Sage, Ember, Atlas; minimized rabbit is the 48 px flat bubble; the titlebar mic is talk (click hands-free, long-press push-to-talk); self-hosted runtimes show talk as unavailable (dictation only). (2773, 2791 Q5, Q9, Q11, Q13)
    *Recommend:* as listed.
46. **Messaging copy.** Telegram bot `@matrix_os_bot` (usernames must end in "bot"); remove the Discord row from 3g.3; 3g.3 "Link a number with a QR code" becomes the 41.1 code flow; "rabbit" not "AI employee" in Slack admin copy; self-hosted machines are not rabbit-channel targets in v1; needs-you pings go to the Matrix inbox first, then the linked channel (WhatsApp/Telegram), with a Slack DM only when the request came from Slack. (2795 Q1–Q3, Q14, Q15)
    *Recommend:* as listed.
47. **Chat copy and behaviour.** One label "Rewind" everywhere; Delete on an active chat archives with a 5 s Undo, then deletes forever; org memories show read-only from the company brain (no `org` scope); "Approve plan" ships after 34.12 gets its control drawn. (2783)
    *Recommend:* as listed.
48. **Brain defaults.** Postgres full-text only in v1; terminals as a source are opt-in; `revealHiddenSpace` defaults off; keep the Notes app and index it; retire the App Gallery `subscriptions`/`people` templates; Subscriptions "Last used" uses mail signals plus manual entry only; "threads Matrix is in" means replies after Matrix's first reply; org identity = verified domain email, with OAuth linking for ACL'd sources. (2785 Q2, Q4, Q5, Q8, Q13, Q14, Q16, Q17)
    *Recommend:* as listed.
49. **Store details.** Store requires sign-in; Web screenshots are upload-only; "Report this app" also on 79.4; uninstall keeps app data 30 days (Figma 35.2). (2786 Q8, Q12, Q14; 2787)
    *Recommend:* as listed.
50. **Growth details.** Public share pages at `matrix.page/s/<slug-random>`; waitlist needs sign-in with a verified email; account-free runs report activation only after sign-in; keep data on a free computer closed after a second abuse case for 30 days. (2793 Q5, Q7, Q8, Q16)
    *Recommend:* as listed.
51. **Discover details.** Public interview URL `app.matrix-os.com/talk/<slug>` (no per-org subdomains; fix Figma 78.3/78.4/78.7c); no provider name in Discover settings (WS-14 rule); "Require SSO" read-only in v1; "People and roles" ships as the label list; capture is Electron-macOS-only in v1; if voice through the relay misses 1.5 s p75, accept a looser budget before adding a client-direct mode; until the WS-11 org host lands, a programme may run on its creator's computer and move later by export/import. (2790 Risks 1, 2, 4, 5, 8, 10, 11)
    *Recommend:* as listed.
52. **Mobile details.** Approvals send at once with Undo until the agent resumes (instead of a 5 s delay); the native free plan and asleep state show no upgrade CTA (App Store 3.1.3(f)); Maestro runs nightly plus pre-merge on flagged layers; one App Store binary with every extension target by the end of Wave 1. (2794)
    *Recommend:* as listed.
53. **Rabbit details.** Templates: 18 developer + Inbox triage, Daily brief, Invoice matcher, Support replies, Chores, Birthdays; RRULE ships the cron-compilable subset; public webhooks via a new platform relay at `hooks.matrix-os.com` (needs your platform deploy) with no payload stored for a sleeping computer (wake, 503, poller catch-up). (2784)
    *Recommend:* as listed.
54. **Team details.** "Add people" is hidden for creator-hosted apps; vault scope is list and audit only, no new proxy injection; delete the Legacy*AccessButton trio after a read-only production query shows zero active pre-2689 scopes (who runs it?). (2789 Q10, Q15)
    *Recommend:* as listed; the coordinator runs the read-only query with your approval.

## G. Housekeeping that needs your approval

55. **Close or delete work owned by others** once its replacement merges: ENG-209 #2600–#2603 (superseded by #3614/#3616); memory stack #2173, #2186–#2192, #2143; ENG-476 drafts #3389–#3392 (port contracts into WS-14 B); handoff PRs #2595, #2597, #2701; onboarding PRs #2973, #2975, #2979; ENG-573 #3654 (port #3655/#3656 into `packages/ui/src/files`); the `office-mail-suite-poc` branch and `../matrix-os-office-suite` worktree; `home/system/icons/mail.svg`. (2784, 2785, 2791 Q7, 2793 Q10, Q11, 2787, 2788)
    *Recommend:* approve each as its replacement layer merges.
56. **Twilio.** Delete the platform Twilio routing and the number release in account deletion? Are any numbers still provisioned? (2791 Q4)
    *Recommend:* delete after you confirm no numbers remain.
57. **Rename the bridge spec 2701 to 2797** before #3552 merges (it collides with `specs/2701-herdr-self-host`). (2795 Q7)
    *Recommend:* yes. (2026-12-08, Hamed: 2796 went to Education, so the bridge rename uses 2797.)
58. **Spec length.** 2782 and 2790 exceed the 3,000-word target. (2782, 2790)
    *Recommend:* keep the detail; trim during implementation if reviewers ask.

## Decisions recorded (Hamed, 2026-12-08)
- All 58 recommendations are ACCEPTED, except the v1.1 defer list in Q28:
  - IN v1: Teleport "Take control"; a remote agent driving the routed tab on the Mac; opening a computer, space or project in its own window; Rex material (macOS translucent sidebar); FDE fleets with org re-billing (WS-11 Stack D); Web Push for the PWA.
  - Still deferred to v1.1: Slides, browser recordings / "Teach a task" (ship "Save as skill from chat" first), Apple Watch.
- Actions that spend money, merge, or delete other people's work still happen only when Hamed performs or approves each one at the time. Examples: CASA, the email provider, merging #3948–#3953, closing superseded PRs.
- Self-hosted runtimes: every screen must also work on a self-hosted Matrix computer, except hosted-only billing/checkout and Matrix-funded AI, which show their self-host equivalents. The earlier "self-host: talk unavailable" recommendation is reopened: talk on self-host uses the user's own voice provider key.

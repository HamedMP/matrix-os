# 2794: Studio v2 mobile (WS-17)

Status: Draft · Ticket: ENG-773 (parent ENG-756) · Flags: `studio_v2` AND `studio_v2_mobile` (sub-flags below) · Design: Figma `USFVlYYFZ3WKJBAzFZSceC`, page 📱 Mobile `3209:188441`

## 1. Goal and users

Matrix on the phone is the same Studio product as the desktop, adapted for one hand (cover `3210:190586`). Users are individual developers who run agents on several computers and step away from the desk. On the phone they must be able to:
- see every computer and session;
- answer what needs them (approve, allow, answer, pick, retry), from the app, a push, the Lock Screen, the Dynamic Island, a widget or the Watch;
- steer a session through its terminal or a steer message;
- chat, talk to Her, capture into the Brain, manage rabbits, install apps and handle account basics.

Native Mobile (Expo, `apps/mobile`) is the behavioral reference. Web Mobile (`shell/src/components/mobile`) follows it (`docs/dev/mobile-shell.md:5-11`).

**Where we start (verified on `origin/main`, 1b7603845b).** The gap reports call mobile "deferred". The code shows a large shipped app, and the program decision of 2026-12-07 ("everything in Figma, including full mobile") replaces the "Mobile later" chips on journey board `3090:48087`. Facts:
- Five tabs, Chats/Agents/Apps/Terminal/Settings (`apps/mobile/components/shell/TabBar.tsx:23-29`), inside a drawer (`app/(drawer)/_layout.tsx`).
- Terminals attach as writer or observer with a lease (`lib/terminal-client.ts:21,28`). The key rows are in `components/TerminalControlBar.tsx`; the key-to-bytes mapping is `buildTerminalControlSequence` (`lib/terminal-state.ts:244`).
- Spec 652 push: Expo transport (`packages/gateway/src/channels/push.ts:15`), with 16 tokens per owner and a fanout of 32 (`:19-20`). Registration lives at `packages/gateway/src/server/system-operator-routes.ts:222,253,301`. Push registers only with the active computer (`components/PushRegistrationSync.tsx:10-16`, `useNotificationComputer`). There are no action categories.
- No widget, Live Activity, notification-service or share extension targets exist (`app.json`; no `ios/` folder, CNG). `app.config.ts` rewrites the bundle id for the pilot target, so every new entitlement must be set for both bundle ids. `ios.supportsTablet` is already `true`.
- `lib/theme-v2.ts` holds its own hex palette (23 literals), not `@matrix-os/brand` tokens.
- Requests go through a 1,811-line `lib/gateway-client.ts` plus `lib/requests/*`. `@matrix-os/client` does not exist yet (WS-2).
- Web Mobile is still launcher-first (`shell/src/components/ShellHome.tsx:231-232` → `MobileShell.tsx`, 862 lines).
- New dependencies this spec adds: `@shopify/flash-list`, `react-native-performance`, an Apple-targets config plugin (L1 spike), `react-native-android-widget`. Each goes through `pnpm install` at the root under the 7-day `minimumReleaseAge`.

## 2. Scope by Figma frame

Figma state on 2026-12-07 (read twice during review; the page is being drawn live): M0–M12 are drawn (34 components, 120 screens). M13–M15 hold only their section header, which states the scope; their rows are written against those headers. Before each UI layer the WS-17 agent re-reads the section with `get_metadata`, adds one row per frame drawn since, and blocks the layer on any frame without a requirement. Note frames (`Note / …`) carry the copy and rules quoted in the requirements; they are not screens.

**M0 components** (`3210:190589`; header `3210:190590`)

| Frame (node) | Requirement |
|---|---|
| Header: 44 pt touch targets, 16 margin, 20 sheet radius, Studio variables light+dark | MB-F1 |
| M/Status bar `3210:190666`, M/Home indicator `3210:190669`, M/Keyboard `3211:541` | device chrome, design reference only (no component) |
| M/Tab bar `3210:190920` (Active=Studio `190719`, Inbox `190769`, Rabbits `190819`, Brain `190869`, More `190919`) | MB-F2, MB-I9 (Inbox badge) |
| M/Nav bar `3211:167` (Large `3211:147`, Inline `3211:166`), M/Icon button `3210:190932`, M/Button `3210:190981` (8 variants), M/Pill `3210:191003` (7 tones), M/Chip `3210:191077`, M/Switch `3210:191045`, M/Segmented control `3210:191070`, M/Search field `3210:191038`, M/Section header `3210:191007`, M/Sheet header `3210:191019`, M/List row `3210:191032`, M/App icon `3212:226454` | MB-F1 |
| M/Computer card `3211:258` (Online/Working/Reconnecting/Offline/Sleeping × Selected), M/Computer row `3211:324` | MB-S1, MB-S4 |
| M/Session row `3211:399` (working/needs-you/done/failed/idle/offline), M/Swipe actions `3211:411` | MB-S2, MB-S3 |
| M/Skeleton row `3212:226830`, M/Empty state `3212:226847`, M/Banner `3211:595` (Reconnecting/Offline/Info/Error), M/Toast `3211:560` (Neutral/Success/Error with Undo) | MB-F3 |
| M/Key accessory bar `3211:470` (Page 1, Page 1 ctrl armed, Page 2) | MB-V2 |
| M/Composer `3212:226710` (Empty/Typing/Dictating), M/Tool call `3212:226823` | MB-C1, MB-C4 |
| M/Diff line `3212:226814`, M/Approval card `3212:226557` | MB-I3, MB-I4 |
| M/Child card `3212:226586` (working/needs-you/done) | MB-V6 |
| M/Inbox row `3212:226785` (Approval/Permission/Question/Race/Failed) | MB-I1 |
| M/Push notification `3212:226484` (Banner/Expanded with Approve, Deny, Open in Matrix) | MB-I7 |
| M/Live Activity `3212:226503`, M/Dynamic Island `3212:226530` (Compact/Minimal/Expanded) | MB-I8 |

**M1 Sign in & onboarding** (`3210:190593`)

| Frame (node) | Requirement |
|---|---|
| M1.1 Welcome · sign in `3221:5450`, M1.2 dark `3221:5507` | MB-A1, MB-F7 |
| M1.3 Email code `3221:5525` | MB-A1 |
| M1.4 Device approval `3221:5645` | MB-A2 |
| M1.5 Free plan · choose where to run `3221:5714` | MB-A3 |
| M1.6 Pair your Mac `3221:5792` | MB-A4 |
| M1.7 Free computer starting `3221:5884` | MB-A4 |
| M1.8 Her · voice hello `3222:5739`, M1.9 live discoveries `3222:5830`, M1.10 Learned and suggestions `3222:5945` | MB-A5 |
| M1.11 Hatch the first rabbit `3222:6037` | MB-A6, MB-R4 |
| M1.12 Push permission · pre-prompt `3222:6106`, M1.13 iOS system alert `3222:6196` | MB-A7 |
| M1.14 Sign-in errors `3222:6244` | MB-A1 |

**M2 Home / Studio** (`3210:190597`)

| Frame (node) | Requirement |
|---|---|
| M2.1 Studio · All computers `3215:294`, M2.2 dark `3215:546` | MB-S1, MB-S2, MB-F7 |
| M2.3 one computer selected `3215:576` | MB-S1, MB-S2 |
| M2.4 Loading `3215:830` | MB-F3, MB-S5 |
| M2.5 Empty · nothing running `3215:1035` | MB-F3, MB-S4 |
| M2.6 Pull to refresh `3215:1186` | MB-S5 |
| M2.7 Reconnect grace window `3215:1443` | MB-S4 |
| M2.8 Computer offline `3215:1634` | MB-S4 |
| M2.9 Swipe actions `3216:1713` | MB-S3 |
| M2.10 Archived, with Undo `3216:1952` | MB-S3 |
| M2.11 New session sheet `3216:2170` | MB-S6 |
| M2.12 Phone offline · one computer failed `3216:2452` | MB-S7 |
| M2.13 Dynamic Type check · AX1 `3216:2666` | MB-F6 |
| M2.14 iPad · Studio `3216:2903`, M2.15 iPad dark `3216:3212` | MB-S8 |

**M3 Session view** (`3210:190601`)

| Frame (node) | Requirement |
|---|---|
| M3.1 Session · observe `3218:190225` | MB-V1 |
| M3.2 Take control · key bar `3218:190349`, M3.3 dark `3218:190517` | MB-V1, MB-V2, MB-F7 |
| M3.4 Key bar states `3218:190550` | MB-V2 |
| M3.5 Tabs and panes `3218:190648` | MB-V3 |
| M3.6 Split view on a phone `3218:190749` | MB-V3 |
| M3.7 Steer or queue `3218:190959` | MB-V4 |
| M3.8 Spawn picker `3218:191111` | MB-V5 |
| M3.9 Children `3218:191290` | MB-V6 |
| M3.10 Child blocked · approve in the parent `3218:191444` | MB-V6 |
| M3.11 Reconnecting inside a session `3218:191545` | MB-V7 |
| M3.12 Failed session `3218:191624` | MB-V7 |
| M3.13 Attaching `3218:191704` | MB-V1 |

**M4 Inbox & approvals** (`3210:190605`)

| Frame (node) | Requirement |
|---|---|
| M4.1 Inbox · Needs you `3219:4018`, M4.2 dark `3219:4218` | MB-I1, MB-F7 |
| M4.3 All caught up `3219:4236` | MB-I2 |
| M4.4 Readable diff on a phone `3219:4388` | MB-I3 |
| M4.5 Approved, with Undo `3219:4525` | MB-I4 |
| M4.6 Permission and trust prompt `3219:4678` | MB-I5 |
| M4.7 Race result · pick a winner `3220:192029`, M4.8 no finished run yet `3220:192159` | MB-I6 |
| M4.9 Decided elsewhere `3220:192264` | MB-I4 |
| M4.10 Lock screen notifications `3220:192318`, M4.11 Rich notification actions `3220:192369` | MB-I7 |
| M4.12 Live Activity on the lock screen `3220:192410`, M4.13 Dynamic Island `3220:192461` | MB-I8 |
| M4.14 Dynamic Type check · AX1 `3220:192510` | MB-F6 |

**M5 Chat** (`3210:190609`)

| Frame (node) | Requirement |
|---|---|
| M5.1 New chat `3223:6002` | MB-C1 |
| M5.2 Chat · streaming with tool calls `3223:6122`, M5.3 dark `3223:6266` | MB-C1, MB-F7 |
| M5.4 Model picker sheet `3223:6297` | MB-C2 |
| M5.5 Attachments `3223:6474` | MB-C3 |
| M5.6 Voice dictation `3223:6630` | MB-C4 |
| M5.7 Fork and rewind `3223:6753`, M5.8 Rewound, with Undo `3223:6872` | MB-C5 |
| M5.9 Memory controls `3223:6951` | MB-C6 |
| M5.10 Out of credit `3223:7086` | MB-C7 |

**M6 Rabbits** (`3210:190613`)

| Frame (node) | Requirement |
|---|---|
| M6.1 Rabbits · gallery `3224:6901`, M6.2 dark `3224:7067` | MB-R1, MB-F7 |
| M6.3 Profile · traits and needs `3224:7113`, M6.4 skills, inventory, memories `3224:7289` | MB-R2 |
| M6.5 Needs you · one-tap fix `3224:7458` | MB-R3 |
| M6.6 Empty · no rabbits `3224:7594` | MB-R1, MB-F3 |
| M6.7 Hatch · 1 Purpose `3225:7472`, M6.8 2 Personality `3225:7561`, M6.9 3 Skills `3225:7662`, M6.10 4 Environment `3225:7770` | MB-R4 |
| M6.11 The rabbit hatches `3225:7867` | MB-R4 |

**M7 Brain** (`3210:190617`)

| Frame (node) | Requirement |
|---|---|
| M7.1 Brain · home `3226:7639`, M7.2 dark `3226:7824` | MB-B1, MB-F7 |
| M7.3 Quick capture from the share sheet `3226:7877` | MB-B2 |
| M7.4 Quick capture from a widget `3226:7922` | MB-B2, MB-W1 |
| M7.5 Ask your brain `3226:8043` | MB-B1 |
| M7.6 Daily note `3226:8123` | MB-B1 |
| M7.7 Subscriptions `3227:8122`, M7.8 Personal CRM `3227:8253`, M7.9 Birthdays `3227:8382`, M7.10 Chores `3227:8498`, M7.11 Todo `3227:8623` | MB-B3 |
| M7.12 Company brain chat `3227:8746` | MB-B4 |
| M7.13 Empty vault `3227:8846` | MB-B1, MB-F3 |

**M8 Voice** (`3210:190621`)

| Frame (node) | Requirement |
|---|---|
| M8.1 Her mode · listening `3228:8700`, M8.2 dark `3228:8793` | MB-H1, MB-F7 |
| M8.3 Her · acting while talking `3228:8858` | MB-H1 |
| M8.4 Voice unavailable `3228:8959` | MB-H1 |
| M8.5 Voice shortcuts `3228:9079` | MB-H2 |

**M9 Matrix Store** (`3210:190625`)

| Frame (node) | Requirement |
|---|---|
| M9.1 Store · home `3230:8850`, M9.2 dark `3230:8993` | MB-T1, MB-F7 |
| M9.3 Search `3230:9043` | MB-T1 |
| M9.4 App detail `3230:9188` | MB-T1 |
| M9.5 Install · review integrations `3230:9268`, M9.6 Install · permissions consent `3230:9339` | MB-T2 |
| M9.7 Installed `3230:9453` | MB-T2 |
| M9.8 Run an installed app `3230:9507` | MB-T3 |

**M10 Files, Office & Mail** (`3210:190629`)

| Frame (node) | Requirement |
|---|---|
| M10.1 Files on any computer `3231:9328` | MB-O1 |
| M10.2 Doc · read and approve edits `3231:9510` | MB-O2 |
| M10.3 Sheet · quick view `3231:9577` | MB-O2 |
| M10.4 Mail · inbox `3231:9671`, M10.5 Approve a drafted reply `3231:9791` | MB-O3 |
| M10.6 Calendar · proposed event `3231:9860` | MB-O3 |
| M10.7 Light editing `3231:10002` | MB-O2 |

**M11 Team, Discover & sharing** (`3210:190633`)

| Frame (node) | Requirement |
|---|---|
| M11.1 Team · people and AI employees `3232:9826` | MB-G1 |
| M11.2 Invite people `3232:9969`, M11.3 Accept an invite `3232:10098`, M11.4 Invite expired or revoked `3232:10136` | MB-G1 |
| M11.5 Share an app `3232:10176` | MB-G2 |
| M11.6 Discovery interview · consent `3232:10288`, M11.7 Interview · live `3232:10346`, M11.8 Review transcript and send `3232:10417` | MB-G3 |

**M12 Settings, account & billing** (`3210:190637`)

| Frame (node) | Requirement |
|---|---|
| M12.1 More tab `3233:10181` | MB-P3 |
| M12.2 Settings home `3233:10423`, M12.3 dark `3233:10608` | MB-P1, MB-F7 |
| M12.4 Computers `3233:10646` | MB-P1 |
| M12.5 Agents and providers `3233:10782` | MB-P1 |
| M12.6 Notifications `3233:10874` | MB-P1 |
| M12.7 Appearance `3233:10999` | MB-P1, MB-F6 |
| (header scope, no frame yet) upgrade when the free computer sleeps, sign out, export, delete | MB-P2, MB-P1 |

**M13–M15 (header only) and messaging boards**

| Frame (node) | Requirement |
|---|---|
| M13 Telegram & WhatsApp check-in `3210:190642` | MB-L1–L2 |
| M14 Widgets & Watch `3210:190646` | MB-W1–W2 |
| M15 Journey coverage `3210:190650` | MB-J1 |
| Board 61 (page 🧪 Studio `3026:2`, section `3142:108007`): 41.0 decision table `3140:86585` | WS-13 (desktop reference, no mobile frame) |
| 41.1 WhatsApp onboarding by phone number `3140:86930` (Matrix side `3140:86651`) | MB-L2 |
| 41.2 WhatsApp conversation `3140:87453` | WS-13 (the conversation runs in WhatsApp; Matrix side shows in Chats via MB-C1) |
| 41.3 WhatsApp approval links `3140:87956` (approval page `3140:87519`) | MB-L1 |
| 41.4 Telegram fallback `3158:148770` | MB-L2 |
| Board 62 Slack (`3142:108011`): 42.0 `3141:87648`, 42.1 `3141:87652`, 42.2 `3141:87813`, 42.3 `3141:88153`, 42.4 `3141:88506` | Desktop-only Slack admin (WS-13). Native and Web Mobile show "Manage on desktop" in More → Messaging (MB-L2); parity exception 5 |

## 3. Requirements

**Foundations**
- **MB-F1** Every M/* component exists twice: in `apps/mobile/components/m/` (React Native) and in `shell/src/components/mobile/m/` (Web, built on `packages/ui` primitives). Both read tokens from `@matrix-os/brand/tokens` plus a Mobile collection, `apps/mobile/lib/m-tokens.ts`, which is plain data (touch 44, margin 16, sheet radius 20). `theme-v2.ts` derives its colors from brand tokens, and a test fails on any new hex literal under `components/m/`.
- **MB-F2** With `studio_v2_mobile` on, the tab bar is Studio, Inbox, Rabbits, Brain, More. Inbox carries the needs-you badge (cap "99+"). Pressing the active tab again pops to the root. With the flag off, today's five tabs render unchanged. Every existing URL keeps resolving: `/agents` redirects to Inbox, `/terminal` to Studio, `/settings` and `/apps` to More.
- **MB-F3** Every screen has loading (skeleton rows after 150 ms, never before), empty (M/Empty state with one CTA, never a success message), error (M/Banner Error with Retry) and offline (M/Banner Offline) states. A partial failure puts a banner on the failing part only (one computer's section, never the whole list).
- **MB-F4** Renderers call only `@matrix-os/client`, through `apps/mobile/lib/client.ts`. That adapter passes the Clerk token provider, `fetch` and `WebSocket` to `createMatrixClient`. Each computer is addressed through `client.computer(slot)` (WS-2 S1 name). Subscriptions use the WS-2 S5 convention, `client.computer(slot).subscribe(op, { after })`. New code may not import `lib/gateway-client.ts` or `lib/requests/*`; an ESLint `no-restricted-imports` entry in `apps/mobile/eslint.config.js` enforces this.
- **MB-F5** Business and presentation logic comes from the DOM-free model subpaths, such as `@matrix-os/ui/studio/model`, never a native copy. Where a sibling has no model subpath yet, WS-17 asks for it through a WS-2 contract PR and does not write a fork.
- **MB-F6** Accessibility (M2.13, M4.14): every text scales with Dynamic Type up to AX1 (135%). Rows grow, titles wrap to two lines or truncate with an ellipsis, nothing clips, quick actions keep 44 pt. Status is always icon plus word. Every control has a VoiceOver/TalkBack label. Reduced motion removes every hitstop and pulse.
- **MB-F7** Dark mode (M1.2, M2.2, M3.3, M4.2, M5.3, M6.2) is a token mode switch, never a second set of components. Terminal colours come from the Studio `term/*` variables via WS-1 `resolveTerminalTheme()`.

**M1 Sign in and onboarding**
- **MB-A1** Sign-in keeps today's Clerk flows, restyled to M1.1–M1.3: Apple first on iOS, then email code and OAuth; self-hosted users connect their own server. The email code uses six boxes with one-time-code autofill; a wrong code shakes once and keeps the digits; an expired code offers Resend. M1.14 errors (expired code, no network, wrong sign-in method) show a plain reason and the next step, never a raw provider error. Expired sessions return to sign-in with the draft route preserved.
- **MB-A2** Device approval (M1.4, WS-15 LC-2): a `matrix login` or Electron request opens a sheet from a push or a QR scan. It shows the client kind, command label, computer, time, /24 prefix and the code, which must match the requesting device. Approve requires device authentication (`expo-local-authentication`); Deny is one tap. An expired request says so.
- **MB-A3** Plan choice (M1.5): free = your own machines plus one free cloud computer that sleeps; no card; the choice is never final. Native Mobile shows only the free plan and read-only plan status. `allowsExternalPurchaseLinks()` (`lib/store-policy.ts:17`) gates every price and upgrade element, and a native test asserts they are absent. Web Mobile shows the full WS-15 plan cards.
  - On iOS, [spec 2796](../2796-ios-in-app-purchases/spec.md) supersedes this rule and parity exception 2 in § 11: plans and credit are sold with Apple In-App Purchase. Android is unchanged.
- **MB-A4** Pair your Mac (M1.6): the pairing code links the CLI to the account; the row turns green when the Mac connects; waiting shows a visible timer (10 min), never an endless spinner. Free computer starting (M1.7): real step names from WS-15 provisioning; leaving is safe and a push says when it is ready; a failed step shows its reason and Retry.
- **MB-A5** Her onboarding (M1.8–M1.10) runs full screen on WS-7 `brain.onboarding.*` over WS-14 `voice.sessions.open`. The mic permission is asked only after "Start talking"; "Type instead" is always one tap away. Each discovery is a card you keep or drop, and nothing is saved without a tick. The keep button states the exact count.
- **MB-A6** Hatching the first rabbit (M1.11) uses WS-6 `rabbits.drafts.{create,update,hatch}` and lands on Rabbits (MB-R4 impact frame).
- **MB-A7** Push permission (M1.12–M1.13): the pre-prompt appears after the first agent runs (`growth.getFirstRun` reports `agent_started`), never at launch. It shows a real example and the four kinds (approval, question, failed, finished). "Not now" keeps in-app badges and asks again only the next time something needs the user (at most once per 7 days). The iOS system alert follows only after the pre-prompt's Allow. A denial gives the Inbox a persistent "Turn on notifications" row. Web Mobile: see open question 7.

**M2 Home / Studio**
- **MB-S1** A horizontal strip of M/Computer cards (M2.1, M2.3): "All computers" first, then each computer in the desktop sidebar order, with status and running count. Tapping a card filters. Data comes from `client.computers.list()` plus WS-3 `studio.computerSummary`, with at most 6 requests in flight. The selection persists per user.
- **MB-S2** Below the strip, the sessions as M/Session rows, grouped per computer (All) or per project then chats (one computer). Each row shows status, name, project, computer and last activity. The list is virtualized (FlashList), paged 50 at a time, and resumes each computer's stream from its cursor. Each computer section loads on its own (M2.4).
- **MB-S3** Swipe left gives Pin and Archive (M2.9); a full swipe archives; long-press adds Rename and Move to computer. Pin, rename and archive are optimistic. Archive removes the row at once and shows a 5 s Undo toast (M2.10); the request is sent when the toast closes; on failure the row returns with a short error, never silently. Swipe commits at 40% of travel with 8 pt of slack.
- **MB-S4** Reconnect grace (M2.7): nothing changes for 800 ms of missed heartbeat; then the amber Reconnecting banner; Offline only after 5 s. Rows keep their last state, stamped with its age. An offline computer (M2.8) dims its sessions and shows last-seen plus Reconnect (wake over Matrix) and Move (send the work to another computer, open question 11). A sleeping free computer shows "Asleep" with **Wake** (WS-15), never "Offline" (M2.5). Native shows no upgrade CTA.
- **MB-S5** The launch cache adds the kinds `studio-computers` and `studio-sessions` to `kinds` in `lib/query-cache-persistence.ts:37`, so a cold start paints cached computers first (M2.4). Pull to refresh (M2.6) asks every computer for fresh state, keeps rows visible, and resumes each stream from its cursor (no drops, no duplicates), with the refresh haptic (`withRefreshTap`, `lib/haptics.ts:43`).
- **MB-S6** New session sheet (M2.11) from the + button: Agent, Terminal or Chat; computer and project default to the last used; Start sits at the bottom. Agent uses WS-4 `agents.spawn` with `target: tab`; Terminal uses WS-1 tab create; Chat uses WS-5.
- **MB-S7** Phone offline (M2.12): show last known state with its age. Pin, rename, archive and move queue locally (≤ 50 items, 24 h, replayed in order with their `clientRequestId` on reconnect). Approvals, permissions, race picks and sends to a terminal never queue (MB-I4). One computer failing shows an inline error in its section; the rest stays.
- **MB-S8** iPad regular width (M2.14–M2.15, width ≥ 768 pt): the tab bar becomes a rail, the sidebar matches the desktop (computers on top, sessions below), and the session opens beside it with children at the bottom. Compact width on iPad (Split View, Slide Over) uses the phone layout.

**M3 Session view**
- **MB-V1** Opening a session never steals it (M3.1): it attaches as observer and shows the live stream with typing off. "Take control" takes the writer lease (M3.2). `lease-revoked` falls back to observe with "Resume here". Attaching (M3.13) shows the cached screen at once when there is one, otherwise skeleton lines after 150 ms; the stream then resumes from its cursor.
- **MB-V2** Key accessory bar per `3211:470`, M3.2 and M3.4. Page 1: Stop (ctrl-c), esc, tab, ctrl, ↑, ↓, 1/2. Page 2: Home, End, ⇧tab, Paste, ←, →, 2/2. Ctrl arms for one key and then releases (filled state). Holding an arrow repeats. With a hardware keyboard the system keyboard hides and only the bar stays. Every key is 44 pt tall. A sideways swipe changes pages. This reuses `TerminalControlBar.tsx` and `buildTerminalControlSequence` (`lib/terminal-state.ts:244`).
- **MB-V3** Tabs and panes (M3.5): the workspace's tabs as live tiles (WS-1 tab names); a split tab shows both panes; swiping a tile up closes it with a 5 s Undo. Split view on a phone (M3.6): desktop splits stack vertically, a handle resizes, tapping a pane focuses it, and zoom gives one pane the full screen. The likely-next session is warm-attached through the WS-1 warm-attach manager.
- **MB-V4** Steer or queue (M3.7): Steer never kills work. "Now" is read at the next step, "Queue" after the current tool call, or broadcast to the children. Uses WS-5 steer/queue for chat-backed sessions and WS-4 `agents.nodes.send` / `agents.broadcast` for terminal sessions.
- **MB-V5** Spawn picker (M3.8), from ⋯ › Spawn or when an agent asks: split, tab, space or another computer (`agents.spawn` targets `split_below|tab|space|computer`; on a phone a split renders stacked per MB-V3). Focus stays on the parent by default. See open question 2.
- **MB-V6** Children (M3.9): an M/Child card strip from `agents.nodes.children` shows live status, where each child runs and its last line. Finished children stay listed until the parent ends. Tapping opens the child; the parent keeps running. A blocked child's question (M3.10) appears inline in the parent and in the Inbox, once; answering either clears it everywhere.
- **MB-V7** Reconnecting inside a session (M3.11): output dims after the 800 ms grace; typed keys are held as faint pending text and sent in order on reconnect, following the WS-1 held-input rule (2772 §TerminalView): they are sent only if the session re-attaches within the 5 s offline threshold. Past 5 s they are dropped with the visible notice "N keystrokes were not sent", so delayed input never lands in a changed terminal. The mobile buffer stays smaller than WS-1's 64 KB: at 4 KiB or 256 frames the keyboard disables with "Reconnecting, input paused". Nothing is ever dropped silently. A failed session (M3.12) shows exit code, age, what is kept, Restart (reruns the same command) and Ask Medic (hands it to the WS-6 Medic rabbit).

**M4 Inbox and approvals**
- **MB-I1** The Inbox (M4.1) lists `agents.inbox.list` across all computers, oldest first, showing kind, source rabbit or agent, computer and age. Row quick actions: Review (Approval), Allow (Permission), Answer (Question), Pick (Race), Retry (Failed). WS-4 wait-graph cycles show as a Failed-style row with Stop. Items are the same as desktop Activity, read from one ordered stream.
- **MB-I2** Empty truth (M4.3): "All caught up" says what is true right now (who is still working, what finished, with live counts). It appears only when every computer answered within 60 s; otherwise the Inbox reads "2 computers unreachable: can't confirm".
- **MB-I3** Readable diff (M4.4): unified diff in 12 pt mono, soft-wrapped, one file at a time with `+N −M` per file (paged 500 files). Tapping a line adds a comment; comments batch to the agent through WS-4 `agents.reviewBatches.{create,add,send}`. Deny and Approve stay pinned at the bottom.
- **MB-I4** Deciding (M4.5, M4.9): an approve or deny paints within one frame, plays the hitstop (§4) and collapses the row. Undo stays for 5 s **before** the decision is sent; when the app goes to the background the pending decision is sent immediately. The decision calls `agents.approvals.decide` with the WS-4 APR-8 fields `{revision, decision, actionDigest, sessionGeneration, clientRequestId}` (`decision`: `allow_once`, `allow_session`, `deny`), and is applied exactly once. A `stale_approval` reply shows the calm "Already answered on Mac" notice with the real outcome (M4.9), never an error and never a silent revert. An approval past its hold shows only Open ("Answer in the pane", APR-4). Offline, approve is disabled with "Reconnect to approve", and nothing is queued.
- **MB-I5** Permission and trust prompt (M4.6): who asks and who spawned it, exactly what it can do, and how long the grant lasts. Deny is always one tap. "Always allow" changes the rule and is revocable in Settings (needs a WS-4 option, open question 12).
- **MB-I6** Race (M4.7–M4.8) through `agents.races.{get,diff,pick}`: only finished runs whose tests ran can be picked. Picking plays the hitstop. With zero finished runs, Pick is disabled and says why; a timed-out run without tests can never win. Launch and compare stay desktop-only.
- **MB-I7** Push (M4.10–M4.11, M/Push notification): only needs-you, failures and finished runs the user started notify, grouped per computer (`threadIdentifier` = computer). Copy names the agent, the ask and where it runs. Approvals use the category `matrix.approval` with Approve and Deny (iOS `authenticationRequired`; Android requires unlock) and Open in Matrix; an approval whose diff exceeds 200 lines offers only Open. An action posts a single-use action token plus a device proof to `POST /api/mobile/actions` (§6). A failure posts a local "Couldn't apply. Open Matrix" notification. The phone registers for push with every computer (at most 20), not just the active one.
- **MB-I8** Live Activity (M4.12, M/Live Activity) for the session the user started from the phone: step, timer, children and needs-you counts, and Open. It also starts from Session view ("Follow on Lock Screen"). At most 2 run per device. It ends with the result and never shows "done" when nothing ran. Dynamic Island (M4.13): compact is the rabbit tinted working or needs-you plus the count; minimal is the tinted rabbit; a needs-you ask expands once (with Deny/Approve), and later asks only update the count. Updates come through the gateway coalescer and the platform APNs relay. The Approve/Deny intents use the same action token and device proof with `authenticationPolicy = .requiresAuthentication` (L1 spike). Android shows an ongoing progress notification instead.
- **MB-I9** The app badge is the sum of needs-you counts across computers. A Notification Service Extension adds up the per-computer counts held in the App Group.

**M5 Chat**
- **MB-C1** New chat and streaming (M5.1–M5.2): the master chat has a project-free default; suggestions come from recent work; the composer (`3212:226710`) shows where it runs and which model. Messages render as a soft user bubble, plain assistant text, the work log under "Worked for…" (M/Tool call rows) and inline diffs. The stream resumes from its cursor after a drop without duplicating text. Chats are reachable from Studio (as chat sessions) and from More → Chats.
- **MB-C2** Model picker sheet (M5.4): harness, model, effort and permission mode in one sheet, from the same Provider V3 snapshot as Settings; "Paid through" always names the access source.
- **MB-C3** Attachments (M5.5): photos, camera, phone files, Matrix files on any computer (WS-9 `files.*`) and a session snapshot. Uploads show progress in the composer and can be removed before sending. The existing attachment policy (spec 555) bounds sizes.
- **MB-C4** Dictation (M5.6, Dictating state): hold or tap the mic; live transcription fills the composer through WS-14 `speech.dictation.open`; nothing sends until the user taps send; Stop is the red square. When offline, on-device recognition is used where the OS offers it.
- **MB-C5** Fork and rewind (M5.7–M5.8) by long-press on any message, through WS-5 `chats.fork`, `chats.rewind` and `chats.undoRewind`. Rewind hides later messages and restores files. The marker states what changed (messages and files), and its Undo stays until the user sends the next message.
- **MB-C6** Memory controls (M5.9) through `memory.list`, `memory.forget` and `memory.restore`: per chat, read memory, save new memory, and the exact items used, each with Forget. Incognito chats read nothing and save nothing.
- **MB-C7** Out of credit (M5.10): the message is kept, and three ways forward are explicit (WS-15 top-up on Web Mobile only, own key, switch to a free model). Native follows `allowsExternalPurchaseLinks()`. Never a raw provider error.

**M6 Rabbits**
- **MB-R1** Gallery (M6.1) through `rabbits.list`: the same rabbits as desktop R.1, with a status ring on the plush avatar (`resolveMascotAsset`), role, where it lives and today's cost. Hatch starts the four-step flow; templates live behind +. Empty (M6.6) explains a rabbit in one sentence with one action.
- **MB-R2** Profile (M6.3–M6.4) through `rabbits.get`, split into three tabs: traits as draggable sliders and needs as meters (empty when blocked); skill bars that fill only from measured results, each with its evidence; inventory (tools and computers it may use); memories linking to Brain. Model and prompt sit behind Advanced. Actions: pause, resume and archive.
- **MB-R3** One-tap Needs-you fix (M6.5, desktop R.10) through `rabbits.needs.fix`: the empty need, why it matters and the one grant that fixes it. The grant applies optimistically and the meter refills with one short pulse.
- **MB-R4** Hatch (M6.7–M6.11, and M1.11 for the first rabbit) through `rabbits.drafts.{create,update,hatch}` in four steps: Purpose (plain words or one of the 18 templates; the builder may run one real task first), Personality (look from the plush family and four trait sliders with a live preview; model and prompt under Advanced), Skills (tools with the exact scope per tool, off unless the purpose needs them; the scope line is the consent) and Environment (computer, autonomy, budget and hours, showing the consequence of each choice; the fourth autonomy step sits under Advanced). Hatching plays the impact frame (§4) and starts a real first task, so success is never empty.

**M7 Brain**
- **MB-B1** Brain home (M7.1): the Ask bar first, then today, personal apps and recent notes; Personal and Company are one switch apart. Ask (M7.5) calls `brain.ask` and shows sources as tappable chips; with no source it says so instead of answering. The daily note (M7.6) uses `brain.daily.get`: calendar, todos and notes in one Markdown file, rabbit-made items marked with who and when, light editing only. Empty vault (M7.13) offers three ways to start, voice setup first, and never says "All synced" with nothing to sync.
- **MB-B2** Quick capture calls `brain.captures.create` from text, voice, the share sheet (M7.3: optional note, tags and a rabbit to act on it) and a widget (M7.4: opens straight into capture with the keyboard up). A capture saves locally at once, offline too, and syncs later (queue ≤ 50, 24 h). Matrix files it (todo, note, person) and says where, with Undo.
- **MB-B3** Personal apps (M7.7–M7.11) open through the existing app runtime (`components/AppRuntimeFrame.tsx`) in their mobile layout; the app code is WS-7's (`home/apps`). Rules the mobile shell must hold: Subscriptions reads Gmail receipts read-only and "Cancel help" only drafts an email; Personal CRM "Nudge" only drafts a message; Birthdays labels unconfirmed dates; Chores ticks are optimistic and sync to everyone in the rota; Todo swipe-to-snooze or delete has a 5 s Undo.
- **MB-B4** Company brain chat (M7.12) through `companyBrain.{home,ask,search}`, read-only, with permission-aware citations: a source the user cannot open is named with who to ask, and its content is never used in the answer.

**M8 Voice**
- **MB-H1** Her mode (M8.1–M8.4) runs full screen on `voice.sessions.open`: live captions, a short pause hands the turn to Matrix, barge-in, and Mute, Type and End in thumb reach. Actions appear as cards with progress and Undo while the conversation continues; risky actions ask out loud and on screen before they run. When voice is unavailable (mic denied, computer waiting, `voice.capabilities()` false) the screen says why and offers typing; with the mic permission off the button opens iOS Settings.
- **MB-H2** Voice shortcuts (M8.5, Native only): a Lock Screen widget, a Lock Screen control (iOS Controls; it may replace the torch at the user's choice), the Action Button and Siri ("Ask Matrix…") open Her mode; "Capture to Brain" opens capture. Android uses app shortcuts. Web Mobile has none of these (parity exception 1).

**M9 Store**
- **MB-T1** Native screens on `client.store` (M9.1–M9.4): home in one column (same store as desktop 79.1, reached from More and from search), search results with the matching snippet and why it matched, filter chips, "no results" suggesting a rabbit build it, and app detail with maker, ratings, screenshots, needed vs optional connections and a plain privacy line before any install action. Apps are free only, so no purchase UI is involved. Publishing shows status only (WS-8 exception).
- **MB-T2** Install (M9.5–M9.7): review integrations (needed vs optional, already-connected accounts reused, skipping optional ones states limited mode up front) with inline OAuth through `expo-web-browser`; the permissions consent screen says exactly what the app can and can't do and where its data lives, and Install is the consent. Success names a real result or says plainly that there is none yet, never a bare "Done"; the app also appears on the desktop with a badge and Undo.
- **MB-T3** Run an installed app (M9.8) full screen in the sandboxed runtime with the `window.MatrixOS` bridge (`AppRuntimeFrame`). Swipe down or the chevron closes. Limited mode is a banner, not a broken app.

**M10 Files, Office and Mail**
- **MB-O1** Files on any computer (M10.1) through WS-9 `files.{list,stat,recents}` and `FilePreview`: read, share and approve on the phone; moving large trees shows "Open on a computer".
- **MB-O2** Office (M10.2, M10.3, M10.7) through WS-10: a doc shows agent edits as tracked changes with accept or reject all, or per change, and comments go back to the agent; a sheet is read-only by default with pinch zoom, a frozen header row, tap-to-see value or formula, and the pencil for light edits. Light editing is text, headings, lists and checkboxes only, autosaves optimistically, and keeps both versions visible when the agent edited the same paragraph. Everything else shows "Open on a computer".
- **MB-O3** Mail and calendar (M10.4–M10.6) through WS-10: the inbox flags agent drafts and the badge counts drafts waiting; nothing is sent without the user. A drafted reply shows what it was based on with Send or Discard; Send has a 5 s Undo before it leaves. A proposed calendar event is outlined until decided; Accept sends invites only when there are guests.

**M11 Team, Discover and sharing**
- **MB-G1** Team (M11.1–M11.4) on WS-11 calls: the people and AI-employee board (tap an AI employee to watch its computer or assign a ticket; pending invites show their expiry); invite by emails, role and link, where the button counts real recipients and stays disabled with none; accept by universal link (`/i/:token`), with new users signing up first and landing back; expired and revoked invites get separate messages with one next step, and the inviter is told.
- **MB-G2** Share an app (M11.5): with the team (each uses their own data) or as an installable copy. The sheet says plainly that data is not shared; public links pass the store privacy check first (WS-8).
- **MB-G3** Discovery interviews (M11.6–M11.8): an interviewee takes a WS-12 voice interview on the phone, in the app or on Web Mobile from the link with no install. Consent is explicit before the mic starts; one question at a time with progress, the researcher rabbit and live captions; Skip is always allowed. The interviewee owns the transcript (edit, remove, delete everything), and redactions are listed. Admin Discover is desktop-only (WS-12 exception).

**M12 Settings**
- **MB-P1** Settings (M12.2–M12.7) shows the common desktop pages grouped like iOS; the sections hidden on desktop (`HIDDEN_SECTION_IDS`: Channels, Skills, Security, Cron, Plugins) stay hidden. Computers (M12.4): the desktop list with honest states (asleep is not offline; retrying shows its count), switch, rename, wake, and Add (pair a Mac, SSH server or Matrix computer). Agents and providers (M12.5): the V3 provider snapshot with each harness, its account and "Paid through"; harness sign-in opens a terminal on the computer when needed. Notifications (M12.6): four kinds, quiet hours with one break-through rule, fallbacks, devices, Live Activities and widgets switches, and revoking "Always allow" rules, on spec 652 preferences. Appearance (M12.7): theme follows the system by default, Reduce motion removes the hitstop moments, text size defers to Dynamic Type. Also sign out, export and delete (`app/settings-detail/delete-account.tsx`).
- **MB-P2** When the free computer sleeps, Native shows Wake and the read-only plan. Web Mobile also shows the upgrade card (WS-15 L4.x).
- **MB-P3** More tab (M12.1): Agents first (the cross-computer running view from WS-4, Schedules and Team), then apps (Store, Files, Office, Mail, Messaging), then Settings. Schedules needs an owner (open question 13).

**M13 Check-in** (M13 frames not drawn; boards 61/62)
- **MB-L1** Approval links from WhatsApp and Telegram (`https://app.matrix-os.com/approve/:token`, WS-13 spec 2795) open the native approval card when the app is installed (associated domains and asset links for `app.matrix-os.com/approve/*`), and the platform-served Web page otherwise. The native card resolves and decides through the WS-13 SDK with the user's Clerk session; the token is never consumed by a view.
- **MB-L2** More → Messaging (41.1, 41.4) on the WS-13 SDK: overview, link or unlink the WhatsApp/Telegram rabbit by phone-number code, and voice-note and messaging-first preferences. Slack admin (42.2–42.4) shows "Manage on desktop".

**M14 Widgets and Watch** (frames not drawn)
- **MB-W1** iOS widgets. Home: small (needs-you count) and medium (top 3 inbox rows plus working count). Lock: circular (count) and rectangular (top row). A capture widget opens Brain capture (M7.4) and a Lock Screen widget opens Her mode (M8.5). Android: small and medium. Tapping a widget deep-links to Inbox, the item, capture or Her.
- **MB-W2** An Apple Watch glance shows the needs-you count and the top 3 rows, and taps open the iPhone. The notification actions from MB-I7 mirror to the Watch automatically. This sits behind `ws17_watch`.

**M15 Journey coverage**
- **MB-J1** `specs/2794-mobile/coverage.md` lists every journey J0–J15 against its mobile frames and states the desktop-only reason for each gap. CI fails if a journey has no mobile row.

## 4. UX rules from the quality bar

- **Perceived latency:** a tap changes state within 1 frame (16 ms). Skeletons appear only after 150 ms. Session rows prefetch the summary and terminal snapshot on press-in, and the top needs-you session is warm-attached.
- **Optimistic UI:**
  - Pin, archive, rename, approve, send and move apply instantly and reconcile by revision.
  - On conflict, the user's version stays visible next to the server's, with **Keep mine** and **Use theirs**. Local state clears only after the server confirms.
- **Coyote time:**
  - 800 ms before Reconnecting and 5 s before Offline (M2.7, M3.11).
  - For 800 ms after the app returns to the foreground, no Reconnecting state shows.
  - Close, archive, delete and approve get a 5 s Undo; the rewind marker keeps Undo until the next send (M5.8).
  - Swipe actions commit at 40% of the travel, with 8 pt of slack.
- **Hitstop:** approving, hatching, picking a race winner and merging get a 70 ms settle (within the 60–80 ms band), `successHaptic()` (`lib/haptics.ts:30`) and one accent pulse on the changed row (M4.5, M1.11, M4.7, M6.5). All of it is skipped when `useReduceMotion()` (`lib/use-reduce-motion.ts:49`) is on. Routine actions get none.
- **Graceful degradation:**
  - Offline computers show dimmed sessions with Reconnect and Move.
  - Push denied → an Inbox row.
  - Live Activities disabled in iOS settings → the Settings row says so.
  - Voice unavailable → typed Her; dictation offline → on-device recognition where available.
  - The routed browser becomes the streamed browser.
  - No credit → the message is kept with three ways forward (M5.10).
  - An older computer without `/api/mobile/*` → plain push without actions.
- **Progressive disclosure:** More holds the long tail. Rabbit model and prompt sit behind Advanced. Settings shows common rows first. Long-press holds secondary row actions.
- **Information scent:**
  - Computer cards show their running count.
  - Inbox rows show source, computer and age; notifications name the agent, the ask and the computer.
  - Tab badges show counts. The keep button in Her onboarding states how many items it keeps.
  - A row whose target is empty says so ("No sessions").
- **Liveness:**
  - Every status dot carries `asOf`. After 60 s it renders as stale ("as of 2m").
  - A Live Activity sets `staleDate` to 2 min after its last update.
  - A widget shows "Updated 10:42" once its data is older than 15 min.
  - Waiting states have visible timers and an end (pairing 10 min, provisioning steps from WS-15).
- **Deadlock freedom:** WS-4 cycles show in the Inbox with Stop. The client has no blocking waits: each network call has a timeout (10 s API, 30 s download) and an owner. Gateway mobile code takes at most one lock (the per-owner advisory lock) and makes no network call inside it or inside a transaction.
- **Linearizability:**
  - Inbox, Studio, push, Live Activity, widget and Watch all derive from WS-4's ordered stream and decide through one CAS (APR-3).
  - An action token and the in-app path share a `clientRequestId` scheme, so an approval applies exactly once.
- **Vacuously true:**
  - "All caught up" appears only when every computer answered within 60 s (MB-I2).
  - The widget never shows "All clear" from a stale snapshot.
  - A session or Live Activity is "Done" only on `node.finished`, never because no events arrived.
  - A race has no winner with zero finished runs (M4.8).
  - Every required test lane asserts at least one executed test or flow.

## 5. Data model and contracts

**Gateway owner Postgres** (`packages/gateway/src/mobile/schema.ts`). The module has its own runner and table `mobile_schema_migrations` and takes an advisory lock, following `bootstrapNotificationDatabase` (`packages/gateway/src/notifications/schema.ts:114`, called from `startup/owner-database.ts:230`). Spec 652 tables are not touched. Every change is expand-only, and older bundles ignore these tables.
- `mobile_device_capabilities(owner_id, token_hash PK, capabilities text[] ≤ 8, device_secret bytea(32), app_build, updated_at)`. Upserted with `INSERT … ON CONFLICT (token_hash) DO UPDATE`. A row is removed when its push token is unregistered or swept. `device_secret` is never returned or logged.
- `mobile_action_tokens(token_hash PK, owner_id, device_token_hash, approval_id, approval_revision, action_digest, session_generation, allowed text[], expires_at, claimed_decision null, claimed_at null, consumed_at null, created_at)`. Index on `(owner_id, expires_at)`.
- `mobile_live_activities(activity_id PK uuid, owner_id, device_token_hash, subject_kind, subject_ref ≤ 200, apns_token, state, revision, last_sent_at, last_payload_hash, started_at, ends_at, ended_at)`.

**Contracts** (`packages/contracts/src/mobile.ts`, subpath `@matrix-os/contracts/mobile`, all `.strict()`):
- `MobileCapabilitySchema`: `actions_v1 | live_activity_v1 | widget_v1 | nse_badge_v1`.
- `MobileCapabilitiesRequestSchema {pushTokenHash, capabilities ≤ 8, appBuild ≤ 32, deviceSecret: base64url(43)}` (the secret is sent once, at registration, over TLS).
- `MobileActionRequestSchema {token: base64url(43), decision: approve|deny, clientRequestId: uuid, issuedAt: epoch ms, proof: base64url(43)}`, where `proof = HMAC-SHA256(deviceSecret, tokenHash‖decision‖clientRequestId‖issuedAt)`.
- `MobileActionResultSchema`: `applied | already_decided{decision} | expired`.
- `PushApprovalPayloadSchema {v:1, notificationId, approvalId, revision, actionToken, handle, runtimeSlot?, diffLines}`.
- `LiveActivityRegisterSchema`.
- `LiveActivityContentStateSchema` (title ≤ 60, detail ≤ 80 and empty when previews are off, progress, children ≤ 99, needsYou, state, updatedAt, approval?). Serialized it is ≤ 3 KB, which keeps it under the APNs 4 KB limit.
- `WidgetSnapshotSchema` (≤ 4 KB, ≤ 3 rows).
- `MobileDeepLinkSchema`, a discriminated union of studio, session, inbox, approval, approval_link, chat, rabbit, capture, store, invite, interview and settings.

**OpenAPI** (WS-2 generator): `PUT /api/mobile/devices/capabilities`, `POST /api/mobile/actions`, `POST /api/mobile/live-activities`, `DELETE /api/mobile/live-activities/{activityId}`. The platform route `POST /internal/push/apns` is internal and kept out of the public document.

**SDK** (`@matrix-os/client/mobile`, owned by WS-17 inside WS-2's package): `mobile.devices.setCapabilities`, `mobile.actions.submit`, `mobile.liveActivities.{register,end}`.

**Events:**
- `mobile.live_activity.ended` on WS-2's stream.
- PostHog: `mobile_tab_viewed`, `mobile_approval_decided{source: inbox|push|live_activity|widget|watch|link}`, `mobile_live_activity_started`, `mobile_widget_tapped`, `mobile_push_permission{result}`. Error tracking captures generic codes only.

## 6. Security architecture

| Route | Principal | bodyLimit | Validation and notes |
|---|---|---|---|
| `PUT /api/mobile/devices/capabilities` | Owner, request-principal helpers | 2 KiB | Zod body; rejects a push token not registered to the owner; collaborator and preview principals get 404 |
| `POST /api/mobile/actions` | Action token plus device proof (exact path added to `PUBLIC_PATHS`, `packages/gateway/src/auth.ts:80`; verified in the handler) | 1 KiB | Zod body; `issuedAt` within ±5 min; 10/min per token hash, 60/min per owner (in-memory LRU, 4,096 keys, swept every minute) |
| `POST /api/mobile/live-activities` | Owner | 2 KiB | Zod body; ≤ 2 per device, ≤ 8 per owner, enforced under the per-owner advisory lock |
| `DELETE /api/mobile/live-activities/:activityId` | Owner | 1 KiB | `activityId` Zod uuid; owner match in the `WHERE` |
| Platform `POST /internal/push/apns` | Runtime HMAC credential, scope `push:apns`, timestamp ±5 min, nonce LRU 10,000 | 8 KiB | Relays only `liveactivity` and `background` push types; Zod body |
| Platform `/.well-known/apple-app-site-association`, `assetlinks.json` | Public, static | n/a | Lists `/approve/*`, `/i/*`, `/interview/*` only |

- **Reaching the gateway without a Clerk session.** A notification action can run before the app has a fresh Clerk token. The payload supplies the issuing `runtimeSlot` for a non-primary runtime. The app sends it to `https://app.matrix-os.com/vm/<handle>/api/mobile/actions?runtime=<runtimeSlot>` when present and to `/vm/<handle>/api/mobile/actions` for the primary runtime. The platform bypasses Clerk only for the exact POST path. An omitted selector means an exact `primary` lookup. Reject malformed or repeated selectors and a missing requested slot before forwarding. The selected gateway verifies the token and device proof.
- **Action tokens:**
  - 32 random bytes, stored as SHA-256.
  - Bound to owner, device, approval, revision, `actionDigest`, `sessionGeneration` and the allowed decisions.
  - TTL is min(30 min, the approval's `expiresAt`, its hold end). Single use.
  - Minted only for devices with `actions_v1`, and only when the approval is human-decidable and its diff has ≤ 200 lines.
  - A leaked push payload (Expo, APNs or FCM logs) is not enough: the request also needs the device proof, whose secret lives only in the Keychain access group shared with the app's extensions.
- **Applying a decision:**
  1. Claim: `UPDATE mobile_action_tokens SET claimed_decision = :d, claimed_at = now() WHERE token_hash = :h AND consumed_at IS NULL AND expires_at > now() AND (claimed_decision IS NULL OR claimed_decision = :d) RETURNING …`. No row → `already_decided` or `expired`. A concurrent Approve and Deny on the same token cannot both win.
  2. Call WS-4 `ApprovalDecisionPort.decide({approvalId, revision, decision, actionDigest, sessionGeneration, clientRequestId: tokenHash, actor: {kind: "human", via: "mobile_action"}})` (2782 APR-8) outside any transaction.
  3. Mark consumed: `UPDATE … SET consumed_at = now() WHERE token_hash = :h AND consumed_at IS NULL`.

  A retry with the same decision after a crash between steps 1 and 3 re-runs step 2. WS-4 finds the stored decision for `(approvalId, clientRequestId)` and returns the earlier result with `replayed: true`, so step 3 then consumes the token and the device gets the same outcome. A `stale_approval` reply (another surface answered first) also consumes the token and shows the real outcome.
- **APNs keys** live only on the platform, under the same rule as Pipedream. A VPS never holds them.
- **Push payloads** carry no session text unless `content.showPreview` is on (default off, `packages/contracts/src/notifications.ts:54`). The widget snapshot and Live Activity follow the same rule. App Group storage and the Keychain device secret are wiped at sign-out.
- **Deep links** (`app/+native-intent.ts`, universal links) parse with `MobileDeepLinkSchema`. Anything unknown lands on Studio. There are no raw paths. Tokens in links are redacted from PostHog `$current_url`.
- **Errors** return the codes `action_expired`, `already_decided`, `rate_limited`, `invalid_request` and `unavailable` (also the answer of a disabled `featureGate`). APNs, Expo, Postgres and Zod details stay in server logs. The app maps codes through an allowlist to copy and falls back to a generic message for anything else.
- **Network:** every gateway→platform and platform→APNs fetch uses `AbortSignal.timeout(10_000)`. No mobile route fetches a user-supplied URL server-side, so SSRF checks do not apply; integration OAuth runs in `expo-web-browser` on the device.
- **Third-party data flow:** push tokens and payloads go to Expo, APNs and FCM; Live Activity payloads go to APNs through the platform. None carry session text unless previews are on.

## 7. Integration wiring

- **Startup (gateway):** `createMobileServices({ownerDb, pushAdapter, approvals, agentStream, platformRelay, now})` runs from one line in `server.ts`, after the push adapter and WS-4 services, and the routes mount once. It runs the schema bootstrap, reloads active Live Activities, subscribes to the WS-4 stream once per owner, and starts the sweepers. The push composer in `channels/push.ts` calls `mobile.decoratePush(device, attention)` additively, adding the category, thread id and token.
- **Shutdown (gateway):** `close()` runs before the owner database is destroyed: unsubscribe from the WS-4 stream, flush or drop each coalescer pending slot (one final send with a 2 s budget), clear the sweeper timers and rate-limit maps, then return. Requests arriving after `close()` get 503 `unavailable`.
- **Startup (app):** `app/_layout.tsx` resolves flags (PostHog, with a 4 s timeout falling back to the old tabs), builds the client, starts multi-computer push registration, and registers the background tasks (`silent-dismiss-task`, `mobile-action-task`, `widget-refresh-task`).
- **Flags:**
  - PostHog: `studio_v2` AND `studio_v2_mobile` gates the IA, with `ws17_push_actions`, `ws17_live_activities`, `ws17_widgets` and `ws17_watch` under it.
  - Gateway kill switches: `MATRIX_MOBILE_ACTIONS_ENABLED`, `MATRIX_LIVE_ACTIVITY_ENABLED`.
  - Platform: `push.apns.enabled`.
  - Native targets ship in one binary and stay inert while their flags are off.
- **Consumes** (interface names as written in the owning spec; an interface missing there is an ask, marked "ask"):
  - WS-2 (2773): `createMatrixClient` (React Native-safe: no `node:` imports, injectable `fetch`/`WebSocket`), `client.computers.list()`, `client.computer(slot)`, the S5 subscribe convention, the OpenAPI generator, the `view-import-boundary` rule.
  - WS-1 (2772): tab create and attach over JSON frames, the warm-attach manager, `resolveTerminalTheme()`, the appearance read path.
  - WS-3 (2781): `@matrix-os/ui/studio/model`, `studio.computerSummary`, `StudioComputerIdSchema`.
  - WS-4 (2782): `agents.inbox.{list,counts,act,markRead}`, `agents.approvals.{get,decide}`, `agents.stream.subscribe`, `agents.nodes.{children,send}`, `agents.spawn`, `agents.broadcast`, `agents.reviewBatches.{create,add,send}`, `agents.races.{get,diff,pick}`, `agents.sessions.{rename,pin,archive}`, the `InboxSource` model, and the fake harness fixture. Asks: the internal `ApprovalDecisionPort` accepting `actor.via = "mobile_action"` as a human principal (APR-6); an always-allow option (MB-I5); session move (MB-S4).
  - WS-5 (2783): `chats.*` (including fork, rewind, undoRewind, steer, queue), `memory.*`.
  - WS-6 (2784): `client.rabbits.*`, `resolveMascotAsset`, the Medic hand-off.
  - WS-7 (2785): `brain.*`, `brain.onboarding.*`, `companyBrain.*`, `BrainCapturePort`.
  - WS-8 (2786): `client.store.*`.
  - WS-9 (2787): `files.*`, `FilePreview`.
  - WS-10 (2788): `client.office.home.list`, mail read and send-draft actions.
  - WS-11 (2789): roster, join and accept calls.
  - WS-12 (2790): interview respondent pages.
  - WS-13 (2795): the approval-link resolve/decide API for `/approve/:token`, and the messaging SDK. Ask: decide with a native Clerk bearer (no browser Origin).
  - WS-14 (2791): `voice.sessions.open`, `voice.capabilities`, `speech.dictation.open`.
  - WS-15 (2792): device approval, `billing.status`, `account.*`, `settings.appearance.*`, wake, provisioning steps.
  - WS-16 (2793): `growth.getFirstRun`, `deriveFirstRunState`.
- **Produces:**
  - `@matrix-os/contracts/mobile` and `@matrix-os/client/mobile`.
  - `mobile.decoratePush`.
  - Push delivery for WS-12 inbox kinds, WS-15 `lifecycle.waitlist.offered` (no trial events: there is no trial), and WS-16 waitlist invites (WS-16 spec 2793 lists push registration, mobile slots and deep links as WS-17 outputs).
  - The `BrainCapturePort` share-sheet source.
  - The `apps/mobile/lib/agent-mascot.ts` switch off `RecipeRabbit`, which unblocks WS-6's deletion.
  - The mobile parts of the PR surface matrix.

## 8. Failure modes

- **Timeouts:** API calls 10 s, downloads 30 s, the APNs relay 10 s. If the Live Activity relay is down, the activity goes stale through `staleDate`. Updates are never queued without bound.
- **Concurrency:** two surfaces approving at once → the CAS lets one win, and the other shows `already_decided` with the real outcome. Approve and Deny racing on one action token → the claim lets one win. Two Live Activity updates → the coalescer keeps the latest per activity (one pending slot). Two Live Activity registrations racing the per-device cap → the advisory lock serializes them.
- **Crash recovery:** all state is in Postgres. On boot the coalescer reloads active activities and ends those past `ends_at`. Tokens expire by sweep. A token claimed but not consumed can be retried with the same decision until it expires.
- **Offline and reconnect:**
  - Sockets close within 5 s of backgrounding.
  - On foreground, each computer resumes from its cursor. `resync_required` (WS-2 S5) refetches the inbox, then resumes.
  - Chat sends use the existing queue. Approvals are never queued. A pending in-app approval Undo window flushes on backgrounding.
  - Held terminal keys replay in order on a reconnect within 5 s and are dropped with the visible notice after a longer outage (MB-V7); the hold buffer never overflows silently.
- **Push failure:** an Expo `DeviceNotRegistered` deletes the token (existing behavior). An APNs 410 ends the activity. The relay answers 429 with a backoff.
- **Older computer:** a gateway without `/api/mobile/*` answers 404. That computer then falls back to plain push (no actions), and the Inbox still works.
- **Older app:** a device without `actions_v1` never gets an action token; its notifications open the app.

## 9. Resource management

- Per owner per computer: push tokens ≤ 16 (existing), action tokens ≤ 256 outstanding (oldest unclaimed expired first when full), active Live Activities ≤ 8 (≤ 2 per device).
- Sweeps: action tokens every 10 min (rows deleted 24 h after use or expiry); activities hourly (end at 8 h; delete 7 days after the end). Timers are cleared on `close()`.
- Coalescer: priority-5 updates at most once per 15 s, priority-10 updates only for needs-you, done and failed. One pending slot per activity. The in-memory map is capped at 1,024 and cleared on close.
- Gateway rate-limit maps: LRU 4,096 keys, swept every minute.
- Platform relay: a token bucket of 60/min with a burst of 20 per runtime, kept in an LRU map capped at 10,000; nonce cache LRU 10,000 with 10 min TTL.
- Client:
  - ≤ 10 live sockets, only while in the foreground.
  - ≤ 2,000 inbox items per computer in memory.
  - Persisted query kinds ≤ 512 KiB each, kept 7 days.
  - Offline action queue ≤ 50 items, 24 h (MB-S7); Brain capture queue ≤ 50, 24 h.
  - Held terminal input ≤ 4 KiB or 256 frames per session, held at most 5 s (MB-V7).
  - Widget snapshot ≤ 4 KB. Widget timeline reloads only when counts change.

## 10. Performance budgets (CI)

Simulator and Playwright budgets use the median of 5 runs on the pinned CI runner image; a median over budget fails the job.

| Budget | Measured by |
|---|---|
| Tap → state paint < 50 ms (approve, pin, tab) | Jest with React Profiler: optimistic state committed in the same act and the commit < 16 ms (`__tests__/perf/interaction.perf.test.tsx`, a render-cost guard, not a paint measurement); Maestro `perf-approve.yaml` reads `react-native-performance` marks on the iOS simulator |
| Tab and computer switch < 100 ms warm | Maestro `perf-switch.yaml` marks |
| Cold start → interactive Studio from cache < 1.5 s (simulator baseline) | Maestro `perf-cold-start.yaml` |
| 10k-row session list at 60 fps | Jest: FlashList mounts ≤ 30 rows; a scroll of 100 pages commits < 16 ms per frame |
| Keystroke echo ≤ RTT + 5 ms | Jest: key press → socket frame < 5 ms with a fake socket (`__tests__/perf/terminal-echo.perf.test.ts`); Maestro `m3-session.yaml` records press→echo against the local gateway |
| Web Mobile input-to-paint < 50 ms, switch < 100 ms | Playwright iPhone viewport, Event Timing API (`tests/e2e/mobile/interaction-timing.e2e.ts`) |
| No layout shift on transient UI (toasts, banners, sheets) | Playwright `layout-shift` entries sum to 0 during toast, banner and sheet flows |
| Live Activity payload ≤ 3 KB; widget snapshot ≤ 4 KB | Contract tests on the real producer output |

Electron cold start does not apply to this workstream.

## 11. Surface matrix

| Surface | UI | Behavior | State/recovery | Automated tests | Real evidence |
|---|---|---|---|---|---|
| Web Canvas | N/A (no mobile UI; consumes the same SDK) | N/A | N/A | N/A | N/A |
| Web Desktop | N/A (approval page is WS-13; device-approval request side is WS-15) | N/A | N/A | N/A | N/A |
| Electron Desktop | N/A (device-approval request side is WS-15) | N/A | N/A | N/A | N/A |
| Web Mobile | pass: five tabs, M1–M13 | pass | pass | Playwright iPhone viewport | preview VPS recording |
| Native Mobile | pass: M1–M14, iPhone and iPad | pass | pass | Jest + Maestro (iOS simulator) + XCTest for targets | dev client on device (iPhone and iPad) |

Recorded parity exceptions (need reviewer approval):
1. Live Activities, the Dynamic Island, widgets (including the capture and Her widgets), the Lock Screen control, Watch, share-sheet capture, App Shortcuts, Siri and push actions are native platform features. Web Mobile shows the same items in the in-app Inbox and reaches capture and Her from the Brain tab.
2. Native has no purchase UI (App Store 3.1.3(f)); Web Mobile does.
3. Android has no Dynamic Island or Watch; it gets an ongoing notification and widgets instead.
4. Desktop-only items inherited from siblings: Store publishing (WS-8), Team admin beyond the M11 board and invites (roles, org settings; WS-11), Discover admin (WS-12), race launch and compare (WS-4), full document editing and moving large file trees (WS-9, WS-10), the routed browser (program decision).
5. Slack admin (board 62, 42.2–42.4) is desktop-only; mobile shows "Manage on desktop" (wide tables).
6. iPad regular-width layout (M2.14) is Native only. Web on an iPad renders Web Desktop at regular width and Web Mobile at compact width.
7. Web Push for an installed Web Mobile PWA depends on open question 7.

## 12. Acceptance

**Journey matrix** (testing-effectiveness). Renderer tests with a fake client are renderer integration tests; only the lanes below qualify a journey.

| Actor and start | Action | Observable completion | Failure/recovery | Authority/data | Surface and lane |
|---|---|---|---|---|---|
| Owner, 2 computers, one agent waiting | Approve from the Inbox | Agent continues; desktop shows decided; one `applied` row | Second surface approves → "Already answered" | Owner Clerk session; WS-4 CAS | Native: `m4-inbox-approve.yaml`; Web Mobile: `inbox.e2e.ts` |
| Owner, app killed, approval pushed | Approve from a push action | Agent continues; token consumed once | Replay of the same request → `already_decided`; expired → local notice | Action token + device proof | Native: `m4-push-action.yaml` against a real gateway and Postgres |
| Owner on a session | Take control and type a command | Command runs on the computer; output returns | Gateway restart mid-typing → held keys replay in order (outage under 5 s) or show "N keystrokes were not sent" (longer) | Writer lease | Native: `m3-session.yaml`; Web Mobile: `studio.e2e.ts` |
| Owner, computer drops | Watch Studio | Reconnecting only after 800 ms, Offline after 5 s; rows keep last state | Reconnect resumes from cursor, no duplicates | Owner | Native: `m2-studio.yaml` with a gateway kill; Web Mobile: `studio.e2e.ts` |
| New user | Sign in, choose free plan, first agent | Push pre-prompt appears after `agent_started` | Denied → Inbox row | Clerk | Native: `m1-onboarding.yaml`; Web Mobile: `onboarding.e2e.ts` |
| Owner following a session | Lock the phone | Live Activity updates within 5 s; Approve needs Face ID | Relay down → stale after 2 min | Action token + proof | Native: XCTest in `targets/live-activity` plus a device recording |

**Flow inventory.** Native: Maestro flows in `apps/mobile/e2e/flows/`, on the iOS simulator against a real gateway, Postgres and the WS-4 fake harness. Web Mobile: Playwright files in `tests/e2e/mobile/`.

| Test | Frames |
|---|---|
| `m1-onboarding.yaml` / `onboarding.e2e.ts` | M1.1–M1.14 |
| `m2-studio.yaml` / `studio.e2e.ts` | M2.1–M2.13, M/Computer card, M/Session row, M/Swipe actions, M/Banner |
| `m2-ipad.yaml` (iPad simulator) | M2.14–M2.15 |
| `m3-session.yaml` | M3.1–M3.13, M/Key accessory bar, M/Child card |
| `m4-inbox-approve.yaml` / `inbox.e2e.ts` | M4.1–M4.9, M/Inbox row ×5, M/Approval card, M/Diff line |
| `m4-push-action.yaml` (`xcrun simctl push` with an action payload) | M4.10–M4.11, M/Push notification |
| `m4-live-activity` (XCTest in `targets/live-activity`, plus a device recording) | M4.12–M4.13, M/Live Activity, M/Dynamic Island |
| `m5-chat.yaml` / `chat.e2e.ts` | M5.1–M5.10, M/Composer |
| `m6-rabbits.yaml` / `rabbits.e2e.ts` | M6.1–M6.11 |
| `m7-brain.yaml` / `brain.e2e.ts` | M7.1–M7.13 |
| `m8-voice.yaml` | M8.1–M8.5 |
| `m9-store.yaml` / `store.e2e.ts` | M9.1–M9.8 |
| `m10-files.yaml` / `quick-views.e2e.ts` | M10.1–M10.7 |
| `m11-invite.yaml` / `invite.e2e.ts` (incl. interview on Web Mobile) | M11.1–M11.8 |
| `m12-settings.yaml` / `settings.e2e.ts` | M12.1–M12.7 |
| `m13-approval-link.yaml` / `messaging.e2e.ts` | M13, board 61 |
| `m14-widget-deeplink.yaml` (opens the widget URL) | M14 |
| `coverage.test.ts` | M15 |

Each required lane asserts that at least one flow executed and fails on zero collected flows or skips.

## 13. Quality bar commitments

- **Zero-bug policy:** a WS-17 bug found in the dev build is fixed within 2 days (high) or 7 days (low), or closed won't-fix with a reason. While WS-17 has an open high bug, no new feature layer opens. Quality week after each wave.
- **Design fidelity:** each UI PR lists the frame node ids it implements (plan) and attaches side-by-side screenshots for every listed frame, light and dark where Figma draws both, checked by an agent and then by a human.
- **Kill switch:** every feature has a flag; rollback is a flag flip (the native targets stay installed and inert).
- **Observability:** the PostHog events in §5 plus an SLO dashboard: approval decision success rate, push-action `applied` rate, Live Activity update latency p95.

## 14. Dead code removed

Verified on `origin/main` with no production importers:
- `apps/mobile/lib/offline.ts` with `__tests__/offline.test.ts`.
- `apps/mobile/lib/feature-flags.ts` (`CODING_AGENTS_MOBILE_WORKSPACE`, read only by its test) with `__tests__/feature-flags.test.ts`.
- `apps/mobile/lib/terminal-urls.ts` with `__tests__/terminal-urls.test.ts`.
- `GatewayClient` methods with no production caller (`lib/gateway-client.ts`): `updateTask`, `deleteTask`, `getCron`, `getChannelStatus` (:906; WS-13 plan D5 lists it "with WS-17's ack": WS-17 deletes it in S0 because it owns the file, and WS-13 drops it from D5), `getSystemInfo`, `getProfile`, `getAiProfile`, `getIdentity`, `registerPushToken`, `webViewHeaders`, `subscribeCodingAgentThreadEvents`, `healthCheck`, `getConversations`, `createConversation`, `getApps`, `getAppManifest`, `createAppSessionToken`, and the 18 coding-agent methods from `getCodingAgentRuntimeSummary` (:1010) to `createCodingAgentSourcePullRequest` (:1542), including `createProject` (:1030). That makes 35 in total. Each is test-only; delete it together with its test assertions.

Contract phase, one stable release after `studio_v2_mobile` reaches 100%:
- the old five-tab `TABS` and the drawer `SidePanel`/`SidePanelRows`/`lib/side-panel-chats.ts`;
- `components/agents/agent-gallery.ts` and its mobile `agent-inspirations.generated.ts` (this unblocks WS-6 Stack B L5);
- `lib/requests/*` modules once no screen uses them;
- the Web Mobile `MobileLauncher.tsx`, `MobileDock.tsx` and `MobileQuickActions.tsx`.

## 15. Risks and open questions for Hamed

1. **Figma M13–M15 are not drawn.** M0–M12 are drawn (120 screens, still growing during review). Who draws M13 (check-in), M14 (widgets and Watch) and M15 (journey coverage), and by when? B4, B5, E3 and E4 cannot start their UI before their section is drawn. M12 also has no frames yet for sign out, export, delete and the asleep upgrade.
2. **Sibling exceptions conflict with Figma:**
   - WS-4 proposes no spawn picker, race actions or broadcast on phones; M3.7 shows broadcast to children, M3.8 a spawn picker with split, tab, space or another computer, and M4.7 race Pick.
   - WS-6 proposes read-only hatching; M1.11 and M6.1 show a hatch flow.
   - WS-10 marks mobile N/A; M10 exists.
   - WS-13 has Native open `/approve/:token` in the in-app browser; MB-L1 adds the native card.

   Proposed: follow Figma. Phones get spawn (split renders stacked), broadcast to children, race Pick, hatching and quick views. They do not get race launch or compare, or full editing.
3. **Approve from the Lock Screen and the Dynamic Island** with device authentication plus the device proof (M4.11 draws it), or the Lock Screen only opens the app.
4. **CI cost:** Maestro on a macOS runner for every PR that touches `apps/mobile`, or nightly plus pre-merge for flagged layers.
5. **Apple Watch** in v1 (glance plus mirrored notification actions; the M14 header includes it), or cut it.
6. **Release timing:** the extension targets need one App Store binary by the end of Wave 1, and App Store review sets the last date.
7. **Web Push.** M1.13 says Web Mobile uses Web Push after Add to Home Screen, falling back to email and Telegram. The earlier draft kept Web Push out of v1. In or out?
8. **ENG-703:** its Web Mobile half is covered by MB-S/MB-I; Telegram stays with WS-13.
9. **iPad** (M2.14–M2.15) ships in the same binary in v1. Confirm it is in scope for the Wave 2 quality week.
10. **Undo before send (M4.5).** Figma delays the approval by 5 s for Undo. This adds 5 s to every approve and eats into the 120 s hold. Keep, or send at once with "Undo" only while the agent has not resumed?
11. **Move to another computer** (M2.8, M2.9) has no owning interface in WS-3 or WS-4. Which workstream owns session move?
12. **Always allow** (M4.6) needs a WS-4 option beyond `allow_once`/`allow_session`/`deny`, with revocation. Add it to WS-4, or drop it from M4.6?
13. **Schedules** sits in the More tab's Agents group (M12.1). No sibling spec names a schedules interface for phones (WS-6 routines? the hidden Cron section?). Who owns it, or drop it from M12.1?


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Asks answered:** WS-4 now produces the internal `ApprovalDecisionPort` accepting `actor.via = "mobile_action"` as a human principal (2782 A2). Session move (M2.8, M2.9) has no owner in v1 (open question 28 recommends deferring). Always-allow (M4.6) is open question 10 (recommended: not in v1). Schedules in More (M12.1) is WS-6 C5 if open question 29 confirms it.
- **Ownership:** `apps/mobile/app/settings-detail/{billing,delete-account}.tsx` stay WS-15's; WS-17 owns every other `apps/mobile/**` path. The umbrella flag is `studio_v2_mobile` (was `ws17_mobile`).
- **Mail quick views:** WS-10 exposes mail read/send-draft calls only if open question 3 keeps Office/Mail quick views on phones.
- **Moved to Hamed:** Figma M-sections, parity conflicts, Lock Screen approvals, Maestro cost, Watch, release timing, Web Push, iPad, approval Undo, no upgrade CTA (open questions 3, 4, 10, 28, 52).

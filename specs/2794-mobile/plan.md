# 2794 plan: Studio v2 mobile (WS-17)

Ticket ENG-773 (parent ENG-756). Every PR links ENG-773 and its native stack. Each layer:
- is a vertical slice (contract → gateway → SDK → UI → tests where the layer needs them) that works on its own behind `studio_v2` AND `studio_v2_mobile` (plus its sub-flag);
- stays within 50 files and 3,000 additions (lockfile excluded); the size estimate below is checked again before the branch is created, and an over-budget layer splits into a follow-on stack, never into a 7th layer;
- writes its failing tests first, at the boundary that can fail (`docs/dev/testing-effectiveness.md`): real Postgres with independent connections for tokens, locks and caps; real producer output parsed by the real consumer for every payload; renderer tests with a fake client count as renderer integration only;
- names the Figma frames it implements (node ids below) and attaches a side-by-side comparison per frame, light and dark where drawn;
- runs `typecheck`, `check:patterns`, `test`, react-doctor (`apps/mobile`, `shell`) and, for `shell/` layers, `bun run build:shell:production`.

Native evidence comes from the dev client on a device (iPhone; iPad for D1). Web Mobile evidence comes from a preview VPS. UI layers whose Figma section is not drawn yet (M13–M15 on 2026-12-07) are **frame-gated**: the branch may hold tests and non-UI code, but the UI part starts only after the section is drawn and mapped in spec §2.

## Ownership

**Owned exclusively:**
- `apps/mobile/**`, including the new `components/m/`, `plugins/`, `targets/`, `modules/matrix-shared-store/`, `widgets/` and `e2e/`, and `lib/agent-mascot.ts`
- `shell/src/components/mobile/**`, new `shell/src/stores/mobile-shell-store.ts`
- `packages/contracts/src/mobile.ts`
- `packages/client/src/mobile/**` (a WS-17 module inside WS-2's package)
- `packages/gateway/src/mobile/**`
- `packages/platform/src/push-relay/**`
- `tests/gateway/mobile/**`, `tests/platform/push-relay*.test.ts`, `tests/e2e/mobile/**`
- `.github/workflows/mobile-e2e.yml`
- `docs/dev/mobile-shell.md`
- `specs/2794-mobile/**`

**Shared, additive single-line changes only:**
- `packages/contracts/package.json`: export `./mobile`.
- `packages/client/package.json`: export `./mobile`. This needs a WS-2 contract PR.
- `packages/gateway/src/server.ts`: one `createMobileServices` call, one mount, one `close()` in the shutdown path.
- `packages/gateway/src/auth.ts`: the exact path `/api/mobile/actions` added to `PUBLIC_PATHS` (`:80`); the handler authenticates the request.
- `packages/gateway/src/channels/push.ts`: one `decoratePush` hook call. Spec 652's code is otherwise unchanged.
- `packages/platform/src/main.ts`: one relay mount. Platform static `.well-known/apple-app-site-association` and `assetlinks.json`.
- `packages/platform/src/session-routing-middleware.ts`: let `POST /vm/<handle>/api/mobile/actions` and the same POST route with a validated `runtime` query selecting the issuing slot through without Clerk. Test a non-primary push action reaching only its issuing gateway. Reject malformed, duplicated or unknown slots. An omitted selector requires the exact `primary` machine even if a secondary is available.
- Platform integration tests exercise the real credentialless middleware with independent primary and secondary gateway handlers. Assert one call to the issuing secondary for its valid selector. Assert zero upstream calls for malformed, duplicated or unknown selectors, and zero calls when the selector is absent and only a secondary exists.
- `shell/src/components/ShellHome.tsx`: one branch, `WebMobileStudio` when the flag is on.
- Root `package.json`/`pnpm-lock.yaml`: new dependencies only (`@shopify/flash-list`, `react-native-performance`, the targets plugin, `react-native-android-widget`), installed with `pnpm install` at the root.

## Cross-workstream interfaces

Until an interface lands, a layer uses a typed fake behind the same SDK type, and it does not merge until the real interface exists. Fakes are validated with the owner's Zod schema so they cannot accept a shape the real interface rejects.

| Interface | Owner (spec) | Needed by | Status |
|---|---|---|---|
| `createMatrixClient`, `client.computers.list()`, `client.computer(slot)`, S5 subscribe `{after}`, React Native-safe core | WS-2 (2773 S1, S5) | A1 | named in 2773 |
| `@matrix-os/client/mobile` subpath, OpenAPI generator | WS-2 | B1 | contract PR |
| `studio.computerSummary`, `@matrix-os/ui/studio/model` | WS-3 (2781) | A1, A2 | named in 2781 |
| Tab create/attach JSON frames, warm-attach manager, `resolveTerminalTheme()` | WS-1 (2772) | A3 | named in 2772 |
| `agents.inbox.*`, `agents.approvals.*`, `agents.stream.subscribe`, `agents.races.*`, `agents.reviewBatches.*`, `agents.sessions.*` | WS-4 (2782) | A2, A5 | named in 2782 |
| `agents.spawn`, `agents.nodes.{children,send}`, `agents.broadcast` on phones | WS-4 | A4 | named; phone use needs open question 2 |
| `ApprovalDecisionPort` with `actor.via = "mobile_action"` as a human principal | WS-4 | B1 | ask (contract PR) |
| Always-allow option + revoke | WS-4 | A5 (MB-I5) | ask (open question 12) |
| Session move to another computer | WS-3 or WS-4 | A2 | ask (open question 11) |
| WS-4 fake harness `tests/fixtures/agents/fake-harness.mjs` | WS-4 | A2 lane | produced by WS-4 (not on main yet) |
| `chats.*` incl. fork/rewind/undoRewind/steer/queue, `memory.*` | WS-5 (2783) | A4, C2 | named in 2783 |
| `client.rabbits.*`, `resolveMascotAsset`, Medic hand-off | WS-6 (2784) | A3, C3 | named in 2784; WS-6 waits on C3's `agent-mascot.ts` switch |
| `brain.*`, `brain.onboarding.*`, `companyBrain.*`, `BrainCapturePort` | WS-7 (2785) | C1, C4 | named in 2785 |
| `client.store.*` | WS-8 (2786) | D2 | named in 2786 |
| `files.*`, `FilePreview` | WS-9 (2787) | C2, E1 | named in 2787 |
| Office/mail read and send-draft actions | WS-10 (2788) | E1 | needs open question 2 (WS-10 mobile N/A) |
| Roster, join, accept | WS-11 (2789) | E2 | named in 2789 |
| Interview respondent pages | WS-12 (2790) | E2 | named in 2790 |
| `/approve/:token` resolve/decide with a native Clerk bearer; messaging SDK | WS-13 (2795) | E3 | resolve/decide named; native bearer is an ask |
| `voice.sessions.open`, `voice.capabilities`, `speech.dictation.open` | WS-14 (2791) | C2, C6 | native adapter is WS-14 Wave 3 |
| Device approval, `billing.status`, `account.*`, `settings.appearance.*`, wake, provisioning steps | WS-15 (2792) | C1, D3 | named in 2792 |
| `growth.getFirstRun`, `deriveFirstRunState` | WS-16 (2793) | B6, C1 | named in 2793 |

## Standalone PR S0 (Wave 0): `chore(mobile): remove dead modules and unused gateway client methods`

- **Files:**
  - delete `apps/mobile/lib/{offline,feature-flags,terminal-urls}.ts` and `__tests__/{offline,feature-flags,terminal-urls}.test.ts`;
  - edit `apps/mobile/lib/gateway-client.ts` to remove the 35 methods listed in spec §14;
  - remove the matching assertions in `__tests__/gateway-client*.test.ts`.
- **Tests first:** none new. Deletion evidence per `testing-effectiveness.md`: the PR body records each removed test's assertions and the no-protection proof (the tests exercise only the deleted code; a `git grep` shows no production importer or caller).
- **Acceptance:** `pnpm --dir apps/mobile exec jest --runInBand` and `pnpm --dir apps/mobile exec tsc --noEmit` pass, and the bundle no longer contains the deleted symbols. WS-13's plan D5 drops `getChannelStatus` (recorded in its interface table).
- **Flag:** none. No behavior changes. Size: ~8 files, deletions only.

## Stack A `ws17-mobile-studio` (Wave 1): IA, Studio, session, Inbox

### A1 `feat(mobile): Studio tab shell, M0 primitives and the computer strip behind studio_v2_mobile`
- **Files:**
  - `apps/mobile/lib/client.ts` (the `@matrix-os/client` RN adapter);
  - `apps/mobile/lib/m-tokens.ts`, plus `lib/theme-v2.ts` switched to brand tokens;
  - `apps/mobile/components/m/{TabBar,NavBar,Button,IconButton,Pill,Chip,ListRow,SectionHeader,Banner,Toast,SkeletonRow,EmptyState,ComputerCard,ComputerRow}.tsx` (other M0 components land with their first consumer);
  - `apps/mobile/app/(studio)/(tabs)/{_layout,studio/index,inbox/index,rabbits/index,brain/index,more/index}.tsx`. Inbox, Rabbits and Brain are M/Empty state stubs behind the flag;
  - `apps/mobile/components/studio/ComputerStrip.tsx`;
  - `apps/mobile/lib/ws17-flags.ts`, `apps/mobile/eslint.config.js` (the import boundary entry), and the redirects for old routes.
- **Failing tests first:**
  - `__tests__/m/tab-bar.test.tsx`: 5 tabs, badge cap "99+", re-press pops.
  - `__tests__/m/tokens.test.ts`: no hex literals under `components/m`; dark mode resolves from the token mode.
  - `__tests__/studio-computers.test.tsx`: All computers first, desktop order, status from summary, ≤ 6 in flight, per-computer error banner.
  - `__tests__/ws17-flag-fallback.test.tsx`: flag off or a 4 s timeout gives the old tabs.
  - `__tests__/legacy-route-redirects.test.ts`.
  - `__tests__/import-boundary.test.ts`: ESLint run fails on a fixture importing `lib/gateway-client`.
- **Acceptance:** with the flag on, the Studio tab shows real computers from `client.computers.list` and `studio.computerSummary`. With it off, nothing changes.
- **Frames:** M0 `3210:190920`, `3211:167`, `3210:190932`, `3210:190981`, `3210:191003`, `3210:191077`, `3210:191032`, `3210:191007`, `3211:595`, `3211:560`, `3212:226830`, `3212:226847`, `3211:258`, `3211:324`; M2.1 `3215:294`, M2.2 `3215:546`, M2.3 `3215:576` (strip only).
- **Size:** ~38 files, ~2,400 additions.
- **Depends on:** WS-2 `createMatrixClient` core, made RN-safe; WS-3 `studio.computerSummary` and `@matrix-os/ui/studio/model`.

### A2 `feat(mobile): Studio sessions with swipe, undo, reconnect grace, launch cache and the Maestro lane`
- **Files:**
  - `apps/mobile/components/m/{SessionRow,SwipeActions,SheetHeader}.tsx`;
  - `apps/mobile/components/studio/{SessionList,ReconnectBanner,NewSessionSheet,RowActionsSheet}.tsx`;
  - `apps/mobile/lib/studio/{use-studio-sessions,use-connection-grace,archive-undo,offline-action-queue}.ts`;
  - `lib/query-cache-persistence.ts` (new kinds `studio-computers` and `studio-sessions`);
  - `apps/mobile/e2e/flows/{m2-studio,perf-cold-start,perf-switch}.yaml`, `apps/mobile/e2e/fixtures/seed.ts`, `apps/mobile/lib/perf-marks.ts`, `.github/workflows/mobile-e2e.yml`.
- **Failing tests first:**
  - `__tests__/studio-sessions.test.tsx`: rows show status, computer and age; grouped by project then chats for one computer; FlashList pages 50.
  - `__tests__/connection-grace.test.ts`: fake timers, no Reconnecting before 800 ms, no Offline before 5 s, no flash after foreground; asleep is never Offline.
  - `__tests__/archive-undo.test.tsx`: the 5 s undo; the request is sent after the toast closes; failure returns the row with an error; a conflict keeps the user's version.
  - `__tests__/offline-action-queue.test.ts`: ≤ 50 items, 24 h, replay in order with the same `clientRequestId`; approvals are rejected by the queue.
  - `__tests__/perf/session-list.perf.test.tsx`: 10k rows, ≤ 30 mounted, < 16 ms commits.
  - `__tests__/stale-dot.test.tsx`: after 60 s the dot shows "as of".
  - `__tests__/dynamic-type.test.tsx`: at font scale 1.35 rows keep 44 pt actions and titles wrap.
  - The Maestro flows themselves; the lane fails when zero flows executed.
- **Acceptance:** offline computers dim with Reconnect; a sleeping computer shows Wake and no upgrade CTA on native; pull to refresh reconciles; cold start < 1.5 s and switch < 100 ms on the simulator baseline (median of 5).
- **Frames:** M2.1 `3215:294`, M2.3 `3215:576`, M2.4 `3215:830`, M2.5 `3215:1035`, M2.6 `3215:1186`, M2.7 `3215:1443`, M2.8 `3215:1634`, M2.9 `3216:1713`, M2.10 `3216:1952`, M2.11 `3216:2170`, M2.12 `3216:2452`, M2.13 `3216:2666`; `3211:399`, `3211:411`, `3210:191019`.
- **Size:** ~34 files, ~2,600 additions.
- **Depends on:** WS-2 subscribe; WS-3 model; WS-4 `agents.sessions.{rename,pin,archive}`, `agents.spawn` (tab) and the fake harness; WS-15 wake. Move to computer ships disabled until open question 11 names its owner.

### A3 `feat(mobile): session view with observe, take control, key bar, tabs and panes`
- **Files:**
  - `apps/mobile/app/(studio)/session/[computer]/[ref].tsx`;
  - `apps/mobile/components/session/{SessionView,ModeControl,TabTiles,StackedPanes,FailedSession,AttachingState}.tsx`;
  - `apps/mobile/components/m/{SegmentedControl,Switch,ToolCall}.tsx`;
  - `components/TerminalControlBar.tsx` (Figma page layout, hold-to-repeat, hardware-keyboard mode);
  - `lib/session/{use-session-mode,held-input}.ts`;
  - `apps/mobile/e2e/flows/m3-session.yaml`.
- **Failing tests first:**
  - `__tests__/session-mode.test.tsx`: opening attaches as observer; Take control takes the lease; `lease-revoked` falls back to observe with Resume here.
  - `__tests__/key-accessory-bar.test.tsx`: page 1 and page 2 keys match `3211:470`; ctrl arms for one key; swipe pages; hold repeats; each key produces the `buildTerminalControlSequence` bytes.
  - `__tests__/held-input.test.ts`: keys typed during a short reconnect (under 5 s) replay in order, once; keys typed during an outage longer than 5 s are dropped with "N keystrokes were not sent" and never arrive (fake timers); at 4 KiB or 256 frames input pauses with the visible message.
  - `__tests__/tab-tiles.test.tsx`: swipe-up close with 5 s Undo; split tab renders stacked panes; zoom.
  - `__tests__/perf/terminal-echo.perf.test.ts`.
  - `m3-session.yaml` against a real gateway: type a command, see its output; restart the gateway mid-typing and see the held keys applied once; hold the gateway down for 10 s and see the not-sent notice and no late input.
- **Acceptance:** a typed command runs on the computer; the warm-attach of the likely-next session is requested; a failed session shows exit code with Restart and Ask Medic.
- **Frames:** M3.1 `3218:190225`, M3.2 `3218:190349`, M3.3 `3218:190517`, M3.4 `3218:190550`, M3.5 `3218:190648`, M3.6 `3218:190749`, M3.11 `3218:191545`, M3.12 `3218:191624`, M3.13 `3218:191704`; `3211:470`, `3212:226823`, `3210:191070`, `3210:191045`.
- **Size:** ~30 files, ~2,500 additions.
- **Depends on:** WS-1 tab frames, warm-attach manager, `resolveTerminalTheme()`; WS-5 chat timeline read; WS-6 Medic hand-off (Ask Medic hidden until it exists).

### A4 `feat(mobile): steer or queue, spawn picker and children`
- **Files:**
  - `apps/mobile/components/session/{SteerSheet,SpawnPicker,ChildCardStrip,InlineChildAsk}.tsx`;
  - `apps/mobile/components/m/ChildCard.tsx`;
  - `lib/session/{use-children,use-steer}.ts`.
- **Failing tests first:**
  - `__tests__/steer-queue.test.tsx`: Now, Queue and broadcast route to the right SDK call per session type; nothing kills the run.
  - `__tests__/spawn-targets.test.tsx`: split, tab, space and another computer; focus stays on the parent; split renders stacked.
  - `__tests__/child-cards.test.tsx`: live status, last line, finished children stay until the parent ends.
  - `__tests__/child-blocked.test.tsx`: an ask shows inline once and clears when answered in the Inbox (same item id).
- **Acceptance:** a child spawned from the phone appears on the desktop in the chosen place; answering a child's question in the parent unblocks it.
- **Frames:** M3.7 `3218:190959`, M3.8 `3218:191111`, M3.9 `3218:191290`, M3.10 `3218:191444`; `3212:226586`.
- **Size:** ~16 files, ~1,400 additions.
- **Depends on:** WS-4 `agents.spawn`, `agents.nodes.{children,send}`, `agents.broadcast`; WS-5 steer/queue. Open question 2 decides whether this layer ships; if Hamed keeps WS-4's exception, A4 shrinks to read-only children (M3.9, M3.10).

### A5 `feat(mobile): Inbox across computers with approvals, diffs, permissions and race pick`
- **Files:**
  - `apps/mobile/app/(studio)/(tabs)/inbox/{index,[computer]/[itemId]}.tsx`;
  - `apps/mobile/components/m/{InboxRow,ApprovalCard,DiffLine,SearchField}.tsx`;
  - `apps/mobile/components/inbox/{InboxList,DiffFileView,PermissionPrompt,RacePick,DecidedElsewhere,DecisionHitstop}.tsx`;
  - `apps/mobile/lib/inbox/{use-merged-inbox,use-decide,pending-decision}.ts`;
  - `apps/mobile/e2e/flows/{m4-inbox-approve,perf-approve}.yaml`.
- **Failing tests first:**
  - `__tests__/inbox-merge.test.ts`: oldest first across computers; ≤ 2,000 per computer; `resync_required` (WS-2 S5) refetches the inbox and resumes from the new `seq`.
  - `__tests__/inbox-empty-truth.test.tsx`: "All caught up" only when every computer is fresh; otherwise "N unreachable".
  - `__tests__/decide-optimistic.test.tsx`: paints in the same act; sent after the 5 s Undo or at once on backgrounding; the request carries `revision`, `decision`, `actionDigest`, `sessionGeneration` and the reused `clientRequestId` (2782 APR-8); a retry after a crash gets `replayed: true` and shows the same outcome; `stale_approval` shows "Already answered"; offline disables the decision; past the hold only Open shows.
  - `__tests__/diff-comments.test.tsx`: one file at a time, line comments batch into one review batch.
  - `__tests__/hitstop.test.tsx`: 70 ms settle plus haptic, none under reduced motion.
  - `__tests__/race-pick.test.tsx`: only finished runs with tests are pickable; zero finished → disabled with the reason.
  - `m4-inbox-approve.yaml` against a real gateway and the WS-4 fake harness: approve on the phone, then a second approve from the API returns the "Already answered" state.
- **Acceptance:** an approval decided on the phone shows on the desktop. Five row kinds render with their actions. The tab badge sums all computers. Approve < 50 ms on the simulator baseline.
- **Frames:** M4.1 `3219:4018`, M4.2 `3219:4218`, M4.3 `3219:4236`, M4.4 `3219:4388`, M4.5 `3219:4525`, M4.6 `3219:4678`, M4.7 `3220:192029`, M4.8 `3220:192159`, M4.9 `3220:192264`, M4.14 `3220:192510`; `3212:226785`, `3212:226557`, `3212:226814`, `3210:191038`.
- **Size:** ~32 files, ~2,700 additions.
- **Depends on:** WS-4 `agents.inbox.*`, `agents.approvals.*`, `agents.stream.subscribe`, `agents.races.{get,diff,pick}`, `agents.reviewBatches.*`. Always-allow stays hidden until open question 12 is answered.

### A6 `feat(shell): Web Mobile Studio, session and Inbox tabs`
- **Files:**
  - `shell/src/components/mobile/studio/{WebMobileStudio,TabBar,StudioTab,SessionScreen,InboxTab}.tsx`;
  - `shell/src/components/mobile/m/*.tsx` for the components these tabs use (on `packages/ui` primitives; a missing primitive goes to `packages/ui` through WS-3 first);
  - `shell/src/stores/mobile-shell-store.ts` (serializable state, stable selectors);
  - `shell/src/components/ShellHome.tsx` (one branch);
  - `tests/e2e/mobile/{studio,inbox,interaction-timing}.e2e.ts`;
  - `tests/shell/web-mobile-studio.test.tsx`.
- **Failing tests first:** the Playwright iPhone-viewport journeys for M2, M3 and M4 against a preview gateway, the Event Timing budgets, the layout-shift check, and a test that `ShellHome` renders `WebMobileStudio` only with the flag on.
- **Acceptance:** Web Mobile matches Native for M2–M4 states and copy. `bun run build:shell:production` passes.
- **Frames:** the same M2, M3 and M4 frame ids as A1–A5, plus the M0 Web twins they use.
- **Size:** ~40 files, ~2,900 additions. If the estimate is over budget at branch time, the session screen moves to D4.
- **Depends on:** the same interfaces as A1–A5.

## Stack B `ws17-mobile-native-push` (B1 Wave 1, B2–B6 Wave 2): actions, Live Activities, widgets, Watch

B1 lands as an approved prefix in Wave 1 (`gh stack merge <B1 PR>`); B2–B6 follow in Wave 2.

### B1 `feat(mobile): approve from a push with single-use action tokens`
- **Files:**
  - `packages/contracts/src/mobile.ts` + export;
  - `packages/gateway/src/mobile/{schema,action-tokens,device-proof,routes,decorate-push,services}.ts`;
  - `server.ts`, `auth.ts`, `channels/push.ts` (one line each); platform `session-routing-middleware.ts` (one path);
  - `packages/client/src/mobile/index.ts`;
  - `apps/mobile/lib/notifications/{categories,mobile-action-task,device-secret}.ts`;
  - `apps/mobile/lib/push-registration-sync.ts` (fan-out to every computer, ≤ 20);
  - `apps/mobile/components/PushRegistrationSync.tsx`.
- **Failing tests first:**
  - `tests/gateway/mobile/action-tokens.test.ts` (real Postgres, two independent connections): single use; expiry; wrong device, approval or digest; Approve and Deny racing on one token → one winner; crash between claim and consume → same-decision retry applies once; rate limit; 1 KiB body.
  - `tests/gateway/mobile/actions-route.test.ts`: `applied`, `already_decided`, `expired`; missing or wrong proof → 401 with a generic body; stale `issuedAt` rejected; a CAS race against an in-app decision applies exactly once; kill switch or flag off → 503 `unavailable` through `featureGate`.
  - `tests/gateway/mobile/decorate-push.test.ts`: the token is minted only with `actions_v1` and ≤ 200 diff lines; no preview text when previews are off; the real `decoratePush` output parses with the app's real payload parser.
  - `tests/gateway/mobile/shutdown.test.ts`: `close()` clears timers and maps, and later requests get 503.
  - `apps/mobile/__tests__/mobile-action-task.test.ts`: proof computed with the stored secret; failure posts the local notice.
  - `__tests__/push-fanout.test.ts`: registers with every computer, ≤ 20.
  - Contract tests for every schema.
- **Acceptance:** `xcrun simctl push` with an approval payload gives Approve, Deny and Open in Matrix; Approve applies once and the Inbox reconciles. Notifications group per computer.
- **Frames:** M4.10 `3220:192318`, M4.11 `3220:192369`; `3212:226484`.
- **Size:** ~26 files, ~2,200 additions.
- **Depends on:** WS-4 `ApprovalDecisionPort.decide` (requested through WS-2's contract PR); WS-2 OpenAPI generator and `packages/client` subpath.

### B2 `feat(mobile): native extension targets, App Group store and aggregated badge`
- **Files:**
  - `apps/mobile/plugins/with-matrix-targets.js`;
  - `apps/mobile/targets/{notification-service,widgets,live-activity,share}/` (Swift; widget and activity bundles start empty);
  - `apps/mobile/modules/matrix-shared-store/` (Expo module: App Group read/write and the Keychain access group for the device secret, wiped on sign-out);
  - `app.json` (App Group, associated domains) and `app.config.ts` (the same entitlements for the pilot bundle id);
  - `docs/dev/mobile-shell.md` (targets, rebuild steps).
- **Spike first:** an L1 spike checks `expo-widgets` against `@bacons/apple-targets` on SDK 58, and LiveActivityIntent `authenticationPolicy`. The result is recorded in this plan before code.
- **Failing tests first:**
  - `__tests__/app-config.test.ts`: evaluates the real `app.config.ts` for production and pilot origins; targets and entitlements are present for both bundle ids.
  - XCTest `NotificationServiceTests`: per-computer counts sum to the badge; malformed data is ignored.
  - `__tests__/shared-store-signout.test.ts`.
- **Acceptance:** a TestFlight build installs with inert targets while the flags are off, and the badge equals the sum across 2 computers.
- **Frames:** M4 badge (`3210:190920` Inbox badge).
- **Depends on:** none (native only).

### B3 `feat(mobile): Live Activities and Dynamic Island through the platform APNs relay`
- **Files:**
  - `packages/platform/src/push-relay/{apns-client,routes,rate-limit}.ts` and the `main.ts` mount;
  - `packages/gateway/src/mobile/{live-activities,coalescer}.ts`;
  - `targets/live-activity/*.swift` (Lock Screen, compact, minimal, expanded, `ApproveIntent`/`DenyIntent`);
  - `apps/mobile/lib/live-activity.ts`;
  - `apps/mobile/components/session/FollowButton.tsx`;
  - Android: `apps/mobile/lib/android-ongoing.ts`.
- **Failing tests first:**
  - `tests/platform/push-relay.test.ts`: HMAC scope; stale timestamp and replayed nonce rejected; 60/min per runtime; LRU caps; `AbortSignal.timeout`; no key material in responses.
  - `tests/gateway/mobile/coalescer.test.ts`: at most one priority-5 update per 15 s; immediate priority-10; latest wins; ends at 8 h; reload on boot; `close()` drains.
  - `tests/gateway/mobile/live-activities-routes.test.ts` (real Postgres): owner only; two concurrent registrations at the per-device cap → one succeeds; ≤ 8 per owner; DELETE has a bodyLimit and a uuid param.
  - Contract test: the payload is ≤ 3 KB; the real TS producer writes the fixture that XCTest decodes.
  - `__tests__/live-activity-auto-start.test.ts`: starts for a session started from the phone; never "done" without `node.finished`.
- **Acceptance:**
  - Following `fix-ci · claude` shows its progress on the Lock Screen.
  - A needs-you event updates the Dynamic Island within 5 s; it expands once and later asks only update the count.
  - Approve in the expanded island requires authentication and applies once.
  - Activities go stale after 2 min without updates.
- **Frames:** M4.12 `3220:192410`, M4.13 `3220:192461`; `3212:226503`, `3212:226530`.
- **Depends on:** B1, B2; WS-4 `agents.stream` (server-side subscription to `node.status`, `approval.*`); WS-2 platform runtime HMAC credential pattern (same as WS-14 speech).

### B4 `feat(mobile): home and lock screen widgets`
- **Files:**
  - `targets/widgets/*.swift` (small, medium, circular, rectangular);
  - Android `apps/mobile/widgets/` (`react-native-android-widget`);
  - `apps/mobile/lib/widget-snapshot.ts`;
  - `apps/mobile/lib/notifications/widget-refresh-task.ts`;
  - `packages/gateway/src/mobile/decorate-push.ts` (a silent `widget` push carrying counts only).
- **Failing tests first:**
  - `__tests__/widget-snapshot.test.ts`: ≤ 4 KB, ≤ 3 rows, no text when previews are off, "Updated hh:mm" after 15 min, no "All clear" from stale data.
  - `__tests__/widget-reload-budget.test.ts`: reload only on count change.
  - `m14-widget-deeplink.yaml`.
- **Acceptance:** widgets show live counts and deep-link to the item.
- **Frames:** M7.4 `3226:7922` (capture widget); M14 (frame-gated).
- **Depends on:** B2; C4 capture route.

### B5 `feat(mobile): Apple Watch glance` (flag `ws17_watch`)
- **Files:** `targets/watch/*.swift` (WatchConnectivity application context fed by the snapshot) and `apps/mobile/lib/watch-sync.ts`.
- **Failing tests first:** `__tests__/watch-sync.test.ts` (same snapshot rules) and XCTest for glance rendering.
- **Acceptance:** the glance shows the count and top 3 rows, and approval notification actions appear on the Watch.
- **Frames:** M14 (frame-gated).
- **Depends on:** B2, B4. Cut if open question 5 says so.

### B6 `feat(mobile): notification settings for Live Activities and widgets, and the push prompt at the value moment`
- **Files:** `components/settings/NotificationsSettingsView.tsx`, `components/settings/LiveActivitySettings.tsx`, `lib/push-permission-timing.ts`, `components/onboarding/PushPrePrompt.tsx`, and an Inbox "Turn on notifications" row.
- **Failing tests first:**
  - `__tests__/push-permission-timing.test.ts`: never at launch; pre-prompt after `agent_started`; Not now asks again only on the next needs-you, at most once per 7 days; the system alert only after Allow.
  - `__tests__/notification-settings.test.tsx`: the iOS-disabled state is shown truthfully.
- **Frames:** M1.12 `3222:6106`, M1.13 `3222:6196`; M12.6 `3233:10874` (Live Activities and widgets rows).
- **Depends on:** WS-16 `growth.getFirstRun`.

## Stack C `ws17-mobile-journeys` (C1–C5 Wave 2, C6 Wave 3): onboarding, Chat, Rabbits, Brain, Voice

C1–C5 land as an approved prefix in Wave 2; C6 lands when WS-14's native voice adapter exists (Wave 3).

### C1 `feat(mobile): sign-in, device approval, free plan, pairing and Her onboarding (typed)`
- **Files:** `apps/mobile/app/(onboarding)/{sign-in,email-code,approve-device,plan,pair-mac,free-computer,her}.tsx`, `apps/mobile/components/onboarding/*`, and `JourneyGate.tsx` (adapted).
- **Failing tests first:**
  - `__tests__/sign-in-errors.test.tsx`: the three M1.14 errors map to plain copy; no provider text reaches the screen.
  - `__tests__/approve-device.test.tsx`: client kind, label, /24 prefix and code; Approve needs device authentication; expired request; Deny.
  - `__tests__/native-plan-no-purchase.test.tsx`: no price or upgrade element when `allowsExternalPurchaseLinks()` is false.
  - `__tests__/pair-mac.test.tsx`: the row turns green on connect; the timer ends at 10 min with Retry.
  - `__tests__/her-onboarding.test.tsx`: mic asked only after Start talking; nothing saved without a tick; the keep button states the count; typed path works without voice.
  - `__tests__/first-run-state.test.tsx`: uses `deriveFirstRunState`.
  - `m1-onboarding.yaml`.
- **Frames:** M1.1 `3221:5450`, M1.2 `3221:5507`, M1.3 `3221:5525`, M1.4 `3221:5645`, M1.5 `3221:5714`, M1.6 `3221:5792`, M1.7 `3221:5884`, M1.8 `3222:5739`, M1.9 `3222:5830`, M1.10 `3222:5945`, M1.14 `3222:6244`.
- **Size:** ~30 files, ~2,600 additions.
- **Depends on:** WS-15 device approval, `billing.status`, provisioning steps; WS-16 `growth.getFirstRun`/`deriveFirstRunState`; WS-7 `brain.onboarding.*`. Voice for M1.8–M1.9 turns on with C6.

### C2 `feat(mobile): Chat on the Studio IA with model sheet, attachments, dictation, fork, rewind and memory`
- **Files:** `apps/mobile/components/m/Composer.tsx`, `apps/mobile/components/chat/{ModelSheet,AttachmentTray,ForkSheet,RewindMarker,MemorySheet,OutOfCredit}.tsx`, and the routes `app/(studio)/chat/[computer]/[chatId].tsx` and `more/chats.tsx`.
- **Failing tests first:**
  - `__tests__/composer-states.test.tsx`: Empty, Typing and Dictating; dictation never sends on its own.
  - `__tests__/model-sheet.test.tsx`: options come from the V3 snapshot; "Paid through" names the access source.
  - `__tests__/rewind-undo.test.tsx`: Undo stays on the marker until the next send; a revision mismatch keeps the user's version.
  - `__tests__/memory-forget.test.tsx`: items used each have Forget; incognito reads and saves nothing.
  - `__tests__/out-of-credit.test.tsx`: the message is kept; native shows no purchase element.
  - `m5-chat.yaml`: stream drop mid-reply resumes from the cursor without duplicated text.
- **Frames:** M5.1 `3223:6002`, M5.2 `3223:6122`, M5.3 `3223:6266`, M5.4 `3223:6297`, M5.5 `3223:6474`, M5.6 `3223:6630`, M5.7 `3223:6753`, M5.8 `3223:6872`, M5.9 `3223:6951`, M5.10 `3223:7086`; `3212:226710`.
- **Size:** ~28 files, ~2,500 additions.
- **Depends on:** WS-5 `chats.{fork,rewind,undoRewind}`, `memory.{list,forget,restore}`; WS-14 `speech.dictation.open`; WS-9 `files.*` for Matrix-file attachments.

### C3 `feat(mobile): Rabbits tab, profile, needs fix and hatch`
- **Files:** `apps/mobile/app/(studio)/(tabs)/rabbits/{index,[rabbitId],hatch}.tsx` and `apps/mobile/components/rabbits/*`. `apps/mobile/lib/agent-mascot.ts` and `__tests__/agent-mascot.test.ts` move from the `RecipeRabbit` mirror to `resolveMascotAsset` (this unblocks WS-6's deletion of `RecipeRabbit`).
- **Failing tests first:**
  - `__tests__/rabbits-gallery.test.tsx`: status ring, role, location, today's cost; empty state.
  - `__tests__/rabbit-profile.test.tsx`: three tabs; skill bars only from measured results with evidence.
  - `__tests__/needs-fix.test.tsx`: one tap, optimistic, pulse skipped under reduced motion.
  - `__tests__/hatch-steps.test.tsx`: Purpose, Personality, Skills, Environment; tool scopes off unless the purpose needs them; Advanced disclosure; impact frame; hatch starts a first task.
  - `m6-rabbits.yaml`.
- **Frames:** M6.1 `3224:6901`, M6.2 `3224:7067`, M6.3 `3224:7113`, M6.4 `3224:7289`, M6.5 `3224:7458`, M6.6 `3224:7594`, M6.7 `3225:7472`, M6.8 `3225:7561`, M6.9 `3225:7662`, M6.10 `3225:7770`, M6.11 `3225:7867`; M1.11 `3222:6037`.
- **Size:** ~26 files, ~2,500 additions.
- **Depends on:** WS-6 `client.rabbits.{list,get,pause,resume,archive,needs.fix,drafts.*}`, `resolveMascotAsset`.

### C4 `feat(mobile): Brain tab with capture, ask, daily note, personal apps, company chat and share-sheet capture`
- **Files:** `apps/mobile/app/(studio)/(tabs)/brain/{index,ask,daily,company,capture}.tsx`, `apps/mobile/components/brain/*`, `targets/share/*` (hands off to the app via deep link), and `lib/share-intent.ts` (new). Personal apps open in `AppRuntimeFrame`; their code stays WS-7's.
- **Failing tests first:**
  - `__tests__/brain-capture.test.tsx`: text and voice; offline capture queued with a bound of 50, kept 24 h.
  - `__tests__/brain-ask-sources.test.tsx`: cited source chips; no source → says so; company citations never use content the user cannot open.
  - `__tests__/capture-filing.test.tsx`: filed as todo, note or person with where and Undo.
  - `__tests__/daily-note-light-edit.test.tsx`: rabbit items show who and when; only light edits.
  - `__tests__/share-intent.test.ts`: Zod-validated payload, 1 MiB cap.
  - `m7-brain.yaml`.
- **Frames:** M7.1 `3226:7639`, M7.2 `3226:7824`, M7.3 `3226:7877`, M7.5 `3226:8043`, M7.6 `3226:8123`, M7.7 `3227:8122`, M7.8 `3227:8253`, M7.9 `3227:8382`, M7.10 `3227:8498`, M7.11 `3227:8623`, M7.12 `3227:8746`, M7.13 `3227:8846` (M7.4 ships with B4).
- **Size:** ~30 files, ~2,600 additions; if over, the share-sheet target moves to B4.
- **Depends on:** WS-7 `brain.{captures.create,ask,daily.get,search}`, `companyBrain.{home,ask,search}`, and the personal apps' mobile layouts in `home/apps`.

### C5 `feat(shell): Web Mobile onboarding, Chat, Rabbits and Brain`
- **Files:** `shell/src/components/mobile/studio/{Onboarding,ChatTab,RabbitsTab,BrainTab}.tsx` and `tests/e2e/mobile/{onboarding,chat,rabbits,brain}.e2e.ts`.
- **Failing tests first:** the Playwright journeys; the Web plan cards appear on Web Mobile only.
- **Frames:** M1, M5, M6 and M7 frame ids as in C1–C4.
- **Depends on:** the same interfaces as C1–C4, plus the `packages/ui` feature components (`RabbitGallery`, `HatchFlow`).

### C6 `feat(mobile): Her voice mode and voice shortcuts, native and Web Mobile` (Wave 3)
- **Files:** `apps/mobile/app/(studio)/voice.tsx`, `apps/mobile/components/voice/*`, `targets/app-intents/*.swift` (App Shortcuts, Siri phrase, Action Button, Lock Screen control and Her widget), Android shortcuts in `app.json`, and `shell/src/components/mobile/studio/VoiceScreen.tsx` (the WS-14 `MatrixAgentOverlay` mobile sheet).
- **Failing tests first:**
  - `__tests__/her-mode.test.tsx`: captions, pause hands the turn, barge-in, action cards with Undo, risky-action confirmation, typed fallback when `voice.capabilities()` is false, mic-denied opens iOS Settings.
  - `__tests__/voice-shortcut-deeplink.test.ts`.
  - `m8-voice.yaml`.
- **Frames:** M8.1 `3228:8700`, M8.2 `3228:8793`, M8.3 `3228:8858`, M8.4 `3228:8959`, M8.5 `3228:9079`; voice for M1.8 `3222:5739` and M1.9 `3222:5830`.
- **Depends on:** WS-14 `voice.sessions.open`, `voice.capabilities` (native adapter, WS-14 Wave 3).

## Stack D `ws17-mobile-more` (Wave 2): iPad, More, Store, Settings

### D1 `feat(mobile): iPad regular-width Studio`
- **Files:** `apps/mobile/components/studio/{RegularWidthLayout,StudioRail}.tsx`, `apps/mobile/lib/studio/use-size-class.ts`, `apps/mobile/e2e/flows/m2-ipad.yaml`.
- **Failing tests first:** `__tests__/size-class.test.tsx` (≥ 768 pt → rail and side-by-side session; Split View compact → phone layout); `m2-ipad.yaml` on the iPad simulator.
- **Frames:** M2.14 `3216:2903`, M2.15 `3216:3212`.
- **Depends on:** Stack A.

### D2 `feat(mobile): More tab and native Store`
- **Files:** `apps/mobile/app/(studio)/(tabs)/more/{index,store/index,store/[listingId],store/installed}.tsx` and `apps/mobile/components/store/*`.
- **Failing tests first:**
  - `__tests__/more-tab.test.tsx`: Agents group first, then apps, then Settings.
  - `__tests__/store-search.test.tsx`: snippet and match reason; no results suggests a rabbit build.
  - `__tests__/store-install.test.tsx`: review integrations (connected accounts reused) → OAuth through the `expo-web-browser` return → consent → installed with a real result or an honest empty; retry; limited mode stated up front when an optional integration is skipped.
  - `__tests__/store-publish-status-only.test.tsx`.
  - `m9-store.yaml`.
- **Frames:** M12.1 `3233:10181`; M9.1 `3230:8850`, M9.2 `3230:8993`, M9.3 `3230:9043`, M9.4 `3230:9188`, M9.5 `3230:9268`, M9.6 `3230:9339`, M9.7 `3230:9453`, M9.8 `3230:9507`.
- **Depends on:** WS-4 running view for the Agents group; WS-8 `store.catalog.*`, `store.install.*`, `store.installed.*`.

### D3 `feat(mobile): Settings for computers, providers, notifications, appearance, account and the asleep state`
- **Files:** `apps/mobile/app/(studio)/(tabs)/more/settings/*`, with `app/settings-detail/*` adapted.
- **Failing tests first:**
  - `__tests__/asleep-native.test.tsx`: Wake shown and no upgrade element.
  - `__tests__/export-delete.test.tsx`: local state is cleared only after server confirmation.
  - `__tests__/providers-v3-read.test.tsx`: no separate auth inference; "Paid through" names the access source.
  - `__tests__/settings-hidden-sections.test.tsx`: the desktop `HIDDEN_SECTION_IDS` stay hidden.
  - `__tests__/computers-settings.test.tsx`: asleep is not offline; retry count; Add offers Mac, SSH and Matrix computer.
  - `m12-settings.yaml`.
- **Frames:** M12.2 `3233:10423`, M12.3 `3233:10608`, M12.4 `3233:10646`, M12.5 `3233:10782`, M12.6 `3233:10874`, M12.7 `3233:10999`; sign out, export, delete and the asleep upgrade are frame-gated (no frames yet).
- **Depends on:** WS-15 `billing.status`, `account.{signOutReadiness,export,deletion.request}`, `settings.appearance.*`, wake; the Provider V3 snapshot.

### D4 `feat(shell): Web Mobile More, Store and Settings`
- **Files:** `shell/src/components/mobile/studio/{MoreTab,StoreScreen,SettingsScreen}.tsx` and `tests/e2e/mobile/{store,settings}.e2e.ts`.
- **Failing tests first:** the journeys; the upgrade card shows on Web Mobile only.
- **Frames:** M9 and M12 frame ids as in D2–D3.
- **Depends on:** WS-8 `StoreView`, the WS-15 Settings frame and the other `packages/ui` features.

## Stack E `ws17-mobile-reach` (Wave 3): quick views, team, check-in, coverage

### E1 `feat(mobile): Files, Office, Mail and Calendar quick views`
- **Files:** `apps/mobile/app/(studio)/(tabs)/more/{files,office,mail,calendar}/*` and `apps/mobile/components/quick-views/*`. The existing `app/file-browser/*` is adapted.
- **Failing tests first:**
  - `__tests__/quick-view-light-edit.test.tsx`: only text, headings, lists and checkboxes are editable; a same-paragraph agent edit keeps both versions visible; everything else says "Open on a computer".
  - `__tests__/tracked-changes.test.tsx`: accept or reject all or one change.
  - `__tests__/draft-send-undo.test.tsx`: Send has a 5 s Undo before it leaves.
  - `__tests__/proposed-event.test.tsx`: Accept sends invites only with guests.
  - `m10-files.yaml`.
- **Frames:** M10.1 `3231:9328`, M10.2 `3231:9510`, M10.3 `3231:9577`, M10.4 `3231:9671`, M10.5 `3231:9791`, M10.6 `3231:9860`, M10.7 `3231:10002`.
- **Size:** ~30 files, ~2,600 additions.
- **Depends on:** WS-9 `files.{list,stat,recents}`, `FilePreview` model; WS-10 `client.office.home.list`, tracked-change decisions, mail read and send-draft actions, and calendar proposals (open question 2: WS-10 marks mobile N/A).

### E2 `feat(mobile): team board, invites, accept by link, share an app, discovery interviews`
- **Files:** `apps/mobile/app/(studio)/(tabs)/more/team/*`, `app/invite/[token].tsx`, `app/interview/[token].tsx`, and `+native-intent.ts` (`MobileDeepLinkSchema`).
- **Failing tests first:**
  - `__tests__/deep-link-schema.test.ts`: unknown links land on Studio; raw paths are rejected; tokens are redacted from analytics.
  - `__tests__/invite-accept.test.tsx`: new user signs up and lands back; expired and revoked are distinct.
  - `__tests__/invite-send.test.tsx`: the button counts real recipients and is disabled with none.
  - `__tests__/interview.test.tsx`: no mic before consent; Skip always allowed; transcript edit and delete; redactions listed.
  - `m11-invite.yaml`.
- **Frames:** M11.1 `3232:9826`, M11.2 `3232:9969`, M11.3 `3232:10098`, M11.4 `3232:10136`, M11.5 `3232:10176`, M11.6 `3232:10288`, M11.7 `3232:10346`, M11.8 `3232:10417`.
- **Depends on:** WS-11 roster, join and accept; WS-12 respondent pages and voice interview; platform `.well-known` files.

### E3 `feat(mobile): WhatsApp and Telegram approval links open the native approval card, and More → Messaging` (frame-gated: M13)
- **Files:** `apps/mobile/app/approve/[token].tsx`, `apps/mobile/components/inbox/LinkApproval.tsx`, platform `.well-known` entries for `/approve/*`, and `more/messaging.tsx`.
- **Failing tests first:**
  - `__tests__/approval-link.test.tsx`: an expired token gives the generic state; viewing never consumes the token; the decision goes through the same CAS.
  - `__tests__/messaging-screen.test.tsx`: link/unlink by code; Slack admin shows "Manage on desktop".
  - `m13-approval-link.yaml`.
- **Frames:** M13 (frame-gated); board 61 41.1 `3140:86930`, 41.3 `3140:87956` (`3140:87519`), 41.4 `3158:148770`; board 62 exception.
- **Depends on:** WS-13 `/approve/:token` resolve/decide with a native bearer, and the messaging SDK.

### E4 `feat(shell): Web Mobile quick views, team and messaging, plus journey coverage`
- **Files:** `shell/src/components/mobile/studio/{QuickViews,TeamScreen,MessagingScreen}.tsx`, `tests/e2e/mobile/{invite,messaging}.e2e.ts`, `specs/2794-mobile/coverage.md`, and `tests/e2e/mobile/coverage.test.ts`.
- **Failing tests first:** the journeys; the coverage test fails when a J0–J15 row has no mobile mapping or reason.
- **Frames:** M10 and M11 frame ids as in E1–E2; M13 and M15 (frame-gated).
- **Depends on:** the same interfaces as E1–E3.

## Contract PR X1 (after Wave 3, one stable release after `studio_v2_mobile` reaches 100%)

- **Title:** `refactor(mobile): remove the pre-Studio tabs, drawer and launcher`.
- **Deletes:**
  - the old `TABS` and `app/(drawer)/**` (the routes redirect);
  - `components/shell/{SidePanel,SidePanelRows}.tsx`, `lib/side-panel-chats.ts`;
  - `components/agents/agent-gallery.ts` and the mobile `agent-inspirations.generated.ts`;
  - unused `lib/requests/*`;
  - `shell/src/components/mobile/{MobileLauncher,MobileDock,MobileQuickActions}.tsx`.
- **Tests:** the legacy redirects still pass, and a no-importer check runs before each deletion; the PR body records removed assertions with their no-protection proof.

## Sequencing summary

| Wave | Layers |
|---|---|
| 0 | S0 |
| 1 | A1–A6, B1 |
| 2 | B2–B6, C1–C5, D1–D4 |
| 3 | C6, E1–E4, then X1 after the stable release |

- Stacks merge bottom-up; a layer of a later wave always sits above every earlier-wave layer in its stack, so earlier layers land as approved prefixes.
- Frame-gated layers (B4, B5, E3, E4, and the frameless parts of D3) slip to the next wave if their Figma section is not drawn by the wave start; the coordinator records the slip.
- B2 must reach TestFlight before Wave 2 UI layers need their targets on a device. OTA cannot add native targets.
- A quality week (bugs, perf, polish) follows each wave; a WS-17 high bug blocks new layers until fixed.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering installing the mobile app, approvals from push and the Lock Screen, widgets, Live Activities, and what Web Mobile offers. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-17 builder (ENG-773), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_mobile` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-773 and from that last layer's PR body.

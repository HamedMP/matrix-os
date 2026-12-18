# 652 · Cross-surface notifications

Status: in review. Rewritten 2026-11-10 around a mobile-first release train; revised 2026-11-14 to ship controls first, make previews and Time Sensitive delivery opt-in, escalate unseen approvals and questions to the phone, and recover them after a crash; revised 2026-12-10 so Track C relay sends reach only the phones enabled for each computer, phones not yet registered with the platform keep their pushes, and C5 has a concrete entry check. Requester: Amin. Linear: [ENG-453](https://linear.app/matrix-os/issue/ENG-453/specify-cross-surface-attention-notification-delivery); the requester's standing waiver covers per-release tickets and the `#tech` post.
Plan and diagrams: [Matrix OS Notifications Plan](https://claude.ai/artifact/NgqV44ZgDfSSLtcPxQ2GBG).

## Goal

Tell the owner when a chat reply finishes, when a run fails, when a task needs approval, and when an agent asks a question. Each alert appears once, on the surface the owner is using. The phone gets a push only when no computer or open app is in use. Reading or answering on any surface clears the other copies.

Today:
- Coding-agent alerts (Codex, Pi, OpenCode threads) fan out to every registered phone.
- Canonical chats (Claude, Hermes, OpenClaw, kernel, bots) never notify.
- Push tokens live in gateway memory and are lost on every restart.
- A notification tap always opens the home screen.

This spec replaces all of that with one gateway-owned router. It is delivered as a series of small releases, phone first.

## How we ship it

- **One small PR per release.** Each PR is reviewable on its own (target: under ~600 added lines with tests) and deployable on its own. No release depends on a later one to be safe.
- **Phone first.** Track A makes phone notifications correct and useful before any computer work starts. Until computers report presence (Track B), "still unread after a short wait" stands in for "the owner is away". Opening a chat on a focused, visible computer already marks it read (spec 123), so someone watching at their desk is not pushed.
- **One native build, early.** Every native change (Firebase config, channels, background push, entitlements, new native modules) goes into release A3. Everything else on Native Mobile ships over the air with EAS Update.
- **Ship paths.** Gateway changes go out in the host bundle (`dev` → `canary` → `stable`). Platform changes go out in the platform deploy. Native Mobile JS goes out with EAS Update, and native changes go through TestFlight and Play.
- **Kill switch.** From A6, `MATRIX_NOTIFICATIONS_ROUTER=off` in `/opt/matrix/env/host.env` turns the router off on a VPS. The legacy coding-agent bridge then runs as it does today. The legacy bridge is deleted only in A10, once the router has run on `stable` for a full release.
- **Defaults never surprise.** A release never turns on a new kind of push for owners who have not enabled push on their phone. Previews and Time Sensitive delivery are opt-in, and the switch for every new kind ships before the kind does (A4, A5).

## Release train

| ID | Release | Code | Ships via | Needs | What the owner gets |
| --- | --- | --- | --- | --- | --- |
| A1 | Tapping a notification opens the right chat | `apps/mobile` | EAS Update | none | Existing coding-agent pushes open the exact thread or chat from warm or cold start, on the right computer once pushes name it (A2). No banner for the chat already on screen. |
| A2 | Push tokens survive restarts | gateway | host bundle | none | Pushes keep working after gateway updates and restarts, and name the computer they came from |
| A3 | One native build | `apps/mobile` | TestFlight, Play | none | Android receives pushes. Channels, background push and the Time Sensitive capability are in place for later releases. |
| A4 | Notification preferences API | gateway, `packages/contracts` | host bundle | none | none on its own |
| A5 | Notifications screen | `apps/mobile` + gateway registration status | Host bundle (status API), then EAS Update | A4 | The owner controls kinds, phone timing, previews and Time Sensitive delivery before any new kind of push arrives |
| A6 | Approvals and questions from every chat | gateway | host bundle | A2, A5 | Every canonical chat notifies when it needs the owner, not only Codex, Pi and OpenCode threads, and a gateway crash cannot lose the alert |
| A7 | Reading on the phone counts as read | `apps/mobile` | EAS Update | none | Reading a chat on the phone advances the same read cursor as the computers |
| A8 | Replies and failures, only if still unread | gateway | host bundle | A6, A7 | A push when a reply finishes, unless the owner already read it anywhere |
| A9 | Coding-agent threads join the router | gateway | host bundle | A6 | Codex, Pi and OpenCode threads, including those bound to Terminal tabs, follow the same waits and settings as chats |
| A10 | Resolve and dismiss events | gateway | host bundle | A8, A9 | none on its own |
| A11 | Clear and badge on the phone | `apps/mobile` | EAS Update | A3, A10 | Answering or reading anywhere removes the phone notification; the app icon shows a count |
| B1 | Presence socket | gateway | host bundle | A8 | none on its own (dark launch) |
| B2 | Electron reports activity and shows banners | `desktop/` + small gateway change | desktop OTA + host bundle | B1 | Banner on the laptop and a quiet phone while the owner is active in Electron. An approval or question the owner doesn't open still reaches the phone after a short delay. |
| B3 | Web reports activity and shows banners | `shell/` | host bundle | B1 | The same for Web Desktop and Web Canvas |
| B4 | Notifications section on computers | `shell/`, `desktop/` | host bundle, desktop OTA | A4, B2, B3 | The same settings on every surface, plus per-device switches |
| B5 | The open phone app counts as active | `apps/mobile` | EAS Update | B1 | An in-app banner instead of a push while the app is open |
| C1 | Platform device registry | `packages/platform` | platform deploy | none | none on its own |
| C2 | The app registers with the platform too | `apps/mobile` | EAS Update | C1 | none on its own (dual registration) |
| C3 | Platform push relay and receipts | `packages/platform` | platform deploy | C1 | none on its own |
| C4 | The gateway sends through the relay | gateway | host bundle | C2, C3 | Same behaviour. Dead tokens are cleaned up centrally. |
| C5 | Expo access token on, direct path removed | config, gateway, `apps/mobile` | EAS dashboard, host bundle | C4 on every VPS for 30 days (entry check in C1–C5 below) | Nobody can send to a device just by knowing its token |
| C6 | Approve, Deny and quick reply from the notification | `apps/mobile`, gateway | EAS Update, host bundle | A11, C4 | Act without opening the app (unlock required) |
| C7 | Web Push for closed tabs | `packages/platform`, `shell/` | platform deploy, host bundle | C3, B3 | Browser alerts with no tab open, for owners without the app |

- **Controls come first.** The preferences API (A4) and the phone's Notifications screen (A5) ship before any new kind of push (A6, A8), so owners can turn each kind off and choose what the lock screen shows from the first alert.
- **Computers before their own settings.** Computers show banners from B2 and B3, before their Settings section arrives in B4. The phone's Notifications screen already controls the same kinds, previews and timing; B4 brings that section to computers and adds per-device switches.
- **Order.** Track A has no prerequisites. Track B starts after A8, because B2 adds a step to the router that A6 and A8 build. Track C can run alongside Track B, but C5 waits for its entry check (see C1–C5).

Estimated effort (engineer-days): Track A 16–21, Track B 11–16, Track C 15–20. Native Mobile releases (A1, A3, A5, A7, A11, B5, C2) can run in parallel with gateway releases.

### Release details

**A1 · Tapping a notification opens the right chat** (`apps/mobile/lib/push.ts`, `app/_layout.tsx`)
- Parse `data` with a Zod schema that accepts both today's shape (`{ category, threadId?, chatId?, handle? }`; A2 adds `handle`) and the v1 shape (`{ v: 1, notificationId, handle, target }`). An invalid payload opens the chat list.
- If `handle` is present and differs from the active computer, switch computers first. Without `handle` (a VPS before A2), open the target on the active computer; if it isn't found there, open the chat list rather than guess.
- Chats: `selectChat(chatId)`, then show the chats tab root. Expo Router 58's `navigate` pushes and `dismissTo` does not cross tabs. Use `navigation.navigate("<tab route>")` and then `router.dismissTo(href)`, as worked out in the SDK 58 upgrade.
- Threads: open `agents/[agentId]` or the thread route.
- Cold start: `getLastNotificationResponseAsync()` once the gateway client is ready, then `clearLastNotificationResponseAsync()`.
- Foreground: `setNotificationHandler` returns no banner, sound or badge when the notification targets the chat or thread on screen.
- Replace the "always `/(drawer)`" behaviour and its pinned test in `__tests__/push.test.ts`.
- Done when: a warm tap and a cold tap each open the exact target, on iOS and Android; a push naming another computer switches to it first; and a push without `handle` whose target is missing on the active computer opens the chat list. Evidence: Native Mobile.

**A2 · Push tokens survive restarts** (`packages/gateway/src/channels/push.ts`)
- Move token storage from the in-memory `Map` to an owner table `notification_push_tokens`. Keep the existing caps (16 per owner, 30-day TTL) as SQL: `ON CONFLICT (token) DO UPDATE`, and evict the oldest in the same transaction.
- The route contract (`POST/DELETE /api/push/register`) does not change.
- Add `handle` (the VPS's `MATRIX_HANDLE`) to the `data` of every push, so A1 can switch to the computer a push came from before A6's v1 payload exists.
- Done when: a token registered before a gateway restart still receives a push after it, and every push's `data` carries `handle`. Evidence: N/A (no UI change; reason recorded in the PR).

**A3 · One native build** (`apps/mobile/app.json`, EAS credentials)
- Android: create a Firebase project, set `android.googleServicesFile` (or an EAS file variable, OQ-9), upload the FCM V1 service-account key with `eas credentials`, and declare `POST_NOTIFICATIONS`.
- Create the channels at startup, before any token request: `replies` (default importance) and `attention` (high). Android 13+ only prompts once a channel exists.
- Add `expo-task-manager` and `enableBackgroundRemoteNotifications: true` in the `expo-notifications` plugin config. A11 needs them.
- iOS: add the Time Sensitive Notifications capability (`com.apple.developer.usernotifications.time-sensitive`). It is used only for owners who turn Time Sensitive on (A5). Confirm `aps-environment` is `production` in release builds.
- No JS behaviour change beyond channel creation.
- Done when: an internal Android build and a TestFlight build both receive a test push. Evidence: Native Mobile (iOS and Android).

**A4 · Notification preferences API** (gateway, `packages/contracts`)
- `NotificationPreferencesSchema`, `~/system/notifications.json`, and `GET/PUT /api/notifications/preferences` (see Settings and defaults).
- Migration: the first read seeds `events.*` from today's `attentionPush` preferences, so existing choices carry over. The legacy route stays as a projection.
- Previews and Time Sensitive delivery start off for every owner, including migrated ones.
- The legacy coding-agent bridge reads its kinds from the new store, so the A5 switches also govern today's pushes.
- Done when: an owner with legacy preferences reads the same choices back, and a `PUT` with a stale `revision` gets 409. Evidence: N/A (API only).

A4 implementation notes (ENG-453, 2026-11-20):
- New and legacy APIs share one owner document. `GET` and successful `PUT` return `{ preferences: document }`; the new `PUT` body is the complete document with its base `revision`. Saving increments the revision; stale writes return `notification_preferences_conflict` (409).
- The bounded owner-file mutex spans migration, reading, checking the revision and atomic rename, including separate store instances. Runtime-configured owner identities authorize access; the canonical identity's legacy file wins, with the Clerk alias as fallback. Other principals cannot read or write this owner configuration.
- Missing state is seeded once at revision 0. Invalid, oversized, linked or unreadable state blocks reads and saves with a generic 503 and blocks bridge pushes. Migration never enables previews or Time Sensitive delivery. Legacy writes update only the four event switches and preserve all new settings.
- Production composition coverage runs the route registrar, both HTTP APIs, the owner file, channel startup and thread-event bridge together; only the final channel send is intercepted. Focused checks also cover concurrent saves, restarts, strict schemas, body limits, safe errors and foreign-principal denial. The existing two-minute dedupe and tap routing are unchanged.
- Visual qualification: A4 adds no UI rendering on Web Canvas, Web Desktop, Electron Desktop, Web Mobile or Native Mobile. The new API and legacy response bodies stay compatible; legacy writes are hardened as described below. API/bridge tests establish behavior, not live visual evidence. Reviewer agreement on the affected-surface rationale remains part of review.
- Review hardening (2026-11-25): generic file APIs reserve `system/notifications.json` and the legacy migration directory. Raw reads, searches, previews/archives and writes cannot bypass the notification API; recursive moves/copies/restores also protect ancestors and resolved aliases. Owners still inspect the document through the notification API or their owned filesystem.
- Reserved-path classification uses the nearest existing canonical ancestor when the final file or intermediate directories are absent. Classification-only regression checks cover reserved descendants, their ancestors and allowed neighboring paths; they do not simulate file publication or content access.
- The new A5/A6 API is unchanged. Legacy GET keeps its body and adds a revision ETag. Full legacy PUT requires that ETag in `If-Match` and rejects absent/stale preconditions with 409. Strict legacy PATCH changes only supplied event switches under the shared mutex. Desktop's IPC producer and HTTP client now send that intentional patch; older unconditional writers fail closed and need an updated client. Response bodies remain compatible.
- The desktop notification save queue is extracted from the large workspace store into a focused helper. Its regression exercises the real renderer store, IPC schemas, main HTTP client, gateway auth/routes and owner file, with a mobile write interleaved between the desktop read and save. IPC/network transports are local test seams; this does not claim live visual qualification. The existing `NotificationPreferencesPanel` has no mounted call site before B4; runtime/evidence scope must account for that rather than adding a new settings UI in A4.
- Required separate public-site docs PR (coordinator-owned, repository access currently unavailable): document the four notification kinds; default timing choices (minimum reply 10 s, away after 180 s, unread replies after 60 s); phone modes; opt-in previews and iOS Time Sensitive; owner/computer-scoped settings; reload on conflict and retry on unavailable state. State that A4 supplies the shared API and A5 supplies the mobile controls, while routing/timing enforcement arrives in A6/A8/A9 and computer controls in B4. Do not imply A4 changes current push timing.

**A5 · Notifications screen** (`apps/mobile/app/settings-detail/notifications.tsx`): kinds, phone timing, previews and Time Sensitive (iOS only). It reads and writes through the gateway client with no local copy. The existing "Push notifications" switch in App settings links to it. Evidence: Native Mobile.

#### A5 implementation notes (ENG-453)

- Teammate P1 follow-up (2026-11-25): the phone push switch is explicitly **per
  computer**. Show its name and use one resolved target for preferences, device
  registration and foreground refresh. An explicit saved preview/runtime wins
  over the platform active selection; a bare cloud URL resolves the active
  computer once and pins its gateway path. Late account/computer responses stay
  scoped to their original target. Other computers may continue sending.
- Consent lifecycle correction: enabled state comes from the selected owner's
  durable `notification_push_consents` record, separate from expiring delivery
  rows. `POST /api/push/status` returns `{enabled, registered}`: enabled is true,
  false for a retained opt-out, or null when consent history is unknown;
  registered is a boolean.
  The owner-only read has a strict private-identity body, 4 KiB limit and generic
  errors; identities never enter URLs, logs or responses. Missing support or
  storage is unavailable, never assumed off.
- Explicit enable records consent and delivery in one owner-locked transaction.
  It sends `mode=enable`. A request without a mode is an ambiguous older-client
  registration: it can refresh known on consent, but cannot replace any known
  off alias or import an unknown token after this owner's opt-out history. Such
  attempts receive a generic 409 and need an updated client's explicit enable.
  Explicit opt-out retains an off tombstone and removes every delivery token
  linked to that phone on this computer. TTL sweep and `DeviceNotRegistered`
  remove delivery only. Foreground uses conditional `mode=refresh`, which checks
  on-consent under the same lock and cannot grant consent after a stale read.
  A stable private phone identity is retained separately from the current Expo
  delivery token, so rotation does not strand consent or leave stale fanout.
- Additive schema migration 4 reserves versions 2/3 for A6. It seeds consent from
  actual legacy owner delivery rows, including expired rows, without resetting
  an existing off record. Every bootstrap also reconciles legacy rows written by
  an older gateway after migration 4, retaining known delivery aliases. The
  exclusive schema lock and delivery-table lock serialize reconciliation with
  current consent changes and older delivery writers. An owner-level guard
  survives phone eviction: after any explicit opt-out, unknown legacy rotations
  fail closed because the old protocol cannot prove which phone they represent.
  Known enabled identities still recover through conditional refresh; explicit
  enable remains available. Opt-out includes a distinct cached delivery alias
  when needed and revokes both imported aliases and the retained identity.
  A legacy identity already removed before migration is not sufficient proof for
  a particular computer. Remembered phone records are capped at 64 per owner;
  capacity eviction removes linked delivery and requires a new explicit choice.
  Ordinary cleanup
  never evicts consent.
- Pre-migration cleanup correction (2026-11-26): if the old gateway's sweep
  erased delivery before migration 4, neither the remaining global phone cache
  nor its OS permission proves consent for this computer. Preserve unknown
  history separately from explicit off. Foreground does not request permission
  or register an unknown phone; it offers **Review settings** once for the named
  computer. That action is fenced against account/computer changes. The existing
  Notifications screen explains that the choice needs confirmation and offers
  **Enable for this computer** or **Keep off for this computer**. Only explicit
  enable sends `mode=enable`; keeping off records the durable per-computer
  tombstone. Known off stays silent and off. Unavailable status remains an error,
  never an inferred recovery offer or a grant.
- Production regressions reconstruct v1, run its delivery-only TTL cleanup
  before the production v4 bootstrap, observe unknown without a new consent row,
  and exercise both explicit decisions. A second computer for the same owner
  remains off in its separate production store. Mounted mobile recovery checks
  use real settings/foreground helpers and HTTP parsing, including late scopes.
  Fresh iOS captures of the new review offer and choices are required; earlier
  unchanged-UI captures do not qualify this recovery UI.
- Migration: a missing cached Expo identity is not an opt-out. With existing OS
  permission, recover the identity and query registration without requesting
  permission or enrolling any computer. When recovery is unavailable, show
  unknown with retry/permissions and an explicit enable action, never a
  confirmed off state. Cache identity before registration writes so a failed
  cache write cannot strand a newly registered phone.
- Regression checks exercise disagreeing selectors, two-computer opt-out plus
  foreground refresh, actual owner isolation and expiry in gateway/Postgres,
  request failures and stale scopes. New native iOS captures must qualify the
  changed binding/copy/opt-out scenarios. Captures at `5ac410b1` qualify those
  unchanged UI states, not the later consent cleanup correction. Amin explicitly
  waived new captures for this non-UI fix and required a quick iOS verification;
  coordinate a short lease with A7 before touching its preserved signed-in
  client/runtime, then restore its exact selection. Android remains paused.

- App settings → Push notifications opens Notifications. The explicit device
  switch uses the existing serialized push registration helpers and revocation
  subscription; owner preference changes never opt a phone into push.
- A4's strict full document stays transient in Native Mobile. Save adopts the
  confirmed revision. Failed saves retain edits; a 409 loads the latest version
  separately and requires **Use latest** or **Keep my changes**, followed by Save.
  Reapplying changes preserves unrelated edits from the other surface.
- Client/account/computer changes invalidate old requests and clear the visible
  draft. Android omits Time Sensitive while preserving its saved value; away-after
  and device management remain deferred to B2 and B4.
- Product copy distinguishes today's four coding-agent kind switches from timing
  and content choices saved for later delivery updates. A1 routing and the
  legacy completion dedupe are unchanged; A3 foreground refresh now respects
  the selected computer's durable consent, independently of delivery cleanup.
- API parsing and draft logic live in focused helpers. The large GatewayClient
  adds thin delegates only; the private retained identity uses existing
  SecureStore and adds no native dependency.
- Historical validation before the consent lifecycle correction: all 301 mobile suites / 3,798 tests pass
  in-band with normal exit; five focused mobile suites / 51 tests and four
  gateway/auth suites / 49 tests pass. Mobile and all nine root typecheck
  projects pass. Changed-file lint has no errors; React Doctor reports no
  issues. Canonical mobile lint retains five baseline errors in four unchanged
  files; broader root limitations are recorded on [PR #3520](https://github.com/HamedMP/matrix-os/pull/3520).
- Consent lifecycle correction validation: all 301 mobile suites / 3,802 tests,
  127 prepared gateway/auth tests, mobile typecheck and all nine root typecheck
  projects pass. Changed-file lint has no errors (nine existing test-file
  warnings); React Doctor finds no issues. Regression red/green checks cover
  real TTL/Expo cleanup, conditional refresh after off, rotation, rollback,
  post-v4 legacy writes, off protection after capacity eviction, and old mobile
  automatic registration versus deliberate new-protocol enable. Quick iOS
  verification awaits a newly coordinated device window; no new native capture
  or remote delivery qualification is claimed by these automated checks.
- Historical native iOS screenshots and recordings of the `9c9ed155` runtime
  are attached to PR #3520: navigation, load/edit/save/reopen, failed-save retention
  and retry, and real 409 recovery using the production A4 owner-file API in a
  disposable self-hosted fixture. Cloud push registration/delivery is not claimed.
  Amin explicitly waived Android evidence for this PR on 2026-11-25: "skip android.
  ios is enough". Do not build/test/capture Android or run both native platforms
  concurrently; the original logged-in Android app/data remain untouched.
- Design/product review of settings copy and native parity is recommended.
  Other OS views receive no UI changes: the new gateway status API serves Native
  Mobile registration checks only. Reviewer approval of this release-specific
  N/A rationale remains required.
- Public documentation remains a separate deliverable in `FinnaAI/matrix-os-site`,
  tracked by ENG-453. Repository access remains unavailable on 2026-11-25; access
  has been requested and paste-ready text is in the A5 handoff. That deliverable
  is not claimed complete and does not block independent review of A5.

| Starting state | Action | Completion / recovery | Authority | Surface and automated boundary |
| --- | --- | --- | --- | --- |
| Owner on a connected computer | Edit kinds, durations, phone mode and content; Save; reopen | Confirmed values reload; Android retains hidden Time Sensitive | A4 owner API; full revisioned document | Native Mobile iOS/Android; real screen/controller/client with mocked HTTP and native sheet host |
| Owner has unsaved edits | Save fails or another surface wins | Draft stays visible; 409 requires explicit recovery, preserving unrelated remote edits | Server revision remains authoritative | Native Mobile; settings-screen integration |
| Selected computer opted in, delivery expired, or consent unknown | Explicitly enable/disable, retry status, or foreground sync | Same target as preferences; automatic cleanup recovers delivery; explicit opt-out stays off; stale scope ignored | Owner Postgres consent separate from delivery plus OS permission; retained private identity is never consent | Native Mobile; production screen/sync and real SQL cleanup, migration, rotation, opt-out and conditional refresh regressions |

**A6 · Approvals and questions from every chat** (new `packages/gateway/src/notifications/`)
- Router core: the `notification_events` and `notification_attempts` tables, the bounded queue, dedupe, and the transport interface. The first transport is `expo-direct`, which wraps today's push channel.
- Compose `router.onChatEvent` into `onCommittedEvent` (see Integration wiring). Route `run.activity` rows that contain `approval.requested`, `input.requested` or `interaction.requested`.
- **Crash recovery:** pending requests are already durable in the chat store, where the "Needs you" lane reads them (628). At startup and every 30 s, a reconciler finds pending, unexpired approvals and questions that have no `notification_events` row and inserts one with `ON CONFLICT (owner_id, dedupe_key) DO NOTHING`. A crash between the chat commit and the router enqueue therefore still notifies, once. Only requests created after the A6 schema version was applied are considered, so the first deploy does not push old requests.
- **Coding-agent threads stay on the legacy bridge until A9.** While the router is on, the bridge skips threads bound to a canonical run, so a Codex, Pi or OpenCode run inside a canonical chat notifies once, through the router.
- Interim rule: wait 15 s, then push only if the approval or question is still pending.
- Kinds and content come from the A4 preferences.
- Done when: an approval in a Claude chat pushes once after 15 s, an approval answered within 15 s pushes nothing, a Codex approval inside a canonical chat pushes once, and a gateway killed between the chat commit and the enqueue still pushes exactly once after restart. Evidence: Native Mobile.

A6 implementation notes (ENG-453, 2026-11-25):
- Code base: A4 `aec31707dbccad5c5ce3aece105fc872fdf07c67`; A5 is a release prerequisite, with no additional gateway code dependency. No A7/A8/A9 or presence behavior is included.
- Owner schema v2 records the backlog cutoff. Committed activity references drive the bounded queue; the source query rechecks real approval outcomes, submitted/resolved inputs, run status, request expiry, ownership and deleted/hidden chats. Bot interactions use their durable pending state and designated responder.
- Claims start at most four sends together, so waiting batches cannot outlive the 60-second claim lease. A claim token fences late completions. Overflow uses generic-copy durable inserts with up to four concurrent writes; the durable source journal and bounded reconciler recover any larger burst. No request body or tool argument is retained in queue memory or push data.
- The legacy bridge checks both the saved thread binding and the accepted canonical run identity: the first coding-thread event can precede saving its binding. The kill switch leaves standalone legacy delivery available.
- Approval push copy remains generic even with previews enabled: existing approval titles can contain tool arguments. Only question titles are eligible for opt-in previews. Additive schema v3 journals accepted device-token hashes, so partial-send retries and restarts exclude known successful recipients; local capacity deferrals do not consume provider attempts. Successful sends may commit outcomes during the bounded shutdown drain. A reopened question is looked up by stable request identity, not its original activity row.
- Qualification uses the real committed event stream, scheduler, owner database, preferences file, channel startup and thread store; only the Expo HTTP boundary is intercepted. The same delivery/recovery assertions run on real PostgreSQL in CI. Live Native Mobile iOS/Android captures remain a separate readiness requirement; tests do not establish Expo/APNs/FCM receipt.
- Separate public-site documentation remains coordinator-owned for the A8 rollout: explain the 15-second pending-request grace, generic default copy, opt-in previews/Time Sensitive, owner/computer scope, post-migration crash recovery, and the kill switch. Direct delivery can repeat after a mid-send crash until C4's relay dedupe. Do not document reply/failure pushes, presence, or dismissal as A6 behavior. Site repository access remains unavailable; no documentation PR is claimed complete.

**A7 · Reading on the phone counts as read** (`apps/mobile/components/chat/*`)
- When a chat is on screen with the app in the foreground, call `PATCH /api/chats/:chatId/read-state` with `{ type: "mark_read", throughSeq, baseVersion }`. Follow spec 123: advance only through committed assistant messages delivered to the view, debounce to one call per 2 s, and never override a manual unread mark during the visit.
- Done when: reading on the phone clears the unread state shown on Electron and web. Evidence: Native Mobile plus one Electron Desktop capture of the cleared state.

A7 implementation notes (ENG-453):
- Ordinary, project and agent chat views share the existing versioned read-state request. A two-second coalescing window takes the newest committed assistant sequence delivered to the view; partial messages, outgoing messages and unseen later replies cannot advance it. The side panel, backgrounding and navigation pause unsent work.
- Visits are keyed by account, computer and chat. Read operations serialize across mounted routes and remounts through the session's React Query mutation scope; operations are not persisted or queued for offline replay. Streaming updates replace the eligible request during token lookup without cancelling that lookup; a real visibility pause advances its generation so foregrounding cannot revive obsolete work. Late results cannot update another visit. Failed acknowledgements retry on a newer snapshot or a later visit, without a retry loop.
- A manual unread mark received during a visit remains until the owner leaves/reopens or explicitly marks read elsewhere. Foregrounding or closing the side panel alone cannot clear it. The server's version check remains the final authority for concurrent manual marks.
- Hook regressions cover visibility, batching, serialization, remounts, failures and manual-mark recovery. A production mobile HTTP producer → gateway routes → owner database → SSE test also checks the desktop client's subsequent read and stale-read/foreign-owner denial. The wire test proves emission and parsing, not the live desktop event-to-cache consumer; live captures qualify that boundary separately.
- This release advances shared unread state only. Reply/failure push suppression remains A8, standalone-thread routing A9, and phone dismissal/badges A11. Separate public-site documentation remains coordinated with the A8 rollout in `FinnaAI/matrix-os-site`. Android runtime validation and any resulting fixes are explicitly deferred by the requester to a separate later PR.

**A8 · Replies and failures, only if still unread** (gateway)
- Route `run.completed` and `run.failed`.
- Add the durable scheduler (`phone_send_after`) and resolution from the read cursor (`chat_user_state.read_through_seq`), `approval.resolved`, `input.resolved`, finished runs (completed, failed or aborted) and expiry.
- Interim rule: wait `replyDelaySeconds` (default 60 s), then push only if still unread.
- Replies and failures are not reconciled after a crash (see Failure modes).
- Done when: a reply read on any surface within 60 s pushes nothing, an unread reply pushes once, and a gateway restart during the wait neither drops nor repeats the push. Evidence: Native Mobile.

A8 implementation notes (ENG-453):

- Owner notification schema v5 adds terminal kinds and the run's own assistant message sequence. Canonical reply eligibility reads that committed sequence and the owner's shared cursor. A successful run without an assistant reply stays quiet. A failure without an assistant message has no read sequence and remains eligible until expiry, subject to the failure switch, mute and phone policy.
- A failed assistant message counts as read when a focused surface receives it with its matching failed run. Pending drafts and partial output from a stopped run stay outside the acknowledgement. The shared server and Web/Electron read paths and the Native Mobile hook implement the same check, so the corresponding client builds are required for automatic failure-read suppression on those surfaces.
- The scheduler journals replies and failures before preference evaluation. A temporary preference failure postpones eligibility without consuming a transport attempt. The bounded queue logs only an aggregate terminal drop count.
- Completion switches canonical coding-agent reply and failure delivery to the router. Standalone threads retain their A6 path until A9. A committed terminal event also resolves open approvals and questions for that run. Claim fencing preserves a read or answer that arrives during transport.
- Reply transport uses chat-scoped collapse, default generic copy, opt-in committed assistant text, and the existing phone-capacity deferral. The cross-run reply summary described under Failure modes remains deferred pending a payload and tap contract.

**A9 · Coding-agent threads join the router** (gateway)
- Fold `coding-agents/attention-notifications.ts` in as a thread-store sink, so Codex, Pi and OpenCode threads, including those bound to Terminal tabs, get the same waits, preferences and dedupe as chats.
- The thread sink ignores threads bound to a canonical run, which keeps one notification per request.
- The reconciler also reads pending approvals and inputs from the thread store's attention list, with its own cutoff: only thread requests created after the A9 schema version was applied. The legacy bridge already pushed earlier ones without an event row, so they never alert twice.
- The legacy bridge only runs when the kill switch is off.
- Done when: a standalone Codex thread approval pushes once after 15 s, a Codex run inside a canonical chat still pushes once, and a thread approval the legacy bridge pushed before A9 is not pushed again after it. Evidence: Native Mobile.

A9 implementation notes (ENG-453):

- Owner schema v6 records the thread recovery cutoff and constrains each notification to a single Chat or thread target. The router uses committed thread event identities. One terminal event per turn represents a completion or failure, including when a provider emits an error and a failed completion separately.
- Long streamed turns use retained thread creation or turn admission times when event trimming removes the start event. If no start can be established, the router cannot satisfy a positive minimum reply duration. Terminal events use the same durable preference deferral and queue pressure reporting as Chat.
- Standalone requests resolve on decisions, answers and terminal events. The scheduler checks the committed thread before sending. Canonical Chat keeps ownership through the persisted binding or the accepted run identity before the binding is written. Thread targets have no shared Chat read cursor.
- The worker reads bounded journal identities before checking the thread. A concurrent recovery can insert a newer request without an older snapshot resolving it.
- The legacy bridge only delivers on the configured runtime when the router is off. Before sending, it reserves the same key recovery uses. A canonical Chat run reserves its run and approval or question ID, including when the thread commits before its Chat binding is stored. A standalone thread reserves its thread event. A failed fallback can leave that reserved request without a phone alert.

**A10 · Resolve and dismiss events** (gateway). Evidence: N/A (gateway API and transport only).

- `GET /api/notifications?state=open` returns `{handle, runtimeSlot?, notifications: [{id}], nextCursor, badge}` for the authenticated owner's runtime. Clients follow opaque cursors until `nextCursor` is null. `badge` counts active, unread canonical Chat conversations on this runtime, independent of pagination. Open pages, routed alerts and dismissals use the same validated identity from boot configuration. One handle can name both primary and staging. When the runtime slot is missing or invalid, the gateway omits it and clients cannot use the open feed to remove a notification by absence.
- `POST /api/notifications/:id/opened` durably resolves one owned event. A valid authenticated request succeeds with 204 when the event was already resolved or is absent. Dismissal follows Expo acceptance per device, including receipts that arrive after the event resolves. Unknown provider outcomes and OS delivery limits leave foreground reconciliation as the backstop.
- Owner schema v7 uses leases on device receipts to recover dismissal after a gateway restart. With mixed Expo tickets, accepted and permanently rejected devices settle and only retryable devices back off. The 30-second source reconciler revisits accepted alerts in bounded pages to catch up on resolutions committed while the listener was offline.
- Alerts carry Expo's top-level `badge` and add the optional `runtimeSlot` to existing v1 data. A silent message uses normal priority and `data: {v: 1, type: "dismiss", handle, runtimeSlot?, notificationIds, badge}` with up to 20 IDs. Both Expo wake flags are true. Expo gives `contentAvailable` precedence over its compatibility alias, `_contentAvailable`. Carrying the badge in data keeps the APNs background notification free of alert, sound and badge fields. [Expo Push Service format](https://docs.expo.dev/push-notifications/sending-notifications/) · [Apple background notifications](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app).
- Sign-out uses `DELETE /api/push/register` with `mode: "unregister"` to remove the signed-out phone's delivery while retaining its existing per-computer consent. The older request without `mode` remains an explicit opt-out.
- The legacy bridge and router kill switch stay available until the router has run on the host-bundle stable channel for a full release. Their deletion requires separate confirmation of that rollout.

**A11 · Clear and badge on the phone** (`apps/mobile/lib/notifications/`): a background task (`Notifications.registerTaskAsync`) handles `dismiss` with `dismissNotificationAsync`. On every foreground, reconcile `getPresentedNotificationsAsync()` against `GET /api/notifications?state=open` and call `setBadgeCountAsync`. Evidence: Native Mobile.

A11 implementation notes (ENG-453):
- Expo loads the dismiss task before the router. An authenticated foreground read establishes the computer binding for this install. The task can dismiss a presented router alert from a bounded set of previously verified computers of the same account when the computer handle, runtime slot and event UUID match. Cloud routes identify the protected alert namespace. A custom gateway can supply its authenticated badge count, while its self-assigned handle is insufficient to identify presented alerts. A delayed silent payload cannot assign the app badge.
- Foregrounding captures the presented alerts, then reads every open page from the selected computer. Every page must identify the selected hosted runtime with the same handle and slot. Missing or conflicting hosted identity leaves the presented alerts and badge as they were. The gateway's absolute unread-chat count sets the icon badge even if one native dismissal fails. Pending approvals and questions add no badge count. Visible pushes can set a badge while the OS presents them in the background, and foreground reconciliation corrects the icon for the selected computer.
- Sign-out and account switching sweep supported Chat and coding-agent alerts among the first 512 notifications offered by the device and matching saved taps before activating the next account binding. The sweep includes earlier v1 alerts without a slot and leaves pre-router and unrelated notification types in place. Local privacy cleanup uses the alerts present at that boundary, independent of stored runtime history or an available gateway. Explicit sign-out fences new registration and waits up to 45 seconds for earlier push writes to settle. Push status reads can wait for those writes independently. Once sign-out can write, it has up to 30 seconds to detach the outgoing account’s recorded hosted targets. Each request uses the shared 15-second attempt timeout, retries platform-confirmed wakes and retries an uncertain transport failure once within the same budget. Local sign-out sweeps newly delivered previews before clearing Clerk. Enrollment records each exact hosted route before contacting the gateway. The separate device ledger holds up to 20 targets and 1,800 bytes. It refuses new delivery at capacity and retires a target only after verified detach or explicit opt-out. Unsupported and failed detaches stay recorded for that owner’s later authenticated sign-out. Local sign-out remains available during an outage. Gateways lost from earlier history and pushes already accepted upstream are outside this cleanup. Scoped taps acknowledge a confirmed target only on the matching hosted runtime. Earlier v1 taps still navigate without sending an acknowledgment to an inferred slot.
- Simulator notification injection can qualify the app and OS actions. It does not qualify Expo or APNs delivery. Android runtime verification remains a separate follow-up.

**B1 · Presence socket** (gateway): `WS /ws/notifications`, the presence registry, the `notification_devices` table, and frame schemas. The router reads presence only in B2. Evidence: N/A.

**B2 · Electron reports activity and shows banners**
- Electron main process: socket client, `powerMonitor` idle and lock reporting, `show`/`ack`/`resolve` handling, and click routing to the exact chat. `handleDeepLink` honours `matrixos://chat/<id>`.
- The legacy kernel trigger in `kernel-wiring.ts` moves behind the router.
- Gateway: router steps 1 and 2 (inline and banner with ack), the "away" skip of the grace, and the escalation delay for approvals and questions.
- Persist an acknowledged banner as a delivery attempt and keep its active event `open` with the original phone deadline. A null deadline keeps phone delivery disabled. This lets a gateway rolled back before B2 still claim due escalations and resolve opened events.
- Done when: AC-1, AC-2, AC-3 and AC-16 pass on Electron. Evidence: Electron Desktop plus Native Mobile (the phone stays quiet).

**B3 · Web reports activity and shows banners** (`shell/`): the `useNotificationClient` hook at the shell root, `notificationclick` in `shell/public/service-worker.js` (bump `VERSION`), the Electron embed marker, in-app cards when OS permission is missing, and the title badge. Evidence: Web Desktop, Web Canvas, Web Mobile.


#### B3 implementation notes (ENG-453)

- Web Desktop, Web Canvas and Web Mobile share one owner/runtime socket above the
  presentation switch. The hosted Electron Home tab skips it. Chat presence uses
  the same foreground Chat eligibility as read acknowledgements.
- The VPS and application-domain service workers both validate notification IDs,
  targets and computer/slot routing before opening the same-origin shell. The
  application-domain worker ships with Platform. Until the active worker reports
  click support, a focused tab can show an in-app card and a hidden tab reports
  unavailable. Browser permission is requested from the card's action only.
- Legacy coding-agent thread notifications can open a bound Terminal on Web
  Desktop or Web Canvas. When no Web target exists, delivery continues through
  the router's other eligible surfaces and phone policy.

**B4 · Notifications section on computers**: the same section in shell Settings and Electron Settings, through main-process IPC. Electron's `AgentWorkspacePanels` toggles move here, and the legacy preference route is removed. In Your devices, the test action sends generic copy to the selected enabled computer. It reports success only after that live connection acknowledges display. Evidence: Web Desktop, Web Canvas, Electron Desktop.

**B5 · The open phone app counts as active** (`apps/mobile`): connect the socket on `AppState` `active`, report `attended:true` and the chat on screen, show an in-app banner for `show`, and close the socket on `background`. Evidence: Native Mobile.

**C1–C5 · Platform relay migration**
- C1 adds `push_devices` and `/api/push/devices`. Each Expo device also stores the SHA-256 of the phone's private push identity, the same identity the app has sent to each computer since A5.
- C2 makes the app register with the gateway and the platform, sending that identity to both. It ships as an EAS Update, so phones on app builds older than A3 never get it. Registering with the platform never turns on pushes from a computer.
- C3 adds the relay, receipts and rate windows. Each relay call names the phones whose switch is on for that computer and that it has seen in the last 30 days (`phones`, as identity hashes). The platform sends only to the owner's active devices in that list, and answers with the listed hashes that no account holds and that it did not remove in the last 31 days (`unmatched`). A listed phone that another account holds, enabled or not, is neither reached nor `unmatched`: it may be signed in to that account now. Neither is a phone whose row the platform removed (sign-out, push off on the last computer, the retention sweep or account erasure): each removal keeps the phone's identity hash, with no account, in `push_device_removals` for 31 days, longer than a computer lists a phone it no longer sees. A delete trigger on `push_devices` writes each mark with the database's clock, so a platform build from before the marks, still serving during a rollout or after a rollback, leaves one too. A phone switched off for a computer, or never switched on there, gets nothing from it.
- C4 switches the gateway with `MATRIX_NOTIFICATIONS_TRANSPORT=relay`. Until C5, the gateway sends directly only to `unmatched` phones, so a phone that has not registered with the platform yet keeps its pushes. A phone that another account holds or that the platform removed recently is not `unmatched`, so it gets no direct send (AC-21). The gateway trusts `unmatched` only on an answer that carries relay contract 2 (`contract: 2`, added in C4). The C3 answer has no contract, and its `unmatched` also holds phones of other accounts, so on it the gateway sends nothing directly. A direct send needs the platform's answer: when the relay still fails after retries (5xx, timeout or network error), or answers 401 or 403 (bad bearer, or no running machine record yet, such as during a start or update; no retries), the gateway sends nothing directly and asks again a minute later, until the event expires. A 429 also sends nothing directly: the push waits for `Retry-After`. Waiting spends no retry attempt. Any other 4xx means the gateway built a bad request and fails the push.
- C5 enables Expo enhanced push security and removes the direct transport and the gateway's delivery tokens (`notification_push_tokens`). Each computer keeps its per-phone switches (`notification_push_consents`), and `/api/push/register` then carries only the switch, never a delivery token. C5 starts only when both hold:
  - Every machine that isn't deleted runs C4 or later, by the installed version it reports, and stopped or suspended machines are listed. A machine still below C4 cannot reach phones once Expo requires the token, so C5 also needs a way to update such a machine when it starts again.
  - At least 30 days have passed since C4 reached every machine, and the fleet-wide `unmatched` count has been reviewed. Because the gateway lists only phones seen in the last 30 days, every listed phone that ran the C2 update has registered by then. Phones still unmatched run app builds that cannot get C2 over the air, and they lose pushes at C5 until the app is updated from the store.
- Each step is safe to stop at.

#### C1–C4 implementation notes (ENG-453)

- **C1 (#4286):**
  - Tables and migration: `push_devices` and `push_rate_windows` (and later `push_sends`, `push_device_removals` and the delete trigger that writes it) live in their own migration scope, `push-devices`, so the core schema generation does not move.
  - Auth and limits: the routes accept only Clerk bearer tokens, and cookie sessions get 401. Bodies over the limit get `400 invalid_request`. A rejected registration still counts toward the hourly limit.
  - Sweep and erase: the hourly sweep disables and deletes devices and prunes rate windows. Account erasure also removes the owner's `register:` window.
  - Token rotation: after a phone gets a new token, its old row can stay active, so senders pick one device per identity hash.
  - Not done yet: account data export does not include `push_devices`.
- **C2 (#4287):**
  - When it registers: the app registers with the platform when push turns on for a Matrix Cloud computer and whenever its registration is refreshed. It unregisters when push is off on its last computer and on sign-out, before the Clerk tokens are cleared.
  - What it sends: the label is always "Mobile app". Self-hosted (Basic auth) computers never call the platform.
  - Failures: these log a warning without the token and are retried on the next foreground.
  - Dev setting: dev builds may set `EXPO_PUBLIC_MATRIX_DEV_PLATFORM_ORIGIN` to a loopback platform.
- **C3 (#4288):**
  - Rate windows: minute windows use the scopes `push:<handle>:minute` and `dismiss:<handle>:minute`. Every 429 carries `Retry-After`.
  - Expired events: the relay answers `202 {contract:2, accepted:0, unmatched:[]}` and sends nothing.
  - Expo failures: rows for messages Expo never got are deleted, and the relay answers 503 so the gateway retries. A `MessageRateExceeded` ticket error is not final either: its row is deleted, and the relay answers 429 with `Retry-After: 30`, so the gateway waits, sends nothing directly and retries the event. Phones Expo accepted keep their rows and are not sent again. Dismissals answer the same 429. Any other ticket error, or an unreadable 2xx, is final and never resent.
  - Dismiss: messages carry at most 20 ids each, which is the phone schema's limit.
  - Guard: requests come in with the handle-wide bearer or an owned machine's epoch bearer, and the handle must have a running machine record.
  - Disabling devices: `DeviceNotRegistered` disables a device only if it has not registered again since the send.
  - Erasure: also deletes the owner's `push_sends`.
  - Dev setting: dev builds may set `MATRIX_DEV_EXPO_PUSH_BASE_URL` to a loopback fake Expo.
- **C4 (#4290):**
  - Transport switch: `MATRIX_NOTIFICATIONS_TRANSPORT=relay` is env only and defaults to `direct`. Relay mode without `PLATFORM_INTERNAL_URL`, `UPGRADE_TOKEN` and `MATRIX_HANDLE` stops startup.
  - Fallback: follows the rules in the C4 bullet above. Each relay try has a 10 s timeout, and an unreadable 2xx is retried with no direct send. Dismissals follow the same rules; a dismissal that waits is bounded by the dismissal worker's 24-hour window.
  - Phones: `phones` lists at most 16 hashes; with none listed there is no call. Phones the relay matched are journaled as `sha256(token)`, like direct sends, so a retry or a transport switch never sends twice.
  - Dismiss and badge: a dismissal lists the union of its event ids for every phone. The badge is capped at 9999 on both paths.
  - Still direct until C5: the legacy coding-agent bridge, the `push.send` tool, and everything while the router is off.

**C6 · Act from the notification**: an `approval` category with Approve (`isAuthenticationRequired: true`) and Deny (`isDestructive`), and a `question` category with a text Reply for single free-text prompts. Actions call the existing approval and input routes with the same Platform proof as the in-app card (628). `risk: "high"` approvals have no Approve action. Evidence: Native Mobile.

**C7 · Web Push for closed tabs**: VAPID keys on the platform, a `webpush` device kind, endpoint host allowlist, and a `push` handler in the service worker. Used only when the owner has no phone device or opts in. On iOS this requires a Home Screen install. Evidence: Web Desktop.

## Surfaces (end state)

| Surface | While in use | While away | Settings | First release |
| --- | --- | --- | --- | --- |
| Native Mobile | In-app banner (B5) | Expo push | Notifications screen | A1 |
| Electron Desktop | Native notification from the main process | Phone push | Notifications section | B2 |
| Web Desktop | Browser notification through the service worker | Phone push (C7: Web Push to closed tabs) | Notifications section | B3 |
| Web Canvas | Same client as Web Desktop, mounted at the shell root | Same as Web Desktop | Same section | B3 |
| Web Mobile | Same web client in a phone browser | No push unless installed to the Home Screen (C7) | Same section | B3 |

All surfaces read one preferences schema and one routing decision. Renderers do not duplicate routing or copy logic.

Out of scope:
- Legacy kernel `/ws` approvals. They auto-deny after 30 s, which is too short for a phone round trip.
- The cron, security, integration, app and voice categories from 027.
- Quiet hours (OS Focus and Do Not Disturb cover them), email, Telegram fallback, encrypted previews and Live Activities.
- Notifying anyone but the runtime owner.

## Behaviour

End state (after Track B):
1. **Watching the chat** (on screen in a visible, focused window): no notification. The chat updates live.
2. **At a computer:** a banner on the surface in use only. For replies and failures the phone stays quiet. An approval or question still reaches the phone after the escalation delay unless the owner opens or answers it first.
3. **Away** (3 min without input, or 1 min after the screen locks; OQ-1): approvals and questions go to the phone immediately. Replies and failures go after `replyDelaySeconds` if still unread.
4. **Nothing open:** approvals and questions go to the phone after the 15 s grace. Replies and failures go after `replyDelaySeconds` if still unread.
5. **Banner can't be shown:** blocked permission, or no ack within 5 s, falls through to the phone path.
6. **Answered or read elsewhere:** banners close, the phone notification is removed (best effort), and badges update.
7. **Back at the desk:** when a surface becomes in use, any open approval or question that reached no surface is shown there once.

Interim (Track A only, before presence):
- Approvals and questions push after 15 s if still pending.
- Replies and failures push after `replyDelaySeconds` (default 60 s) if still unread.
- No computer banners for canonical chats yet. Electron keeps its existing legacy kernel banners.
- An owner working in another app at their desk may get a phone push after the wait. Track B removes this case.

## Routing

The router evaluates each event once. The first matching step decides. The Release column shows when each step starts to run.

| Step | Condition | Outcome | Release |
| --- | --- | --- | --- |
| 0 | Kind off in preferences; a reply or failure in a muted chat (OQ-8); a reply shorter than `minReplySeconds`; or kill switch off | `suppressed` (badge only) | A6, A8 |
| 0b | Dedupe key already exists | Ignored | A6 |
| 1 | A fresh, attended presence record that is `visible` and `focused`, with `viewingChatId` equal to the event's chat. A hidden tab or an unfocused window does not count. | `inline` | B2 |
| 2 | One or more attended, enabled devices that can show the alert and have not been tried for this event | Send `show` to the most recently active one and wait up to 5 s for an ack. `inline` settles the notification; `displayed` records an attempt and keeps the event `open`. A displayed approval or question keeps a phone send at the escalation delay (step 3). `unavailable` or timeout → the next untried surface. At most 2 banner attempts per event in total, counted from `notification_attempts` across re-checks. | B2 |
| 3 | No surface took it, or a banner displayed an approval or question, and `phone.mode != "never"` | Set `phone_send_after = now + wait`. Approvals and questions: 0 s if a fresh presence record says away (idle or locked), otherwise the fixed 15 s grace; after a displayed banner, the escalation delay instead. Replies and failures: `replyDelaySeconds`. | A6, A8, B2 |
| 4 | The scheduler finds a due event still unresolved | From B2, re-check from step 1: the owner is watching the chat now → `inline`; an attended device not yet tried, with banner attempts left and no banner displayed yet → step 2. Otherwise claim it as `sending` and call the transport. Success → `pushed`. Failure → retry with backoff. A device that already failed for this event never delays the phone again. | A6, B2 |

- `phone.mode = "always"` runs step 2 and pushes immediately in parallel (fan-out as an opt-in).
- `phone.mode = "never"` stops after step 2. The event stays open for badges and the in-app attention lane.
- Only one surface shows a banner per event. Other attended surfaces get `badge` only.
- **Escalation delay (B2):** 2 min after the banner was displayed, or half the time left before `expires_at` if that is shorter (OQ-11). Opening the request cancels the phone send: a `clicked` frame, `POST /api/notifications/:id/opened`, or a presence frame showing the owner watching the event's chat (step 1's rule) resolves the event. Answering, expiry and cancellation resolve it as usual. A displayed banner alone does not.
- **Startup grace:** for 30 s after the gateway starts, presence is unknown, and replies and failures hold their phone send until it ends.

## Event sources and resolution

| Source | Notify on | Resolve on | Dedupe key |
| --- | --- | --- | --- |
| Canonical chat outbox (all harnesses, bots) | `run.activity` with `approval.requested` or `input.requested`, and `interaction.requested` (A6). `run.completed` and `run.failed` (A8). | Approval: `approval.resolved` or a finished run (completed, failed or aborted). Question: `input.resolved` or a finished run. Bot: `interaction.resolved`. Reply and failure: `read_through_seq` at or past the event's message seq. | `approval:<id>`, `input:<id>`, `interaction:<id>`, `run:<runId>:<outcome>` |
| Coding-agent thread store (A9): Codex, Pi and OpenCode threads, including those bound to Terminal tabs | Approval and input requests, `thread.completed`, `thread.error` | Matching decision, answer, or the thread finishing | `thread:<threadId>:<kind>:<eventSeq>` |
| Any | n/a | A `clicked` frame, `POST /api/notifications/:id/opened`, a presence frame showing the owner watching the event's chat (from B2), or `expires_at` passing | n/a |

Rules:
- **Committed events only.** `run.activity` payloads carry `{runId, activityIds, removedActivityIds}`. The router loads at most 50 activity rows by id after commit, outside the writing transaction. Only live commits are routed; replay, reconnect and `Last-Event-ID` resume never reach the sink (523).
- **No double notify.** Codex, Pi and OpenCode runs inside canonical chats produce both canonical activities and thread events. The canonical event wins: until A9 the legacy bridge skips threads bound to a canonical run while the router is on, and from A9 the thread sink ignores them, so each request notifies once.
- **Never notifies:** a manual "Mark as unread" (123), and `run.aborted` (Stop or shutdown).
- **Reply length** comes from `chat_runs.started_at`.
- **Expiry** uses each request's own `expiresAt`. Nothing is hardcoded: 628 approvals expire in 10 min, 633 questions in 30 min, Claude integrations in 5 min, Pi dialogs in at most 240 s, and bots in 24 h.

## Presence (Track B)

Each client computes `attended` locally with one shared pure helper in `packages/contracts`. It sends a `presence` frame on every change and every 25 s. A record is fresh for 60 s after the last frame. Clients send `idleMs` (relative), and the server stamps receipt time, so client clocks do not matter.

| Surface | Attended when | Signals |
| --- | --- | --- |
| Electron Desktop | The screen is unlocked and system input happened within `awayAfterSeconds`. Also up to 15 min without input while the window is focused on a chat with an active run. | `powerMonitor.getSystemIdleTime()` polled every 15 s; `lock-screen`, `unlock-screen`, `suspend`, `resume`; window focus |
| Web Desktop, Web Canvas, Web Mobile | Input in the tab within `awayAfterSeconds`, visible or hidden. Also up to 15 min for a visible, focused tab on a chat with an active run. | `visibilitychange`, focus and blur, pointer and key events throttled to 1 per 5 s, `Notification.permission` |
| Native Mobile | `AppState` is `active` | `AppState`. On `background` the app sends `attended:false` and closes the socket. |

- **Watching a chat:** `viewingChatId` names the chat on screen, or null. `visible` and `focused` describe the window or tab: Electron `BrowserWindow.isVisible()` and `isFocused()`, web `document.visibilityState` and `document.hasFocus()`, Native Mobile `AppState` `active`. Only a record that is attended, visible and focused counts as watching (routing step 1), the same rule spec 123 uses for marking read.
- **Blind spots:** web pages cannot see input in other apps, and no surface can see macOS Focus or OS Do Not Disturb. A banner hidden by Focus counts as `displayed`; for approvals and questions the escalation still reaches the phone.
- **Embedded hosted shell:** Electron shows the Next.js shell in a WebContentsView on the Home tab. That embed must not start the web client. Electron loads it with an `embed=electron` marker that the shell reads once at boot. Without this, Electron would show two banners.

## Settings and defaults

`NotificationPreferencesSchema` lives in `packages/contracts/src/notifications.ts` and is stored at `~/system/notifications.json` with an atomic write (temp file, then rename). Updates replace the whole document after validation. One in-process mutex serializes read-modify-write. Each `PUT` carries the `revision` it was based on, and a mismatch returns a generic 409 so the client reloads.

```ts
export const NotificationPreferencesSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().min(0),
  events: z.object({
    approval: z.boolean(),            // default true
    question: z.boolean(),            // default true
    replyFinished: z.boolean(),       // default true (OQ-2)
    runFailed: z.boolean(),           // default true
    minReplySeconds: z.union([z.literal(0), z.literal(10), z.literal(30), z.literal(60), z.literal(300)]), // default 10
  }).strict(),
  phone: z.object({
    mode: z.enum(["when_away", "always", "never"]),                                                     // default "when_away"
    awayAfterSeconds: z.union([z.literal(60), z.literal(180), z.literal(300), z.literal(600), z.literal(900)]), // default 180 (OQ-1); used from B2
    replyDelaySeconds: z.union([z.literal(0), z.literal(30), z.literal(60), z.literal(120), z.literal(300)]),   // default 60 (OQ-10)
  }).strict(),
  content: z.object({
    showPreview: z.boolean(),         // default false: generic lock-screen text (OQ-3)
    sound: z.boolean(),               // default true
    timeSensitive: z.boolean(),       // default false; iOS only (OQ-3)
  }).strict(),
}).strict();
```

- The 15 s attention grace, the 60 s lock rule and the escalation delay are fixed constants in v1, not settings.
- **Missing file:** use the defaults. **Corrupt or unreadable file:** fail closed for push and log on the server, as the attention preferences do today.
- **Migration (A4):** the first read seeds `events.*` from `~/system/coding-agents/notification-preferences/<owner>.json`. The legacy route stays as a projection until B4: GET returns the existing body and a revision ETag, PUT requires `If-Match`, and PATCH applies only explicit event-switch changes.
- **Readers:** the router reads this document from its first release (A6). Until A9 the legacy coding-agent bridge reads its kinds from the same store (A4).
- **Native Mobile** reads and writes through the gateway client and keeps no local copy. Per `docs/dev/coding-agent-shells.md`, it never uses AsyncStorage for these preferences.
- **Electron Desktop** uses main-process IPC (`notifications:get-preferences`, `notifications:update-preferences`) validated in `desktop/src/shared/ipc-contract.ts`. The renderer never holds the bearer.
- **Devices (B1)** live in the owner table `notification_devices`, not this file. `PATCH /api/notifications/devices/:deviceId` changes `enabled` or `label`.
- **Settings UI:**
  - Notify me when: four toggles, plus the reply-length select.
  - Phone: mode, away-after (from B2), and "Send replies if still unread after".
  - Content: preview, sound and Time Sensitive (iOS only).
  - Your devices (from B4): per-device toggle, permission state, and "Send a test notification".

## Protocol: `WS /ws/notifications` (B1)

A dedicated socket. Chat events stay on the existing SSE and WS streams. Frames are JSON of at most 4 KiB, validated with Zod after parsing. Each socket may send at most 10 frames per second; beyond that it is closed with code 1008.

```ts
const DeviceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
const NotificationIdSchema = z.uuid();

export const NotificationClientFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), surface: z.enum(["electron", "web", "mobile"]), deviceId: DeviceIdSchema,
             appVersion: z.string().max(40), permission: z.enum(["granted", "denied", "default"]) }).strict(),
  z.object({ type: z.literal("presence"), attended: z.boolean(), idleMs: z.number().int().min(0).max(86_400_000),
             visible: z.boolean(), focused: z.boolean(), locked: z.boolean().optional(), viewingChatId: ChatIdSchema.nullable(),
             runActiveInView: z.boolean() }).strict(),
  z.object({ type: z.literal("ack"), id: NotificationIdSchema, outcome: z.enum(["displayed", "inline", "unavailable"]) }).strict(),
  z.object({ type: z.literal("clicked"), id: NotificationIdSchema }).strict(),
  z.object({ type: z.literal("ping") }).strict(),
]);

export const NotificationServerFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }).strict(),
  z.object({ type: z.literal("show"), notification: NotificationViewSchema }).strict(),
  z.object({ type: z.literal("resolve"), ids: z.array(NotificationIdSchema).max(50) }).strict(),
  z.object({ type: z.literal("badge"), count: z.number().int().min(0).max(9_999) }).strict(),
  z.object({ type: z.literal("pong") }).strict(),
  z.object({ type: z.literal("closing") }).strict(),
]);

export const NotificationViewSchema = z.object({
  id: NotificationIdSchema,
  kind: z.enum(["reply_finished", "run_failed", "approval", "question"]),
  title: z.string().max(80),
  body: z.string().max(180).optional(),
  target: z.discriminatedUnion("type", [
    z.object({ type: z.literal("chat"), chatId: ChatIdSchema }),
    z.object({ type: z.literal("thread"), threadId: ThreadIdSchema }),
  ]),
  urgency: z.enum(["normal", "high"]),
  expiresAt: z.iso.datetime().optional(),
}).strict();
```

- **Auth:** browsers use the query token from `/api/auth/ws-token`, and the path is added to `WS_QUERY_TOKEN_PATHS`. Electron's main process and Native Mobile send `Authorization: Bearer`. The owner comes only from the verified principal, and a non-owner principal is refused at upgrade.
- **Handshake:** the first frame must be `hello`, within 5 s. The gateway awaits the device upsert before sending `ready`. Any other first frame, or a timeout, closes the socket.
- **Per-connection state:** each socket's state is allocated in the upgrade handler, never in a shared closure. A second socket with the same `deviceId` replaces the older one, which receives `closing` and close code 4009. Clients can reconnect after a gateway restart (1001) and stop retrying a replaced connection (4009).
- **Test notification (B4):** `{ type: "test", id }` targets the selected computer and uses the same bounded acknowledgement wait as `show`. It carries no conversation target and creates no notification event or phone push.
- **Sending:** `show` targets one socket. `resolve` and `badge` go to every socket of the owner. Each send is isolated, and a socket whose send fails is evicted after the loop.
- **Copy:** built only from safe fields: the chat title, the first 180 characters of committed assistant text with markdown stripped, the approval `title` or `safeDescription`, and the input `title`. Tool arguments, file paths and provider errors are never included. With `showPreview: false`, the title is "Matrix OS" and the body is generic ("Your agent finished a reply").
- **Closing banners:** Electron keeps `Notification` objects in a Map capped at 50 so `resolve` can call `.close()`. The web client uses `tag = id` and closes through `registration.getNotifications({tag})`.
- **No OS permission on web:** a visible, focused tab shows an in-app card through `ShellNotificationPortal` and acks `displayed`. Otherwise it acks `unavailable`.
- **Navigation:** payloads carry target ids, never URLs. Click handlers build a same-origin route from a validated target.

## Phone payload

| Field | Value | From |
| --- | --- | --- |
| `title`, `body` | Same safe copy as `show` | A6 |
| `data` | `{ v: 1, notificationId, handle, target, runtimeSlot? }` only, under 1 KiB | A6, with runtime slot from A10 (A1 also accepts the old shape) |
| `channelId` (Android) | `replies` or `attention` | A6, needs A3 |
| `interruptionLevel` (iOS) | `time-sensitive` for approvals and questions when `content.timeSensitive` is on; `active` otherwise | A6, needs A3 |
| `collapseId` | The chat or thread id for replies; the event id for approvals and questions | A6 |
| `ttl` | Seconds until `expires_at`, or 24 h for replies | A6 |
| `badge` | Unread canonical chat count (the Dock badge rule; OQ-7) | A10 |
| `categoryId` | `reply`, `approval` or `question` | C6 |

Android has no Time Sensitive switch: the `attention` channel's high importance shows a heads-up banner but does not bypass Do Not Disturb, and owners can change a channel's importance in system settings.

## Persistence

**Owner Postgres** (customer VPS, Kysely, versioned bootstrap like the chat and bot schemas). Each table arrives with the release that first needs it.

```sql
-- A2; dropped in C5
CREATE TABLE IF NOT EXISTS notification_push_tokens (
  token        text PRIMARY KEY CHECK (char_length(token) <= 512),
  owner_id     text NOT NULL,
  platform     text NOT NULL CHECK (char_length(platform) <= 32),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

-- A6
CREATE TABLE IF NOT EXISTS notification_events (
  id               uuid PRIMARY KEY,
  owner_id         text NOT NULL,
  dedupe_key       text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('reply_finished','run_failed','approval','question')),
  source           text NOT NULL CHECK (source IN ('canonical_chat','coding_agent','bot')),
  chat_id          text, run_id text, thread_id text, message_seq bigint,
  title            text NOT NULL CHECK (char_length(title) <= 80),
  preview          text CHECK (char_length(preview) <= 180),
  urgency          text NOT NULL CHECK (urgency IN ('normal','high')),
  state            text NOT NULL DEFAULT 'open'
                   CHECK (state IN ('open','inline','delivered','sending','pushed','resolved','expired','suppressed','failed')),
  delivered_device text,
  phone_send_after timestamptz,
  evaluated_at     timestamptz,                  -- set when the router has run the ladder for this row
  claimed_at       timestamptz,
  push_attempts    smallint NOT NULL DEFAULT 0,
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz,
  UNIQUE (owner_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS notification_events_unevaluated
  ON notification_events (created_at) WHERE state = 'open' AND evaluated_at IS NULL;
CREATE INDEX IF NOT EXISTS notification_events_due
  ON notification_events (phone_send_after) WHERE state IN ('open','delivered') AND phone_send_after IS NOT NULL;
CREATE INDEX IF NOT EXISTS notification_events_open_chat
  ON notification_events (owner_id, chat_id) WHERE state IN ('open','delivered','pushed','inline');

CREATE TABLE IF NOT EXISTS notification_attempts (
  id         uuid PRIMARY KEY,
  event_id   uuid NOT NULL REFERENCES notification_events(id) ON DELETE CASCADE,
  channel    text NOT NULL CHECK (channel IN ('electron','web','mobile_live','expo_push','web_push')),
  device_id  text,
  outcome    text NOT NULL CHECK (outcome IN ('displayed','inline','unavailable','timeout','sent','failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- B1
CREATE TABLE IF NOT EXISTS notification_devices (
  device_id    text PRIMARY KEY CHECK (device_id ~ '^[A-Za-z0-9_-]{16,64}$'),
  owner_id     text NOT NULL,
  surface      text NOT NULL CHECK (surface IN ('electron','web','mobile')),
  label        text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
  enabled      boolean NOT NULL DEFAULT true,
  permission   text NOT NULL CHECK (permission IN ('granted','denied','default')),
  app_version  text,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
```

- **Inserts:** an event insert is `ON CONFLICT (owner_id, dedupe_key) DO NOTHING RETURNING id`. The event and its first attempt are written in one transaction. The reconciler (A6) and the queue-overflow path use the same insert.
- **State changes:** every change is one conditional `UPDATE … WHERE id = :id AND state = :expected`. Resolution uses `WHERE state IN ('open','delivered','sending','pushed','inline')`. A send that completes after its row was resolved matches nothing, and the router sends `dismiss` (from A10).
- **Scheduler claim:** one transaction with `SET LOCAL statement_timeout = '5s'` selects due `open` rows with a non-null `phone_send_after` using `FOR UPDATE SKIP LOCKED`, sets `sending` and `claimed_at = now()`, and commits.
- **Push outcome:** the transport call runs after commit, never inside the transaction. Success sets `pushed`. A retryable failure returns the row to `open` with `push_attempts + 1` and a backed-off `phone_send_after`. After 3 attempts, or once past `expires_at`, it becomes `failed`.
- **Reclaim:** a `sending` row with `claimed_at` older than 60 s is reclaimed by the next tick. With the direct transport, a crash mid-send can repeat one push. From C4, the relay's `UNIQUE (event_id, device_id)` makes the repeat a no-op.
- **Devices (B1):** `hello` upserts with `ON CONFLICT (device_id) DO UPDATE SET permission, app_version, last_seen_at` and never overwrites `enabled` or `label`. At most 32 devices per owner: a new device beyond that deletes the least recently seen one in the same transaction.

**Platform Postgres** (C1, C3):

```sql
-- C1
CREATE TABLE push_devices (
  id            uuid PRIMARY KEY,
  clerk_user_id text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('expo','webpush')),
  token         text NOT NULL,
  identity_hash text CHECK (identity_hash ~ '^[0-9a-f]{64}$'), -- expo only: SHA-256 of the phone's push identity
  p256dh        text, auth text,
  platform      text NOT NULL, label text NOT NULL, app_version text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  disabled_at   timestamptz,
  UNIQUE (kind, token)
);
CREATE INDEX push_devices_user ON push_devices (clerk_user_id) WHERE disabled_at IS NULL;

-- C4: a removed phone, by hash only, kept 31 days (AC-21). An AFTER DELETE trigger
-- on push_devices writes it (removed_at = now(), never moved earlier).
CREATE TABLE push_device_removals (
  identity_hash text PRIMARY KEY CHECK (identity_hash ~ '^[0-9a-f]{64}$'),
  removed_at    timestamptz NOT NULL
);

CREATE TABLE push_rate_windows (
  scope        text NOT NULL,              -- 'register:<clerkUserId>' (C1), 'push:<handle>', 'dismiss:<handle>' (C3)
  window_start timestamptz NOT NULL,
  count        integer NOT NULL,
  PRIMARY KEY (scope, window_start)
);

-- C3
CREATE TABLE push_sends (
  id            uuid PRIMARY KEY,
  clerk_user_id text NOT NULL,
  handle        text NOT NULL,
  event_id      uuid NOT NULL,
  device_id     uuid NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
  ticket_id     text,
  status        text NOT NULL CHECK (status IN ('queued','accepted','error','receipt_ok','receipt_error')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, device_id)
);
```

- **Rate limits:** each limit is one statement: `INSERT … ON CONFLICT (scope, window_start) DO UPDATE SET count = push_rate_windows.count + 1 RETURNING count`. Over the limit returns a generic 429. There are no in-memory counters, so several platform instances cannot each allow the full limit.
- **Registration:** `INSERT … ON CONFLICT (kind, token) DO UPDATE SET clerk_user_id = EXCLUDED.clerk_user_id, identity_hash = EXCLUDED.identity_hash, last_seen_at = now(), disabled_at = NULL`. The last signed-in registrant owns a token, and the app re-registers on every foreground. The app sends its push identity; the platform stores only the SHA-256.
- Device tokens never appear in any API response.
- **Deletion:** the platform account-deletion path deletes the user's `push_devices` (`push_sends` cascade). Sign-out deletes that device. Each removed device leaves only its identity hash and the removal time in `push_device_removals`, with no account, for 31 days (AC-21). A delete trigger writes it, whichever code deletes the row. Owner tables follow the owner database's export and deletion policy.

## Security architecture

### Auth matrix

There are no inbound webhooks. Expo receipts are polled.

| Endpoint | Release | Caller | Auth | Validation and limits |
| --- | --- | --- | --- | --- |
| `POST/DELETE /api/push/register` | existing; persisted in A2; from C5 it carries only the phone's switch, no delivery token | Native Mobile | Owner principal | Existing Zod schema; `bodyLimit` 4 KiB (add it to DELETE if missing) |
| `POST /api/push/status` | A5 review correction | Native Mobile settings/foreground | Verified owner principal | Read-only POST; strict retained-identity body (1–512 chars), 4 KiB limit; enabled true/false/null and registered boolean only, generic errors |
| `POST /api/push/register` with `mode=refresh` | A5 consent correction | Native Mobile foreground | Verified runtime owner; server consent must already be on | Strict bounded identity/token/platform fields, 4 KiB limit; conditional transaction cannot grant consent |
| `DELETE /api/push/register` with `mode=unregister` | A10 | Native Mobile sign-out | Verified runtime owner | 4 KiB limit; strict private identity and optional delivery token; consent survives |
| `PATCH /api/chats/:chatId/read-state` | existing; used by mobile from A7 | Native Mobile | Owner principal | Existing |
| `GET /api/notifications` | A10 | Owner clients | Verified runtime owner | Strict query with `state=open`, `limit` 1–100, opaque cursor ≤ 200 chars |
| `POST /api/notifications/:id/opened` | A10 | Native Mobile cold start | Verified runtime owner | `bodyLimit` 1 KiB, UUID param, empty body, owner-scoped update |
| `GET/PUT /api/notifications/preferences` | A4 | Owner clients | Owner principal | `bodyLimit` 16 KiB, strict full-replace schema with base `revision`, 409 on mismatch |
| `GET/PUT/PATCH /api/coding-agents/notification-preferences` | existing; projection from A4; removed in B4 | Electron | Owner principal, including shared-preview actor checks | 4 KiB; strict partial PATCH; full PUT requires revision `If-Match`, 409 when absent/stale |
| Generic file routes targeting notification config or its migration directory | A4 hardening | File clients | Reserved for every caller; owners use notification API | Deny content, search/archive disclosure and direct/recursive mutation, including resolved aliases |
| `WS /ws/notifications` | B1 | Shell, Electron main, Native Mobile | Owner principal; query token allowed for browsers | Frame schemas, 4 KiB, 10 frames/s, 64 sockets per owner (oldest evicted) |
| `GET /api/notifications/devices`, `PATCH /api/notifications/devices/:deviceId` | B1 | Settings | Owner principal | `bodyLimit` 1 KiB; device id regex; strict `{ enabled?, label? }` |
| `POST /api/notifications/test` | B4 | Settings | Owner principal | `bodyLimit` 1 KiB; strict `{ deviceId }`; 3 per minute per owner; returns `{ delivered, channel }` only |
| `POST/GET/DELETE /api/push/devices` (platform) | C1 | Native Mobile; C7 browsers | Clerk session | `bodyLimit` 4 KiB (1 KiB on DELETE); Expo token regex `^ExponentPushToken\[[A-Za-z0-9_-]{16,64}\]$`; push identity 1–512 chars, stored only as its SHA-256; 16 active devices per user; 30 registrations per hour |
| `POST /internal/containers/:handle/notifications/push` and `/dismiss` (platform) | C3 | VPS gateway | Bearer `HMAC(platformSecret, handle)` through the existing internal guard | `SAFE_SLUG` handle; strict body; 60 pushes per hour and 10 per minute per handle; `eventIds` ≤ 50; `phones` 1–16 SHA-256 hex hashes; returns `202 {accepted, unmatched}` |
| Expo Push API (outbound) | A2 direct from the VPS; C4 from the platform | Gateway, then platform | None until C5; `EXPO_ACCESS_TOKEN` from C5 | `AbortSignal.timeout(10_000)`, chunks of 100, receipts ≤ 1,000 per call |

- **Relay push body (strict):** `{ eventId: uuid, kind, title ≤ 80, body? ≤ 180, target, collapseKey ≤ 64, urgency, sound: boolean, badge 0–9999, expiresAt, runtimeSlot?, phones: sha256[1..16] }`. `urgency: "high"` means "deliver as Time Sensitive": the gateway sets it only after applying the owner's Time Sensitive switch, so it is not the event's `urgency` column. `runtimeSlot` uses the gateway's slot pattern.
- **Relay dismiss body (strict):** `{ eventIds: uuid[1..50], badge 0–9999, runtimeSlot?, phones: sha256[1..16] }`.
- **Collapse key:** APNs caps the collapse id at 64 bytes. A key longer than 64 characters is sent as its lowercase SHA-256 hex on both the relay and the direct path. The app never reads the collapse id as a chat id, so hashing changes nothing it shows.
- **Relay auth:** the bearer is checked with the existing `timingSafeEqual` comparison in `platform-token.ts`. The platform maps the handle to its owner through the machine record and ignores any device, token or identity header in the request, including `x-platform-user-id`. A VPS reaches only its own owner's devices, and only the active Expo devices whose identity hash is in `phones`. `unmatched` echoes only hashes from the request. Leaving out a hash another account holds or recently removed tells the computer only that some account has or had that phone, never which one, and the computer can hash only identities of phones that registered with it.
- **Before C5:** sends to Expo carry no access token. Anyone holding a device's Expo token could push to it. Tokens are stored only on the owner's VPS and are never returned by an API. Track C closes this gap.

### Input validation

- **Route boundary:** every path and query parameter is parsed with Zod. Bodies use `bodyLimit` before parsing, including DELETE.
- **Frames:** size-checked, JSON-parsed, then schema-checked. An unknown type closes the socket.
- **Ids:** chat and thread ids from clients are used only as lookup keys within the owner's scope.
- **Identity:** no security decision reads `Host`, `X-Forwarded-*` or client-supplied identity headers.
- **Copy:** clamped on the server, with control characters stripped. Every surface renders it as plain text.
- **Taps and actions:** notification taps validate the payload before navigation (105 FR-065). An invalid payload opens the chat list.

### Error policy

- **Clients:** get generic errors through the existing route mapper.
- **Server logs:** Expo, relay, database and filesystem errors are logged on the server with the bounded redacted diagnostics helper and never echoed.
- **Coarse results:** `test` returns only a coarse boolean and channel, and the relay returns only `{contract, accepted, unmatched}` or a generic 4xx/5xx.

### Credentials

- **Platform secrets:** `EXPO_ACCESS_TOKEN` (C5) and the VAPID private key (C7) live only in the platform secret manager. They never reach a customer VPS, a log or a response.
- **VPS credentials:** customer VPSes use their existing `UPGRADE_TOKEN`, `PLATFORM_INTERNAL_URL` and `MATRIX_HANDLE`.
- **Firebase:** the config is a client identifier, not a secret. The FCM V1 service-account key stays in EAS credentials only.

### Third-party data flow

| Recipient | Data | When |
| --- | --- | --- |
| Expo, then Apple or Google | Title, body, and `data` (`notificationId`, `handle`, target id) | Phone pushes (`handle` from A2, the v1 payload from A6) |
| Browser push services | Ciphertext only, plus endpoint metadata | C7 |
| OS notification centres | Title and body | Local banners (B2 on) |
| PostHog | Counts only: `notification_routed {kind, outcome, channel}`, with no content or ids | A6 on |

With `showPreview: false`, no chat content leaves the VPS.

## Integration wiring

### Gateway

New directory `packages/gateway/src/notifications/`: `router.ts`, `scheduler.ts`, `repository.ts`, `copy.ts`, `preferences-store.ts` (A4), `presence-registry.ts` and `ws-route.ts` (B1), `routes.ts`, and `transports/{expo-direct,platform-relay}.ts`. `server.ts` only wires them.

Startup order:
1. Once the owner database is ready, run the notifications schema bootstrap.
2. Resolve the transport. A6 uses `expo-direct`, which wraps the existing push channel. From C4, `MATRIX_NOTIFICATIONS_TRANSPORT=relay` with `PLATFORM_INTERNAL_URL` set selects the relay. An unresolved transport fails startup rather than failing at call time.
3. Create `NotificationRouter({ db, preferences, presence, transport, clock, logger })`. Before B1, `presence` is a null registry that always reports "unknown". Record `startedAt` for the 30 s grace.
4. In `createGatewayChatEventStream` (`chat/gateway-event-stream.ts`), pass `onCommittedEvent: composeSinks(createChatFailureRecorder(options), router.onChatEvent)`. `ChatOutboxDelivery` allows one sink, so compose the functions rather than register a second sink. `composeSinks` calls each sink in its own try/catch and logs failures, so a router error never breaks telemetry or chat delivery. The router sink is synchronous and only enqueues.
5. From A9, register `router.onThreadEvent` with the thread store's `registerEventSink`. Before A9, and whenever the kill switch is on (router off), register the legacy attention bridge instead; while the router is on, the bridge skips approval/input events for threads bound to a canonical run. Completion and failure pushes keep using the bridge until the router handles those kinds. This branch is removed in A10.
6. Mount routes as each release adds them. Start the scheduler (2 s tick), the reconciler (once at startup, then every 30 s) and the hourly retention sweep.

Shutdown:
1. Stop the scheduler, reconciler and sweep timers.
2. Stop accepting router work and give the queue up to 2 s to drain.
3. Send `closing` to sockets and close them.
4. Clear the presence registry and ack waiters.
5. The router does not own the database pool, so it does not close it. Guard flags make late events or acks no-ops.

### Platform (C1, C3)

- `registerPushDeviceRoutes(app, { db, clerk })` mounts behind the existing Clerk session middleware.
- `registerNotificationRelayRoutes(app, { db, expo, guard })` mounts next to the existing `/internal/containers/:handle/*` routes in `packages/platform/src/main.ts`.
- `new ExpoPushClient({ accessToken?, timeoutMs: 10_000 })`. From C5 a missing token disables the relay with a generic 503, and it never falls back to sending without one.
- `startPushReceiptJob({ intervalMs: 5 * 60_000 })` checks receipts for sends older than 15 min, disables dead devices, and prunes old rows. It is cleared on platform shutdown and guarded by a stop flag.

### Clients

- **Native Mobile:** `lib/notifications/` holds the payload parser and tap routing (A1), read marking (A7), the background dismiss task (A11), the socket client (B5) and platform registration with the phone's push identity (C2). Listeners start with the active computer's `GatewayClient` in `app/_layout.tsx` and are keyed per computer. Sign-out unregisters the device (gateway, plus the platform from C2) before tokens are cleared, and removes listeners and the background task.
- **Electron Desktop (B2):** the main process creates the client once auth is ready, keyed by runtime slot and auth generation. A runtime switch, sign-out or quit closes the socket, clears the `powerMonitor` poll and the notification Map, and drops late frames by generation check. The renderer talks to it through validated IPC: `notification:clicked` is widened to `{ target }`, a new `notifications:*` invoke channel is added, and the existing `badge:set` is reused.
- **Web (B3):** `useNotificationClient` mounts once inside the authenticated shell provider tree, above the Desktop, Canvas and Mobile presentation switch, so changing presentation never reconnects it. It is skipped in the Electron embed. The permission prompt is only requested from a click.
- **No shared globals:** no `globalThis`; dependency injection only. The kernel and IPC tools are not involved.

### Config

| Setting | Source | Consumer | Release |
| --- | --- | --- | --- |
| `MATRIX_NOTIFICATIONS_ROUTER` (`on`/`off`, default `on`) | `host.env` | Router kill switch | A6 to A10 |
| `MATRIX_NOTIFICATIONS_TRANSPORT` (`direct`/`relay`, default `direct`) | `host.env`, shipped default | Transport selection. Env only for now: the gateway has no server-side PostHog flag client yet, so a flag joins this capability when it gets one. | C4 |
| `PLATFORM_INTERNAL_URL`, `UPGRADE_TOKEN`, `MATRIX_HANDLE` | `host.env` (existing) | Relay transport | C4 |
| `EXPO_ACCESS_TOKEN` | Platform secret manager | Relay | C5 |
| `WEB_PUSH_VAPID_PUBLIC_KEY` / `_PRIVATE_KEY` | Platform secret manager; public key served to the shell | Relay, shell | C7 |
| Firebase `google-services.json` | EAS file variable `GOOGLE_SERVICES_JSON`, read by `apps/mobile/app.config.ts` (OQ-9) | Android FCM | A3 |

## Failure modes

| Case | Handling |
| --- | --- |
| Expo or relay slow or failing | `AbortSignal.timeout(10_000)`. Retry 3 times with 2 s, 8 s and 30 s backoff while before `expires_at`, then `failed`. Logged; the owner sees no error. |
| Gateway restart during a wait | The scheduler resumes from `phone_send_after`. `open` events never evaluated (`evaluated_at IS NULL`) and older than 15 s run the ladder once, through the scheduler's per-tick pickup. The dedupe key prevents a second event. |
| Crash between commit and enqueue | Approvals and questions: the reconciler finds the pending request at startup, or within 30 s, and inserts its event; the dedupe key keeps it to one push. Replies and failures: accepted loss, so that one event does not notify. |
| Router queue full (> 1,000 pending) | The newest reply and failure events are dropped, with a counter and a log. An approval or question evicts the oldest queued reply. If no queued reply is left to evict, it is written straight to `notification_events` as `open` with the generic copy for its kind (as with `showPreview: false`) and `ON CONFLICT (owner_id, dedupe_key) DO NOTHING`, instead of being queued. The scheduler's per-tick pickup then runs the ladder for it. Memory stays capped at 1,000 items, and no approval or question is dropped. |
| Concurrent resolve and push | Conditional updates. A push for a resolved row is skipped, and a resolve after a push triggers `dismiss`. |
| Question answer still in flight at the grace deadline (A6) | Keep the same owner/request journal row open and defer to the next scheduler tick without consuming a transport attempt. A failed delivery can reopen the request and push once; a terminal input outcome or finished run resolves it without a push. |
| Two gateway processes overlap during a restart | `FOR UPDATE SKIP LOCKED` plus conditional updates |
| Interim false push (Track A) | The owner is at their desk in another app and does not read within the wait. Accepted until B2. Owners can raise `replyDelaySeconds` or turn replies off. |
| Mobile read marking fails (A7) | The read cursor does not advance, so a reply may still push. The failure is logged and retried on the next view. |
| Ack never arrives (B2+) | `timeout` after 5 s, then the next surface or the phone. A rare double alert is cleaned up by `resolve`. |
| Banner displayed but not seen (B2+) | Replies and failures stop at the banner. Approvals and questions push to the phone after the escalation delay unless the owner opens or answers them first. |
| Half-open socket (laptop lid closed) | Electron reports on `suspend` as a best effort. Otherwise the 60 s staleness drops the record. |
| Preferences file corrupt | Fail closed for push and log. Settings shows a "couldn't load" notice and blocks saving until a reload succeeds. |
| Two Settings windows save at once | The second `PUT` gets a 409 on the stale `revision`, and the client reloads. |
| Approval expires unseen | The event becomes `expired`, and `resolve`/`dismiss` go out. The chat shows its existing expired state. |
| `DeviceNotRegistered` | Before C4, the gateway deletes the token on the push ticket error. From C4, the platform disables the device from tickets or receipts. |
| Expo rate-limits one phone (`MessageRateExceeded`, C3+) | The relay drops that phone's send and answers 429 with `Retry-After: 30`. The gateway retries the event after the wait without a direct send, and only that phone is sent again. Phones Expo accepted are not sent twice. |
| Burst of finished replies | `collapseId` per chat replaces earlier copies. Past 3 pushes per owner in 60 s, the router sends one summary ("3 replies finished") and suppresses the rest of that minute. |
| Phone signed in to another computer | From A2 the payload carries `handle`, and the tap switches computers first (A1). A push without it opens the target on the active computer, or the chat list if it isn't there. |
| Notifications blocked on a device | Mobile: no token, so no push. Computers (B2+): `hello` reports `denied`, the router skips the device, and Settings explains how to allow it. |
| Unsigned Electron dev build after an upgrade to Electron 42 | macOS emits `failed`. The client acks `unavailable`, and the alert falls through to the phone. Documented in the desktop dev notes. |
| Platform down or refusing the computer (C4+) | No direct send: without the platform's answer no phone is verified (AC-21). The gateway asks again every minute until the event expires (10 minutes for approvals and questions, 24 hours for finished replies and failures); phones get the push once the platform answers. Computers are unaffected. |
| Phone not registered with the platform yet (C4) | The relay returns it in `unmatched`, and the gateway sends to it directly. After C5 it gets pushes again once the app runs the C2 update and registers. |
| Phone switched to another account, still enabled on the old computer (C4) | A failed sign-out can leave the old computer listing the phone. The platform finds it held by the other account and leaves it out of `unmatched`, so it gets nothing from the old computer. When the new account turns push off on its last computer or signs out, the removal mark keeps the phone out of `unmatched` for 31 days, after which the old computer no longer lists it. When the relay fails or refuses the computer, nothing goes direct. |
| Platform on an older build than the gateway (C4) | An answer without `contract: 2` (the C3 answer) verifies no phone: the platform still reaches the owner's phones it holds, and nothing goes direct. A platform build that deletes phone rows without writing marks still leaves them, because the database's delete trigger writes each mark. |
| Machine below C4 after C5 | Expo rejects its sends without the access token. The gateway logs the error, and the owner's phones miss that machine's pushes until it updates. The C5 entry check limits this to machines that were off. |
| Kill switch flipped mid-wait | Pending rows stay. The scheduler skips them while the router is off and resumes when it comes back on. Expired rows are swept. |

## Resource management

| Resource | Limit and eviction | Release |
| --- | --- | --- |
| Router queue | 1,000 items with priority eviction. Approvals and questions that do not fit go to the owner table, not memory. One worker, at most 4 concurrent evaluations. | A6 |
| Scheduler | 50 due events per tick, a tick every 2 s, at most 3 push attempts per event. Each tick also picks up at most 50 never-evaluated `open` rows older than 15 s and runs the ladder for them once. | A6 |
| Reconciler | Once at startup, then every 30 s. At most 50 pending requests per pass, and only those created after the A6 schema version was applied (A9 for coding-agent thread requests). | A6, A9 |
| Owner tables | Hourly sweep deletes events and attempts older than 30 days, tokens unseen for 30 days, and devices unseen for 90 days | A2, A6, B1 |
| Mobile read marking | One in-flight request per chat, debounced 2 s | A7 |
| Presence registry | 64 sockets per owner (oldest evicted); a 30 s sweep removes records stale for over 60 s; cleared on shutdown | B1 |
| Ack waiters | One per in-flight `show`, at most 64, each with a 5 s timer cleared on every exit path | B2 |
| Electron | Notification Map capped at 50; one `powerMonitor` poll (15 s) and one heartbeat (25 s), cleared on close, sign-out, runtime switch and quit | B2 |
| Web client | In-memory throttles only; all listeners and timers removed on unmount | B3 |
| Platform tables | `push_sends` kept 7 days (C3 receipt job); rate windows 2 h, devices disabled for 30 days deleted, devices unseen for 120 days disabled (C1 hourly sweep); removal marks 31 days (C4, same sweep) | C1, C3, C4 |
| Copy and frames | Title ≤ 80, body ≤ 180, `data` < 1 KiB, push < 4 KiB, frames ≤ 4 KiB, 10 frames/s, 5 s `hello` deadline | A6, B1 |

No temp files are created. Every timer is cleared on every exit path and on shutdown.

## Acceptance checks

| ID | Check | Release |
| --- | --- | --- |
| AC-1 | Owner active in Electron and working in another app → reply banner on Electron within 2 s of commit (094 target), and no phone push | B2 |
| AC-2 | Owner viewing the chat in a focused window → no banner and no push. The event is `inline`. | B2 |
| AC-3 | Electron idle past `awayAfterSeconds`, or locked for 60 s → an approval pushes within 5 s of commit | B2 |
| AC-4 | Web notifications denied while the tab is hidden → `unavailable`, then the phone push | B3 |
| AC-5 | Approving on a computer after the phone buzzed → the phone notification is removed or reconciled on next foreground, and badges update | A11 |
| AC-6 | Two attended surfaces → exactly one banner, on the most recently active one | B3 |
| AC-7 | Replay, reconnect and gateway restart never produce a second notification for the same dedupe key | A6, A8 |
| AC-8 | A warm or cold tap opens the exact chat or thread on the right computer | A1 |
| AC-9 | The Electron Home-tab hosted shell never shows its own banner | B3 |
| AC-10 | With `showPreview: false` (the default), push payloads contain no chat title or text | A6 |
| AC-11 | A VPS relay call can never reach another owner's devices (forged ids and tokens in the body) | C3 |
| AC-12 | Settings shows the same options, values and errors on every surface | B4 |
| AC-13 | Interim: an approval answered within 15 s, or a reply read within 60 s on any surface, never pushes | A6, A8 |
| AC-14 | A Codex approval inside a canonical chat pushes exactly once | A6, A9 |
| AC-15 | Android receives pushes on the `attention` and `replies` channels | A3, A6 |
| AC-16 | An approval banner displays on Electron and the owner neither opens nor answers it → one phone push after the escalation delay. Opening the banner or the chat first → no push. | B2 |
| AC-17 | A gateway killed between committing an approval and enqueueing it → exactly one push after restart | A6 |
| AC-18 | With `timeSensitive` off (the default), iOS approvals and questions arrive as `active` | A6 |
| AC-19 | Through the relay, a phone switched off for one computer, or never switched on there, gets no push from it, and still gets pushes from a computer where it is on | C3, C4 |
| AC-20 | Under C4, an enabled phone that has not registered with the platform still gets exactly one push | C4 |
| AC-21 | Under C4, a phone that another account holds on the platform, or that the platform removed in the last 31 days, gets no push from a computer of a different account, relayed or direct; without the platform's answer, or on one without relay contract 2, no phone gets a direct send | C3, C4 |

### Tests per release

- **Every release:** `bun run test`, `bun run typecheck` and `bun run check:patterns`. React releases also run react-doctor on the touched project. Mobile releases also run the mobile Jest (`--maxWorkers=4`, and the run must exit without `--forceExit`) and `tsc` gates.
- **A6 and A8 integration test:** start the real wiring (event stream with composed sinks, router, scheduler, fake transport) against a test owner database.
  - Commit `approval.requested`: one transport call after 15 s.
  - Commit `approval.resolved` first: no call.
  - Tick while a question answer is submitted but still in flight: no call and the same event stays open across router restart. Fail delivery and reopen the request: one call. Answer, cancel, expire, or finish the run instead: no call and the event resolves.
  - Canonical Codex, Pi, and OpenCode threads: the bridge suppresses approval/input duplicates but retains enabled completion/failure pushes and honors disabled terminal preferences.
  - Kill the scheduler between claim and send: the reclaim produces exactly one call.
  - Commit an approval and kill the gateway before the router enqueues it: after restart the reconciler inserts it, and the transport is called once.
  - Throw inside the router: failure telemetry still records `run.failed`.
  - Fill the router queue with 1,000 approvals, then commit one more: it is stored, not dropped, and the per-tick pickup pushes it exactly once.
- **B2 integration test:** a fake attended Electron socket receives one `show` for a reply, acks `displayed`, and the transport is not called. With no ack, the transport is called once after 5 s.
  - An approval acked `displayed` calls the transport once after the escalation delay. A `clicked` frame before then means no call.
  - A socket that acks `unavailable` and stays attended is not tried again at the due re-check: the transport is called once.
  - A chat selected in a hidden tab (`visible: false`) does not count as watching: the event goes to the banner step.
- **C3 and C4 integration test:**
  - Router → relay (platform test server with a fake Expo) → one message.
  - A repeated `eventId` is a no-op.
  - Two relay instances on one database cannot exceed the per-handle limit together.
  - Forged identity headers reach no other owner.
  - A registered phone missing from `phones` gets nothing. A hash of another owner's device, enabled or disabled, sends nothing and stays out of `unmatched`, and so does a removed phone's hash until its mark is 31 days old; a hash no account holds or recently removed comes back in `unmatched`. A row deleted by plain SQL, as platform code from before the marks deletes, still leaves a mark, on either of two instances.
  - An `unmatched` phone gets one direct send from the gateway, and a matched phone or one another account holds gets none. A 5xx past the retries, a 401 and a 403 send nothing directly and the push reaches each phone once after the platform answers again; a phone whose new account turned push off gets nothing. An answer without `contract` (the C3 answer) sends nothing directly, for pushes and dismissals.
- **Manual checks:** run on a preview VPS (`docs/dev/preview-environments.md`) and on real devices, not Docker.

## Reconciliation with existing specs and docs

- **027-expo-app:** this spec supersedes the planned `/api/settings/notifications` and `config.json notifications.mobile.*` store. Other categories stay deferred. Quiet hours are dropped in favour of OS Focus.
- **094-electron-macos-shell:** FR-035 (notify when unfocused, deep link, coalescing) is met by B2's ladder. The 2 s target is kept. The legacy kernel trigger moves behind the router in B2.
- **105-coding-agent-shells and `docs/dev/coding-agent-shells.md` (Attention Notifications):**
  - Notifications stay gateway-owned, and the payload-safety and fail-closed preference rules are kept.
  - Delivery stops being "cross-device by policy" and becomes delayed-if-unseen (A6), then presence-routed (B2). `phone.mode = "always"` keeps fan-out as an option.
  - The doc's section is updated in A9.
- **123-chat-unread:** read state in `chat_user_state` stays the only authority. A7 brings Native Mobile under its rules. Manual unread marks never notify.
- **523-chat-background-runtime:** only live commits are routed, and stable request identities give stable dedupe keys.
- **`chat-dock-badge.md`:** the phone badge uses the Dock badge rule (OQ-7).
- **628-supervised-tool-approval:** "Needs you" stays the one attention lane, and the A6 reconciler reads the same pending requests. C6 actions use the same Platform proof.
- **633-agent-waiting-policy:** the router reads each request's own `expiresAt`, so 633's TTLs apply automatically.

## Open questions

| # | Question | Proposal |
| --- | --- | --- |
| OQ-1 | When does the owner count as away? | 3 min with no input, or 1 min after lock (Slack: 10 min and 1 min). Applies from B2. |
| OQ-2 | Do finished replies reach the phone by default? | Yes, for replies longer than 10 s and still unread after the wait. Approvals and questions always. |
| OQ-3 | Are lock-screen previews and Time Sensitive delivery on by default? | No. Both are opt-in switches on the Notifications screen (A5); with previews off the lock screen shows generic text. Existing choices carry over. Encrypted previews later. |
| OQ-4 | May the platform store device push tokens? | Yes. Track C needs it to keep the Expo key off customer VPSes. |
| OQ-5 | Is Web Push for closed tabs needed? | Optional (C7). Skipping it saves about a week. |
| OQ-6 | Should the A6 and A8 interim waits be 15 s and 60 s? | Yes. Shorter waits push owners who are reading at their desk. Longer waits make the phone feel late. |
| OQ-7 | Should pending approvals and questions count toward the Dock and phone badges? | No, to keep `chat-dock-badge.md` parity. Revisit with design. |
| OQ-8 | Do approvals and questions in muted chats still notify? | Yes, because the run is blocked on the owner. Replies and failures stay muted. |
| OQ-9 | Is `google-services.json` committed or provided as an EAS file variable? | Decided in A3: EAS file variable `GOOGLE_SERVICES_JSON`. An Android EAS build without it fails. |
| OQ-10 | Should the default reply wait stay 60 s after Track B? | Yes. It costs little for replies and covers the web blind spot. Owners can choose 0. |
| OQ-11 | How long after a displayed banner does an approval or question go to the phone? | 2 min, or half the time left before it expires if that is shorter. A fixed constant in v1. |

## Risks

- **The interim rule pushes owners at their desk.** Track A's "unread after a wait" pushes owners who are at their desk but in another app. B2 removes this for Electron and B3 for web. Until then, the reply wait setting softens it.
- **Mobile read marking is new.** If A7 marks too eagerly (for example, while the app is backgrounded with the chat on screen), owners lose unread state. A7 must follow spec 123's focused-and-visible rule.
- **Tokens without an access token (until C5).** Anyone holding a device's Expo token could push to it. Tokens are only on the owner's VPS and never returned by an API.
- **Old app builds lose pushes at C5.** Phones on builds older than A3 cannot get C2 over the air. They keep their pushes through the direct path until C5, then lose them until the app is updated from the store.
- **Phone dismissal is best effort.** iOS throttles silent pushes, so foreground reconciliation is the backstop.
- **Web presence is tab-only.** Chromium's IdleDetector could narrow this later, at the cost of a permission prompt.
- **Escalation can alert twice.** An owner who saw a banner but did not open it also gets a phone push. Accepted, because the agent is blocked until they act.
- **Gateway file size.** New behaviour lives in `notifications/`, with only wiring in `server.ts` and the chat files.

## Process

- Native Mobile releases (A1, A3, A5, A7, A11, B5, C2) are in the requester's area. Gateway, platform, web shell and Electron releases need those owners to agree, or the requester's explicit go-ahead to take them on.
- Suggest review by the chat and harness owners (router and sinks), the Electron Desktop owner, the platform owner (relay, secrets, deploy) and design (Settings copy and parity).
- Every user-visible PR includes the surface matrix and live captures for the surfaces named in its release above. Other surfaces get `N/A` with the reason "not touched by this release". Slack `#tech` posts are waived for the requester's PRs.
- Owner-facing documentation goes in a separate `FinnaAI/matrix-os-site` PR under `content/docs/`, once A8 ships. Done when that PR is merged and linked from this spec, and updated again when B4 brings the settings to computers.

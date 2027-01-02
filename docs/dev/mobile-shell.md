# Mobile OS Views

Native Mobile is the Expo application and the behavioral reference for Web Mobile. Native Mobile opens on Chats and reaches everything else through five bottom tabs. Web Mobile is still launcher-first until it follows that navigation. Canvas remains an explicit Web Mobile action rather than the phone home.

## Mobile Parity Rule

- Native Mobile defines the information architecture, actions, copy, state semantics, loading, empty, disabled, recovery, and error behavior for capabilities available on mobile.
- Web Mobile follows that behavior using responsive Web components and the same gateway contracts.
- Web Mobile may adapt browser chrome and viewport composition, but it must not invent separate business or presentation derivation.
- A narrow browser screenshot is Web Mobile evidence and never counts as Native Mobile evidence. Native Mobile evidence comes from the Expo development client or a release-equivalent native build.
- Mobile-only limitations require an architectural rationale and reviewer approval in the PR surface matrix from `specs/119-os-view-parity/spec.md`.

## Runtime Shape

- Web Mobile: `Desktop.tsx` switches to the mobile launcher after client-side viewport detection.
- Native Mobile: five bottom tabs (Chats, Agents, Apps, Terminal, Settings) under
  `apps/mobile/app/(drawer)/(tabs)/`. The app opens on Chats. See
  [Native Mobile Navigation](#native-mobile-navigation).
- Apps open full screen through `MobileAppSurface` in Web Mobile and native runtime routes in Expo.
- Canvas is reachable through an explicit launcher action, not as the default phone home.
- Terminal uses Matrix-authenticated gateway sessions and WebSockets; users do not need SSH keys.
- The native Terminal list is the computer's terminal workspace tabs
  (`GET /api/terminal/workspaces`). A session is addressed by its
  `workspaceId:tabId` TerminalRef and shown under its tab name, which may
  repeat. Create, rename and delete use the same workspace tab routes as Web
  Desktop. Tabs that belong to a chat are not listed, because they only attach
  with that chat's context. The legacy `/api/terminal/sessions` routes answer
  `426` and must not be called.
- The focused native Terminal participates in gateway-coordinated presentation
  ownership: it owns one canonical grid while visible, releases on blur or app
  background, and offers **Resume here** after another renderer takes over.
- While it holds the write lease, the native Terminal sizes the workspace's
  shared grid to the phone with a `hard` resize, sent once the `attached` frame
  confirms the lease and again when the surface changes size. A `soft` resize
  carries no dimensions the runtime uses. The emulator always shows the grid
  the computer reports (`attached`, `snapshot`, `canonical-size`) and never
  refits itself: a grid another client keeps wider is scaled down to a 10px
  text floor and then panned sideways.

## Native Mobile Navigation

Five tabs sit inside a side panel. Every URL the app had before the tabs is
unchanged (`/`, `/files`, `/terminal`, `/settings`, and so on).

```
app/(drawer)/_layout.tsx                        the side panel: a drawer with one screen
app/(drawer)/(tabs)/_layout.tsx                 the tabs and the custom tab bar
app/(drawer)/(tabs)/(chats)/index.tsx           /              the chat screen
app/(drawer)/(tabs)/(chats)/shared.tsx          /shared
app/(drawer)/(tabs)/(chats)/projects/index.tsx  /projects
app/(drawer)/(tabs)/(chats)/projects/[projectId].tsx
app/(drawer)/(tabs)/agents/index.tsx            /agents
app/(drawer)/(tabs)/agents/new.tsx              /agents/new
app/(drawer)/(tabs)/agents/[agentId].tsx        /agents/<agentId>   the agent's own chat
app/(drawer)/(tabs)/(apps)/apps.tsx             /apps          default apps first, then installed apps
app/(drawer)/(tabs)/(apps)/files.tsx            /files
app/(drawer)/(tabs)/(apps)/integrations.tsx     /integrations
app/(drawer)/(tabs)/terminal.tsx                /terminal
app/(drawer)/(tabs)/settings.tsx                /settings
```

- **The side panel belongs to the chat screen.** It lists chats under "Needs
  you" and "Recent", searches them, and opens Projects and Shared with me. It
  opens by swipe only while `/` is focused (`isChatScreen` in
  `lib/shell-routes.ts`); every other screen keeps the swipe for its own lists
  and for going back. An agent's own conversation is listed in the Agents tab
  and left out of the panel.
- **The group is still named `(drawer)`.** Sign-in, the journey gate and
  notification routing call `router.replace("/(drawer)")` and must keep landing
  on the chat screen.
- **`(chats)` and `(apps)` name their first screen as the stack's `anchor`**
  (`unstable_settings`). A link that opens Shared with me, Projects, Files or
  Connect Apps directly puts that screen beneath it. The anchor does not choose
  what `/` opens: the root URL still reaches the sign-in gate.
  `__tests__/route-tree.test.ts` and `__tests__/shell-navigation-router.test.tsx`
  pin both.
- **The tab bar is hidden on screens that take the whole display.** Add the
  route to `TAB_BAR_HIDDEN_ROUTES` in `lib/tab-bar-visibility.ts` (today: the
  new-agent screen and an agent's chat). While the keyboard is open it stays
  put and the keyboard covers it, on Android too.
- **Android does not shrink the window for the keyboard.** The app is edge to
  edge, so the keyboard is drawn over the screen on both platforms. A screen
  with a text field near the bottom makes room for it itself: the chat, project
  and agent chat screens use `react-native-keyboard-controller`'s
  `KeyboardAvoidingView` with `behavior="padding"` on iOS and Android alike,
  so the composer moves with the keyboard frame by frame. Its `KeyboardProvider`
  is mounted in `app/_layout.tsx` on both platforms. React Native's own
  Android keyboard events arrive on the next layout pass, a moment after the
  keyboard appears; read the controller's events (as `useKeyboardVisible`
  does) when something has to change as the keyboard starts to move.
- **Moving between tabs from code** goes through the hrefs and hooks in
  `lib/shell-routes.ts` and `lib/use-shell-navigation.ts`. Since Expo SDK 58 a
  navigation call takes a complete href: `screen` and `params` no longer build
  nested state. `router.navigate` pushes the href's screen onto its tab's
  stack, so showing the chat screen from another tab switches to the Chats tab
  by name and then `dismissTo`s the chat screen, which closes whatever was left
  open above it.
- **Navigation calls apply in order after the render commits.** A screen that
  closes itself and then shows another tab can call both in the same step
  (`agents/new.tsx`). Navigation state read right after a call does not show
  it yet. The tab hides the closing screen at once, so that screen closes
  without a slide (`animation: "none"`); a slide cut short plays when the tab
  is next opened.
- **The Agents tab badge** counts agents waiting on the person
  (`components/agents/use-agents-waiting-count.ts`). The status of an agent is
  derived in the app from its chat and tasks; the server has no status field.
- **The new-agent gallery is the web's.** It lists the computer's templates
  (`/api/chat-agents/bot-recipes`), which create an agent, and then the
  inspirations the app ships with, which are built in chat from the web's
  prompt. `components/agents/agent-gallery.ts` mirrors the web's
  `AgentRecipesPanel`, and `tests/ui/agent-gallery-mobile-parity.test.ts` holds
  the two to the same list, categories, search and prompt. The inspirations are
  generated: run `node scripts/generate-chat-agent-inspirations.mjs` after the
  inventory changes, which writes the web's file and
  `components/agents/agent-inspirations.generated.ts`.

### Tokens and shared components

- Colors, text styles, spacing, radii, sizes, border widths and shadows come
  from `theme.v2` in `apps/mobile/lib/theme-v2.ts`. `DESIGN.md` is the written
  source for the values. Screens do not use literal colors, font sizes, radii or
  spacing.
- Shared pieces live in `apps/mobile/components/ui/` (`Button`, `Chip`,
  `TextField`, `TopBar`, `ItemRow`, `IconTile`, `SheetChrome`, `StatusDot`,
  `CountBadge`, `SectionLabel`, `AgentMascot`, `ProviderLogo`). Icons are
  imported by role from `components/ui/icons.ts`, so the icon set can be swapped
  in that one file.
- A redesigned screen is split in two: the route file holds the data hooks and
  handlers, and a presentational component draws the screen from props
  (`components/chat/ChatScreenView.tsx`, `components/agents/AgentChatScreen.tsx`,
  `components/projects/ProjectScreen.tsx`). The Chats tab and an agent's chat
  read their chat through the same hook, `components/chat/use-chat-thread.tsx`.

### Design preview gallery (development only)

`matrixos://design-preview/<frame>` draws a presentational screen with sample
content, inside real safe-area insets. Frames: `components`, `loading`, `C1`, `C1b`,
`C1c`, `C2`, `C3`, `P1`, `P1b`, `P2`, `P3`, `P4`, `A1`, `A2`, `A3`, `A4`, `A5`,
`A5b`. Any other name shows the list of frames.

The gallery and its sample content live in `apps/mobile/dev/design-preview/`
and are required only under `__DEV__`, so a production bundle drops them. Use
the gallery for screenshot evidence: it shows the screen without account
details or real chat titles.

The composer's "+" is live in the chat, project and agent frames: it opens the
real sheet and the real system pickers, over a sample model that reads photos
and files and has three sample skills. A frame sends nothing, so what is
attached there never leaves the phone.

### Left out on purpose

- The model sheet shows the Matrix credit balance and no control to buy
  credit. See [Store Purchase Policy](#store-purchase-policy).
- Private Bot schedules use the existing owner-scoped routine service. The Agents
  tab has a Schedules entry for the selected Computer, with history, pause/resume,
  edit review and confirmed archive. Each new or changed task requires explicit
  owner approval. A matching Gateway and connected Electron Desktop with approved
  routine capability are required; Native Mobile renders the controls and does
  not become a background inference peer. Old Computers show unavailable state
  rather than silently granting authority. There is no general "always allow"
  permission or Settings schedule prerequisite.
- Projects and agents can be archived, not deleted.

## Local Dev Build

Use the Expo development client for physical-device testing. Expo Go is not the
supported local runtime for the Matrix OS mobile app because the app uses
native modules and `expo-dev-client`; Expo Go can report SDK/runtime
incompatibility even when the project is otherwise healthy.

### Prerequisites

- Run commands from the repository root unless noted otherwise.
- `apps/mobile/.env` must define `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`.
- The installed Xcode must include the iOS platform matching the test phone.
  Check with `xcodebuild -showsdks`. If Xcode says an iOS version is not
  installed, install it from Xcode Settings > Components or run
  `xcodebuild -downloadPlatform iOS`.
- The phone must appear under `== Devices ==`, not `== Devices Offline ==`:

```bash
xcrun xctrace list devices
```

If the phone is offline, unlock it, keep it on USB, accept Trust prompts, and
confirm iOS Developer Mode is enabled.

### Build and Install the Dev Client

Only rebuild the native dev client when native dependencies, Expo plugins,
`app.json`, iOS entitlements, bundle identifiers, or pods change. Normal JS and
React Native changes only need Metro reload.

```bash
pnpm --filter matrix-os-mobile exec expo run:ios --device <device-udid-or-name>
```

Example for the current Matrix OS iPhone:

```bash
pnpm --filter matrix-os-mobile exec expo run:ios --device 00008120-00121C41119B401E
```

The app's iOS bundle identifier is `com.matrixos.mobile`, the Expo slug is
`matrix-os-mobile`, and the custom URL scheme is `matrixos`.

### Run Metro for the Installed Dev Client

Start Metro over LAN:

```bash
pnpm --filter matrix-os-mobile exec expo start --dev-client --host lan --clear
```

Find the Mac's LAN IP:

```bash
ipconfig getifaddr en0
```

Open the installed Matrix OS dev build on the phone and connect to:

```text
http://<mac-lan-ip>:8081
```

The equivalent dev-client deep link is:

```text
exp+matrix-os-mobile://expo-development-client/?url=http%3A%2F%2F<mac-lan-ip>%3A8081
```

In normal terminals Expo prints a QR code. In non-interactive coding-agent
terminals the QR may not render; use the URL above, or generate a QR for the
deep link and scan it from the dev-client launcher. If the phone cannot reach
the Mac on LAN, retry Metro with `--host tunnel`.

## Workspace Gotchas (read before debugging tooling)

Normal host checkouts share pnpm's dependency-graph-addressed virtual store
(`enableGlobalVirtualStore: true`). Metro explicitly watches that shared store.
Docker and parity installs disable it explicitly to isolate their native
build outputs. pnpm still enforces declared dependency edges: a package that
`require()`s a dependency it never declared cannot resolve it.

**`packageExtensions` only work in the root `package.json`.** pnpm silently
ignores the `packageExtensions:` block in `pnpm-workspace.yaml`. An entry there
has no effect on the installed tree. Add extensions under
`pnpm.packageExtensions` in the root `package.json` instead;
`apps/mobile/__tests__/mobile-app-config.test.ts` asserts the workspace file
stays free of them. This is what broke `eas build` (see below).

**`eas build` fails at `expo config --json`** if a config plugin cannot load its
own dependencies. EAS resolves the project config by shelling out to the expo
CLI *from the store*, not from `apps/mobile/node_modules`. The symptom:

```
expo/bin/cli config --json exited with non-zero code: 1
  PluginError: Cannot find module '@expo/config-plugins'
```

Fix by declaring the missing edge in root `package.json` `pnpm.packageExtensions`,
keyed with `@*` so a later upgrade of the plugin package does not silently
un-match and reintroduce the failure.

**Jest needs the `modulePaths` fallback.** `apps/mobile/jest.config.js` adds the
hoisted root `node_modules` as a resolution root, and the root `package.json`
carries `packageExtensions` for `@react-native/jest-preset` and
`react-native-worklets`. Without these the suite cannot start at all — it fails
during config load, before any test runs.

**Move the Expo SDK patch set together.** Expo's Android modules ship as
prebuilt AARs, so a module newer than the installed `expo-modules-core` builds
cleanly and only fails on device with `NoClassDefFoundError`. Bumping one
`expo-*` / `@expo/*` package while the lockfile holds `expo` on an older patch
is how `@expo/ui` crashed every Compose `Host` on Android. Run
`pnpm exec expo install --check` from `apps/mobile`, apply the versions it
expects, then `pnpm install` from the repo root and rebuild the dev client.
`apps/mobile/__tests__/expo-native-core-compat.test.ts` fails when a module
imports a core class the installed core does not ship. A patch-set bump changes
native code, so it also needs the `version` bump described under
"When an update cannot be used: native changes".

Other environment notes:

- Run everything through `flox activate -d <repo root> --` so you get Node 24.
- `pnpm install` fails building `sharp` from source on macOS; use
  `--ignore-scripts`. Native mobile builds do not need it.
- Start Metro and EAS commands with cwd `apps/mobile`. From the repo root Metro
  picks the wrong project root and every bundle request 404s.
- `pnpm --filter matrix-os-mobile exec tsc --noEmit` reports **31 pre-existing**
  `'X' cannot be used as a JSX component` errors on `main`. Compare against base
  dependencies before attributing them to your change.

## Sign-In and Auth

Which sign-in factors an account can use is decided **per account**, not per
instance. Read the live truth instead of guessing — this endpoint is public:

```bash
curl -s "https://clerk.matrix-os.com/v1/environment?__clerk_api_version=2025-04-10&_clerk_js_version=5.90.0"
```

To see what a *specific* account can use, create a sign-in attempt (harmless —
nothing is sent until you call prepare):

```bash
curl -s -X POST "https://clerk.matrix-os.com/v1/client/sign_ins?__clerk_api_version=2025-04-10&_clerk_js_version=5.90.0" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -H "Origin: https://app.matrix-os.com" \
  --data-urlencode "identifier=someone@example.com"
```

`supported_first_factors` is the answer. An account with a password returns
`['password', 'email_code', 'reset_password_email_code']`; an OAuth-only signup
returns `['email_code', 'oauth_google', 'reset_password_email_code']` with **no**
`password` entry. Attempting `strategy=password` against the latter fails with
`strategy_for_user_invalid` — "not valid for this account", which is an account
fact, not an instance misconfiguration.

The mobile sign-in therefore tries the typed password first and falls back to an
email code when Clerk reports the account has none. Apple App Review requires
demo credentials that work, so the review account **must have a password set**;
an OAuth-only account cannot log in with a username and password.

Sign-**up** by email is deliberately not implemented on mobile: the instance
requires a username and legal consent at signup. New users go through Apple,
Google, GitHub or the web.

### First-time provider accounts

A first-time Apple, Google or GitHub user has no Clerk account, so Clerk turns
the sign-in into a sign-up and returns it as `missing_requirements` (`username`,
`legal_accepted`) with **no session**. `lib/clerk-sign-up.ts` fills both in and
activates the session, so the tap does not end in nothing:

- **Legal consent** is sent because the sign-in screen states that continuing
  accepts the Terms of Service and Privacy Policy. Keep that sentence on the
  screen for as long as this code sends `legalAccepted`.
- **Username** starts as the part of the email before the `@`, reduced to what a
  Matrix OS handle allows (lowercase letters, digits, hyphens, a leading letter,
  31 characters). A taken or too-short name gets a random six-character suffix.
  It is a starting value; the user can change it before a computer exists.
- Anything else Clerk still asks for (an unverified address, a phone number)
  cannot be supplied from the app, and the user is told to finish on the web.
- These paths and Sign in with Apple never show Clerk's own error text.
  `describeKnownClerkError` maps the Clerk error codes it lists to copy written
  for this app and returns the caller's fallback for every other code. Add a
  code and its copy there when a failure deserves its own message.

### Sign in with Apple

iOS only. The button is Apple's system button (`AppleAuthenticationButton`), a
full-width row above the provider icons; Android does not render it. iOS draws
its title at about 43% of the button's height and offers no font size, so the
button is 38pt high to give a 16pt title, the size of the "Sign in" label.
Changing the title size means changing the height.

The flow is native, not a browser round trip: `expo-apple-authentication`
presents Apple's sheet, and its identity token goes to Clerk as
`signIn.create({ strategy: "oauth_token_apple", token })`. Clerk's own
`useSignInWithApple` hook is **not** used, because it discards Apple's
authorization code. `specs/547-account-deletion/rollout.md` needs that code: once
the session is active the app posts it to `POST /api/account/apple-token` on the
platform, which exchanges it for the credential used to revoke Apple access when
the account is deleted. The post is best effort and never blocks sign-in; without
it deletion still completes and asks the user to remove Apple access by hand.

What has to be true outside the repository:

- `app.json` sets `ios.usesAppleSignIn` and the `expo-apple-authentication`
  plugin, which write the `com.apple.developer.applesignin` entitlement. The App
  ID needs the Sign in with Apple capability and the provisioning profiles must
  have been regenerated after it was enabled.
- A local device build (`expo run:ios --device`) does not use those profiles. It
  signs with Xcode's own managed development profile, "iOS Team Provisioning
  Profile: com.matrixos.mobile", which is cached on each Mac. One created before
  the capability was enabled fails the build with `does not support the Sign In
  with Apple capability`. Open `apps/mobile/ios/MatrixOS.xcworkspace` in Xcode
  and select the MatrixOS target's Signing & Capabilities tab: Xcode regenerates
  the profile, or names what stops it (an expired sign-in, or a team role that
  may not manage profiles). An EAS `development-device` build avoids this, since
  it signs with the EAS-managed Ad Hoc profile.
- Clerk has Apple enabled and the native application registered with Team ID
  `PX4JL74Y2K` and bundle ID `com.matrixos.mobile`. The identity token's audience
  is the bundle ID, so a build with another bundle ID is rejected by Clerk.
- Emails to Hide My Email addresses (`@privaterelay.appleid.com`) only arrive if
  the sending domain is registered under Apple's "Sign in with Apple for Email
  Communication". Without it an email-code sign-in for such an account never
  receives its code.

Testing notes:

- Use a physical device. The simulator renders the button, but without an Apple
  Account it only gets Apple's "Sign in to your Apple Account" alert, so it
  cannot complete a sign-in.
- Dismissing Apple's sheet must leave the screen as it was, with no error.
  `expo-modules-core` 57.0.2 rejects with a bare `Error` (the native reason as
  the message, no `code`), so `isAppleCancellation` matches the reason text as
  well as the documented `ERR_REQUEST_CANCELED`. Re-check this after an Expo
  upgrade. Any other failure logs `[mobile] apple credential request failed:`
  with what Apple reported; the screen only says it did not complete.
- Apple shares the name and email **only the first time** an Apple Account
  authorizes the app. To repeat a first-time run, remove the app under
  Settings > Apple Account > Sign in with Apple, then delete the Clerk user.
- An Apple Account whose real email matches a verified email on an existing
  Clerk account signs in to **that** account. Hide My Email produces a relay
  address, which matches nothing and creates a separate account.
- Local runs use the production Clerk instance, so every test creates a real
  user. Delete test users afterwards.

## Account Deletion (App Review)

App Store Review Guideline 5.1.1(v) requires an app that lets people create an
account to let them delete it from inside the app. Native Mobile does this
natively against the platform account API (contract:
`specs/547-account-deletion/rollout.md`) instead of linking to the web page.

- Entry points: **Settings → Account → Delete account**, and a **Delete
  account** link under the journey gate (`app/index.tsx`), so an account with no
  plan or computer, which never reaches Settings, can still delete itself.
- The screen is `app/settings-detail/delete-account.tsx`. Requests live in
  `lib/requests/account-deletion.ts` and always go to `HOSTED_GATEWAY_URL`,
  because the account API does not need a provisioned computer.
- It shows the five-day deadline and whether billing has stopped, offers the
  export actions (backed-up file links, account records as a file, the web
  computers page) and cancellation, and asks for confirmation before scheduling.
- The Apple access-removal note stays visible in every state and is worded for
  after deletion. Do not prompt for it during the grace period.
- A failed request carries a reason only (`ownership_transfer_required`,
  `conflict`, `unavailable`); the copy is chosen in `lib/account-deletion.ts`.
  Server error text is never displayed.
- A self-hosted computer login has no Matrix OS account, so the entry is hidden
  there.

**Never confirm deletion with a real account to test this.** Scheduling cancels
the subscription immediately, and cancelling the deletion does not restore it.
Point the app at a stand-in for `/api/account/*` (for example the platform route
module mounted on an in-memory service) or use a disposable identity, as the
rollout doc requires.

## Native beta releases

Two manual GitHub Actions workflows build and submit reviewed `main`:

| Workflow | Build profile | Submit profile | Destination |
| --- | --- | --- | --- |
| `mobile-ios-testflight.yml` (Mobile iOS TestFlight) | `production` | `testflight` | App Store Connect / TestFlight |
| `mobile-android-internal.yml` (Mobile Android Internal Testing) | `production` | `play-internal` | Google Play internal testing, completed release |

Open **Actions**, select the workflow, choose **Run workflow**, and select
`main`. Other branches are refused. Merges, tags and PRs never trigger these
workflows. Each platform has its own concurrency group; a new request does not
cancel a running release. GitHub may replace an older pending run with a newer
request, so do not use repeated dispatches as a release queue.

Both GitHub jobs run on Ubuntu. EAS runs the native iOS compilation on its
macOS workers and Android compilation on Linux; a GitHub macOS runner is needed
only if we switch to local iOS compilation (`eas build --local` or Xcode).
These workflows use EAS build resources under the project's existing plan.

### One-time owner setup

1. Create GitHub environments `mobile-ios-testflight` and
   `mobile-android-internal`. Restrict deployments to `main`, configure required
   reviewers as appropriate, and add `EXPO_TOKEN` to each environment for an Expo
   account/robot with access to the existing `finnaai/matrix-os-mobile` project.
   This is separate from the OTA workflow environments.
2. Keep app build variables in EAS's **production** environment, including
   `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`, the production PostHog configuration,
   and Android's `GOOGLE_SERVICES_JSON` file variable. CI does not copy secret
   files into the repository or build upload.
3. Complete signing and submission setup privately using
   `pnpm dlx eas-cli@24.8.0 credentials --platform ios` and the Android equivalent
   from `apps/mobile`. Reuse the existing signing keys. iOS requires an existing
   distribution certificate/provisioning profile and an EAS-managed App Store
   Connect API key for the app/team configured in `eas.json`; Apple ID/password
   prompts cannot run in CI. Android requires an existing upload keystore and
   an EAS-managed Google service-account key permitted to release this app to
   testing tracks. The app must exist in each store console.
4. Ensure each platform can build with the `production` profile in
   noninteractive mode. The workflow uses `--freeze-credentials`, so missing or
   expired signing credentials require owner repair through the official EAS
   credential flow. Keep keys, certificates and service-account JSON in EAS or
   approved secret storage, outside source control and upload archives.

The production build profile keeps remote version auto-increment and the
production OTA channel. A beta submission does not publish an OTA update or
change the public store release. TestFlight builds still require Apple
processing, compliance and appropriate tester-group assignment. Google Play's
`completed` status applies only to the internal track; check console processing
and tester availability after submission.

### Results and recovery

Mobile Jest checks run before a credentialed build. The shared
`scripts/ci/mobile-store-release.sh` waits for the build and verifies the
returned project, platform, successful status and source commit before passing
its exact ID to `eas submit --wait`. The job summary links the commit, build and
submission dashboard. A successful workflow proves EAS submission completion;
verify installation from TestFlight / Play internal testing separately.

Raw EAS JSON/logs remain in a private temporary directory and are removed on
exit; signed artifact URLs and credential details are never published as
workflow artifacts. Use the EAS dashboard for worker diagnostics. A failed
build never reaches submission. If submission alone fails, repair the account
or configuration and reuse the recorded build from `apps/mobile`:

```sh
pnpm dlx eas-cli@24.8.0 submit --platform ios --profile testflight --id <verified-build-id> --wait --non-interactive
pnpm dlx eas-cli@24.8.0 submit --platform android --profile play-internal --id <verified-build-id> --wait --non-interactive
```

Re-running a workflow creates a new build and increments its build number.
Cancelling/timing out the GitHub job may leave a remote EAS build/submission
running; check EAS before retrying. Rotate/revoke Expo tokens through the Expo
account and update both GitHub environment secrets. Store-key rotation and
revocation belong to the account owner through Apple/Google and EAS credential
management; preserve working signing keys and testing-only access. Public
App Store review and Google Play production promotion remain separate human
release decisions.

## Over-the-Air Updates (EAS Update)

OTA landed in v0.2.1. Builds published before it shipped without `expo-updates`
and can **never** receive an update.

- `expo-updates` is a dependency; `app.json` sets `updates.url` to the project's
  EAS endpoint and `runtimeVersion.policy` to `appVersion`.
- Every `eas.json` build profile declares a `channel`. A build with no channel
  can never receive an update.

### Channels

There are two release channels. `development` exists only for dev clients.

| Channel | Builds on it | How updates arrive |
| --- | --- | --- |
| `preview` | Internal builds from `eas build --profile preview` | Only when someone publishes by hand (`action: publish-preview`); merging to `main` publishes nothing |
| `production` | Store builds from `eas build --profile production` | Only by promoting a preview update by hand |

Both profiles set `"environment": "production"`. A preview update is promoted to
production unchanged, so it has to be bundled with the variables production
uses. Keep every `EXPO_PUBLIC_*` value in the `production` EAS environment
(`eas env:list --environment production`) with **Plain text** or **Sensitive**
visibility. Two things are silently ignored when an update is bundled: a build
profile's `env` block in `eas.json`, and any variable with **Secret** visibility.
The consequence is that preview builds talk to the production Clerk instance and
report to the production PostHog project.

### What the user sees

Release builds check for an update on launch and download it in the background.
When the download finishes, the app shows a system alert, "Update ready", with
**Update now** (restart into the update) and **Later** (keep going; the update
applies on the next cold start). The app also re-checks when it returns to the
foreground, at most once every 15 minutes, and prompts once per update per
session. The logic lives in `apps/mobile/lib/use-ota-update-prompt.ts`.

The prompt is the operating system's default alert on purpose, for now. A
custom in-app surface is planned; until then, do not treat the plain alert as a
gap in brand styling.

Development clients never prompt. To test, install a `preview` build, publish an
update, then fully close and reopen the app and wait for the download.

### Publishing, promoting, and rolling back

`.github/workflows/mobile-ota-update.yml` owns all three. Do not publish from a
laptop except for break-glass recovery.

1. **Preview**: run the workflow manually on `main` with `action: publish-preview`
   (Actions, "Mobile OTA Update", "Run workflow"). It runs the mobile tests and
   the native guard, publishes the current `main` to `preview`, and writes the
   update group id to the run summary. Merging to `main` publishes nothing, so
   several merges can go out together in one update.
2. **Promote**: once the preview build looks right, run the workflow manually
   with `action: promote-production`. It republishes that exact update group to
   `production`. Leave `group_id` empty to take the latest preview group for the
   current app version, or paste a specific one. `rollout_percentage` below 100
   releases to a share of users first; finish a partial rollout with
   `eas update:edit <group-id> --rollout-percentage 100`.
3. **Roll back**: run the workflow with `action: rollback`. It undoes the latest
   production group by republishing the one before it, or by sending builds back
   to their embedded bundle if there is none.

The promote and rollback jobs run in the `mobile-ota-production` GitHub
Environment, which requires a reviewer. The publish job runs in
`mobile-ota-preview`. Each environment holds its own `EXPO_TOKEN` secret (an Expo
robot-user access token); there is no repository-level token. The workflow
refuses to promote a group that is not on `preview`, was built for a different
app version, or was not published from a commit on `main`.

### When an update cannot be used: native changes

**The `appVersion` policy has a sharp edge**: the runtime version tracks
`version` in `app.json`, so a release that changes native code (new native
module, plugin, or SDK bump) **must** bump `version`. Otherwise the update is
delivered to builds whose native code no longer matches the JS, which crashes at
runtime. Because the next preview publish ships whatever is on `main`, bump
`version` in the same PR as the native change, then ship new `preview` and
store builds; installs on the old version stop receiving updates until they take
the new build.

CI enforces this. `scripts/ci/mobile-ota-native-guard.mjs` runs on mobile and
lockfile pull requests (`Mobile Tests` in CI, which the required `CI Results`
check waits for) and again before every publish. It finds the commit that
introduced the current app version and compares the app's native inputs (Expo's
fingerprint source list: autolinked native modules, config plugins, app config)
against it. If they differ and the version did not change, the check fails,
names the inputs that changed, and nothing is published. A PR that bumps
`version` passes, because it starts a new runtime.

The bump has to be real: a version change must be to a version higher than
every version `main` has ever carried. Builds of an earlier version may still be
installed, and an update published for a version reaches all of them, so the
guard rejects going back to an earlier version or below one. One consequence:
reverting a version-bump PR is blocked. To back out of a bad release, roll
forward to a new version.

The guard compares package-relative paths and file contents, not Expo's
fingerprint hash. That hash also covers install paths, and pnpm names each
package directory after its peer versions, so an unrelated dependency bump would
change the hash while the native code is identical.

What the guard cannot see is a build made from code that is not on `main`. Cut
`preview` and store builds from a clean checkout of `main`: a build from an
unmerged branch or a dirty tree shares the app version but may not share the
native code, and it will still receive updates for that version. Closing that
gap completely means switching `runtimeVersion` to the `fingerprint` policy.
Do not do that without a spike: `eas build` computes the fingerprint on the
machine that starts the build, and with pnpm's global virtual store the result
depends on where the checkout sits on disk, so builds started from a laptop and
updates published from CI would not agree on the runtime.

## Store Purchase Policy

Native builds never link or point to buying outside the app: no pricing,
checkout, or billing-portal buttons or links, and no server-provided copy or
URLs that point at buying (App Store Guideline 3.1.1; Google Play payments
policy is similar). Read-only plan status is fine.

`allowsExternalPurchaseLinks()` in `apps/mobile/lib/store-policy.ts` is the
only place that decides on links out; it returns `true` only for the web
build. Gate any external purchase link on it instead of checking
`Platform.OS`, and keep a native test proving the link is absent (see
`__tests__/JourneyGate.test.tsx` and `__tests__/billing-settings-screen.test.tsx`).

iOS sells plans and Matrix AI credit through Apple's In-App Purchase (spec
`specs/2796-ios-in-app-purchases/`). That code lives in `apps/mobile/lib/app-store/`
and `apps/mobile/components/purchase/`, runs only where `isAppStoreRuntime()`
is true, and needs billing status v3 (`entitlementSourceVersion=3`; against a
platform that refuses it, the app asks for v2 and shows no scheduled plan):

- The journey gate offers plans (6.1) when the platform's `canPurchaseInApp`
  and `appStoreOffer` say so; Settings › Billing manages an App Store plan
  (7.1–7.6) and shows a plan billed elsewhere read-only (6.8).
- Prices come from StoreKit, never from the server or the catalog.
- Delete account says Apple keeps billing an App Store subscription (7.7):
  Matrix cannot cancel it.
- Android sells nothing. Billing keeps status v1. Delete account reads status
  v2 to say Apple keeps billing a plan bought on an iPhone or iPad until it is
  cancelled in that device's Settings, with no Manage subscription button. The
  journey gate reads status v2 only to tell a live plan from none. No purchase
  UI shows there.

## iOS TestFlight Release

From a clean manual worktree on the latest `origin/main`, with cwd `apps/mobile`:

```bash
eas build --platform ios --profile production --auto-submit --non-interactive
```

`appVersionSource: remote` means EAS owns the build number and increments it;
`version` in `app.json` is still the marketing version and is yours to bump.
Bump it whenever the release changes native code (see the OTA note above) or
when you want the TestFlight build to be distinguishable from the previous one.

Auto-submit uploads to App Store Connect using the stored API key; Apple then
takes about 5-10 minutes to process before the build appears in TestFlight.
Verify at https://appstoreconnect.apple.com/apps/6785629815/testflight/ios.

### Legal Links (App Review)

App Store Review Guideline 5.1.1(i) requires the privacy policy to be reachable
inside the app, not only from the App Store Connect listing. Native Mobile links
it from two places, both driven by `apps/mobile/lib/legal-links.ts`:

- the signed-out sign-in screen, in the consent line under the sign-in options,
  so it is reachable without an account;
- **Settings → Help → Privacy Policy** for signed-in users.

Both open `https://matrix-os.com/privacy` in the system browser. Terms of Service
(`https://matrix-os.com/terms`) sits next to it in both places. Keep the App
Store Connect "Privacy Policy URL" field pointing at the same page, and if either
page moves, change `legal-links.ts` instead of adding a second copy of the URL.

## Android Store Release

Use a clean manual worktree based on the latest `origin/main`. From the mobile
app directory, validate the production config and create the Play Store bundle:

```bash
cd apps/mobile
eas project:info
eas build --platform android --profile production
```

The production profile emits an Android App Bundle (`.aab`), increments the
remote Android version code, and uses package name `com.matrixos.mobile`.
Download the finished artifact from the EAS build page.

Google Play requires the first bundle for a new app to be uploaded manually in
Play Console. Create the app with the exact package name, enable Play App
Signing, and upload the `.aab` to Internal testing before configuring API-based
submissions. Add testers and complete the store listing, privacy policy, data
safety, content rating, target audience, ads, and distribution declarations in
Play Console.

After the first manual upload, create a least-privilege Google Play service
account with permission to release to testing tracks and attach its JSON key to
the EAS project through `eas credentials`. Never commit the key. Subsequent
internal-track submissions use:

```bash
eas submit --platform android --profile production --latest
```

Promote a verified internal release through Play Console rather than changing
the default automated submission track directly to production.

### Clerk Redirects

Google SSO depends on Clerk allowing the mobile redirect URI used by
`apps/mobile/app/sign-in.tsx`:

```text
matrixos://sso-callback
```

In the Clerk dashboard for the same instance as `apps/mobile/.env`, enable the
Native API and allowlist `matrixos://sso-callback` for the native application.
Use Team ID `PX4JL74Y2K` and bundle ID `com.matrixos.mobile`.

### Common Failures

- `Project is incompatible with this version of Expo Go`: use the installed
  dev client, not Expo Go.
- `No device UDID or name matching ...`: Xcode does not currently see the
  phone as an available device. Check `xcrun xctrace list devices`.
- `iOS <version> is not installed`: install the matching iOS platform in Xcode
  Settings > Components or run `xcodebuild -downloadPlatform iOS`.
- `No apps connected` after pressing reload: Metro is running but the dev
  client has not connected yet. Open the installed app and connect to the Metro
  URL.
- `redirect url ... does not match an authorized redirect URI`: add
  `matrixos://sso-callback` to Clerk's native redirect allowlist.

### Native Computer Selection

Cloud-authenticated users can switch between their main and preview Matrix computers from
**Settings → Switch computer**. The platform-owned `GET /api/auth/computers` projection returns a
bounded list of safe labels, statuses, versions, and same-origin `/vm/:handle` paths. The mobile app
validates that response and persists only the selected `GatewayConnection`; it never persists the
computer inventory or platform metadata.

A Basic Auth connection has no Clerk identity and therefore cannot list Cloud computers. The
chooser must offer the Cloud sign-in route in that state. After Cloud sign-in, switching computers
reuses the existing Clerk token provider and does not require another sign-out.

Focused validation:

```bash
pnpm exec vitest run tests/platform/proxy-routing.test.ts -t 'Matrix computers|native computer'
pnpm --filter matrix-os-mobile run test --runInBand --runTestsByPath __tests__/computer-picker-screen.test.tsx __tests__/settings-screen.test.tsx __tests__/storage.test.ts __tests__/mobile-computers.test.ts
```

## State

Mobile resume state is intentionally small and validated before use.

- Browser shell state: `shell/src/stores/mobile-shell-store.ts`
- Native mobile state: `apps/mobile/lib/mobile-shell-state.ts`
- Current fields: mode, last active app slug, last active terminal session id, Canvas entry timestamp, update timestamp.

Do not persist raw paths, user-controlled URLs, or unvalidated terminal identifiers in mobile shell state.

### Launch Cache (Native Mobile)

Native Mobile keeps five query results on the device so the next cold start can
draw the shell before the network answers: the active computer, the chat list
(titles and last-message previews), the chat provider catalog, the project
list, and system info. They live in AsyncStorage under
`matrix_os_query_cache_v1:<kind>`, one entry per kind. The mechanism is
`apps/mobile/lib/query-persistence.ts`; the list of kinds and their schemas is
`apps/mobile/lib/query-cache-persistence.ts`.

- Restored data is display state only. It is loaded with its original
  timestamp, so each query still refetches when its screen mounts, and the
  gateway validates whatever is sent with it.
- Every entry is re-validated on restore against the same schema as a fresh
  response, and dropped if it no longer parses, is older than seven days, or is
  larger than 512 KiB.
- Entries belong to one Clerk user. Signing out, or signing in as someone else,
  removes them from disk and from the query cache.
- Chat transcripts, files, terminal output and credentials are never written.

To keep another query across launches, add a kind there with a matcher for its
`mobileQueryKeys` builder and the schema its request already parses with.

The journey gate works the same way. Once `/api/journey` has answered with a
connectable phase, `apps/mobile/lib/journey-cache.ts` remembers that for the
user (`matrix_os_journey_ready_v1`, seven days), and the next launch opens the
shell on that answer while the request runs in the background. A definite
non-connectable or unauthorized answer returns the user to the gate and forgets
the remembered one; a check that could not be made leaves them in the shell.
The remembered answer is a hint about where to land, not an entitlement: the
platform checks machine access and billing on every request the shell makes.

No wait at the gate is open-ended. Clerk's `getToken` has no limit of its own,
so the gate gives it 10 seconds (`withTimeLimit`) before "Can't reach Matrix"
with **Try again**. An answer whose phase this build does not know shows "We
can't show your setup" instead of a spinner; add new platform phases to
`JOURNEY_PHASES` in `apps/mobile/lib/journey.ts`.

The waits before the gate are in `apps/mobile/components/LaunchGate.tsx`. Clerk
loads once per start of the app's code and does not try again after a failure,
so a launch without a connection never finishes loading: after 15 seconds the
app says so, and **Try again** restarts its code (`reloadAppAsync`). A
cancelled or failed Face ID check shows a locked screen with **Unlock**.

The Agents route relies on its root scroll view's automatic iOS content inset.
Keep top and bottom content padding independent of safe-area values so the
notch and home-indicator insets are not applied twice. Its attention-first
cockpit renders static Working status marks and reconciles the bounded gateway
summary on pull-to-refresh; completed and recoverable stale threads stay
reachable through the contract-bounded Recent group without an additional UI
cap that could hide older summary rows.

The new-agent composer asks for a project before it can submit. Available
projects come from the current validated runtime summary. If none is available,
including when the list contains only stale or missing rows,
the phone-first empty state can create a scratch project or import a GitHub
repository through `POST /api/coding-agents/projects`, then refreshes the runtime
summary and selects the returned canonical project id. The project form,
repository URL, runtime summary, and mutation response are transient and must not be written to
AsyncStorage. An explicit stale project route stays unselected rather than
falling back to an unrelated project.

## Terminal Validation

The mobile terminal path should be checked at three layers:

```bash
bun run test tests/gateway/terminal-ws.test.ts
pnpm --dir apps/mobile exec jest --runInBand __tests__/requests-terminals.test.ts __tests__/use-computer-terminals.test.tsx __tests__/terminal-client.test.ts __tests__/terminal-state.test.ts __tests__/terminal-screen.test.tsx __tests__/live-terminal-session.test.tsx __tests__/terminal-surface.test.tsx __tests__/TerminalControlBar.test.tsx
bun run test tests/shell/terminal-app-component.test.tsx
```

Manual terminal checks on a phone:

1. Open the Terminal tab and confirm the computer's sessions are listed.
2. Create a new session and confirm the prompt is visible as soon as it opens.
3. Run `pwd`, then `tput cols; tput lines`, and confirm a long command wraps at
   the edge of the screen instead of running off it.
4. Use Tab, Escape, arrows, Control and paste. Open the keyboard and the
   expanded key rows and confirm `tput lines` follows the smaller surface.
5. Leave and reopen Terminal, then continue the running session.
6. Rename a session to a name with spaces, and delete one.
7. End a session and confirm it moves to Closed sessions and opens as ended.

## Coding-Agent Project Workspace Validation

Automated mobile checks cover the gateway-projected project/task/conversation model and both project views:

```bash
pnpm --dir apps/mobile exec jest --runInBand __tests__/agent-workspace-state.test.ts __tests__/agent-project-workspace-screen.test.tsx __tests__/agent-project-route.test.tsx __tests__/agent-project-board-route.test.tsx __tests__/agent-thread-screen.test.tsx
pnpm --dir apps/mobile exec tsc --noEmit
pnpm --dir apps/mobile run lint
```

Manual checks in the SDK 58 dev client:

1. Open Agents, select a project, and confirm its project-level chats and task groups come from the live gateway projection.
2. Open two different conversations attached to one task and confirm each route retains its exact project, task, and thread identity.
3. Send a follow-up and confirm it stays in the current conversation; retry a busy response without creating a replacement thread.
4. Switch between Conversation and Kanban and confirm the selected project/task/thread stays stable.
5. Confirm Kanban uses To do, Running, Waiting, Blocked, and Complete sections; archived tasks stay hidden and mixed thread states do not move a task.
6. Check the phone layout in portrait and landscape, then verify the wrapped board at tablet width.
7. Background and reopen the app, reconnect the gateway, and confirm stale references reconcile to the live project workspace.

## Native Mobile App Preview Navigation

Installed Apps open a remote web runtime in Native Mobile. The default preview
allows top-level navigation only within the current app's origin and `/apps/<slug>` path
(including the selected `/vm/<handle>` prefix when present). The initial session
URL may redirect to the same app without its query token; trailing slashes, app
routes, and hashes continue to work. Sibling Apps, same-origin system pages,
external web links, custom URL schemes, malformed URLs, and new-window requests
are blocked. A generic notice lets the owner continue using the existing preview.

`AppRuntimeFrame` deliberately routes all URL schemes through its own navigation
callback. In react-native-webview 13.16.1, a narrow `originWhitelist` can otherwise
open a rejected URL through `Linking` without consulting that callback. New-window
requests use the separate `onOpenWindow` path; Native Mobile does not open them.
The initial source is also validated because Android skips the callback for its
first load. iOS iframe navigations (`isTopFrame: false`) are left to the WebView;
they neither open the native browser nor change the top-level blocked-link
notice. This preserves embedded documents, including `about:blank`, without
claiming to filter their content or network access. Only a host-supplied
`canOpenExternalUrl` callback can authorize a
normal navigation to a reviewed cross-origin HTTP(S) destination; the installed
App preview does not supply one. Such authorization needs its own purpose,
privacy, and storefront review and does not grant a payment entitlement.

This change contains navigation requests surfaced by the WebView. It does not
filter network subresources, sandbox generated code, or establish complete
redirect, consent, moderation, or payment compliance. Native Mobile now supplies
an injected app capability/AI/database bridge scoped to the launched app and
document. Owner tokens stay in the native host; navigation and teardown abort
pending calls. Replies are bounded while streaming. Database `schema()` and
`onChange()` match Electron's local successful-write notifications; these are not
subscriptions to external database changes. See
[connected app capabilities](app-capabilities.md) for grants and transport limits.
WebView platform limitations and the actual signed build still need device
verification under [ENG-89](https://linear.app/matrix-os/issue/ENG-89) and the
App Gallery journey gate under [ENG-157](https://linear.app/matrix-os/issue/ENG-157).
The website documentation PR for Apps and Matrix App Gallery must retain these
Native Mobile limitations.

Focused checks:

```bash
pnpm --dir apps/mobile exec jest --runInBand __tests__/app-runtime-navigation.test.ts __tests__/app-runtime-frame.test.tsx __tests__/app-preview-screen.test.tsx
```

On the release candidate, verify the session-token redirect, app save/reopen,
SPA/hash navigation, reload, an external redirect, a same-origin system link,
another App's link, and `target="_blank"`/`window.open`. Confirm no browser or
native app opens implicitly, blocked-link copy contains no raw URL, and both
Continue in app and reopening another App recover normally. Record iOS and
Android results separately; unit tests do not replace that evidence.

## Native Mobile Chat Attachments

The composer's "+" opens the "Add to message" sheet (`ComposerAddControl`):
Photos, Files, and the selected model's skills and commands. Spec:
`specs/555-mobile-chat-attachments/spec.md`.

- Photos come from `expo-image-picker` (the system picker, which needs no
  library permission). Files come from `File.pickFileAsync` in
  `expo-file-system`. Both are opened over the sheet, which closes once
  something has been chosen: a second sheet cannot be opened safely while the
  first is on its way out.
- A photo that is larger than 2048 pixels on its longer side, larger than 5 MB,
  or not JPEG, PNG, WebP or GIF is scaled and saved as JPEG with
  `expo-image-manipulator` before it is attached (`lib/chat-attachment-picker.ts`).
- A picture is attached under a name that ends like its type (`attachmentName`).
  Some photo libraries name a photo without an ending, and the computer and the
  app both tell a picture by the ending of its name, so without it the photo
  would be shown as a file once the phone's copy is gone.
- What can be attached follows `supports.attachments` of the selected model's
  engine (`supportedAttachmentKinds`). Matrix AI's own route lists none today,
  so pick Claude Code or Codex to try a send. After a change to a model that
  does not read a waiting attachment, Send is off and the composer says why.
- A project's "+" is off while its first message is on its way
  (`canAddAttachments`). The project screen is left for the new chat once the
  message is in, so what a library opened meanwhile handed back would have no
  composer to go to. The Chats tab stays on screen through the same moment, so
  there such attachments go to the chat the message creates.
- Sending uploads each attachment with `PUT /api/files/blob` into
  `temporary/desktop-chat/` on the computer and names it in the turn with an
  `attachment_reference` part, the same contract the web composer uses. The
  computer clears that folder by itself.
- An attachment always has the same place there and is never written over. One
  found already in place (`409 file_exists`) came from an earlier try at the
  same message, which the computer may have admitted, so it is used as it is
  and never removed. Only uploads the current send created are removed when it
  fails before asking for a turn.

Focused checks:

```bash
pnpm --dir apps/mobile exec jest --runInBand __tests__/chat-attachments.test.ts __tests__/chat-attachment-picker.test.ts __tests__/requests-chat-attachments.test.ts __tests__/use-chat-composer-attachments.test.tsx __tests__/composer-add-control.test.tsx __tests__/message-attachments.test.tsx __tests__/chat-photo-after-restart.test.tsx
```

`lib/canonical-chat-transcript.ts` is also loaded by the repository's own
tests, where `@/` is the web shell and not this app. Import what it needs by
relative path, and run these after changing it or `lib/chat-attachments.ts`:

```bash
pnpm exec vitest run tests/desktop/chat-subagent-parity.test.ts tests/desktop/chat-tool-output-parity.test.ts tests/shell/canonical-chat-approval-details.test.tsx tests/shell/canonical-chat-approval-parity.test.ts tests/shell/canonical-chat-input-parity.test.ts tests/shell/canonical-chat-terminal-parity.test.ts
```

On a simulator, `xcrun simctl addmedia <udid> <image>` adds a photo to the
library, and a file copied into the simulator's
`group.com.apple.FileProvider.LocalStorage` app group, under
`File Provider Storage/`, shows in the file browser under On My iPhone. The
simulator has no camera. On a device, check a photo straight from the camera
roll (HEIC, 24 megapixels or more), a PDF from iCloud Drive, a send on mobile
data, and the same on Android, whose file browser hands over `content://`
addresses.

## Full Mobile Readiness Gates

Use these before handing the branch to a real-device tester:

```bash
pnpm --dir apps/mobile exec jest --runInBand
pnpm --dir apps/mobile exec tsc --noEmit
bun run test tests/shell/terminal-app-component.test.tsx tests/shell/mobile-shell.test.tsx tests/shell/mobile-canvas.test.tsx tests/shell/user-button-hydration.test.tsx tests/shell/app-launch.test.ts tests/shell/app-viewer-slug.test.ts
pnpm --dir shell exec tsc --noEmit
bun run test tests/gateway/terminal-ws.test.ts
bun run typecheck
bun run check:patterns
git diff --check
```

`bun run test` is still the broad root gate, but unrelated platform/integration flakes are recorded in `specs/075-mobile-shell/quickstart.md` when they block a clean root run.

## Real Device Checklist

- Hard refresh/reopen after onboarding and confirm Apps, not Minesweeper or Canvas, is first.
- Open built-ins from Apps: Terminal, Chat, Files, Whiteboard/Canvas, Notes, Tasks, and at least one game.
- Confirm each app is full screen and Home returns to Apps.
- Confirm Continue restores the last app where possible.
- Confirm unavailable apps show a generic fallback, not raw gateway or filesystem errors.
- Confirm Terminal path, prompt/cursor, command input, and touch controls are visible in portrait and landscape.

## Coding-Agent SDK 58 Device Smoke

Use this checklist before broad rollout of mobile coding-agent shell changes, and
whenever a release touches Agents workspace routing, terminal handoff, review
details, previews, approvals, user input, push routing, or mobile persistence.
Keep all evidence public-safe: do not paste bearer tokens, provider credentials,
private hostnames, VPS IPs, raw provider output, terminal output, transcripts,
file contents, diffs, approval payloads, launch tokens, or customer identifiers.

### Automated Preflight

Run the focused mobile coding-agent checks first:

```bash
pnpm --dir apps/mobile exec jest --runInBand __tests__/agents-screen.test.tsx __tests__/agent-thread-screen.test.tsx __tests__/agents-preview-screen.test.tsx __tests__/agent-workspace-state.test.ts __tests__/gateway-client.test.ts __tests__/push.test.ts
pnpm --dir apps/mobile exec tsc --noEmit
pnpm --dir apps/mobile run lint
```

If the slice touches terminal routing or terminal persistence, also run:

```bash
pnpm --dir apps/mobile exec jest --runInBand __tests__/terminal-client.test.ts __tests__/terminal-state.test.ts __tests__/terminal-screen.test.tsx __tests__/TerminalControlBar.test.tsx
```

If the slice touches shared contracts, gateway read models, or shell runtime
summary behavior, run the matching gateway or contract tests listed in
`docs/dev/coding-agent-shells.md` before moving to a phone.

### Runtime Preflight

1. Start a Matrix runtime that has coding-agent shell capabilities enabled.
2. Validate the authenticated `/api/coding-agents/summary` runtime summary
   using the runtime smoke command documented by the stack under test. Require
   the mobile workspace capability and any capability changed by the slice.
3. If the validation requires a running thread, create it from a disposable test
   workspace first, then run the helper with the thread-snapshot assertion.
4. Confirm failures are generic and recovery-oriented. Do not capture provider
   raw errors, internal paths, private hostnames, or terminal output as evidence.

### Phone Flow

1. Launch the Expo SDK 58 dev client using the instructions above, then sign in
   and select the intended Matrix computer.
2. Confirm Chat, Mission Control, Terminal, Apps, and Settings still open from
   the mobile shell.
3. Open Apps, then open Agents. Confirm provider status, recent work, attention
   threads, terminal summaries, and preview summaries hydrate from the gateway
   without raw errors.
4. Open a thread detail from Recent Work. Confirm the bounded timeline, newest
   approval or input request, review links, and terminal references render from
   the gateway snapshot.
5. If using a disposable run, submit one approval decision or user-input answer
   and confirm duplicate taps stay disabled while the request is in flight.
   Confirm failure copy remains generic.
6. Use a bound terminal action from Agents or thread detail. Confirm it opens the
   existing Terminal tab and attaches to the canonical Matrix terminal session;
   leaving Terminal must not end the underlying process.
7. Open review, file, and preview routes from the thread or summary. Confirm
   large or unavailable review data shows partial/recoverable UI, file content
   reloads from the gateway, and preview failures stay generic.
8. If push credentials are available on the test device, tap an attention
   notification and confirm it opens the matching Agents route. If a live push
   is not practical, rely on the mobile push tests and record that manual push
   tap routing was deferred.
9. Toggle the phone offline, keep the Agents workspace visible, and confirm the
   shell shows a reconnecting or offline state while preserving the last
   hydrated bounded summary. Reconnect and refresh the thread.
10. Fully close and reopen the app. Confirm only bounded UI references restore,
    such as selected thread, review, preview, or terminal IDs. Thread snapshots,
    transcripts, terminal output, file contents, diffs, approval payloads,
    credentials, and launch tokens must reload from the gateway or remain absent.
11. Recheck Chat, Mission Control, Terminal, Apps, and Settings after the Agents
    pass.

### Evidence To Record

- Branch name, commit, device OS version, and whether the dev client was rebuilt
  or only Metro was reloaded.
- Exact automated commands and pass/fail results.
- Runtime preflight result with sanitized capability names and counts only.
- Manual phone-flow pass/fail notes with screenshots only when they do not show
  secrets, raw terminal output, file contents, diffs, or private infrastructure
  details.
- Any deferred manual step with the reason and the automated test that still
  covers the behavior.

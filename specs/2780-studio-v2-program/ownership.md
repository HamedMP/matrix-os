# 2780 Studio v2: path ownership

Status: reconciled 2026-12-07. Every path has one owner. The owner is the only workstream that may change behaviour in it. Anyone else makes single-line additive edits (a mount, an export, a registry line, a new optional field), named in their PR body and reviewed by the owner. "Coordinator" means the program coordinator owns the file and every workstream edits it additively.

The more specific row wins (for example `packages/gateway/src/chat/local-import/**` beats `packages/gateway/src/chat/**`).

## Overlaps found and how they were resolved

| Path | Claimed by | Owner now | The other side |
|---|---|---|---|
| `packages/gateway/src/terminal-agent/**` | WS-1 (edits `status-source.ts`, `events.ts`), WS-4 (six files, "coordinator to confirm") | **WS-4** owns the directory, except `terminal-agent/{status-source,events}.ts` and new spawn-primitive files from layer X, which are **WS-1** | answers 2782 Q7 and 2772 X |
| `packages/gateway/src/shell/agent-session-bridge-cli.ts`, `agent-session-bridges.ts` | WS-1 (`shell/**`), WS-4 | **WS-4** | WS-1 keeps the rest of `gateway/src/shell/**` |
| `packages/sync-client/src/cli/commands/spawn.ts` and the agent CLI verbs | WS-2 (`spawn.ts`, generated commands), WS-4 (`{spawn,agents,inbox,review,shell-orchestration}.ts`) | **WS-2** owns all of `packages/sync-client/src/cli/**` | WS-4 supplies operations and `CLI_MAP` rows (2773 plan "conflicts"); `matrix shell spawn` is a one-release alias of `matrix spawn` |
| `packages/client/src/*.ts` vs domain files placed at the top level (`team.ts`, `org-apps.ts`, `fleet.ts`, `voice.ts`, `speech.ts`, `voice-conformance.ts`, `namespaces/messaging.ts`, `modules/*.ts`, `resources/terminals.ts`) | WS-2 and WS-1/11/13/14/16 | **WS-2** owns top-level `src/*.ts`; each domain moves to `packages/client/src/<domain>/**`: `terminals/` (WS-1), `team/`, `org-apps/`, `fleet/` (WS-11), `voice/`, `speech/` (WS-14), `messaging/` (WS-13), `growth/`, `run-shares/`, `imports/`, `admin/` (WS-16) | 2772, 2789 plan paths updated; WS-13/14/16 move theirs at their first SDK layer |
| `packages/platform/src/auth-page-free-plan.ts` | WS-15 plan said WS-16 owns it; WS-16 plan said WS-15 owns it | **WS-15** (hosts `FreeOfferSlot`) | WS-16 adds one `WaitlistCard` mount line |
| `packages/platform/src/free-tier/funded-policy.ts` | WS-15 (`free-tier/**`), WS-16 ("if Q0") | **WS-16** (credit policy) | Q0 resolved for WS-16: 2792 LC-5 already gives 81.1–81.3 to WS-16 |
| Waitlist, holds, 81.3 admin capacity, `matrix_waitlist_*` events | WS-15 LC-5 (older draft), WS-16 | **WS-16** | WS-15 keeps `FreeOfferSlot`, free admission, attribution (`lifecycle_signup_attributed`) |
| `shell/src/components/settings/sections/ChannelsSection.tsx`, `settings/ChannelCard.tsx` | WS-15 (Settings sections; "delete if unregistered"), WS-13 | **WS-13** (deletes them in 2795 D5) | WS-15 owns `SecuritySection` and the rest |
| `apps/mobile/app/settings-detail/{billing,delete-account}.tsx` | WS-15 (B6, C4), WS-17 (`apps/mobile/**`) | **WS-15** for these two files only | WS-17 owns every other `apps/mobile/**` path and only links to these screens |
| `packages/gateway/src/chat/local-import/**`, `packages/contracts/src/local-chat-import/**` | WS-5 (`gateway/src/chat/**`), WS-16 | **WS-16** | WS-5 keeps `canonical-projection.ts` exports stable |
| `desktop/src/renderer/src/features/chat/DesktopSpeechInputControl.tsx` | WS-5 (`features/chat/**`), WS-14 | **WS-14** | |
| `shell/src/components/file-browser/{XpExplorer,xp-icons}.tsx`, `shell/src/components/desktop/XpDesktopIcons.tsx` | WS-9 (directories), WS-2 (moves/deletes skins) | **WS-2** until 2773 B3/B4 delete them | WS-9 owns the rest of those directories |
| `shell/src/components/Desktop.tsx`, `shell/src/components/canvas/CanvasWindow.tsx` | WS-9 (`canvas/**`), shared mounts from WS-2, WS-4, WS-6, WS-7, WS-12 | **WS-9** | new built-ins go through `registerBuiltinSurface` in `ws9-builtins.tsx`; WS-2's view-host line and WS-4's `__agents__` case are one line each |
| Slack "store only messages sent to Matrix" | WS-7 7D-L1, WS-13 A1 | **WS-13** owns the Slack transport (`gateway/src/slack/**`); **WS-7** owns the brain store side (`gateway/src/company-brain/**`, `captureMatrixMessage`) | complementary; WS-13 A moves to Wave 1 so 7D-L1 has its transport |
| `packages/ui/src/getting-started-*` (pill, progress) | WS-3 (retire in Studio, Q3), WS-16 (delete after `growth-first-agent` 100%) | **WS-16** | WS-3 hides it in Studio only through the flag |
| Onboarding widget UI | WS-14 (moves drag code), WS-15 (renders first-run screens in the overlay), WS-16 (deletes the old first-run flow) | **WS-16** | WS-14 owns the extracted `packages/ui/src/matrix-agent/placement.ts`; deletion waits for the shared decision (open question) |
| `packages/gateway/src/onboarding/**` | WS-7 (Her onboarding, deletes `company-brain-readiness`), WS-14 (`gemini-live.ts` contract step) | **WS-7**, except `onboarding/gemini-live.ts`, which is **WS-14** | |
| `packages/sync-client/src/auth/oauth.ts` | WS-2 (CLI auth), WS-15 (additive `denied` status) | **WS-2** | WS-15 additive |
| `shell/src/components/settings/sections/IntegrationsSection.tsx` | unowned; WS-15 removes two MCP mount lines | **WS-8** (integrations content) | WS-15 additive removal in D4 |
| `packages/ui/src/agents-providers/**` | unowned; WS-6 C4 copy edit | **WS-15** (Agents & providers settings) | WS-6 additive copy change |
| Theme gallery component name | WS-1 `terminal-appearance/ThemeGallery.tsx`, WS-2 `theme-gallery/ThemeGallery` | both keep their paths; WS-1's is renamed `TerminalThemeGallery` | |
| `system/theme.json` writer | WS-2 (`themes.apply`), WS-15 (Appearance) | **WS-2** single writer | WS-15 adds fields through a WS-2 contract PR (already agreed in 2792 LC-13) |
| Perf harness `tests/perf/harness/**` | WS-5 and WS-9 expected someone else to build it | **WS-3** (built in A2, Wave 0) | each WS owns `tests/perf/<ws>/**` |
| Electron global-shortcut registry | WS-7 expected WS-9; WS-9 proposed WS-14 | **WS-14** (`desktop/src/main/speech/global-shortcuts.ts`) | WS-7 and WS-9 register one line each |

## Owner by path

### Coordinator (shared, additive-only for everyone)

| Path | Notes |
|---|---|
| `packages/contracts/src/index.ts`, `packages/contracts/package.json` | subpath exports; one line per WS |
| `packages/contracts/src/app-os/{operations,scopes,protocol}.ts` | edited only through the WS-2 contract PR the coordinator owns |
| `packages/client/src/index.ts`, `packages/client/package.json` (exports) | WS-2 owns the package; one export line per domain |
| `packages/ui/src/index.ts`, `packages/ui/package.json`, `packages/brand/src/index.ts`, `packages/brand/package.json` | subpath exports |
| `packages/gateway/src/server.ts` (1,970 lines; budget 2,000) | one mount line per WS; the coordinator checks the line budget before each merge and moves mounts into startup composers when needed |
| `packages/gateway/src/server/route-inventory.ts`, `packages/gateway/src/auth.ts` (`WS_QUERY_TOKEN_PATHS`) | |
| `packages/gateway/src/notifications/**` (`schema.ts`, `events-schema.ts`) | migration versions reserved in order: WS-4 (source `agents`), WS-17 (push decoration), WS-13 (channel delivery); a WS takes the next reserved number only |
| `packages/platform/src/{main.ts,platform-startup.ts,db.ts,shutdown-platform-app.ts}`, `packages/platform/src/database/migrate.ts`, `packages/platform/src/feature-flags/server-flags.ts` | |
| `packages/kernel/src/ipc-server.ts` | owned by WS-5 for the memory tools; WS-4 and WS-7 add one spread each |
| `desktop/src/main/index.ts`, `desktop/src/shared/ipc-contract.ts`, `desktop/src/main/persistence/local-store.ts`, `desktop/src/preload/index.ts` | |
| `shell/src/app/globals.css`, `desktop/src/renderer/src/design/index.css` | one `@source` line per UI package |
| `scripts/build-host-bundle.sh`, `scripts/review/check-patterns.sh`, `.github/workflows/ci.yml` ("CI Results" `needs`) | |
| `scripts/install-{agent,hermes}-matrix-skills.sh`, `tests/platform/matrix-agent-skills-sync.test.ts` | |
| `home/.template-manifest.json` | |
| `AGENTS.md` | one line per WS |
| `packages/platform/src/account-deletion/{adapters,cleanup-data}.ts` | erasure hooks from WS-13, WS-14, WS-16; WS-15 owns `account-deletion/{page,export}.ts` |
| `specs/2780-studio-v2-program/**` | |

### WS-1 Terminal engine (2772)

`packages/terminal-runtime/**`, `packages/herdr-core-client/**`, `packages/terminal-themes/**`; `packages/contracts/src/{terminal-themes,terminal-appearance,terminal-search,terminal-engine,herdr-direct}.ts`; `packages/client/src/terminals/**`; `packages/gateway/src/{terminal,herdr,terminal-appearance,terminal-search}/**`, `packages/gateway/src/shell/**` (except the two WS-4 files), `packages/gateway/src/terminal-*.ts`, `packages/gateway/src/terminal-agent/{status-source,events}.ts`, `packages/gateway/src/server/{terminal-ws-routes,shell-terminal-routes}.ts`, `packages/gateway/src/{user-systemd-zellij-runtime,zellij-runtime,legacy-session-stop}.ts`; `packages/platform/src/herdr-direct-route.ts`; `desktop/src/main/{local-terminals,terminal-themes,herdr-direct}/**`, `desktop/src/renderer/src/features/terminal/**`, `desktop/src/renderer/src/lib/terminal/**`, `desktop/src/renderer/src/stores/terminal-appearance.ts`; `shell/src/components/terminal/**`, `shell/src/stores/terminal-{settings,defaults}.ts`; `packages/ui/src/{terminal,terminal-appearance,terminal-search,terminal-engine}/**`; `distro/customer-vps/systemd-user/{matrix-herdr-core.service,matrix-zellij@.service,matrix-terminal.slice}`, `distro/customer-vps/systemd/matrix-terminal-runtime.service`, `distro/customer-vps/host-bin/{matrix-status,matrix-terminal-seed}`; `scripts/host-bundle/herdr-core-artifact.mjs`, `scripts/build-terminal-generation.mjs`, `scripts/bench/terminal-*.ts`, `scripts/smoke-zellij-*`, `scripts/smoke-herdr-core.mjs`, `.github/workflows/terminal-perf.yml`; tests listed in 2772 plan "Ownership".

### WS-2 Client SDK, API, views, themes (2773)

`packages/client/{package.json,tsconfig.json,openapi/**,bench/**}`, `packages/client/src/*.ts`; `packages/contracts/src/public-api/**` (incl. new `flags.ts`), `packages/contracts/src/{view-registry,theme-file,cli-map}.ts`; `packages/gateway/src/{public-api,views,themes}/**`; `packages/gateway/src/app-runtime/manifest-schema.ts`; `packages/platform/src/{api-tokens,public-api}/**`, `packages/platform/src/{mcp-routes,mcp-runtime-context}.ts`; `packages/sync-client/src/mcp/**`, `packages/sync-client/src/cli/**` (except WS-16's `commands/local-chat-{import,discover}.ts`), `packages/sync-client/src/auth/oauth.ts`; `packages/ui/src/{connect-agent,views-plugins,view-picker,theme-gallery,mcp-settings}/**`, `packages/ui/src/views/{xp-classic,win11}/**`; `shell/src/lib/os-bridge.ts`, `home/apps/_shared/matrix-os.d.ts`; `scripts/review/{check-view-imports.mjs,view-import-baseline.json}`, `scripts/gen-openapi.mjs`; `examples/views/agents-first/**`, `skills/matrix/build-matrix-view/**`; `packages/cli/**` (deleted in A6); the shell skin files listed in 2773 plan (taskbar, window chrome, `XpExplorer`, `xp-icons`, `os-session/**`, `XpDesktopIcons`, `DesignPicker`, `useTheme`) until they are deleted; tests in 2773 plan.

### WS-3 Studio shell (2781)

`packages/brand/src/studio/**`, `packages/brand/scripts/sync-studio-tokens.mjs`; `packages/contracts/src/studio/**`; `packages/ui/src/studio/**`; `packages/gateway/src/studio/**`; `desktop/src/renderer/src/features/{studio,first-run}/**`, `desktop/src/renderer/src/stores/studio/**`, `desktop/src/main/first-run/**`; `shell/src/components/studio/**`, `shell/src/stores/studio/**`; `shell/src/stores/desktop-mode.ts`, `desktop/src/renderer/src/stores/native-desktop-mode.ts`; `desktop/src/renderer/src/features/runtime/RuntimeComputerMenu.tsx` (deleted in B5), `desktop/src/renderer/src/features/terminal-window/**` (deleted in C5, with WS-1's ack for WS-1 tests); `tests/studio/**`, `tests/e2e/studio/**`, `tests/perf/studio/**`, `tests/perf/harness/**`.

For [D66](interfaces.md), WS-3 is the sole rail feature producer, including the platform preference migration, writer and post-commit event. WS-2 owns shared platform call and stream dispatch, root SDK routing, authenticated platform transports, domain index and generated OpenAPI. WS-3 owns both host UIs and their joint acceptance with WS-2.

### WS-4 Agents (2782)

`packages/contracts/src/agents-orchestration/**`; `packages/gateway/src/agents/**`, `packages/gateway/src/server/agents-routes.ts`, `packages/gateway/src/terminal-agent/**` (except WS-1's two files), `packages/gateway/src/shell/agent-session-bridge{-cli,s}.ts`; `packages/client/src/agents/**`; `packages/ui/src/agents/**`; `desktop/src/renderer/src/features/agents/**`; `shell/src/components/agents/**`; `packages/kernel/src/tools/{agent-orchestration,terminal-agents}.ts`; `skills/matrix/matrix-agents/**`; `tests/{gateway,ui,contracts,client,e2e,perf}/agents/**`, `tests/fixtures/agents/**`.

### WS-5 Chat and memory (2783)

`packages/contracts/src/{chat-branching,chat-master,memory,messaging-origin}.ts` (`messaging-origin.ts` lands through the WS-2 contract PR for WS-13); `packages/gateway/src/chat/**` (except `local-import/**`), `packages/gateway/src/memory/**`, `packages/gateway/src/server/{memory-routes,collaboration-chat-routes}.ts`; `packages/client/src/{chat,memory}/**`; `packages/ui/src/{chat,memory,archive}/**`; `shell/src/components/{chat,memory}/**`; `desktop/src/renderer/src/features/{chat,memory}/**` (except `DesktopSpeechInputControl.tsx`); `packages/kernel/src/memory-port.ts`, `packages/kernel/src/{memory,memory-search,prompt,ipc-server}.ts`; `tests/e2e/studio-v2/{chat,memory,archive}-*`, `tests/perf/{chat,memory}/**`, `tests/spikes/2783-*`.

### WS-6 Rabbits (2784)

`packages/contracts/src/rabbits/**`, `packages/contracts/src/bots/**` (additive until #3615 lands); `packages/gateway/src/rabbits/**`, `packages/gateway/src/startup/rabbits.ts`, `packages/gateway/src/bots/**` (additive until #3615 lands); `packages/bot-runtime/**`; `packages/client/src/rabbits/**`; `packages/ui/src/{rabbits,chat-agents}/**`; `packages/brand/src/mascot/**`, `packages/brand/assets/mascot/**`; `desktop/src/renderer/src/features/rabbits/**`; `shell/src/components/rabbits/**`; `packages/platform/src/rabbit-hooks/**`; tests in 2784 plan.

### WS-7 Brain (2785)

`packages/contracts/src/brain/**`; `packages/gateway/src/{brain,company-brain}/**`, `packages/gateway/src/startup/brain.ts`, `packages/gateway/src/onboarding/**` (except `gemini-live.ts`); `packages/client/src/brain/**`; `packages/ui/src/{brain,brain-onboarding,company-brain}/**`; `packages/platform/src/brain-mcp/**`; `desktop/src/main/brain/**`, `desktop/src/renderer/src/features/brain/**`; `shell/src/components/brain/**`; `home/apps/{subscriptions,people,events,birthdays,chores,todo}/**`, `home/system/icons/{brain,subscriptions,people,events,birthdays,chores,todo}.{svg,png}`; `tests/{contracts,gateway,ui,e2e,perf}/brain/**`.

### WS-8 Matrix Store (2786)

`packages/contracts/src/store/**`; `packages/platform/src/store/**`, `packages/platform/src/database/migrations/matrix-store.ts`; `packages/gateway/src/store/**`, `packages/gateway/src/app-gallery/{routes,service,owner-index}.ts`, `packages/gateway/src/app-runtime/{install-flow,distribution-policy,ack-store}.ts`; `packages/client/src/store/**`; `packages/ui/src/store/**`; `shell/src/components/store/**`, `shell/src/components/settings/sections/IntegrationsSection.tsx`; `desktop/src/renderer/src/features/store/**`; `home/apps/app-gallery/**`, `home/system/icons/store/**`; `docs/store/**`; `tests/{platform,gateway,ui,e2e}/store/**`.

### WS-9 Desktop, Files, Browser (2787)

WS-9 owns the trusted Electron subscription transport change in `desktop/src/main/auth/header-injection.ts` and its coverage in `tests/desktop/header-injection.test.ts` (D57, ENG-758). WS-2 owns the SDK subscription and signed-in two-client verification. WS-9 also owns the trusted renderer’s gateway-icon CSP in the same file and test suite (D59). WS-8 owns Store recapture.

`packages/contracts/src/{desktop-extras,desktop-events,files-api,file-jobs,routed-browser,browser-library,os-view}.ts`; `packages/client/src/{desktop,files,browser}/**`; `packages/gateway/src/{os-view-state,files,file-jobs,file-transfer,browser-route,browser-library,apps-created}/**`, `packages/gateway/src/{file-*,files-tree,file-search,trash,git-versioning}.ts`, `packages/gateway/src/server/{file-routes,ws9-routes}.ts`; `packages/platform/src/computer-gateway-origin.ts`; `packages/ui/src/{desktop,files,browser,browser-app}/**`; `desktop/src/renderer/src/features/{desktop-shell,files,browser}/**`, `desktop/src/main/browser-router/**`, `desktop/src/main/files/{local-files-provider,transfer-relay}.ts`, `desktop/src/main/embeds/browser-*.ts`, `desktop/src/main/ws9-main.ts`, `desktop/src/shared/ws9-ipc-contract.ts`, `desktop/src/preload/browser-annotate.ts`; `shell/src/components/{desktop,file-browser,canvas,preview-window,launchpad,browser-app}/**` (except WS-2's skin files), `shell/src/components/{Desktop,AppViewer,RemoteBrowserView,BrowserLabView}.tsx`; `tests/*/ws9-*`, `tests/{e2e,perf}/ws9/**`.

### WS-10 Office, Mail, Calendar (2788)

`home/apps/{docs,sheets,calendar,mail}/**`, `home/apps/_shared/{office-ui,office-accounts,office-engine}/**`, `home/apps/_shared/ensure-office-engine.mjs`; `packages/office/**`; `packages/gateway/src/office/**`, `packages/gateway/src/integrations/{office-actions,google-calendar-scheduling,gmail-compose,gmail-mime,microsoft-mail-reads,microsoft-mail-writes,microsoft-mail-shared,microsoft-calendar-scheduling}.ts` (WS-16 co-reviews the Gmail files); `packages/contracts/src/{office-documents,office-open-with,office-home,ask-about}.ts`; `packages/client/src/office/**`; `home/system/icons/v3-{docs,sheets,mail,calendar}.png`; `tests/default-apps/{docs,sheets,mail,calendar,office-ui,office-accounts}/**`, `tests/{office,gateway/office,e2e/office}/**`.

### WS-11 Team, org, sharing (2789)

`packages/contracts/src/{team-org,org-apps,fleet,organization-management}.ts` (`organization-billing.ts` deleted); `packages/platform/src/{organizations,team,org-apps,fde-fleet}/**`; `packages/gateway/src/collaboration/collaborative-app-*.ts`, `packages/gateway/src/{org-apps,connectors}/**`; `packages/client/src/{team,org-apps,fleet}/**`; `packages/ui/src/{team,org-apps,fleet,share,organization-management}/**`; `shell/src/app/join/[code]/page.tsx`, `shell/src/app/a/[appRef]/page.tsx`, `shell/src/components/organization/**` (deleted), `desktop/src/renderer/src/features/organization/**` (deleted); tests in 2789 plan. Also shepherds the ENG-623 fleet-admin stack (#3900–#3903, #3936) unchanged. WS-11 also owns the launcher copy in `packages/ui/src/collaboration/SharedAppDirectoryNotice.tsx` and its text expectations (D64).

### WS-12 Discover (2790)

`packages/contracts/src/discovery/**`; `packages/gateway/src/discovery/**`, `packages/gateway/src/startup/discovery.ts`; `packages/platform/src/discovery/**`; `packages/ui/src/discovery/**`; `desktop/src/main/discovery-capture/**`, `desktop/src/renderer/src/features/discovery/**`; `shell/src/app/{talk,q}/**`, `shell/src/components/discovery/**`; `tests/*/discovery/**`.

### WS-13 Messaging (2795)

`packages/platform/src/{slack,whatsapp,telegram,messaging-rabbit,messaging-bridge}/**`, `packages/platform/src/{slack-home-transport,slack-startup}.ts`, `packages/platform/src/database/migrations/{whatsapp,messaging-v2}.ts`; `packages/gateway/src/{slack,messages,messaging-rabbit}/**`, `packages/gateway/src/channels/{telegram,telegram-stream,format,types}.ts`, `packages/gateway/src/startup/{slack-bridge,slack-company,slack-owner,slack-owner-client,messaging-rabbit}.ts`; `packages/contracts/src/{messaging-v2,messaging-settings,messaging-bridge,slack-bridge}.ts`; `packages/client/src/messaging/**`; `packages/ui/src/messaging/**`; `shell/src/components/settings/sections/{MessagingSection,ChannelsSection}.tsx`, `shell/src/components/settings/ChannelCard.tsx`, `shell/src/app/{slack,approve}/**`, `shell/src/components/auth/SlackOAuthCompletion.tsx`, `shell/src/lib/slack-oauth-completion.ts`, the messaging-bridge `ChatInbox.tsx` (ENG-755 moves here); `desktop/src/renderer/src/features/settings/sections/MessagingSection.tsx`; `distro/messaging-bridge-host/**`; `home/apps/messages/**` (deleted); `scripts/messaging/**`; messaging tests.

### WS-14 Voice and overlay (2791)

`packages/contracts/src/{voice-session,voice-preferences,speech-live,speech}.ts`; `packages/gateway/src/{voice,speech}/**`, `packages/gateway/src/vocal/**` (deleted), `packages/gateway/src/server/voice-ws-routes.ts` (except the `/ws/onboarding` block, WS-7), `packages/gateway/src/onboarding/gemini-live.ts`; `packages/platform/src/speech/**`, `packages/platform/src/database/migrations/speech-live.ts`, `packages/platform/src/{gemini-live-proxy,voice-env,voice-provisioner}.ts` (deleted); `packages/client/src/{voice,speech}/**`; `packages/ui/src/{speech,voice,matrix-agent,voice-settings}/**`; `desktop/src/main/speech/**` (incl. the global-shortcut registry), `desktop/src/renderer/src/features/{voice,matrix-agent}/**`, `desktop/src/renderer/src/features/chat/DesktopSpeechInputControl.tsx`; `shell/src/components/{voice,matrix-agent}/**`, `shell/src/lib/platform-speech-{client,recorder}.ts` and the deleted VocalPanel files; `tests/**/{voice,speech,matrix-agent}/**`.

### WS-15 Lifecycle and billing (2792)

`packages/contracts/src/{billing-catalog,billing-public,free-plan-copy}.ts`, `packages/contracts/src/{ai-usage,lifecycle,ai-accounts,settings}/**`; `packages/platform/src/free-tier/**` (except `funded-policy.ts`), `packages/platform/src/{billing,free-upgrades,lifecycle}/**`, `packages/platform/src/{billing-routes,billing-status-route,billing,billing-entitlement-resolver,device-flow,device-approval-page,auth-pages,auth-page-free-plan,journey,journey-routes}.ts`, `packages/platform/src/account-deletion/{page,export}.ts`, `packages/platform/src/substrates/{metal-sleeper,runtime-asleep}.ts`, `packages/platform/src/database/migrations/lifecycle.ts`; `packages/gateway/src/{ai-usage,ai-accounts}/**`, `packages/gateway/src/settings/appearance-routes.ts`, `packages/gateway/src/system/capacity-routes.ts`, `packages/gateway/src/account/sign-out-readiness.ts`, `packages/gateway/src/lifecycle/register.ts`; `packages/client/src/{billing,account,usage,ai-accounts,budgets,system}/**`, `packages/client/src/settings/appearance.ts`; `packages/ui/src/{settings,billing,ai-accounts,ai-usage,appearance,agents-providers}/**`; `shell/src/components/Settings.tsx`, `shell/src/components/settings/sections/{Appearance,AiUsage,Billing*,FreePlanBillingPanel,System,CustomMcpServersPanel,Security}*`, `shell/src/components/settings/ThemeSettings.tsx`, `shell/src/lib/billing.ts`, `shell/src/hooks/useJourney.ts`, `shell/src/components/BootSequence.tsx`; `desktop/src/renderer/src/features/settings/SettingsView.tsx`, `desktop/src/renderer/src/features/settings/sections/{Account,Appearance,AiUsage,Billing,System}Section.tsx`, `desktop/src/renderer/src/stores/appearance.ts`, `desktop/src/renderer/src/features/plugins/{McpServersSection,ExternalMcpApprovalsSection}.tsx`; `apps/mobile/app/settings-detail/{billing,delete-account}.tsx`; tests in 2792 plan.

### WS-16 Launch and growth (2793)

`packages/contracts/src/{growth,local-chat-import}/**`; `packages/platform/src/growth/**`, `packages/platform/src/database/migrations/growth.ts`, `packages/platform/src/free-tier/funded-policy.ts`, the promotion functions in `packages/platform/src/ai-funded-policy-routes.ts`; `packages/gateway/src/{growth,imports}/**`, `packages/gateway/src/chat/local-import/**`; `packages/client/src/{growth,run-shares,imports,admin}/**`; `packages/ui/src/{growth,chat-import}/**`, `packages/ui/src/getting-started-*`, the onboarding-widget first-run flow; `desktop/src/main/files/local-chat-{discovery,import}.ts`, `desktop/src/main/ipc/local-chat-import.ts`, `desktop/src/shared/local-chat-import-ipc.ts`, both `ChatImportSection.tsx`; `packages/sync-client/src/cli/commands/local-chat-{import,discover}.ts`; `scripts/observability/setup-posthog-funnel.mjs`; `tests/*/growth/**`.

### WS-17 Mobile (2794)

`apps/mobile/**` (except WS-15's two `settings-detail` screens); `shell/src/components/mobile/**`, `shell/src/stores/mobile-shell-store.ts`, the `ShellHome.tsx` mobile branch (one line); `packages/contracts/src/mobile.ts`; `packages/client/src/mobile/**`; `packages/gateway/src/mobile/**`, `packages/gateway/src/channels/push.ts`; `packages/platform/src/push-relay/**` and the `.well-known` files; `tests/gateway/mobile/**`, `tests/platform/push-relay*.test.ts`, `tests/e2e/mobile/**`; `.github/workflows/mobile-e2e.yml`; `docs/dev/mobile-shell.md`.

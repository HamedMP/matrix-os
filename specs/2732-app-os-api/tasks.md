# Tasks: App OS API Foundation

**Input**: `specs/2732-app-os-api/spec.md`, `specs/2732-app-os-api/plan.md`
**Ticket**: [ENG-635](https://linear.app/matrix-os/issue/ENG-635)
**Tests**: required. Every implementation task follows a failing test that names its fault.

The spec states acceptance checks rather than numbered stories. They map to:

| Story | Priority | Outcome | Spec acceptance |
| --- | --- | --- | --- |
| US1 | P1 | An owner-built app gets only the powers it declared and the owner approved | 3, 4, 6, 7, 9 |
| US2 | P1 | An approved app streams and controls a terminal | 1, 5, 8 |
| US3 | P2 | The owner approves once and can revoke, on every host | 1, 2, 9 |
| US4 | P3 | Builders can copy a working example and guide | 1 |

## GitHub Stack Plan

| PR | Branch | Tasks | Depends on |
| --- | --- | --- | --- |
| 1 contracts | `app-platform-api` | T001-T005 | `main` |
| 2 route coverage | `app-os/01b-route-coverage` | T006-T007 | 1 |
| 3 gateway calls | `app-os/02-gateway-calls` | T008-T015 | 2 |
| 4 approval lifecycle and terminal session | `app-os/03a-terminal-session` | T016 | 3 |
| 5 gateway streams | `app-os/03-gateway-streams` | T017-T021 | 4 |
| 6 stream limits | `app-os/03b-stream-limits` | T018-T019 follow-up | 5 |
| 7 web host | `app-os/04-web-host` | T022-T028 | 6 |
| 8 Electron host | `app-os/05-electron-host` | T029-T031 | 7 |
| 9 Native Mobile host | `app-os/05-native-hosts` | T032-T034 | 8 |
| 10 example and guidance | `app-os/07-example` | T035-T037 | 9 |

PR 8 also carries web host fixes, and PR 10 Native Mobile fixes, to stay within the PR size limits.

## Phase 1: Setup

- [x] T001 Amend Principles VI and VIII with one approval per risky power, version 2.6.0, in `.specify/memory/constitution.md`
- [x] T002 Add the `@matrix-os/contracts/app-os` export and test alias in `packages/contracts/package.json` and `vitest.config.ts`

## Phase 2: Foundational

- [x] T003 Write failing registry, scope, protocol and client tests in `tests/contracts/app-os.test.ts`
- [x] T004 Implement scopes and operations in `packages/contracts/src/app-os/scopes.ts` and `packages/contracts/src/app-os/operations.ts`
- [x] T005 Implement the protocol, limits and client in `packages/contracts/src/app-os/protocol.ts` and `packages/contracts/src/app-os/client.ts`
- [x] T006 [P] Write failing route-coverage tests in `tests/contracts/app-os-route-coverage/coverage.test.ts`
- [x] T007 Implement the collector and classify every current route in `tests/contracts/app-os-route-coverage/collect.ts` and `tests/contracts/app-os-route-coverage/classification.ts`

## Phase 3: US1 - Declared and approved powers only (P1)

**Independent test**: the call and grant routes refuse each missing condition with its exact code.

- [x] T008 [P] [US1] Write failing trust tests in `tests/gateway/app-os/trust.test.ts`
- [x] T009 [P] [US1] Write failing grant store tests in `tests/gateway/app-os/grant-store.test.ts`
- [x] T010 [US1] Move shared app trust into `packages/gateway/src/app-os/trust.ts` and reuse it in `packages/gateway/src/app-capabilities/policy.ts` and `packages/gateway/src/app-files/access.ts`
- [x] T011 [US1] Implement the grant store in `packages/gateway/src/app-os/grant-store.ts`
- [x] T012 [US1] Write failing call and grant route tests in `tests/gateway/app-os/call-routes.test.ts` and `tests/gateway/app-os/grant-routes.test.ts`
- [x] T013 [US1] Implement authorization, admission, dispatch and routes in `packages/gateway/src/app-os/`
- [x] T014 [US1] Compose and close them in `packages/gateway/src/server/app-os-routes.ts`, `packages/gateway/src/server.ts` and `packages/gateway/src/server/route-inventory.ts`
- [x] T015 [US1] Write failing tests in `tests/gateway/app-files/apps-write.test.ts`, then require `apps.write` in `packages/gateway/src/app-files/routes.ts`

## Phase 4: US2 - Stream and control a terminal (P1)

**Independent test**: attach, run a command, revoke, and the tab survives.

- [x] T016 [US2] Extract the attach session with existing tests unchanged into `packages/gateway/src/terminal/tab-session.ts` and use it from `packages/gateway/src/server/terminal-ws-routes.ts`
- [x] T017 [P] [US2] Write failing snapshot chunk tests in `tests/gateway/app-os/snapshot-chunks.test.ts`
- [x] T018 [US2] Write failing socket and stream tests in `tests/gateway/app-os/socket.test.ts` and `tests/gateway/app-os/terminal-stream.test.ts`
- [x] T019 [US2] Implement `packages/gateway/src/app-os/socket.ts`, `packages/gateway/src/app-os/terminal-stream.ts` and `packages/gateway/src/app-os/snapshot-chunks.ts`
- [x] T020 [US2] Register `/ws/app-os` in `packages/gateway/src/auth.ts` and `packages/gateway/src/server/app-os-routes.ts`
- [x] T021 [US2] Add the real-runtime attach test in `tests/gateway/app-os/terminal-attach.integration.ts`

## Phase 5: US3 - Approve once, revoke any time (P2)

**Independent test**: one prompt, remembered approval, revoke from Settings, on each host.

- [x] T022 [P] [US3] Write failing approval queue and prompt tests in `tests/ui/app-os-approval.test.tsx`
- [x] T023 [US3] Implement the queue, prompt and panel in `packages/ui/src/app-os/`
- [x] T024 [P] [US3] Write failing web host tests in `tests/shell/app-os-host.test.ts`
- [x] T025 [US3] Implement the web host in `shell/src/lib/app-os-frame.ts` and `packages/ui/src/app-os/` and wire `shell/src/components/AppViewer.tsx`
- [x] T026 [US3] Write failing tests in `tests/shell/app-os-generate.test.ts`, then gate `generate()` and `navigate()` in `shell/src/lib/os-bridge.ts`
- [x] T027 [US3] Block the new routes for `gatewayFetch` with tests in `tests/shell/app-os-host.test.ts` and `shell/src/components/app-viewer-bridge-policy.ts`
- [x] T028 [US3] Add the App permissions section in `shell/src/components/Settings.tsx`
- [x] T029 [P] [US3] Write failing Electron host tests in `tests/desktop/native-app-os.test.ts`
- [x] T030 [US3] Implement the Electron host in `desktop/src/main/embeds/native-app-os.ts`, `desktop/src/shared/native-app-os.ts` and `desktop/src/preload/index.ts`
- [x] T031 [US3] Gate Electron `generate()` in `desktop/src/main/embeds/native-app-bridge.ts` and add the panel in `desktop/src/renderer/src/features/settings/SettingsView.tsx`
- [x] T032 [P] [US3] Write failing Native Mobile host tests in `apps/mobile/__tests__/app-os-host.test.ts`
- [x] T033 [US3] Implement the Native Mobile host in `apps/mobile/lib/app-os-host.ts` and `apps/mobile/components/AppRuntimeFrame.tsx`
- [x] T034 [US3] Add the Native Mobile revoke list under `apps/mobile/app/settings-detail/`

## Phase 6: US4 - Example and guidance (P3)

**Independent test**: the example builds and runs against the real client.

- [x] T035 [P] [US4] Write failing example tests in `tests/default-apps/terminal-lite.test.tsx`
- [x] T036 [US4] Build the example in `examples/apps/terminal-lite/`
- [x] T037 [P] [US4] Write `docs/dev/app-os-api.md` and update `docs/dev/app-capabilities.md`, `skills/matrix/app-builder/SKILL.md` and `home/agents/knowledge/app-generation.md`

## Phase 7: Polish and release readiness

- [ ] T038 Run spec acceptance 1-9 and the direct `fetch` checks live per surface, and attach captures with `scripts/pr-evidence`
- [ ] T039 Review each PR with Codex `gpt-6.2-sol`, resolve every finding, and record the result in each PR body of the stack in `specs/2732-app-os-api/tasks.md`
- [ ] T040 Get Greptile 5/5 and green CI on each current head per `docs/dev/stacked-prs.md`, then mark ready the PRs whose gates pass
- [ ] T041 Prepare the public docs PR in the private `FinnaAI/matrix-os-site` repository under `content/docs/`

## Dependencies

`T001-T005` -> US1 -> US2 -> US3 -> US4. US3 host work can start against the
contracts (T005) while US1 and US2 are in progress; it needs both to run live.
T031 needs T023. T006-T007 only need T004.

## Parallel examples

- After T005: T006-T007, T008-T015, T016-T019, T022-T028.
- After T023: T029-T031, T032-T034, T035-T037.
- At most four implementers at once, each in its own manual worktree.

## Strategy

The smallest useful slice is PRs 1-7: approval, revoke and live Terminal on web.
PRs 8-9 bring the other hosts level, and PR 10 makes it usable by builders.

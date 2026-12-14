# 2780 Studio v2: waves and merge order

Status: reconciled 2026-12-07. This file gives the layers that can start in each wave, in order. Each workstream plan keeps the per-layer detail; where a plan and this file disagree on the wave, this file wins and the plan's "Program reconciliation (2780)" note says so. `→` means "merges before"; `∥` means "in parallel". A layer may start (draft, failing tests) before its dependencies merge, but it may not leave draft until they are on `main`.

After every wave: one quality week (bugs, perf, polish only), the journey e2e suite on a preview VPS (Web) and on the Mac (Electron), and a recorded walkthrough per surface.

## Critical path

```
ENG-635 #3948–#3953 merged (Hamed approves)
  → WS-2 A1 (client core, bindings, featureGate)
  → WS-2 A2 (client.computer(slot), view import boundary)        [WS-3 A1 → A2 in parallel, Wave 0]
  → WS-3 B1 (computers store, two-pane sidebar)
  → WS-4 A1 (agents stream, Activity inbox)
  → WS-4 A2 (approvals from any surface, ApprovalDecisionPort)
  → WS-4 A3 (spawn panes, tabs, spaces)   ← also needs WS-1 A2 → A3 → X (spawn primitives)
  → WS-4 B1 → B2 → B3 (race, compare, pick a winner)
```

Near-critical chains (one slip makes them critical):
- ENG-739 #4055 → WS-1 A4 (warm tabs) → WS-3 B4 (cross-computer tabs, per-tab `TerminalView` computer).
- ENG-606 restack (WS-15 B1–B4, #3872, #3888, #3891, #3892) → WS-15 A3 ("keep it on" with Starter) → the J-row for "upgrade to Starter".
- WS-17 B2 (native extension targets) must reach TestFlight early in Wave 2; OTA cannot add targets and App Store review sets the last date.
- Hamed's answers on mobile parity and the missing Figma M-sections gate WS-17 A4, B4, B5, E3, E4.

## Wave 0: contracts and foundations (days 1–3)

Preconditions: ENG-635 App OS stack #3948–#3953 on `main` (open question 1); ENG-739 #4055 lands before WS-1 A4.

| Order | Layer | Notes |
|---|---|---|
| 1 | Coordinator contract PR #1 | `STUDIO_V2_FLAGS` (`packages/contracts/src/public-api/flags.ts`), dot-form scope names, `InboxSource` source registry, `FreeCapacityPort` shape, `HarnessLimitSignalSchema`, `ApprovalDecisionPort` actor shape |
| 2 | WS-2 A1 → A2 | client core, `featureGate`, `defineApiRoute`, `client.computer(slot)`, S5 subscribe, view import boundary, `MatrixOS.features` snapshot |
| 2 ∥ | WS-3 A1 → A2 | Studio tokens and primitives; shell components, registries (incl. `registerCreateAction`), perf harness `tests/perf/harness` |
| 2 ∥ | WS-1 S0 ∥ A1 | delete dead Zellij gateway code; pinned herdr-core and the engine seam |
| 2 ∥ | WS-17 S0 | remove dead mobile modules |

## Wave 1: the core swarm loop

| Workstream | Layers, in merge order | Waits on |
|---|---|---|
| WS-2 | A3 → A4 (incl. platform `client.subscribe`) → A5 → A6; B1 → B2 | Wave 0 |
| WS-3 | A3 ∥ A4 → A5; B1 → B2 → B3 (adds `studio.openComputer`) → B4 → B5; C1 → C2 → C3 | WS-2 A2 for B1; WS-1 A4 for B4; WS-15 C1 (`openSignUp`) for C3 |
| WS-1 | A2 → A3 (adds `terminals.agentStatus`, `markContinuedInChat`) → X (adds `cwd` to `terminals.run`) → A4 (after #4055) → A5 → A6 (after preview soak); C1 → C2 → C3 (adds `TerminalTranscriptReader`) after A2 | |
| WS-4 | A1 → A2 → A3 → A4 → A5 → A6 (adds `HarnessLimitSignal`, `session.turnBoundary`, `spawn.queued`, pause); B1 after A3 | WS-3 B1; WS-1 X for A3. A3's account row stays hidden until WS-15 E2; A5's share entry stays hidden until WS-11 B1 |
| WS-5 | D1 → D3; then A1 ∥ B1 ∥ C1 ∥ B2; then A2–A5, B3–B4, C2 (after A2), C3 (after A3), C4 | WS-3 A2; C4 delegates to `BrainSearchPort` only when present |
| WS-6 | A1 → A2 → A3 → A4 → A5 → A6 | WS-2 A2, WS-3 A2; A4 needs WS-4 A3 (or ships chat-led hatch behind `studio_v2_rabbits_chat_hatch`) and #3614/#3616; A5 needs WS-4 A1 |
| WS-13 | A1 → A2 (**moved from Wave 3**: Slack stores only messages sent to Matrix) | WS-5 `ChatEphemeralContextPort` (D3) or the documented degradation |
| WS-15 | A1 → A2 → A3 → A4; B1 → B2 → B3 → B4 (ENG-606 restack) → B5 → B6; C1 → C2 → C3 → C4; D1 | C4 uses an interim org-owner check until WS-11 A1 |
| WS-16 | A1 → A2 → A3; B1 → B2 (**pulled into Wave 1**, Q0 and Q9 resolved) | WS-15 A1 (`FreeOfferSlot`); WS-5 D3 run-settled hook for Chat completions; Q1 (free AI policy) before A3 is switched on in production |
| WS-17 | A1 → A2 → A3 → A4 → A5 → A6; B1 | WS-3 A2 (`studio/model`), WS-4 A1/A2 (`ApprovalDecisionPort` for B1); A4's phone spawn scope waits on open question 4 |
| Spikes | WS-9 S-RB, S-T1; WS-14 S1, S2 (end of wave) | throwaway, nothing merged |
| Contract PR #2 (end of wave) | shortcut map (WS-14 ids, `voice` group, the ⌘J/⌘⇧Space remaps once Hamed answers), manifest `availability: { flag }`, `MessageOrigin` | |

## Wave 2

| Workstream | Layers, in merge order | Waits on |
|---|---|---|
| WS-1 | C4 → C5 → C6; B1 → B2 → B3 → B4 → B5 → B6 | A6 for C4; WS-15 D1 for B |
| WS-2 | B3 → B4 → B5; C1 → C2; B6 last | C1 after WS-5 `chats.*` and WS-15 `usage.summary`; C2 after WS-4 spawn/race; B6 after WS-8 S-A1 listing kinds |
| WS-3 | B6 (New… menu, project clone, `projects.listArchived|restore|deleteForever`, L5.x, L7.1); C4 | C4 needs WS-4 first task and the 2707 enrollment stack |
| WS-4 | B2 → B3 → B4; C1 → C2 → C3 → C4 → C5 | C1/C3 need only WS-2 A3 (token transport) for the `computerLink` adapter |
| WS-5 | A6, B5, C5, C6, D2 | D2 needs WS-1 A3; B5 needs WS-14 C1 |
| WS-6 | B1 → B2 → B3 → B4 → B5 → B6 | B4 needs WS-9 C1 (`registerBuiltinSurface`); B5 needs WS-8 S-A1/S-A4 (`rabbit_template`); B6 ships webhook, schedule and Gmail-poll sources; its Slack source waits for WS-13 B (Wave 3) |
| WS-7 | 7A L1 → L6; 7B L1 → L4 (L2 adds `registerOnboardingStep`, L4 adds `learnFromImport`); 7C L1 → L4 (late); 7D-L1 | 7B-L3 needs WS-14 D1; 7A-L6 needs WS-1 C3; 7D-L1 needs WS-13 A1 |
| WS-8 | S-A1 (adds listing `kind`) → S-A6; S-B1 → S-B6 (from S-A3; S-B4 after S-A5); S-R1 | S-A5 badge needs WS-9 A3 (fallback exists) |
| WS-9 | A1 → A2 → A3 → A5 → A6; B1 → B6; C1 → C2 → C3 → C4; **A4 at the end of the wave** (was Wave 3) | A4 after WS-11 B1 and WS-8 S-A6; C3 after B1 |
| WS-11 | A1 (adds `orgOwnership.blockingOrgs`) → A2 → A3; B1 → B2 (**pulled from Wave 3**) | WS-15 C1 (`?invite=`) for A3 |
| WS-14 | A1 (adds `matrixAgent.state`) → A4; B1 → B2 → B3 (adds `registerGlobalShortcut`) → B4 → B5 → B6; C1 → C5 (C1 after B2); D1 (adds `openForRespondent`, opaque `briefId`) | B4 needs WS-4 A2 |
| WS-15 | D2 → D5; E1 → E6; F1 → F2 | D2 after WS-2 B2; D4 after WS-2 A5; D5 after WS-14 C4; E4–E6 after WS-4 A6 |
| WS-16 | A4 → A5 → A6; B3 → B4; C1 → C2 → C3; D1 → D4; E1 → E2 | A5/A6 after ENG-623 #3900–#3903 (WS-11 shepherds); D4 after WS-7 7B-L4; C2 after A3, B2 |
| WS-17 | B2 → B6; C1 → C5; D1 → D4 | C1/C4 after WS-7 7B; C2 after WS-14 C1; D2 after WS-8 S-A; frame-gated layers slip if the M-section is not drawn |
| Spikes | WS-12 S1, S2 (S2 after WS-14 B2) | |

## Wave 3

| Workstream | Layers | Waits on |
|---|---|---|
| WS-2 | C3 → C6 (full CLI parity) | each WS's operations |
| WS-3 | C5 (retire the standalone Terminal window) | Hamed's approval (open question) |
| WS-4 | C6 | one stable release after A3 |
| WS-6 | C1 → C2 → C3 → C4 (+ C5 Schedules if confirmed, C6 `rabbits.tasks.run`) | C3 needs browser recordings (open question) |
| WS-7 | 7D L2 → L6; 7E L1 → L3 | WS-11 org host (B3), WS-13 `channelMembers` |
| WS-8 | S-C1 → S-C2; S-R2 | WS-11 `resolveOrgRole` |
| WS-9 | C5 → C6; the `desktop_extras` contract step | |
| WS-10 | Stacks 1, 2, 4, 6 in parallel; 3 after 2; 5 after 3 (and O5); 7 after ENG-604, 3, 4 | WS-11 entries ship hidden |
| WS-11 | A4 → A5; B3 → B4 → B5; C1 → C4; E1 → E3; D1 → D6 if FDE fleets are in launch scope; F only after the Principle VII sign-off | |
| WS-12 | A1 → A6; C (after A1) ∥ B (after A6); D (after A6 and C4) | WS-11 B3, WS-14 D1 (stubbed behind the flag until merged) |
| WS-13 | B1 → B6; C1 → C6; D1 → D6 (after ENG-535 #3552–#3558 + #4068); E1 (gated) | B4 after WS-11 B3; B5 after WS-6 A1; C3 after WS-14 D2 |
| WS-14 | D2 (adds OGG/Opus transcription) → D3 → D4 | |
| WS-15 | F3 and the dead-code contract phase | |
| WS-17 | C6; E1 → E4; X1 after the stable release | E2 after WS-11; E3 after WS-13 |
| WS-1 | Z (remove Zellij) when its fleet gate is met; B-clean in the following quality week | |

## Wave fixes made by this reconciliation

| Problem | Fix |
|---|---|
| WS-7 7D-L1 (Wave 2) needs WS-13's Slack transport fix (Wave 3) | WS-13 Stack A moves to Wave 1 (its own recommendation; independent compliance fix) |
| WS-9 A4 and WS-8 S-A4's share toggle need WS-11 (Wave 3) | WS-11 A1–A3 and B1–B2 move to Wave 2 (2789 left this to the coordinator); WS-9 A4 lands at the end of Wave 2 through mount points |
| WS-15 C4 (Wave 1) needs WS-11 `orgOwnership.blockingOrgs` (now Wave 2, A1) | C4 ships an interim org-owner check behind the same function signature |
| WS-4 A3/A5 (Wave 1) show WS-15 account choices and WS-11 share links | both rows stay hidden until WS-15 E2 and WS-11 B1 |
| WS-4 C1/C3 waited on a WS-1 `computerLink` that no spec produced | `computerLink` is a WS-4 adapter over WS-2 `client.computer(slot)`; dependency is WS-2 A3 (Wave 1) |
| WS-6 B6 (Wave 2) needed WS-13 `slack.mention` (Wave 3) and a WS-16 `gmail.message` event nobody produced | Slack source hidden until Wave 3; Gmail source is a WS-6 poller over `/api/integrations` |
| WS-5 D2, WS-7 7A-L6, WS-16 D4, WS-2 B6, WS-12, WS-13 C3, WS-17 B1, WS-15 E4 needed interfaces their producer did not list | added to the producer in the earliest layer that fits (see `interfaces.md` "Added") |
| WS-16 A1–A3/B1–B2 were "Wave 1 only if Q0 and Q9" | Q0 resolved (2792 LC-5 already cedes the waitlist); coordinator accepts Q9 |
| WS-1 Stack B and C4–C6 sit in Wave 2 (program table said Wave 1) | accepted (2772 Q10); program table updated |
| WS-3 A2 in Wave 0 (program said L1 only) | accepted: every UI workstream needs the registries in Wave 1 |

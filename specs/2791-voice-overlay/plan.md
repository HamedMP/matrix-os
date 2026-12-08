# 2791 plan: Her voice mode and the rabbit overlay (WS-14)

Ticket: ENG-770. Every PR body links ENG-770, ENG-756 and its native stack. Spec: `spec.md`. Flags: `studio_v2` && `studio_v2_voice`. Server gates: `MATRIX_VOICE_LIVE_ENABLED` (gateway env), platform policy `speech.live.enabled`, and `studio_v2_voice_local_stt` (Electron on-device engine).

There are four native stacks: A (overlay), B (talk), C (dictation) and D (voice kit for other workstreams). Each stack has at most 6 layers. Each PR stays within 50 files and 3,000 additions (lockfile excluded). Every layer ships contract → gateway → SDK → UI → tests and works on its own behind the flag. A needs nothing from B. C is developed in parallel, but C1 merges only after B2, because B2 owns the `speech_live_sessions` migration and the platform live admission service (one owner per file; no "whoever lands first carries the migration"). D1 lands in Wave 2 because WS-7's Her onboarding (Wave 2) consumes it.

**Pre-wave contract PR (WS-2 coordinator, end of Wave 1):** `packages/contracts/src/keyboard-shortcuts.ts` is shared with WS-5 (⌘J) and WS-7 (⌘⇧Space capture), and A3, B3 and C1 all need it. One coordinator PR adds the action ids `agent.toggle`, `agent.side-panel`, `voice.talk`, `voice.dictate`, the `voice` group and the `keyUp` flag, applies the Q1/Q2 remaps, and teaches `desktop/src/main/shortcuts/input-matcher.ts` to pass `keyUp` for actions that declare it (today it returns at line 94). After it lands, A3, B3 and C1 only wire handlers and never edit those two files.

## Ownership

**Owned exclusively by WS-14:**
- `packages/contracts/src/voice-session.ts`, `voice-preferences.ts`, `speech-live.ts` (new)
- `packages/contracts/src/speech.ts`. Spec 120 is the existing owner; WS-14 is the only Studio v2 editor.
- `packages/gateway/src/voice/**`. The legacy files are deleted; the new code lives under `voice/live/**` and `voice/preferences-store.ts`.
- `packages/gateway/src/vocal/**` (deleted)
- `packages/gateway/src/speech/**`
- `packages/gateway/src/server/voice-ws-routes.ts`. The `/ws/onboarding` block stays untouched; WS-7 owns its handler.
- `packages/platform/src/speech/**`
- `packages/platform/src/database/migrations/speech-live.ts`
- `packages/platform/src/voice-env.ts`, `voice-provisioner.ts` (deleted in B2); `packages/platform/src/gemini-live-proxy.ts` (deprecated in B2, deleted in the contract step)
- `packages/client/src/voice.ts`, `packages/client/src/speech.ts`. These are modules inside WS-2's package.
- `packages/ui/src/speech/**`, `packages/ui/src/voice/**`, `packages/ui/src/matrix-agent/**`, `packages/ui/src/voice-settings/**`
- `desktop/src/main/speech/**`
- `desktop/src/renderer/src/features/voice/**`, `desktop/src/renderer/src/features/matrix-agent/**`, `desktop/src/renderer/src/features/chat/DesktopSpeechInputControl.tsx`
- `shell/src/components/voice/**`, `shell/src/components/matrix-agent/**`
- `shell/src/lib/platform-speech-client.ts`, `platform-speech-recorder.ts`
- Files deleted by B6: `shell/src/components/VocalPanel.tsx`, `AgentStatusCard.tsx`, `hooks/useVocalSession.ts`, `hooks/useVoice.ts`, `stores/vocal.ts`, `components/desktop/AoedeDockButton.tsx`, `components/ai-elements/speech-input.tsx`
- `tests/{contracts,gateway,platform,ui,desktop,shell}/**/{voice,speech,matrix-agent}/**`, `tests/e2e/voice/**`

**Shared files, touched only additively** (single-line mounts or exports, coordinated through the WS-2 coordinator):
- `packages/contracts/package.json`: exports lines
- `packages/contracts/src/keyboard-shortcuts.ts` and `desktop/src/main/shortcuts/input-matcher.ts`: changed only by the pre-wave coordinator contract PR above
- `packages/gateway/src/server.ts`: mount lines
- `packages/gateway/src/auth.ts`: `WS_QUERY_TOKEN_PATHS` gains two entries and loses `/ws/voice` and `/ws/vocal`
- `packages/gateway/src/server/route-inventory.ts`
- `packages/platform/src/database/migrate.ts`: one line
- `packages/platform/src/platform-websocket-upgrade.ts`: **add** the speech live relay branch; the legacy Gemini Live branch stays until the contract step
- `packages/platform/src/server.ts` (or the platform route mount file): one mount
- `packages/ui/src/index.ts`: exports
- `packages/ui/src/desktop-top-bar.tsx`: only if WS-3's `topBar.agentSlot` has not landed
- `packages/ui/src/onboarding-widget/position.ts`, `use-widget-position.ts`: their logic moves to `matrix-agent/placement.ts`; the onboarding widget re-imports it (coordinate with WS-15)
- `shell/src/components/Desktop.tsx`, `desktop/src/renderer/src/App.tsx`, the Studio shell host (WS-3): mount lines; remove the vocal mount
- `shell/src/lib/os-bridge.ts`: bridge verbs `dictation.insert` (C2) and key forwarding (B3). Both are WS-14 stacks; B3 merges first and C2 rebases onto it.
- `desktop/src/shared/ipc-contract.ts`, `desktop/src/preload/*`: speech IPC channels
- `desktop/package.json`: sherpa-onnx dependency
- `packages/kernel/src/ipc-server.ts`: the `speak` tool body only (D2)
- `packages/gateway/src/channels/telegram.ts`: one import path (C5)
- `shell/src/lib/feature-flags.ts`: remove `VOICE_HIDDEN`

## Spikes (end of Wave 1, throwaway code, results in `specs/2791-voice-overlay/research.md`)

- **S1 Her duplex** (feasibility spike 6):
  - Gemini Live and OpenAI Realtime run through a platform pass-through relay on a preview VPS.
  - Pass:
    - client-VAD barge-in stops playback in ≤ 250 ms p95 on a MacBook with its speaker and with headphones;
    - "open a terminal on build-server" delegates and confirms;
    - the cost per minute is recorded for each adapter.
  - Gates B2.
- **S2 On-device STT** (feasibility spike 5):
  - sherpa-onnx runs in an Electron `utilityProcess` with Parakeet Unified EN and Whisper Tiny.
  - Pass:
    - a 5 s utterance finalizes in ≤ 500 ms on an M1;
    - the app grows by ≤ 20 MB before any model download;
    - the build is signed and notarized on mac arm64 and x64.
  - Gates C3.

## Stack A: `ws14-overlay` (Wave 2; A1 may start once WS-3 L1 tokens land)

### A1 feat(matrix-agent): rabbit mark with idle, working and needs-you states
- **Figma:** 18.7 (3084:32753, variants 3084:32778–32885, motion 3084:32894); the titlebar mic in `Studio/Titlebar` (3031:98), after Q11.
- **Files:**
  - `packages/ui/src/matrix-agent/{RabbitMark.tsx,rabbit-attention.ts,index.ts}`
  - `shell/src/components/matrix-agent/ShellRabbitMark.tsx`
  - `desktop/src/renderer/src/features/matrix-agent/DesktopRabbitMark.tsx`
  - mount lines in the Web Desktop and Studio top bars
  - `tests/ui/matrix-agent/{rabbit-attention.test.ts,rabbit-mark.test.tsx}`
  - `tests/e2e/voice/voice-rabbit-states.e2e.test.ts`
- **Failing tests first:**
  - `deriveRabbitAttention(AgentInboxModel)` returns `needs` with count = number of `needs` items under 24 h old, `working` when `running > 0` and `needs = 0`, else `idle`;
  - reduced motion renders a static ring;
  - the ARIA label says "Matrix agent, 2 need you";
  - with an empty inbox the state is idle and no "0" badge is shown (vacuous-truth rule);
  - the top-bar dot and the minimized badge render from one store: a single inbox update changes both in the same commit.
- **Acceptance:** light and dark, Studio and Desktop, all match Figma side by side. Clicking opens the existing agent entry point.
- **Depends on:** WS-4 `agents.inbox.counts` + `agents.stream.subscribe({ cursor })` (the overlay builds `AgentInboxModel` locally); WS-6 `Mascot/Rabbit flat` (fallback: `packages/brand` `rabbitMarkSvg`); WS-3 `topBar.agentSlot`.

### A2 feat(matrix-agent): minimized rabbit that drags, snaps and shows attention
- **Figma:** 18.5 (3084:32555, 3084:32571, 3084:32589, 3084:32603; badge 3084:32614, peek 3084:32621); 76 Mascot · Usage hover card (3160:126197). Bubble size after Q9.
- **Files:**
  - `packages/ui/src/matrix-agent/{placement.ts,use-rabbit-drag.ts,MinimizedRabbit.tsx,AttentionPeek.tsx,placement-store.ts}`
  - `packages/ui/src/onboarding-widget/{position.ts,use-widget-position.ts}` (re-export from `placement.ts`)
  - shell and desktop placement adapters (localStorage and the Electron local store)
  - `tests/ui/matrix-agent/{placement.test.ts,minimized-rabbit.test.tsx}`
  - `tests/e2e/voice/voice-rabbit-drag-snap.e2e.test.ts`
- **Failing tests first:**
  - snap to the nearest edge inside 96 px, plus 24 px of coyote margin;
  - the position is clamped after resize;
  - placements are separate per view;
  - arrow keys and Shift+arrow move it;
  - the peek hides after 6 s and never overlaps the composer rect;
  - Open goes to the item's target;
  - on Web Canvas a drag on the rabbit does not pan the canvas, and a canvas pan does not move the rabbit (real `CanvasWindow` surface, not a stub);
  - the rabbit's z-index comes from `SHELL_Z_INDEX` and stays below Settings.
- **Acceptance:**
  - a drag trace stays at 60 fps with no task over 50 ms;
  - CLS = 0;
  - the position survives a reload on Web and Electron.
- **Depends on:** A1.

### A3 feat(matrix-agent): expanded overlay, Studio side panel and Open as chat tab
- **Figma:** 18.4 (3081:32840, 3081:32930, callouts 3081:33049 and 3081:33053), 16.1 (3082:31750), and the 16.3 entry (3082:32512).
- **Files:**
  - `packages/ui/src/matrix-agent/{MatrixAgentOverlay.tsx,ContextChips.tsx,QuickStarts.tsx,matrix-agent-store.ts,open-matrix-agent.ts}`
  - handlers for `agent.toggle` (⌘J) and `agent.side-panel` (⌘⇧K); the ids come from the pre-wave contract PR
  - shell and desktop host mounts; the Studio side-panel host registration
  - tests: `tests/ui/matrix-agent/{overlay-store.test.ts,matrix-agent-overlay.test.tsx}`, `tests/e2e/voice/voice-overlay-open-as-tab.e2e.test.ts`
- **Failing tests first:**
  - the overlay and the side panel share one chat id and one draft;
  - "Open as chat tab" calls `openChatTab(chatId)` and keeps the draft;
  - removing a chip leaves it out of the next turn only;
  - shortcut ids have no collision in scope `main`;
  - ⌘J toggles the overlay;
  - Escape closes it, and focus returns to the opener.
- **Acceptance:** works in Studio, Desktop and Canvas on Web and Electron, and the onboarding widget's first-run screens render inside the overlay body slot (WS-15 sign-off).
- **Depends on:** WS-3 `useActiveContext()` and the side-panel host; WS-5 `openChatTab`, `resolveDefaultMatrixChat`.

### A4 feat(matrix-agent): Web Mobile rabbit and agent sheet
- **Figma:** 18.5 and 18.4, adapted for touch (exception recorded in the spec surface matrix). M8 · Voice (3210:190621) is empty, so design fidelity is blocked on Q10.
- **Files:**
  - `packages/ui/src/matrix-agent/{MobileRabbitFab.tsx,AgentSheet.tsx}`
  - the shell mobile mount line
  - `tests/ui/matrix-agent/agent-sheet.test.tsx`
  - `tests/e2e/voice/voice-rabbit-mobile.e2e.test.ts` (390×844 viewport)
- **Failing tests first:** the sheet opens at half height; the badge matches the inbox count; the sheet's safe-area insets are respected.
- **Acceptance:** live Web Mobile evidence.
- **Depends on:** A3; WS-17 shell mobile layout; Q10.

## Stack B: `ws14-talk` (Wave 2)

### B1 feat(voice): voice session contract, gateway session host and talk bar on a mock adapter
- **Figma:** 24.1 (3126:72400, talk bar 3126:72497), listening state only.
- **Files:**
  - contracts: `packages/contracts/src/voice-session.ts` (ported and trimmed from #3390), `package.json` exports
  - gateway: `packages/gateway/src/voice/live/{registry.ts,host.ts,tickets.ts,limits.ts,adapter.ts,adapters/mock.ts,routes.ts,capabilities.ts}`; additive lines in `server/voice-ws-routes.ts` (`/ws/voice/session`), `auth.ts`, `route-inventory.ts` and `server.ts`
  - SDK: `packages/client/src/voice.ts`
  - UI: `packages/ui/src/voice/{TalkBar.tsx,talk-store.ts,events.ts}`, `shell/src/components/voice/ShellTalkHost.tsx`, `desktop/src/renderer/src/features/voice/DesktopTalkHost.tsx`
  - tests: `tests/contracts/voice-session.test.ts`, `tests/gateway/voice/live/{tickets,registry,host,routes}.test.ts`, `tests/ui/voice/talk-store.test.ts`
- **Failing tests first:**
  - tickets are single-use, expire after 60 s, and are bound to the principal (a different owner gets 401); a replayed ticket closes with `invalid_ticket` before any audio frame is read, driven through the real Hono WS route with a real client;
  - the upgrade still requires normal gateway auth: a valid ticket without the owner token is refused;
  - `POST /api/voice/sessions` is rate-limited (11th call in a minute → 429) and issuing a ticket creates no platform reservation;
  - a second session supersedes the first;
  - the 9th session in the gateway gets `session_limit_reached`;
  - frames over 32 KiB and unknown types get `invalid_frame` and close;
  - the sweep evicts sessions untouched for 90 s;
  - the shutdown drain sends `ended{server_shutdown}`, clears the sweep and ticket timers, and leaves the registry empty;
  - the mock adapter is rejected under `NODE_ENV=production`;
  - capabilities return `talk.status=unavailable, reason=disabled` when the env gate is off;
  - a collaborator gets 403.
- **Acceptance:** in a dev build, the shortcut-free talk button opens a session, the listening state renders and the mock echo caption appears. Flag off: nothing is mounted.
- **Depends on:** WS-2 client core and OpenAPI generator; the pre-wave shortcut contract PR (for the ids only; B1 wires no shortcut).
- **Observability:** `voice_session_started`, `voice_session_ended`, `voice_error`.

### B2 feat(speech): platform-funded live relay and the Gemini Live adapter
- **Figma:** 24.2 (3126:72501), real replies.
- **Files:**
  - platform migration and wiring: `packages/platform/src/database/migrations/speech-live.ts`, `database/migrate.ts` (one line)
  - platform live service: `packages/platform/src/speech/live/{service.ts,routes.ts,relay.ts,policy.ts,provider-endpoints.ts}`; `platform-websocket-upgrade.ts` (add the relay branch; keep the legacy Gemini branch)
  - platform deletions: `voice-env.ts`, `voice-provisioner.ts` and their tests (no importers). `gemini-live-proxy.ts` is **not** deleted here: `/ws/onboarding` and every fleet host bundle still use it.
  - gateway: `packages/gateway/src/speech/platform-client.ts` (+live reserve, heartbeat and settle), `packages/gateway/src/voice/live/adapters/{gemini-live.ts,gemini-live-client.ts}`, `server.ts:887-890` (the env key is read only when no platform is configured; self-host per Q13)
  - tests: `tests/platform/speech/live/{service,relay,migration}.test.ts`, `tests/gateway/voice/live/adapters/gemini-live.test.ts`
- **Failing tests first:**
  - reserve, the `active` transition and settle each run in one transaction;
  - the reservation is created on the first `start` frame, not when the ticket is issued;
  - with two independent PostgreSQL connections, two concurrent talk starts leave exactly one `active` row and the older one `settling`/`superseded`; two talk starts for one owner on two different runtimes (two `machine_id`s) also leave one `active` row, the platform closes the first runtime's relay with `superseded` and that runtime ends its client session; with the close dropped, its next heartbeat gets 409 `superseded` instead; billing stops at the supersede time; two concurrent dictation sessions for one owner both succeed and a third is refused (the partial unique index covers `talk` only);
  - the relay closes at the reserve limit;
  - a stale heartbeat (> 60 s) leads to `uncertain` and a conservative settle;
  - the provider key never appears in responses or logs;
  - a policy adapter switch applies to new sessions only;
  - the migration drops `ai_runtime_credentials_scope_v2_check` and adds the v3 superset in one transaction (with v2 left in place, `speech:live` would still be rejected), and the same for `speech_operations.source_kind`; an old-bundle credential with `speech:transcribe` still inserts;
  - the legacy `/internal/containers/:handle/gemini-live` upgrade still works (onboarding regression test).
- **Acceptance:**
  - a real spoken exchange on a preview VPS;
  - `speech_live_sessions` rows hold no content;
  - the old host bundle still boots and its onboarding voice still connects (expand-only migration; legacy relay kept).
- **Depends on:** S1. ENG-129 funding decisions (Q8).
- **Size guard:** B2 is the largest layer. If it would exceed 50 files or 3,000 additions, the `voice-env.ts`/`voice-provisioner.ts` deletions leave the stack as a standalone deletion PR (no dependencies) rather than adding a seventh B layer.

### B3 feat(voice): duplex audio, barge-in, captions and the talk shortcut anywhere
- **Figma:** 24.1 and 24.2 (talk bars 3126:72497 and 3126:72621).
- **Files:**
  - client audio: `packages/ui/src/voice/audio/{capture-worklet.ts,playback.ts,vad.ts,preroll.ts}`
  - session and visuals: `packages/ui/src/voice/{use-voice-session.ts,VoiceOrb.tsx,Captions.tsx}`
  - shortcuts: the `voice.talk` handler (ids and keyUp from the pre-wave contract PR)
  - forwarding: the shell global key listener; the `os-bridge.ts` key forwarder for app iframes
  - tests: `tests/ui/voice/{vad,playback,preroll,use-voice-session}.test.ts`, `tests/desktop/shortcuts/voice-keyup.test.ts`, `tests/e2e/voice/{voice-talk-hands-free,voice-talk-barge-in}.e2e.test.ts`
- **Failing tests first:**
  - VAD fires only after 120 ms of voiced input;
  - playback stops and the queue is flushed in the same tick as the VAD trigger;
  - frames from an older epoch are dropped;
  - audio captured before `ready` (up to the 3 s cap) is delivered once, in order, after `ready`; beyond the cap the oldest audio is dropped and the caption shows "Connecting…";
  - push-to-talk keyUp ends capture inside xterm and inside an app iframe;
  - the orb is never `listening` when the track ended;
  - AudioContexts close on end, pause and unmount;
  - heartbeat loss of 800 ms shows reconnecting and 5 s shows offline;
  - the talk bar's voice picker changes the persona from the next reply, and Pause releases the mic within 1 s (24.2).
- **Acceptance:**
  - barge-in ≤ 400 ms hard and p95 ≤ 250 ms in CI;
  - shortcut-to-paint < 50 ms;
  - CLS = 0;
  - Electron and Web evidence.
- **Depends on:** B1, B2.
- **Observability:** `voice_barge_in` (stop latency).

### B4 feat(voice): act while talking, with spoken confirmation, personas and talk settings
- **Figma:** 24.3 (3126:72667, talk bar 3126:73172); 24.5 Talk mode and Voice and persona (3127:74000).
- **Files:**
  - gateway: `packages/gateway/src/voice/live/{tools.ts,confirm-grammar.ts,confirmations.ts}`, `packages/gateway/src/voice/preferences-store.ts`, `voice/live/routes.ts` (+preferences)
  - contracts: `packages/contracts/src/voice-preferences.ts`
  - SDK: `packages/client/src/voice.ts` (+preferences)
  - UI: `packages/ui/src/voice/{ActionChips.tsx,ConfirmationCard.tsx}`, `packages/ui/src/voice-settings/{TalkModeSection.tsx,VoicePersonaSection.tsx,index.ts}`
  - tests: `tests/gateway/voice/live/{tools,confirm-grammar,confirmations,preferences-store}.test.ts`, `tests/ui/voice/action-chips.test.tsx`, `tests/e2e/voice/voice-talk-act-confirm.e2e.test.ts`
- **Failing tests first:**
  - `delegate_task` submits exactly one canonical turn per tool-call id, even on retries;
  - a chip appears only from canonical tool events: tool-start → in-progress, tool-result → done or failed, no result within 45 s → failed; model speech saying "done" creates no chip;
  - the grammar accepts "yes", "yes delete it" and "confirm", and rejects "yes but wait", "no" and anything after 30 s;
  - model output text cannot resolve an approval;
  - a racing tap and voice produce one resolution and one 409 (two real PostgreSQL connections through the WS-5 approvals service, not a mock);
  - an adapter that reports no input confidence is treated as below 0.8 for destructive approvals;
  - an unanswered card falls back to the inbox after 30 s;
  - a preferences PATCH without `If-Match` gets 428 and a stale one gets 409;
  - the preferences file write is atomic and owner-scoped;
  - the speed control is disabled when the adapter lacks `supportsSpeed`.
- **Acceptance:** "open a terminal on build-server" plus a delete-branch confirmation on a preview VPS, matching 24.3 side by side.
- **Observability:** `voice_confirmation_resolved`.
- **Depends on:** WS-5 `chatAdmission.submitTurn`, `approvals.respond`, `chatEvents.subscribe`, `resolveDefaultMatrixChat`; WS-15 Settings nav mount.

### B5 feat(voice): OpenAI Realtime adapter and adapter conformance suite
- **Figma:** none (provider-agnostic proof).
- **Files:**
  - `packages/gateway/src/voice/live/adapters/{openai-realtime.ts,openai-realtime-client.ts}`
  - `packages/platform/src/speech/live/provider-endpoints.ts` (+openai)
  - `packages/platform/src/speech/live/policy.ts` (persona → voice map for each adapter)
  - `tests/gateway/voice/live/adapters/conformance.test.ts`, which runs mock, gemini and openai fakes through one fixture table
- **Failing tests first:**
  - the same fixtures (connect, audio, interrupt, tool call, close, provider error) give identical `VoiceServerFrame` sequences for each adapter, and each sequence is parsed by the production client consumer (`use-voice-session`), not by a permissive fake;
  - a persona without a mapping for the active adapter falls back to the policy default, and the UI shows that name.
- **Acceptance:**
  - switching platform policy between adapters needs no client change;
  - a live call on each adapter on a preview VPS;
  - cost per minute recorded.
- **Depends on:** B2.

### B6 refactor(voice): remove Aoede vocal mode and dead browser voice hooks
- **Figma:** none.
- **Files (deleted):**
  - gateway: `packages/gateway/src/vocal/{profile,prompt,ws-handler}.ts`; the `/ws/vocal` block in `server/voice-ws-routes.ts`
  - shell: `shell/src/components/{VocalPanel,AgentStatusCard}.tsx`, `shell/src/hooks/{useVocalSession,useVoice}.ts`, `shell/src/stores/vocal.ts`, `shell/src/components/desktop/AoedeDockButton.tsx` (+ the export in `DesktopDockControls.tsx`), `shell/src/components/ai-elements/speech-input.tsx`
  - the `VOICE_HIDDEN` flag; the vocal mount and the ⌘K "Toggle Aoede" command in `Desktop.tsx`
  - `auth.ts` entries `/ws/voice` and `/ws/vocal`; the `route-inventory.ts` entry
  - tests: `tests/gateway/vocal/ws-handler.test.ts`, and the `tests/shell/ai-elements-phase-k.test.ts` cases for `useVoice` and `speech-input`
- **Failing tests first:**
  - a regression test that `/ws/vocal` and `/ws/voice` return 404 and are absent from the query-token allowlist;
  - a ⌘K test that "Toggle Aoede" is gone and "Talk to Matrix" is present.
- **Acceptance:** `check:patterns` is clean; no importers remain (`rg` proof in the PR body); the production shell build passes.
- **Depends on:** B3 (the replacement is live behind the flag).

## Stack C: `ws14-dictation` (Wave 2)

### C1 feat(speech): live cloud dictation in every composer
- **Figma:** 18.2 (3081:32079).
- **Files:**
  - contracts: `packages/contracts/src/speech-live.ts`
  - platform: `packages/platform/src/speech/live/adapters/openai-transcribe.ts`
  - gateway: `packages/gateway/src/speech/{dictation-sessions.ts,dictation-ws.ts}`, `routes.ts` (+session route); mount lines in `auth.ts` and `server.ts`
  - SDK: `packages/client/src/speech.ts`
  - UI: `packages/ui/src/speech/{use-live-dictation.ts,LiveDictationText.tsx}`; `use-platform-speech-draft.ts` gains a live mode; `ChatSpeechInputButton.tsx` (⌘E, Auto/Hold/Toggle)
  - shortcut: the `voice.dictate` handler (ids from the pre-wave contract PR)
  - tests: `tests/platform/speech/live/openai-transcribe.test.ts`, `tests/gateway/speech/dictation-ws.test.ts`, `tests/ui/speech/use-live-dictation.test.ts`, `tests/e2e/voice/voice-dictation-composer.e2e.test.ts`
- **Failing tests first:**
  - provisional segments replace earlier ones and never duplicate;
  - the final text is appended once to the current draft revision;
  - navigation fences late results;
  - `no_speech` reads "Didn't catch anything";
  - 2 dictation sessions per owner and 4 per gateway;
  - Hold mode ends on keyUp;
  - Esc cancels and leaves the draft byte-identical to its pre-dictation value (18.2);
  - the legacy record → stop path still works when `cloudLive` is false.
- **Acceptance:** Web and Electron chat composers stream words. Existing chat composers need no edit, because the hook changes underneath them.
- **Depends on:** B2 (merged): the `speech_live_sessions` migration, the v3 credential scopes and the platform live admission service. C1's gateway and UI work can be built against the mock adapter while B2 is in review, but C1 never edits B2's files.
- **Observability:** `dictation_completed`.

### C2 feat(speech): dictate into the focused field, terminal or app
- **Figma:** 24.4 (3127:73454, pills 3127:73895 and 3127:73901); 18.3 (3081:32432).
- **Files:**
  - `packages/ui/src/speech/{dictation-targets.ts,DictationPill.tsx,terminal-dictation-preview.ts,DictationErrorToast.tsx}`
  - `shell/src/lib/os-bridge.ts` (+`dictation.insert`, focused frame only), the desktop bridge equivalent
  - the terminal view hook line (WS-1 file, additive)
  - tests: `tests/ui/speech/{dictation-targets,terminal-dictation-preview}.test.ts`, `tests/e2e/voice/{voice-dictation-terminal,voice-dictation-app-field}.e2e.test.ts`
- **Failing tests first:**
  - the terminal preview never writes to the PTY before Enter;
  - Esc and Ctrl+C discard the preview;
  - an insert into an unfocused iframe is rejected;
  - contenteditable keeps the caret;
  - every error path ends with "Nothing was typed" and no PTY or field mutation; the permission error offers "Open System Settings" and "Try again" on Electron and the browser site-permission hint on Web, through `ShellNotificationStack`;
  - the pill label equals the target label.
- **Acceptance:** dictation into the terminal prompt, a chat composer and a field inside an app, on Web and Electron.
- **Depends on:** C1; WS-2 bridge verb registry; WS-1 terminal view hook point.

### C3 feat(desktop): on-device speech models
- **Figma:** 24.5 Speech model, Language, Microphone (3127:74000).
- **Files:**
  - main process: `desktop/src/main/speech/{model-catalog.ts,model-downloader.ts,stt-worker.ts,stt-host.ts,ipc.ts}`, `desktop/src/shared/ipc-contract.ts` (+channels), preload, `desktop/package.json` (sherpa-onnx)
  - renderer: `desktop/src/renderer/src/features/voice/local-stt-adapter.ts`
  - settings UI: `packages/ui/src/voice-settings/{SpeechModelSection.tsx,MicrophoneSection.tsx}`
  - tests: `tests/desktop/speech/{model-downloader,stt-host,ipc}.test.ts`, `tests/ui/voice-settings/speech-model-section.test.tsx`
- **Failing tests first:**
  - SHA-256 mismatch deletes the file and shows Retry;
  - hosts are pinned and `redirect: "error"`;
  - a 30 s per-chunk timeout;
  - `.partial` sweep uses `lstat` and skips symlinks;
  - limits of ≤ 3 models and ≤ 4 GiB;
  - the worker restarts at 1 s, 5 s and 30 s, then falls back with consent;
  - IPC from an untrusted frame is refused (same check as `media-permissions.ts` `isTrustedMainRenderer`);
  - the packaged app from `build:desktop` loads the sherpa-onnx binary in the utility process and finalizes a fixture utterance (produced-artifact test, not a dev build);
  - "In use" is shown only after verification;
  - mic Test uploads nothing (no network spy calls).
- **Acceptance:**
  - Mac evidence: Parakeet at ≤ 500 ms per 5 s utterance on M1;
  - Linux CI: Whisper Tiny at ≤ 1.5 s;
  - signed and notarized builds.
- **Depends on:** S2; the `studio_v2_voice_local_stt` flag.

### C4 feat(voice-settings): dictation, privacy and Web parity states
- **Figma:** 24.5 Dictation, Privacy, System-wide talk (later) (3127:74000); 24.6 (3127:74270), shown as a disabled Later row.
- **Files:**
  - `packages/ui/src/voice-settings/{DictationSection.tsx,PrivacySection.tsx,VoiceSettingsSection.tsx,conflict-banner.tsx}`
  - the WS-15 Settings nav mount line
  - `tests/ui/voice-settings/{privacy-section,voice-settings-conflict}.test.tsx`
  - `tests/e2e/voice/voice-settings.e2e.test.ts`
- **Failing tests first:**
  - "Keep audio on this computer" forces the on-device engine; on Web it is disabled with a reason;
  - with "Save transcripts" off, conversational turns make no Chat journal writes. In a separate test, confirm a delegated task and assert that the WS-5 port receives one durable task turn containing only the confirmed text. The confirmation explains that the task is saved.
  - a 409 keeps the user's value and offers Use mine / Use theirs;
  - the system-wide toggle is not interactive.
- **Acceptance:** the full 24.5 page matches Figma side by side on Electron, and on Web with its documented exceptions.
- **Depends on:** B4 preferences store; C3 for the Electron rows.

### C5 refactor(voice): remove unmounted telephony and TTS stack
- **Files (deleted):**
  - `packages/gateway/src/voice.ts`
  - `packages/gateway/src/voice/{index,voice-ws,call-manager,call-store,response-generator,routes,webhook,usage,types}.ts`
  - `voice/providers/*`, `voice/tunnel/*`, `voice/tts/*`, `voice/audio/*`, `voice/stt/whisper.ts`
  - `tests/gateway/voice.test.ts` and `tests/gateway/voice/{audio,providers,stt,tts}/**`, plus the rest except `channel-voice` and `telegram-voice`
- **Moved:** `voice/stt/base.ts` → `speech/stt-provider.ts`, with its importers updated (`speech/managed-transcriber.ts`, `speech/gateway-runtime.ts`, `voice/channel-voice.ts`, `channels/telegram.ts`).
- **Conditional on Q4:** the platform `/voice/webhook/twilio` routing.
- **Failing tests first:** an import-graph test that `packages/gateway/src` has no module importing `voice/(tts|providers|tunnel)`.
- **Acceptance:** about 45 files, mostly deletions. Telegram voice notes still transcribe (`telegram-voice.test.ts` stays green).
- **Depends on:** none (independent of B).

## Stack D: `ws14-voice-kit` (D1 in Wave 2; D2–D4 in Wave 3)

### D1 feat(voice): interview mode and voice hello kit for Her onboarding
- **Figma:** C1 (3164:110754), C2 (3164:110963), C5 (3165:110892), C9 (3166:114509), C11 (3166:114901), C12 (3166:115112).
- **Files:**
  - `packages/ui/src/voice/{VoiceHello.tsx,VoiceWaveform.tsx,NotedChips.tsx,privacy-line.ts}`
  - `packages/gateway/src/voice/live/{interview.ts,say.ts}`
  - `voice-session.ts` (+`noted`, `mode:"interview"`, `audioLocality`)
  - `packages/client/src/voice.ts` (+`pause`, `resume`); `say` is a gateway-internal port on `voiceRuntime`, never a client method
  - tests: `tests/ui/voice/{privacy-line,voice-hello}.test.tsx`, `tests/gateway/voice/live/{interview,say}.test.ts`, `tests/e2e/voice/voice-hello-onboarding-kit.e2e.test.ts`
- **Failing tests first:**
  - the privacy line says "on your computer" only when `audioLocality=on_device`;
  - pause releases the mic in ≤ 1 s and keeps the session resumable for 10 min;
  - `say` is limited to 500 chars and is unreachable from HTTP, WS frames and `@matrix-os/client` (route inventory and SDK export tests);
  - "that's it" ends the answer only from the gateway's final input transcript; model output saying it does not;
  - with the mic denied, interview answers go through `text_input` in the same session;
  - interview mode never calls `delegate_task`.
- **Acceptance:** WS-7 renders C1, C2, C11 and C12 from the kit, and the side-by-side comparison passes.
- **Depends on:** B3; WS-7 brief ids; Q12 (whether `/ws/onboarding` moves onto this kit in Wave 2).

### D2 feat(speech): platform speech synthesis and the kernel speak tool
- **Figma:** 41.2 (3140:87453), consumed by WS-13.
- **Files:**
  - `packages/platform/src/speech/synthesis/{service.ts,routes.ts,adapters/openai-tts.ts}`
  - `packages/contracts/src/speech.ts` (+synthesis schemas)
  - `packages/gateway/src/speech/synthesizer.ts`
  - `packages/kernel/src/ipc-server.ts` (the `speak` tool uses the gateway synthesizer; the ElevenLabs env read is removed)
  - `tests/platform/speech/synthesis/*.test.ts`, `tests/kernel/speak-tool.test.ts`
- **Failing tests first:**
  - text over 2,000 chars → `invalid_request`;
  - admission and funding happen before the provider call;
  - no provider key is present in the kernel environment, and `config.json` `voice.elevenlabs_key` is no longer read;
  - output is bounded to 5 MB.
- **Acceptance:** WS-13 sends a WhatsApp voice note through `speech.synthesize`.
- **Depends on:** B2's credential scope expansion.

### D3 feat(voice): talk on Web Mobile
- **Figma:** 24.1 and 24.2, adapted.
- **Files:**
  - `packages/ui/src/voice/{MobileTalkSheet.tsx,audio/ios-unlock.ts}`
  - `tests/ui/voice/ios-unlock.test.ts`
  - `tests/e2e/voice/voice-talk-mobile.e2e.test.ts` (WebKit)
- **Failing tests first:** the AudioContext resumes inside the first tap gesture; press-and-hold on the rabbit maps to push-to-talk.
- **Acceptance:** live iOS Safari and Android Chrome evidence.
- **Depends on:** A4, B3; Q10 (M8 · Voice design).

### D4 test(voice): Native Mobile session conformance harness
- **Figma:** the mobile coverage rows owned by WS-17.
- **Files:** `packages/client/src/voice-conformance.ts` (a fixture runner usable from Jest) and `tests/contracts/voice-conformance.test.ts`.
- **Acceptance:** WS-17's React Native transport passes the same frame fixtures as Web.
- **Depends on:** B5.

## Wave summary and the merge contract step

- **Wave 1 (end):** S1 and S2 spikes.
- **End of Wave 1:** the WS-2 coordinator's shortcut contract PR (ids, `voice` group, `keyUp`, Q1/Q2 remaps, input-matcher keyUp).
- **Wave 2:** A1–A4, B1–B6, C1–C5, and D1 (WS-7's Her onboarding is Wave 2 and consumes it). B6 and C5 land only after their replacements are behind the flag and the dev build is green. C1 merges after B2.
- **Wave 3:** D2 (WS-13 WhatsApp voice notes), D3 (Web Mobile talk), D4 (WS-17 conformance).
- **Contract step:** a follow-up PR, owner WS-14, not before the first post-launch quality week, once every host bundle on `stable` uses `/internal/speech/live-sessions` and WS-7 has moved `/ws/onboarding` off the Gemini Live proxy (Q12). It deletes `gemini-live-proxy.ts`, its branch in `platform-websocket-upgrade.ts` and the gateway `GeminiLiveConnection` proxy path. (The credential-scope change needs no contract step: B2 swaps v2 for the v3 superset in one transaction.)

Every UI layer carries:
- the Figma frame ids and a side-by-side comparison;
- react-doctor;
- `build:shell:production`;
- live evidence for Web Canvas, Web Desktop and Electron Desktop (plus Web Mobile for A4 and D3), shared in Slack #tech;
- `SHELL_Z_INDEX` for every overlay, bar, pill and card, and `ShellNotificationStack` for toasts;
- the PostHog events named in the layer, with no audio, transcript or Chat content;
- Greptile 5/5;
- Hamed's approval before merge.

## Public docs deliverable

Required by the constitution (documentation-driven development) and the 2780 quality bar §7.

- **What:** a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` covering talk and dictation, voice personas, shortcuts, and using your own voice provider key on a self-hosted computer. Copy follows the shipped UI; no provider names or internal paths.
- **Owner:** the WS-14 builder (ENG-770), reviewed by Hamed. ENG-702 (website) does not cover it.
- **When:** drafted with the last user-visible layer of each stack, merged before `studio_v2_voice` passes internal rollout.
- **Done when:** the pages are live on matrix-os.com/docs and the site PR is linked from ENG-770 and from that last layer's PR body.

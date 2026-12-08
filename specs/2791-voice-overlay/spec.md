# 2791: Her voice mode and the rabbit overlay (Studio v2 WS-14)

Status: Draft · Owner: Hamed · Ticket: ENG-770 (parent ENG-756; links ENG-125, ENG-274, ENG-476) · Flags: `studio_v2` + `studio_v2_voice` · Design: Figma `USFVlYYFZ3WKJBAzFZSceC` · Supersedes: `specs/066-vocal-voice-mode`, the unmerged `specs/653-voice-companion-rebuild` (PR #3389). Extends `specs/120-platform-speech` and does not replace it.

## Goal and users

The owner talks to Matrix the way people talk to Samantha in "Her". The conversation is continuous and spoken, works from anywhere in Matrix, and the user can interrupt. The rabbit acts across computers, chats, files and agents, and asks before it does anything risky. A second, plainer mode types speech into whatever field has focus. The Matrix agent becomes the rabbit: a small mark that can be dragged and snapped to an edge, that shows when the agent needs you, and that opens into the agent panel.

- **Primary user:** an individual developer running agents on several computers, in Studio, Desktop or Canvas, on Electron or Web.
- **Secondary users:** WS-7 (Her onboarding, C1–C12), WS-12 (voice interviews), WS-13 (WhatsApp voice notes) and WS-17 (Native Mobile). They consume this workstream's voice session and speech APIs.

Non-goals for v1:
- a wake word;
- system-wide talk outside Matrix (frame 24.6, shown as "Later");
- voice cloning;
- per-user choice of provider. Voice is provider-agnostic: platform policy picks the adapter, and the user picks a persona.

## Current code (verified on origin/main, e85d1b5e55; re-checked on 1b7603845b, 2026-12-07)

| Area | Fact | Evidence |
|---|---|---|
| Aoede live voice | `/ws/vocal` opens Gemini Live per connection. It has no per-owner cap and no session registry. | `packages/gateway/src/server/voice-ws-routes.ts:98-146`, `vocal/ws-handler.ts:12-20` |
| Gemini credential | The relay goes through the platform. It falls back to the env `GEMINI_API_KEY` even in production. The **same** `geminiLiveConnection` also feeds WS-7's `/ws/onboarding` handler, so the platform relay cannot be removed while onboarding or any fleet host bundle still uses it. | `packages/gateway/src/server.ts:887-890, 1299`; `server/voice-ws-routes.ts:20-30` |
| Platform relay | `/internal/containers/:handle/gemini-live` injects the platform key. It has **no funding, metering or session cap**. | `packages/platform/src/gemini-live-proxy.ts:11-60`, `platform-websocket-upgrade.ts:147-159` |
| Shell overlay | `VocalPanel` mounts from the ⌘K command "Toggle Aoede" even though `VOICE_HIDDEN = true` hides the dock button. | `shell/src/components/Desktop.tsx:606-626, 667-671, 1199, 1333`; `shell/src/lib/feature-flags.ts:10` |
| Dictation | Record → stop → transcribe is wired through the platform on Web and Electron chat composers. | `packages/ui/src/speech/*`, `shell/src/components/chat/ChatInput.tsx:155,507`, `desktop/.../DesktopSpeechInputControl.tsx`, `packages/gateway/src/speech/routes.ts` |
| Speech platform | One admission boundary, `speech_operations`, funding and allowance. Dictation only. | `packages/platform/src/speech/DOMAIN.md`, `database/migrations/speech.ts` |
| Shortcuts | A shared registry. Electron runs shortcuts from `before-input-event`, which delivers key-down and key-up for the whole page, but the matcher today **returns on anything but `keyDown`** and carries only the Apps group, so hold-to-talk needs a matcher change. `chat.new-thread` already holds ⌘J. | `packages/contracts/src/keyboard-shortcuts.ts:174`, `desktop/src/main/shortcuts/input-matcher.ts:1-7, 94` |
| Draggable widget | The onboarding widget has corner-anchored drag logic. | `packages/ui/src/onboarding-widget/position.ts`, `use-widget-position.ts` |
| Open stack | ENG-476 #3389→#3392 (drafts, last touched 2026-11-17) holds `contracts/voice-session.ts`, the `VoiceMediaAdapter` seam and a Gemini adapter. | GitHub |

Where the gap reports disagree with the code, the code wins:
- `/ws/voice` has **no route**. It exists only as a query-token allowlist entry (`auth.ts:122`), so there is nothing to "merge".
- `voice/stt/whisper.ts` is not a live third stack. Its only importers are its test and `voice/index.ts`, which no production module imports.
- `VocalPanel` is reachable through the ⌘K command. It is not fully gated.

## Scope by Figma frame

| Frame (node id) | Requirement |
|---|---|
| 18.7 Top bar · rabbit icon states (3084:32753; variants 3084:32778–32885; motion note 3084:32894; note 3102:57451) | OV-1 |
| `Studio/Titlebar` (3031:98) as drawn in 24.1/24.3/24.4/24.5: the mic button beside the rabbit mark | OV-1, TK-1 (see Q11) |
| 18.5 Minimized rabbit (3084:32551; note 3102:57448): Minimized·Studio 3084:32555, Mid-drag·Desktop 3084:32571 ("Release to snap right" 3084:32588), Snapped·Canvas 3084:32589 (edge tab 3084:32600, "Tucked into the edge · click or ⌘J to open"), Attention badge·Desktop 3084:32603 (badge 3084:32614, peek 3084:32621) | OV-2, OV-3 |
| 76 Mascot · E Usage · Floating rabbit overlay (3160:126197): 72 px 3D head bubble, amber working ring, hover card "the rabbit · working · Drafting launch notes · 2 tasks need you · Click to open Chat · drag to move" | OV-2, OV-3 (size conflict with 18.5, see Q9) |
| 18.4 Expanded over Studio (3081:32840; panel 3081:32930; callouts 3081:33049, 3081:33053; note 3102:57445) | OV-4, OV-5 |
| 16.1 Studio side panel (3082:31750; note 3102:57442) | OV-6 |
| 16.3 Home chat across contexts (3082:32512; note 3102:57454) | Consumed from WS-5/WS-4. The overlay supplies the entry point only (OV-5). |
| 38.6 "Ask about this" (3173:2; note 3152:107507) | Owned by WS-10. The overlay supplies `openMatrixAgent({ context })` (OV-7). |
| 24.1 Talk · listening over Studio (3126:72400; talk bar 3126:72497; caption 3126:72458; note 3126:72500) | TK-1, TK-2, TK-3 |
| 03 Components · `Studio/Talk rabbit` (3126:72399): State=listening 3126:72372, thinking 3126:72382, speaking 3126:72398 | TK-3 (no idle variant is drawn; idle reuses the minimized rabbit) |
| 24.2 Talk · captions over Desktop (3126:72501; talk bar 3126:72621 with the voice picker and the pause and close icon buttons 3126:72608, 3126:72614; note 3126:72624) | TK-4, TK-5, TK-6 |
| 24.3 Talk · acting while talking (3126:72667; talk bar 3126:73172; caption 3126:73133; note 3126:73218) | TK-7, TK-8 |
| 24.4 Dictation into terminal and app field (3127:73454; pills 3127:73895, 3127:73901; note 3127:73904) | DC-3, DC-4 |
| 18.2 Voice in chat · live transcription (3081:32079; idle composer 3081:32419; note 3102:57366) | DC-1, DC-2 |
| 00 Cover · parity checklist row "Voice input" (3086:39448, t3code parity ✓) | DC-1 |
| 18.3 Voice in terminal · and failures (3081:32432; error actions 3081:32825 "Open System Settings", 3081:32830 "Try again"; note 3102:57369) | DC-4, DC-5 |
| 24.5 Settings · Voice (3127:74000; note 3127:74269) | ST-1 … ST-6 |
| Pointers 18.1 (3181:123614), 24.5 moved (3181:123626) | None (navigation markers) |
| 24.6 System-wide talk (later) (3127:74270; other-app window 3127:74324; note 3127:74355) | ST-6: a disabled "Later" toggle. No implementation. |
| 57 CLI map row `matrix discover · matrix voice` (3152:111409, "Later") | Non-goal for v1 (`matrix voice` CLI); WS-2 owns the CLI. |
| 74 Brain band C · "Her" onboarding (3158:149592) | Section header for the rows below |
| C1 voice hello (3164:110754; note 3164:110962), C12 dark (3166:115112; note 3166:115195) | HR-1 |
| C2 tell me about your life (3164:110963; `Studio/Talk rabbit` 3164:111130, "Listening… say 'that's it' when you're done") | HR-2 |
| C5 here's what I learned (3165:110892; `Studio/Talk rabbit` 3165:111241 asking "Mum isn't in your contacts by name. Who is she?") | HR-3 (spoken question and its spoken answer). The rest of the screen is WS-7. |
| C9 processing on your computer (3166:114509) | HR-4 |
| C11 paused (3166:114901) | HR-5 |
| C3, C4, C6, C7, C8, C10 (3164:111150, 3164:111421, 3165:111276, 3165:111612, 3166:113960, 3166:114695) | WS-7. No voice-specific requirement. |
| A4 quick capture (3158:157706), 32.3 voice interviews (3137:82225), 78 Discover tile "Interview · mic blocked" with "Answer in writing" (3188:200314), 41.2 WhatsApp voice notes (3140:87453) | WS-7 / WS-12 / WS-13 consume DC-API, HR-API (`microphone_denied` plus the typed fallback) and SY-1 |
| 📱 Mobile · M8 Voice (section 3210:190621) | **Empty in Figma**: a header only ("Her mode full screen and the voice short…"). The Web Mobile rows below are a proposal (Q10); Native Mobile is WS-17. |

## Requirements

### Rabbit overlay
- **OV-1** The rabbit mark replaces the agent icon in the Studio and Desktop top bars. It has three states:
  - idle;
  - working: a ring breathes around the mark on a 2.4 s loop, with opacity going from 20% to 60%;
  - needs-you: a solid dot.
  Under reduced motion the working ring is static. The mark uses the Matrix DS rabbit (`Mascot/Rabbit flat`): Forest on light, Sentinel on dark (18.7). The needs-you count equals the WS-4 inbox `needs` count, and the top-bar dot and the minimized-rabbit badge read the same store, so they never disagree. Clicking the mark opens the agent. The titlebar mic button next to the mark starts and ends talk, the same as a tap on the talk shortcut (Q11).
- **OV-2** Minimized, the agent is a 48 px rabbit (size pending Q9) that can be dragged with the pointer, or moved with the arrow keys when focused (Shift+arrow moves it 32 px). Behaviour:
  - snap zones light up within 96 px of an edge, and release snaps the rabbit to the nearest edge;
  - "tucked" leaves 50% of the rabbit visible;
  - position is remembered per view (Studio, Desktop, Canvas) and per device;
  - the position is clamped on resize and can never leave the viewport;
  - on Web Canvas the drag is target-gated: pointer and wheel events on the rabbit never reach the canvas pan handlers (repo rule), and a canvas pan never moves the rabbit;
  - hover shows the status card from 76 Mascot ("the rabbit · working", the current activity, the needs-you count, "Click to open Chat · drag to move");
  - layering uses `SHELL_Z_INDEX` (above app windows, below Settings and hard gates); no ad-hoc `z-[…]`.
- **OV-3** The attention badge shows the needs-you count. A peek hint names the item ("fix-ci needs you · approve the test run?") and has Open, which goes straight to the item. The peek auto-hides after 6 s and never covers the composer.
- **OV-4** Expanded, the agent shows the greeting, the quick starts, the composer and "Matrix AI · Change". It adds context chips for the current project, tab and computer, taken from WS-3 `useActiveContext()`. A chip can be removed for this message.
- **OV-5** "Open as chat tab" moves the overlay's chat into a Chat tab, through WS-5 `openChatTab(chatId)`, keeping the draft. ⌘J toggles the overlay (see Q1).
- **OV-6** In Studio, ⌘⇧K docks the same agent as a side panel. It is the same chat and state as the overlay, never a second agent.
- **OV-7** `openMatrixAgent({ context?: AgentContextRef[], prefill?: string })` is exported for other workstreams.

### Talk mode ("Her")
- **TK-1** The talk shortcut (default ⌘⇧Space, see Q2) and the titlebar mic button work anywhere in a Matrix window: Studio, Desktop, Canvas, a terminal, and app iframes. Two modes:
  - hands-free: a tap starts the conversation and another tap ends it;
  - push-to-talk: hold to talk, release to send.
  On Electron, key-up comes from `before-input-event`. On Web, it comes from the shell's key listener plus a bridge forwarder inside app iframes.
- **TK-2** The listening state paints within 1 frame of the shortcut. Capture starts on the shortcut, not on `ready`: audio captured before the session is ready is buffered (cap 3 s of 16 kHz PCM16, about 96 KB; the oldest audio is dropped beyond it and the caption shows "Connecting…") and sent once, in order, after `ready`, so the first word is not lost. Opening a session is bounded by the 8 s connect timeout.
- **TK-3** The rabbit orb has four states: listening (input level), thinking, speaking (output level) and idle. A caption shows the provisional transcript in faint ink.
- **TK-4** Replies play in the selected persona voice, with live captions of both sides when captions are on. The caption list keeps the last 200 segments.
- **TK-5** Barge-in: when the user speaks during playback, the client stops audio **within 400 ms (target p95 250 ms)**. It does this locally (client VAD, ≥120 ms of voiced input), then sends `interrupt { responseId, playedThroughMs }`. Queued audio is discarded, never resumed. When "Interrupt by speaking" is off, only the shortcut or a tap interrupts.
- **TK-6** The talk bar shows the orb, the mode, a hands-free toggle, a shortcut hint, the voice picker ("Voice: Juniper ▾", 24.2; a change applies from the next reply and is saved as a preference), Pause (HR-5 semantics) and a close button. When "Interrupt by speaking" is on, the caption card reads "Speak any time to interrupt".
- **TK-7** Acting while talking:
  - The live model has exactly two tools, `delegate_task` and `check_task`.
  - Work runs as an ordinary turn in the session's canonical Chat, through the WS-5 Chat admission. Matrix Pi owner tools carry their own authority.
  - Action chips appear **only** from canonical Chat tool events, never from the model's speech. A tool-start event shows an in-progress chip ("Started bun run test", warning tone); its tool-result event turns it done ("Opened terminal · build-server", success tone) or failed. A chip whose tool never reports a result turns failed after the 45 s thinking watchdog.
- **TK-8** Risky actions:
  - A canonical approval that is pending in the voice Chat shows a confirmation card: "Delete branch …? Say 'yes' or 'cancel', or tap."
  - A spoken answer resolves it only when the **gateway's** final input transcript for the user turn matches the confirm grammar while the card is shown (30 s window). The approval is then resolved through the canonical approvals service with `source: "voice"` and the approval's revision.
  - Model output can never resolve an approval.
  - Destructive approvals need "yes" plus a tap on Electron/Web when the input confidence is under 0.8 (see Q6). Adapters that report no confidence are treated as below 0.8.
  - The card names the action and its computer ("Delete branch race/opencode on build-server?") and offers Cancel and the primary action, matching 24.3.
- **TK-9** One live session per owner, across all of the owner's runtimes: a new session supersedes the old one with `ended{reason:"superseded"}`, even when the old one runs on another computer. The platform enforces this (owner-wide unique index on platform-reserved talk sessions); a self-hosted runtime without the platform enforces it on that runtime only. A session ends after 90 s idle and at 30 min. "Thinking" for more than 15 s shows "Still working…", and more than 45 s shows a failed state with Retry.
- **TK-10** Provider-agnostic:
  - Gateway adapters implement `VoiceMediaAdapter`: `gemini_live` (first), `openai_realtime` (second) and `mock` (test only, rejected when `NODE_ENV=production`).
  - Platform policy chooses the adapter and model for each new session. A running session keeps its adapter (spec 120 US-09.4).
  - The same contract fixture suite passes on every adapter.

### Dictation
- **DC-1** Every composer has a mic button and the dictation shortcut (⌘E on Mac; Ctrl+Alt+E elsewhere, because Ctrl+E is readline end-of-line). Three modes:
  - Auto: tap to start and stop, or hold;
  - Hold;
  - Toggle.
- **DC-2** Live transcription: settled text in normal ink, provisional text in faint ink, a waveform and a timer ("Listening · 0:07"), with the hint "Release ⌘E to stop · Esc to cancel". Nothing sends until Enter. Esc cancels the dictation and leaves the draft exactly as it was before dictation began. The existing spec 120 draft rules hold: append once, keep edits, and fence the generation on navigation.
- **DC-3** Dictation types into the focused target:
  - input, textarea or contenteditable;
  - an xterm prompt;
  - a field inside an app iframe, through the bridge `MatrixOS.dictation.insert`, accepted only for the focused frame.
  A pill reads "Dictating into <target label>".
- **DC-4** In a terminal, dictated text is shown as a faint-ink preview overlay and is **never** written to the PTY until Enter. Esc discards. Ctrl+C never sends the preview.
- **DC-5** Failures stop cleanly, say what to do, and confirm "Nothing was typed": no permission, no device, model not downloaded, allowance exhausted, timeout. The permission error offers "Open System Settings" and "Try again" on Electron (18.3); on Web it names the browser's site-permission control instead, because a page cannot open OS settings. Error toasts go through the shared `ShellNotificationStack`.
- **DC-6** Engines:
  - cloud live: the platform `speech:live_transcribe` adapter, on Web and Electron;
  - on-device: Electron only, a utility process running sherpa-onnx with the 24.5 catalog (Parakeet Unified EN, Parakeet TDT v3, Whisper Large v3 Turbo, SenseVoice, Whisper Tiny).
  - The engine is chosen in Settings. Electron falls back to cloud only after the user says yes.

### Settings · Voice (24.5)
- **ST-1** Talk mode: shortcut recorder, Hands-free/Push-to-talk, and the Interrupt-by-speaking toggle.
- **ST-2** Voice and persona: voice picker (persona id; "Juniper · warm" is the default), speaking speed 0.8–1.5× (disabled with a reason when the adapter lacks `supportsSpeed`) and Captions.
- **ST-3** Dictation: toggle, shortcut, and Auto/Hold/Toggle.
- **ST-4** Speech model, On this computer or Cloud:
  - a table with quality, size, Download, progress (%), "In use" and "Recommended";
  - "In use" is shown only after SHA-256 verification;
  - Language: Auto-detect or one of the model's rated languages.
- **ST-5** Microphone: an input picker (System default), a live level meter, Test (records 3 s and plays it back locally; nothing is uploaded), and Stop after silence (10 s, 30 s, 1 min, 2 min, never).
- **ST-6** Privacy:
  - "Keep audio on this computer" forces the on-device engine for dictation. It is disabled on Web, with the reason shown.
  - "Save transcripts to chat history" is on by default; off makes transcripts session-only.
  - "System-wide talk (later)" is a disabled toggle with a Later badge.

### Her onboarding voice kit (consumed by WS-7)
- **HR-1** `VoiceHello` provides the rabbit plus a waveform that follows output level, Start talking / Type instead, in light and dark. The privacy line comes from the real pipeline: "Your voice is turned into text on your computer" **only** when the input engine is on-device. Otherwise the line names the cloud and says that Matrix keeps no audio.
- **HR-2** Interview mode is a voice session with `mode: "interview"` and a WS-7-supplied brief id. Its live transcript emits `noted` chips that WS-7 can correct. The user ends their answer by saying "that's it" (C2): like the confirm grammar, this matches only the gateway's final input transcript, never model output. When the microphone is unavailable, interview mode falls back to typed answers in the same session (`text_input`), as in the 78 Discover "Answer in writing" tile.
- **HR-3** The gateway-internal port `voiceRuntime.say(sessionId, text)` lets a server-side caller (WS-7's onboarding service) speak a question (C5 "asks by voice when unsure"), with a limit of 500 chars. It is not exposed through HTTP, WS frames or `@matrix-os/client`. The user's spoken answer arrives as an ordinary `transcript.final`.
- **HR-4** Each session reports its `audioLocality` (`on_device | cloud`) for C9.
- **HR-5** Pause releases the microphone within 1 s, flattens the waveform and keeps the session resumable for 10 min.

### Synthesis (consumed by WS-13)
- **SY-1** The platform speech service adds a `synthesize` operation: text up to 2,000 chars → Opus or MP3, persona voice, funded and admitted like transcription. The kernel `speak` tool (`packages/kernel/src/ipc-server.ts:743-812`, which reads `ELEVENLABS_API_KEY` or `voice.elevenlabs_key` from `config.json`) moves onto it; both key reads are removed.

## UX rules from the quality bar, applied

- **Perceived latency:**
  - The shortcut paints the listening state within 16 ms.
  - Hovering or focusing the rabbit or the titlebar mic prefetches `capabilities`, the voice runtime chunk and the audio worklets. It never creates a session, a ticket or a platform reservation, and never supersedes a running session: an idle hover must cost nothing.
  - The overlay chunk loads at idle after first paint. The voice runtime (worklets) loads on first hover or shortcut.
  - The skeleton appears only after 150 ms.
- **Optimistic UI:**
  - Preference changes apply instantly and reconcile with `If-Match: <revision>`. On 409, the user's value stays visible with "Changed on another device · Use mine / Use theirs".
  - The rabbit position saves locally and synchronously.
- **Coyote time:**
  - 800 ms of missed session heartbeat shows "Reconnecting…" on the talk bar; 5 s shows the offline state, with captions kept.
  - Drag snap accepts a release within 24 px outside a zone.
  - The barge-in VAD needs 120 ms of voiced input so a cough does not cut the reply.
  - Closing the talk bar mid-reply has a 5 s "Resume" affordance.
- **Hitstop:** an 80 ms settle plus one accent pulse, used only when a spoken or tapped confirmation of a risky action is accepted. Skipped under reduced motion. Never used on captions or chips.
- **Graceful degradation:**
  - No microphone permission, or no device: talk falls back to typing in the same overlay.
  - Live talk unavailable (policy, funding or an older gateway): the talk bar says why and offers dictation. An older gateway returns 404 on capabilities and the UI shows "Update your computer to use talk".
  - On-device model missing: offer Download or Use cloud once.
- **Progressive disclosure:**
  - Settings shows common options first.
  - The provider and model are never shown. Persona is the user's control.
  - The model table is collapsed to the in-use row until "Show all models".
- **Information scent:**
  - The badge count and peek name the item and its computer.
  - Action chips name the computer and the verb.
  - The dictation pill names its target field.
  - The talk bar shows the voice name.
- **Liveness:**
  - Every voice state has a timeout and an owner (listening 30 s with no speech in push-to-talk → idle; thinking 15 s and 45 s; connect 8 s).
  - The orb never shows "listening" while the mic is closed, because the state is derived from the `MediaStreamTrack.readyState`.
- **Deadlock freedom:**
  - The session host holds no lock across provider I/O.
  - Delegated work never waits on the voice session: it is a canonical turn.
  - A confirmation card waits at most 30 s, then falls back to the normal approval surface in the inbox.
- **Linearizability:**
  - Session frames carry `epoch` and `seq`. The client drops any frame from an older epoch, so there is no stale audio after a reconnect.
  - An approval resolves exactly once through the canonical revision check. A tap and a spoken "yes" racing each other produce one resolution and one 409.
- **Vacuously true:**
  - No "Done" chip without a tool-result event.
  - `no_speech` reads "Didn't catch anything". It is never inserted as empty text.
  - "In use" is shown only after verification.
  - The privacy copy never claims on-device when the engine is cloud.
  - The test lanes assert that at least one voice e2e ran.

## Data model and contracts

**Platform Postgres (expand only; new migration `packages/platform/src/database/migrations/speech-live.ts`):**
- `speech_live_sessions` columns:
  - `id` text pk (`sls_…`);
  - `owner_id`, `machine_id` (FK `user_machines`, cascade like `speech_operations`), `runtime_slot`;
  - `capability` (`talk | live_transcribe`);
  - `adapter_id`, `model`, `policy_revision`;
  - `state` (`reserved | active | settling | settled | uncertain | cancelled`, CHECK);
  - `reserved_microusd`, `settled_microusd`, `input_audio_ms`, `output_audio_ms`, `usage_source` (`provider | conservative`);
  - `started_at`, `last_heartbeat_at`, `ended_at`, `end_reason`, `revision`, `created_at`, `updated_at`.
- **No audio, transcript or Chat content.**
- Index `(owner_id, state)`. A partial unique index `(owner_id) WHERE capability = 'talk' AND state IN ('reserved','active')` enforces one live talk session per owner in the platform database, across runtimes (TK-9). Each gateway's in-memory map only mirrors its own sessions. Dictation (`live_transcribe`) is not in that index, because two may run per owner; its cap is counted under the existing speech advisory lock.
- Supersede is one transaction: lock the old talk row (`SELECT … FOR UPDATE`), move it to `settling` with `end_reason = 'superseded'` and `WHERE revision = :base`, then insert the new row. The old row may belong to another runtime. After the commit the platform closes that session's `/internal/speech/live-sessions/:id/relay` socket with reason `superseded`; the old runtime then sends `ended{reason:"superseded"}` to its client. If that runtime missed the close, its next live heartbeat (sent every 10 s) gets 409 `superseded` and it ends the same way. Billing for the old session stops at the supersede time, so two sessions are never charged at once. A concurrent second start loses on the partial unique index and retries once; it never leaves two active rows.
- The platform reservation is created when the gateway receives the session's first `start` frame, not when `POST /api/voice/sessions` issues the ticket.
- Credential scopes: the column already carries `ai_runtime_credentials_scope_v2_check` (`ai:invoke`, `speech:transcribe`). A second, wider CHECK cannot sit beside it, because Postgres enforces every CHECK on new rows and v2 would still reject `speech:live`. The migration therefore drops v2 and adds `…_scope_v3_check` (`ai:invoke`, `speech:transcribe`, `speech:live`, `speech:synthesize`) in **one transaction**, `NOT VALID` then `VALIDATE`. The superset is backward compatible: older host bundles only send the old scopes. The same drop-and-add applies to `speech_operations.source_kind`, which gains `synthesis`.
- Column names follow `speech_operations` (`owner_id`, not `clerk_user_id`).

**Gateway:**
- No new table.
- Voice preferences are an owner config file, `system/voice/preferences.json` (`version: 1`, `revision`). They are written through `withOwnerFileMutation`, the same pattern as `notifications/preferences-store.ts`. Unknown fields are kept for forward compatibility.
- When saving is on, transcripts are journaled into the canonical Chat through WS-5. When saving is off, transcripts live only in session memory.
- “Save transcripts” controls voice journaling. An explicitly confirmed delegated task still creates its own Chat turn. Tell the user at confirmation that the task is saved, and submit only the task text they confirmed.

**Electron local:** the model manifest (`id`, `sha256`, `bytes`, `installedAt`) lives in the existing local store. Model files go in `userData/speech-models/<id>/`.

**Contracts (subpath exports, no `index.ts` edits):**
- `@matrix-os/contracts/voice-session`: the #3390 schemas, trimmed:
  - `VoiceClientFrame`: `start`, `audio`, `capture`, `interrupt`, `playback_ack`, `text_input`, `pause`, `resume`, `end`, `ping`;
  - `VoiceServerFrame`: `ready`, `state`, `transcript.provisional`, `transcript.final`, `response.audio`, `response.segment`, `interrupted`, `action.chip`, `confirmation.request`, `confirmation.resolved`, `noted`, `backpressure`, `error`, `ended`, `pong`;
  - `VOICE_SESSION_LIMITS`, `SafeVoiceErrorCode`.
- `@matrix-os/contracts/voice-preferences`: `VoicePreferencesSchema`, `VoicePreferencesPatchSchema`, `VoicePersonaIdSchema`.
- `@matrix-os/contracts/speech-live`: the platform live reserve/extend/settle bodies and the dictation stream frames.
- `@matrix-os/contracts/keyboard-shortcuts` (additive): action ids `voice.talk`, `voice.dictate`, `agent.toggle`, `agent.side-panel`; group `voice`; a `keyUp: true` flag for hold actions.

**Gateway routes (OpenAPI generated via WS-2):**

| Method | Path | Body limit | Response |
|---|---|---|---|
| GET | `/api/voice/capabilities` | n/a | `{contractVersion, talk:{status,reason?,personas[],supportsSpeed,maxSessionMs}, dictation:{cloudLive:bool}, audioLocalityDefault}` |
| GET / PATCH | `/api/voice/preferences` | 8 KiB | `VoicePreferences`. PATCH needs `If-Match`. |
| POST | `/api/voice/sessions` | 4 KiB | `{sessionId, ticket, wsPath, epoch, limits}`. Body: `{chatId?, mode:"talk"|"interview", turnMode, surface, locale?, briefId?}` |
| DELETE | `/api/voice/sessions/:sessionId` | 1 KiB | 204 |
| WS | `/ws/voice/session?ticket=` | frame ≤ 32 KiB | frames |
| POST | `/api/speech/dictation-sessions` | 2 KiB | `{ticket, wsPath, engine:"cloud_live"}` |
| WS | `/ws/speech/dictation?ticket=` | frame ≤ 16 KiB | provisional and final segments |

**Platform internal routes** use the runtime HMAC credential:
- `POST /internal/speech/live-sessions`, `…/:id/heartbeat`, `…/:id/settle`;
- `POST /internal/speech/synthesize`;
- WS `/internal/speech/live-sessions/:id/relay`, a provider-keyed pass-through. It supersedes `gemini-live-proxy.ts` for talk, but the legacy relay stays mounted (deprecated) until the contract step: WS-7's `/ws/onboarding` and every host bundle already in the fleet still call it.

**SDK (`@matrix-os/client`, module `voice`):**
- `voice.capabilities()`, `voice.preferences.get()`, `voice.preferences.update(patch, revision)`;
- `voice.sessions.open(opts) → VoiceSessionHandle` with `send`, `on`, `interrupt`, `pause`, `resume` and `end`. Server-side speech output uses `voiceRuntime.say`.
- `speech.dictation.open(opts) → DictationHandle`.

**UI events** (in-process, `packages/ui/src/voice/events.ts`): `voice.state`, `voice.caption`, `voice.action`, `voice.confirmation`, `dictation.state`. The rabbit and the talk bar read one store, fed by one session stream.

## Security architecture

| Route | Auth | Notes |
|---|---|---|
| `/api/voice/*`, `/api/speech/dictation-sessions` | `requireRequestPrincipal`, owner only | Collaborators get 403. `chatId` must be owned by the principal and unshared. |
| `/ws/voice/session`, `/ws/speech/dictation` | Two checks: the normal gateway owner auth on upgrade (browser query token, so the paths are added to `WS_QUERY_TOKEN_PATHS`), **and** a single-use HMAC ticket (60 s, bound to principal, session and epoch) validated in the handler before any frame is processed | A ticket for another principal, a replayed ticket or an expired one closes the socket with `invalid_ticket` before audio flows. `/ws/voice` and `/ws/vocal` are removed. |
| Platform `/internal/speech/live-*`, `/internal/speech/synthesize` | Runtime-bound speech HMAC credential, scope `speech:live` / `speech:synthesize` | Provider, model and price come only from policy. Mutating routes use `bodyLimit` (live reserve/heartbeat/settle 4 KiB, synthesize 8 KiB). |
| Platform legacy `/internal/containers/:handle/gemini-live` | Unchanged (platform verification token) | Kept, deprecated, until the contract step (see Data model). |
| Electron speech IPC | Trusted main-renderer only | Same check as `media-permissions.ts:26-36`. Model URLs are a pinned allowlist. |

**Third-party data flow:** in talk, the user's audio and the model's replies stream through the platform relay to the provider chosen by policy (Google Gemini Live first, OpenAI Realtime second). In cloud dictation and synthesis, audio or text goes to the policy's transcription or TTS provider. Neither Matrix nor the providers are sent Chat history beyond what the session's context rebuild needs. On-device dictation sends nothing. Settings and the onboarding privacy line state this truthfully (HR-1, ST-6).

Rules:
- Every frame is Zod-validated after `JSON.parse`; binary audio is length-checked before parsing.
- `text_input` is limited to 4,000 chars.
- Bridge `dictation.insert` accepts at most 32,000 chars, and only into the frame that has focus.
- Errors use the `SafeVoiceErrorCode` enum (`session_limit_reached`, `unavailable`, `allowance_exhausted`, `microphone_denied`, `provider_unavailable`, `timeout`, `invalid_frame`, `invalid_ticket`, `microphone_lost`). Provider names and raw errors are logged server-side with coarse classes only. Logs never contain audio or transcripts.
- On a managed runtime (platform internal URL configured), the gateway never reads `GEMINI_API_KEY` or `OPENAI_API_KEY`: the `server.ts:887-890` fallback applies only when no platform is configured. Self-hosted runtimes have no platform policy; whether they may use an owner-supplied key or show talk as unavailable is Q13. Either way the fallback is chosen once at startup, not per request, and the key never appears in a URL, frame, log or error.
- `POST /api/voice/sessions` is rate-limited to 10 per minute per owner (429 `session_limit_reached`), so supersede churn cannot run up platform reservations.
- Chat ids, brief ids and persona ids are validated with bounded Zod schemas (`SAFE_SLUG`-style) at the route boundary; the `voice/preferences.json` path is fixed, never built from input.
- Model downloads use `fetch` with `AbortSignal.timeout(30_000)` per chunk, `redirect: "error"` and pinned hosts, and verify SHA-256 before the file is renamed into place.

## Integration wiring

Startup:
1. The gateway creates the `voiceRuntime` (adapter registry, session registry, ticket store) after `speechRuntime` (`server.ts:314`).
2. Routes mount next to `/api/speech` (`server.ts:1209`).
3. The WS routes register in `voice-ws-routes.ts`, replacing `/ws/vocal`.
4. Shutdown order: stop accepting tickets → send `ended{server_shutdown}` to every session and dictation socket → settle open platform reservations (bounded 5 s, then left for the platform's stale-heartbeat recovery) → close provider relays → clear the sweep and ticket timers → then the Chat services close.
5. Cross-package calls use dependency injection: `voiceRuntime` receives the WS-5 ports (`chatAdmission`, `approvals`, `chatEvents`, `resolveDefaultMatrixChat`) and the platform speech client at construction; no `globalThis`. The kernel `speak` tool receives the gateway synthesizer through the existing IPC dependency object, resolved at registration time (a missing synthesizer fails registration, not the call).

Gates:
- Gateway env `MATRIX_VOICE_LIVE_ENABLED`, off by default.
- Platform policy `speech.live.enabled`.
- PostHog `studio_v2` && `studio_v2_voice`.
- `studio_v2_voice_local_stt` gates on-device engines.
- Rollback is a flag flip; the fallback is dictation and the typed overlay.

**Contract step** (a follow-up PR, owner WS-14, after the first post-launch quality week): when every host bundle on `stable` uses `/internal/speech/live-sessions` and WS-7 has moved `/ws/onboarding` onto `voice.sessions` (`mode: "interview"`), delete `gemini-live-proxy.ts`, its upgrade branch in `platform-websocket-upgrade.ts`, and the gateway `GeminiLiveConnection` proxy path.

**Consumes:**
- WS-2: `@matrix-os/client` core, the OpenAPI generator, the lint boundary, bridge `os-bridge` verbs.
- WS-3: `packages/ui` tokens and primitives, `useActiveContext()`, the top-bar slot `topBar.agentSlot`, the Studio side-panel host.
- WS-4: `agents.inbox.counts`, `agents.inbox.list` and `agents.stream.subscribe({ cursor })`, from which the overlay derives its local `AgentInboxModel` (needs count and items).
- WS-5:
  - `chatAdmission.submitTurn`;
  - `approvals.respond(approvalId, revision, source)`;
  - `chatEvents.subscribe(chatId, cursor)`;
  - `openChatTab(chatId)`;
  - `resolveDefaultMatrixChat(principal)`: the most recent generic, unshared Matrix Pi Chat, created if missing.
- WS-6: the `Mascot/Rabbit flat` asset in `packages/brand`.
- WS-15: the Settings nav mount for `VoiceSettingsSection`.

**Produces:**
- `voice.*` / `speech.dictation.*` SDK;
- `openMatrixAgent`, `RabbitMark`, `MatrixAgentOverlay`, `TalkBar`, `VoiceHello`, `VoiceWaveform`, `DictationTargetRegistry`;
- the platform `speech:synthesize` operation;
- the `voice.state` event.

## Failure modes

| Case | Behaviour |
|---|---|
| Provider or relay drop | `error{provider_unavailable, retryable}`. One automatic reconnect within 5 s starts a new epoch. If saving is on, rebuild context from Chat. If saving is off, rebuild it from bounded session memory without writing a transcript. Replay no frames. A second failure shows Retry. Test both transcript settings. |
| Gateway restart | The session ends. Delegated turns are durable Chat turns and continue. The UI shows "Talk ended · Start again". |
| Platform restart while a session is reserved | A heartbeat older than 60 s marks it `uncertain` and settles it conservatively (spec 120 recovery). It is never treated as free. |
| Two tabs, devices or computers start talk | The platform's owner-wide partial unique index: the newer session wins. The platform closes the older session's relay at once (same or another runtime); a runtime that missed the close ends at its next heartbeat (≤ 10 s). Billing stops at the supersede time. |
| Replayed, expired or foreign ticket | The socket closes with `invalid_ticket` before any audio is read; nothing is reserved. |
| Settle call fails after the relay closed | The row stays `settling`; the platform's stale-heartbeat recovery settles it conservatively. The gateway does not retry the settle in a loop (one retry after 5 s). |
| Tap and voice confirm race | The canonical revision check leaves exactly one winner; the loser sees "Already answered". |
| Device unplugged or permission revoked mid-session | Capture stops, the state goes to `microphone_lost`, and the typed fallback is offered. |
| Offline browser | Talk is disabled with "Offline". Dictation on Electron on-device still works. |
| Budget exhausted mid-session | The platform cuts the relay at the reserve. The client hears a final spoken line, rendered from a local string, then sees `allowance_exhausted`. |
| Utility process crash (on-device STT) | Restart with backoff 1 s, 5 s, 30 s, at most 3 times, then fall back to cloud with consent. The draft is kept. |
| Corrupt or partial model | It fails SHA-256 and is deleted. The UI shows "Download failed · Retry". |

## Resource management

- **Gateway:**
  - ≤ 8 live sessions per gateway; 1 talk and 2 dictation sessions per owner;
  - ticket map capped at 64 with a 60 s TTL;
  - registry sweep every 30 s by `lastTouched`;
  - inbound ≤ 100 frames/s;
  - outbound queue ≤ 2 MiB per session (audio dropped first, control frames never; a `backpressure` frame is sent);
  - ≤ 3 in-flight delegations per session;
  - shutdown drain sends `ended{server_shutdown}`;
  - dictation: 2 per owner and 4 per gateway;
  - per session: one pending confirmation card at a time, a tool-call-id idempotency set capped at 64 (LRU), and an epoch counter; all of it is freed by the same eviction callback that removes the session (timers included);
  - the per-owner session-create limiter is a fixed-window counter keyed by owner, capped at 256 owners with LRU eviction.
- **Client:**
  - playback buffer ≤ 10 s;
  - 200 caption segments and 20 chips;
  - AudioContexts closed on end, pause and unmount (enforced by test);
  - mic tracks released within 1 s.
- **Electron:**
  - ≤ 3 installed models and ≤ 4 GiB total;
  - one download at a time;
  - `.partial` files swept on start (`lstat`, skipping symlinks);
  - one STT utility process, killed after 5 min idle.
- **Platform:** the existing advisory lock covers deployment, owner and rate admission. The deployment cap `SPEECH_LIVE_MAX_ACTIVE` defaults to 200.

## Observability and zero-bug policy

- PostHog events (no audio, transcript, Chat content or ids beyond the hashed session id): `voice_session_started` (surface, mode, adapter class), `voice_session_ended` (reason, duration bucket), `voice_barge_in` (stop latency ms), `voice_confirmation_resolved` (source: voice or tap), `dictation_completed` (engine, target kind), `voice_error` (`SafeVoiceErrorCode`).
- Error tracking on the session host, the relay, the STT utility process and the model downloader, with coarse classes only.
- WS-14 SLO dashboard: session start success ≥ 99%, connect p95 ≤ 1.5 s, barge-in p95 ≤ 250 ms, dictation-final p95 ≤ 1 s (cloud), relay uncertain-settle rate ≤ 0.5%.
- Zero-bug policy: a dev-build voice or overlay bug is fixed within 2 days (high) or 7 days (low), or marked won't-fix with a reason. While a high bug is open, WS-14 lands no new feature layer (deletion layers B6 and C5 included).

## Performance budgets (CI)

| Budget | Measure |
|---|---|
| Shortcut → listening paint < 50 ms (target 16 ms) | Playwright `performance.mark` from key event to orb `data-state=listening` paint, on Web Desktop and Electron |
| Barge-in stop ≤ 400 ms hard, p95 ≤ 250 ms | Chromium `--use-file-for-fake-audio-capture` speech fixture against the mock adapter streaming audio; measures the playback-node stop timestamp over 20 runs |
| Overlay drag at 60 fps; no task > 50 ms | Playwright trace during a 2 s drag |
| CLS = 0 on overlay, talk bar and pill open or close | `layout-shift` observer |
| Provisional caption ≤ 100 ms after the frame arrives | Unit timing with fake timers plus an e2e mark |
| Gateway frame handling p99 < 5 ms | Vitest bench, 10k frames |
| Shortcut → `ready` p95 ≤ 1.5 s (mock adapter through the real gateway and a stub relay) | Playwright, 20 runs; live adapters are measured in S1 and on the SLO dashboard |
| Overlay chunk ≤ 60 KB gzip; voice runtime lazy | size-limit check in CI |
| On-device 5 s utterance final ≤ 1.5 s (Whisper Tiny, Linux CPU runner) | `desktop` speech bench in CI (the regression gate) |
| On-device ≤ 500 ms on M1 (Parakeet) | Not CI: a recorded Mac evidence gate on C3 and on every sherpa-onnx upgrade |

## Surface matrix

| Surface | Overlay | Talk | Dictation | Settings | Notes |
|---|---|---|---|---|---|
| Web Canvas | yes (drag target-gated against canvas pan) | yes | cloud | yes (no on-device) | **Parity exception:** on-device STT and "Keep audio on this computer" are Electron-only; browsers lack a supported local runtime. |
| Web Desktop | yes | yes | cloud | as Web Canvas | Same exception |
| Electron Desktop (incl. Studio) | yes | yes | cloud + on-device | full | Reference surface |
| Web Mobile | rabbit FAB → bottom sheet; no drag snap, fixed bottom-right | push-to-talk (press and hold the rabbit) + hands-free | cloud | Voice persona, Captions | **Exception:** no keyboard shortcuts on touch. **Design gap:** Figma M8 · Voice (3210:190621) is empty, so this row is a proposal pending Q10. |
| Native Mobile | WS-17 UI | WS-17 using `voice.sessions` (Wave 3) | spec 120 native adapter (WS-17) | WS-17 | **Exception:** no on-device models in v1; no shortcuts. |

## Acceptance: journey e2e (Playwright, run on Web Desktop and Electron)

1. `voice-rabbit-states`: inbox needs count 0 → 2; the top bar and badge match (18.7, 18.5 badge).
2. `voice-rabbit-drag-snap`: drag, snap right, reload, same position per view (18.5).
3. `voice-overlay-open-as-tab`: expand, chips, type a draft, "Open as chat tab" keeps it (18.4, 16.1).
4. `voice-talk-hands-free`: shortcut, fake-mic utterance, captions on both sides, reply audio (24.1, 24.2).
5. `voice-talk-barge-in`: speak during the reply; playback stops ≤ 400 ms; no stale audio after reconnect (24.2).
6. `voice-talk-act-confirm`: "open a terminal on build-server" → chip only after the tool result; a delete-branch approval resolved by spoken "yes"; a racing tap gets 409 (24.3).
7. `voice-dictation-composer` and `voice-dictation-terminal`: faint ink, Enter and Esc semantics, nothing reaches the PTY early (18.2, 18.3, 24.4).
8. `voice-dictation-app-field`: the bridge inserts into the focused app field only (24.4).
9. `voice-settings`: every 24.5 control persists; a 409 conflict keeps the user's value; on-device download on Electron (24.5).
10. `voice-hello-onboarding-kit`: C1, C12 and C11 pause with mic release, run by WS-7's harness.
11. `voice-degraded`: mic denied, policy off, an older gateway (404), and budget exhausted show their designed states.

Every lane asserts that more than 0 tests ran.

Test boundaries (per `docs/dev/testing-effectiveness.md`):
- Supersede, the one-talk-session index, approval races and reserve/settle run against **independent real PostgreSQL connections**, asserting one winner and no lost update.
- Gateway WS tests drive the real Hono route with a real WS client, not the handler in isolation; frames are validated with the production `VoiceServerFrame` schema on the consumer side.
- The adapter conformance suite feeds each adapter's real output into the real client parser (`use-voice-session`), never a fake that accepts any JSON.
- The STT utility process is tested from the packaged Electron artifact (`build:desktop`) at least once per C3 change: the produced app loads the sherpa-onnx binary and finalizes a fixture utterance.
- Each journey names its failure/recovery and authority boundary: 6 (model output cannot approve), 7 (no PTY write before Enter), 11 (designed degraded states).

## Dead code removed (verified importers)

| Path | Evidence | Layer |
|---|---|---|
| `packages/gateway/src/vocal/**`, the `/ws/vocal` block in `server/voice-ws-routes.ts:98-146`, `tests/gateway/vocal/` | Replaced by `/ws/voice/session` | B6 |
| `shell/src/components/VocalPanel.tsx`, `AgentStatusCard.tsx`, `hooks/useVocalSession.ts`, `stores/vocal.ts`, `components/desktop/AoedeDockButton.tsx` (+ the export at `DesktopDockControls.tsx:1`), `VOICE_HIDDEN`, the ⌘K "Toggle Aoede" command | Only VocalPanel imports AgentStatusCard | B6 |
| `shell/src/hooks/useVoice.ts`, `shell/src/components/ai-elements/speech-input.tsx` (browser `SpeechRecognition` that bypasses the platform) | Imported only by `tests/shell/ai-elements-phase-k.test.ts:314,321` | B6 |
| The `"/ws/voice"` query-token entry (`auth.ts:122`) | No route | B6 |
| `packages/gateway/src/voice.ts`; `voice/{index,voice-ws,call-manager,call-store,response-generator,routes,webhook,usage,types}.ts`, `voice/{providers,tunnel,tts,audio}/**`, `voice/stt/whisper.ts`, plus their tests under `tests/gateway/voice/**` and `tests/gateway/voice.test.ts` | Not imported by any production module. `voice/stt/base.ts` moves to `speech/stt-provider.ts`; `voice/channel-voice.ts` (Telegram) is kept. | C5 |
| `packages/platform/src/voice-env.ts`, `voice-provisioner.ts` | No importer in `packages/platform/src` | B2 |
| `packages/platform/src/gemini-live-proxy.ts` and its branch in `platform-websocket-upgrade.ts:146-163` | Still used by `/ws/onboarding` (WS-7) and by every fleet host bundle; removable only after both migrate | Contract step |
| **Candidates, need Q4:** `/voice/webhook/twilio` routing (`session-routing-middleware.ts:567`) and the Twilio number release in `account-deletion/adapters.ts:387` | Only removable once no provisioned numbers exist | C5 |

## Risks and open questions for Hamed

- **Q1 ⌘J conflict:** Figma uses ⌘J for the overlay, but `chat.new-thread` holds ⌘J. Proposal: overlay ⌘J, new thread ⌘⇧J.
- **Q2 ⌘⇧Space conflict:** talk (24.5) and Brain quick capture (A4) both use it. Proposal: talk ⌘⇧Space, capture ⌘⇧C.
- **Q3 "Fn Fn to stop" (24.4):** Fn-Fn is macOS system dictation and Electron cannot capture Fn. Proposal: the pill shows the dictation shortcut instead.
- **Q4 Twilio:** may the platform Twilio routing and number-release code go? Are any numbers still provisioned?
- **Q5 Personas:** Figma names only "Juniper · warm". Proposed set: Juniper (warm), Sage (calm), Ember (bright), Atlas (deep). Platform policy maps each one to a provider voice.
- **Q6 Spoken confirmation:** is spoken "yes" alone enough for destructive actions? The proposal also needs a tap when input confidence is below 0.8.
- **Q7 ENG-476 stack:** close #3389–#3392 and port their contracts and adapter into this stack (recommended), or restack them?
- **Q8 Funding:** live talk bills against the Matrix AI wallet (spec 120 allowance). Is there a per-minute price and monthly talk cap, or starter-credit only?
- **Q9 Minimized rabbit size:** 18.5 draws a small flat-rabbit bubble (spec: 48 px), but 76 Mascot · Usage (3160:126197) says "its 3D head in a 72 px bubble" with an amber working ring. Which is canonical: 48 px flat or 72 px 3D head?
- **Q10 Web Mobile voice design:** Figma M8 · Voice is an empty section. Approve the proposed adaptation (rabbit FAB, bottom sheet, press-and-hold push-to-talk), or will M8 frames be drawn first? A4 and D3 are blocked on this for design fidelity.
- **Q11 Titlebar mic button:** the Studio titlebar shows a mic next to the rabbit in every 24.x frame. Proposal: click = talk tap (hands-free start/stop), long-press = push-to-talk; dictation stays on ⌘E and the composer mic. Confirm, or is it dictation?
- **Q12 Onboarding voice migration:** WS-7's `/ws/onboarding` still uses the Gemini Live platform proxy. Should WS-7 move onto `voice.sessions` interview mode in Wave 2 (recommended; unblocks the contract step), or keep its own path through launch?
- **Q13 Self-hosted talk:** self-hosted runtimes have no platform policy or wallet. Allow an owner-supplied provider key (BYO, "no AI credit means the user's own key"), or show talk as unavailable with dictation only?
- **Risks:**
  - live provider cost and latency (spike: measure the cost per minute);
  - echo cancellation quality on built-in speakers (mitigated by client VAD thresholds and headphone detection);
  - sherpa-onnx native binary size and code signing in the Electron build (spike before C3);
  - Web Mobile Safari autoplay and AudioContext unlock rules.


## Program reconciliation (2780, 2026-12-07)

Applied by the program architect. Names follow `specs/2780-studio-v2-program/interfaces.md`, paths follow `ownership.md`, waves follow `waves.md`. Open questions answered by the coordinator are marked; the rest moved to `open-questions.md`.

- **Renamed (consumed):** WS-4 `agentInbox.subscribe() → AgentInboxModel` → `agents.inbox.counts`, `agents.inbox.list` and `agents.stream.subscribe({ cursor })`; the overlay derives `AgentInboxModel` locally.
- **Added to Produces:** `matrixAgent.state` (A1; WS-3 titlebar button); host-internal `voice.sessions.openForRespondent({ briefId, maxSessionMs, locale, persona })` and an opaque interview `briefId` (D1; WS-12, WS-7); the Electron main global-shortcut registry `registerGlobalShortcut(id, accelerator, handler)` in `desktop/src/main/speech/global-shortcuts.ts` (B3; WS-7 quick capture, WS-9); `audio/ogg; codecs=opus` input to platform transcription (D2; WS-13 C3, answers 2795 Q13).
- **Canonical for others:** `openMatrixAgent({ context?, prefill? })` replaces `overlay.open` (WS-9) and `overlay.askAbout` (WS-10); personas are `voice.capabilities().talk.personas` (WS-6, WS-12).
- **Approvals:** spoken confirmations write through WS-4 `ApprovalDecisionPort` with `actor.via = "voice"` for agent approvals, and WS-5 `approvals.respond` for chat-run approvals.
- **Ownership:** WS-14 owns `desktop/.../features/chat/DesktopSpeechInputControl.tsx` and `gateway/src/onboarding/gemini-live.ts`.
- **Moved to Hamed:** Q1–Q13 (open questions 10, 22, 41, 45, 55, 56).

# Reverse engineering OpenAI Skydive and the Freefall recreation

**Created**: 2026-12-15
**Local research note. Not committed, not part of any PR.** Git ignores this
folder (`/.local/research/` in `.git/info/exclude`).
**Scope**: what Skydive does and how it works, from everything OpenAI has
published, and how the open-source Freefall project recreates it. The spec for
Matrix's own version is `specs/2798-live-control/spec.md`.

## Sources

| Tag | Source | How it was read |
| --- | --- | --- |
| A | [Meet Skydive](https://openai.com/index/meet-skydive/), OpenAI, 2026-12-14 | Full text |
| L | [Launch livestream](https://www.youtube.com/watch?v=suIHOhNhgao), 23 min, the Skydive team | Auto-generated captions only. The picture was not watched, so what was on screen is known only from what the presenters said. |
| H | [Help Center article](https://help.openai.com/articles/20001745) | Full text |
| D | [Skydive docs page](https://learn.chatgpt.com/codex/features/skydive) | Full text |
| S | [Skydive appendix, GPT-6.1 Terra system card](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive) | Full text of the Skydive section |
| T | [Freefall author's launch thread](https://x.com/WalidBou07/status/2132636600739778992) | Full thread |
| F | [walidboulanouar/freefall](https://github.com/walidboulanouar/freefall), MIT | README and source, read without running it |

Four other videos on the announcement page (product demo, a Photoshop edit,
the evaluation run, an interview) were not viewed.

Every claim below carries one of four labels:

- **Stated**: OpenAI wrote or said it.
- **Shown**: it happened in a demo.
- **Derived**: worked out here from stated numbers or behavior. Not confirmed.
- **Unknown**: no source says.

Nothing here comes from inspecting the ChatGPT app, its traffic or its models.

## 1. What Skydive is

A way to operate a Mac by talking or typing. The owner says what they want and
a model does it on the real desktop while they watch: it sees the screen,
moves its own cursor, clicks, types and navigates, and can write and draw on
top of the screen. It ships inside the ChatGPT desktop app for macOS. (Stated: A, H)

### Session

| Behavior | Detail | Label |
| --- | --- | --- |
| Start | Skydive icon in the ChatGPT sidebar next to the profile, the same icon in the Dock, or a shortcut. Default shortcut is Control+Space, chosen at setup and changeable in settings. | Stated: A, H |
| Window | A small panel opens at top centre and can be dragged to either top corner. Pressing the shortcut again minimizes it. | Stated: H |
| Listening | Clicking the button starts listening at once. The team calls a session a call and ends it by asking to hang up. | Shown: L |
| Voice and typing | Both work in one session. Command+D switches. Typing needs no microphone access. The owner can type follow-ups while it works in other apps; a "Keep focus in Skydive" setting controls where typing goes. | Stated: A, H, D |
| Acting before the sentence ends | It often starts the first step while the request is still being spoken. | Stated: A, H, D |
| Steering | New instructions, spoken or typed, change course mid-action. | Stated: A, D. Shown: L |
| Stop | A Stop button cancels the current action without closing Skydive. Esc twice within one second also stops it. The announcement also lists the start shortcut as a stop. | Stated: A, H, D |
| Takeover | Moving the mouse or typing in another app pauses it and gives control to the owner; it can resume when the owner pauses. Some actions already under way may finish. Owner input always outranks agent input. | Stated: A, H, D |
| Its own cursor | It acts with a cursor of its own. | Stated: H |
| Usage | Draws on the plan's shared allowance whenever it acts or listens, including silent listening. It pauses and asks once when half an allowance window is used. | Stated: A, H |

### Settings (Stated: H, D)

- **Model speed**: Default or Fastest. Fastest is Pro 500 only and applies from
  the next session.
- **Action speed** (the announcement calls it mouse speed): Deliberate,
  Balanced (default) or Fast. It paces clicks and typing so they can be
  followed. It does not change model speed.
- **Custom instructions**: standing rules, for example which mail app to use.
- **Memory**: exists and can be reset. What it stores is Unknown.
- **Shortcut** and **Keep focus in Skydive**.

### Overlay

- It can put text, drawings and annotations on a layer above the whole screen,
  to show what it is doing, to teach, or to answer. (Stated: A, D)
- Answering in on-screen text is offered as faster than taking turns by voice. (Stated: A)
- The owner can restyle it by asking: colour, size, background. (Stated: A. Shown: L)
- The owner clears a pointer, drawing or note by asking, or with an X that
  appears on hover. (Stated: H)
- It can draw anywhere on screen, separately from drawing inside an app. (Shown: L)

### Review before acting

- It asks for review and pauses a few seconds before certain actions; the
  examples given are sending a message and permanently deleting files. (Stated: A)
- In the demo it wrote an email, was told to press send, and held until told
  again to go ahead. (Shown: L)
- The full list of actions that trigger a review, the exact wait, and what the
  prompt looks like are Unknown.

### Permissions and limits (Stated: H, D, A)

- macOS 26 or later. Screen Recording to see, Accessibility to click and type,
  Microphone only for voice.
- Mac only at launch; Windows is planned. Pro plans outside the EEA, UK and
  Switzerland, and Business Premium everywhere.
- A whole weekly allowance spent on Skydive lasts 5 h (Pro 100), 10 h (Pro 200),
  25 h (Pro 500, Default) or 2.7 h (Pro 500, Fastest).
- It is bounded by how fast apps respond, and some apps limit how fast they
  can be driven.

## 2. What the demos show (L)

| Demo | What was asked | What it establishes |
| --- | --- | --- |
| Hello | "Can you hear me?", then write it in red, make it bigger, remove it | Replies can be on-screen text. Overlay styling by voice. One utterance, one immediate edit. |
| 2048 | Open the game, follow called moves one at a time, then play alone, then faster | Single-step commands land as they are spoken. The same session moves between following orders and acting on its own. Pace is steerable by voice. |
| Gmail draft | Draft to a named contact, pick "the first one", dictate a body, add a haiku, underline every use of a word, set fonts per paragraph, sign it, send | It asks or offers a choice when a name is ambiguous. It mixes dictation, writing its own text and formatting. Send waited for a second go-ahead. |
| Excalidraw | Draw what the speakers talk about, live | It listens to conversation that is not addressed to it and acts on its content. |
| Background talk | A presenter keeps talking without giving commands | The model itself decides which speech is an instruction. No push-to-talk is involved. |
| Video scrub | Open a file, maximize it, find the moment a man in sunglasses is on stage, pause there | It searches by looking. It missed once, saw the miss and corrected. A later "pause it when he is on stage" is a condition on what it sees. |
| Photo Booth | Label two people above their heads, keep a score, play rock paper scissors, take a photo if one of them wins, draw the winning move | Overlay labels placed relative to live camera content. Reacting to a visual event at the moment it happens. |
| Illustrator | New square document, draw a school clock, set the current time, list ideas on screen to restyle it, apply them and tick each off, add minute ticks, then move the seconds hand in real time | Works in software the presenter cannot use. Overlay notes used as a shared checklist. Mistakes are noticed and fixed quickly. It tracks the passage of time. |
| Premiere (guest video) | Set the playhead to a timecode, cut, move the cut to a new sequence, zoom, set saturation and exposure, undo, raise one speaker's audio, export with a title, open the result | Long professional workflows by short spoken steps, including "no, go back". |

The presenters also say it can learn unfamiliar software by reading its manual,
looking at the interface, or trying things. (Stated: L)

## 3. How Skydive works

### What OpenAI states

1. **One model takes everything in.** A frontier reasoning model receives
   native audio and a stream of video of the desktop, both interleaved with its
   own thinking, and produces actions in the same stream. Seeing, hearing,
   thinking and acting are tied together rather than passed between
   components. (L)
2. **Video, not screenshot turns.** Earlier computer use looped: take a
   screenshot, decide, act, take another. Skydive sends a live feed of the
   entire desktop so the model sees continuously, including while its own
   actions run. (A, L) The announcement says both "images" and "video" for what
   is streamed, so the exact form at the model boundary is Unknown.
3. **Voice enters as audio tokens.** No transcription step is described. (A, L)
4. **It still looks before each click.** Every click needs a look at the
   screen and some thought; the gain is that this is fast. (L)
5. **Three things had to be fast together**: the model, the network and the
   client. The inference stack was tuned to stream audio and images in, and
   the software linking model and computer was rebuilt for speed and real-time
   control. (A, L)
6. **The model is GPT-6.1 Terra**, the same model as the older computer use
   feature it is compared with. Accuracy on OSWorld 2.1 is described as
   similar; the gain is time. (A, L, S)
7. **Time awareness** follows from the continuous feed. (A, L)
8. **Research credited**: pre-training, reinforcement learning, post-training
   and inference work, over years. (L)

### Numbers

| Measure | Value | Label |
| --- | --- | --- |
| Reaction test: click a moving target | Fastest: over 300 clicks a minute, 26× the older feature. Default: 17×. Baseline is GPT-6.1 Terra on the older feature's Fast tier. | Stated: A, L |
| One see-decide-click cycle, Fastest | under 0.2 s (60 s / 300) | Derived |
| One cycle, Default | about 0.3 s (300 × 17/26 ≈ 196 clicks a minute) | Derived |
| One cycle, older feature | about 5 s (300 / 26 ≈ 11.5 clicks a minute) | Derived |
| OSWorld 2.1 task time | about 2 min against 11 min; human median reported as 1.6 h | Stated: A |
| Cost of Fastest | about 9× Default per hour (25 h against 2.7 h of the same allowance) | Derived |
| Frame rate, resolution, codec, audio format | Not published | Unknown |

### Safety stack (Stated: A, L, S)

- Turn-based computer use gave a natural point to run checks between
  screenshot and action. A continuous stream has no such point, so the checks
  were rebuilt to run inline and synchronously.
- **Stage one** is a probe: a classifier reading the model's internal
  activations that decides whether to flag what it is about to say or do. It
  is larger than usual probes so that it misses little, and it runs in real
  time.
- **Stage two** is a reasoning system that looks closely at anything flagged.
  A flagged action waits for it, so false positives cost speed; stage two was
  also sped up for cases like a payment.
- New safety instructions for the model accompany the two stages.
- A safeguard can block a response or stop an action before it happens.
- Monitors cover biological and cyber misuse, misalignment and risky computer
  actions.
- Screen images, video and microphone audio are not stored and not trained on.
  A transcript, a text summary of the screen and a record of actions may be
  kept when a safety check flags a concern.

### What follows from this (Derived)

These are inferences. Each could be wrong.

1. **A single long-lived two-way connection per session.** Audio and frames go
   up continuously while actions, speech or text, and overlay instructions come
   down. Starting to act mid-sentence and being interruptible at any moment
   both require full duplex.
2. **No separate speech-to-text, planner or "is this for me" classifier.** The
   model hears raw audio and ignores talk not meant for it. This is the largest
   difference from a pipeline built from parts.
3. **The client is thin and fast.** It captures the desktop and microphone,
   executes actions with its own cursor, renders the overlay, and watches for
   the owner's own mouse and keyboard so it can yield at once. Yielding and
   Esc-twice must be handled locally, since a round trip would be too slow.
4. **Action speed is a client setting.** It paces how actions are played out;
   model speed is a separate server tier.
5. **Actions are small and frequent.** Roughly one perception-action cycle
   every 0.2 to 0.3 s is implied, each a single click, key or short move,
   rather than long scripted sequences.
6. **The overlay is a tool the model calls**, with primitives for text, shapes
   and pointers that have identity, so that one can be restyled, ticked off or
   removed later.
7. **Review is enforced outside the model's free choice.** A hold before send
   and delete that waits for the owner is consistent with either a required
   confirmation step or the stage-two check; which one is Unknown.

### Not known

- Frame rate, resolution and whether frames are sent only when the screen changes.
- Whether the model sees pixels only or also an accessibility tree. The app
  holds the Accessibility permission, which is needed to post input and could
  also supply structure.
- The action vocabulary and coordinate system.
- Whether it can act in a window without bringing it forward.
- How the review prompt looks and which actions trigger it.
- What memory stores, and the latency of each stage.

## 4. How Freefall recreates it (F, T)

Freefall is one developer's open copy, published a day after the launch. The
author says it was built in about 30 minutes with two coding models, using
Skydive itself to steer them. (Stated: T) It cannot use OpenAI's model, so it
rebuilds the behavior from parts. It has two lanes: a planner lane that is
the default, and a preview "Live" lane that is closer to Skydive.

### Shape

A Swift menu-bar client captures and acts. A Python "brain" plans, checks and
decides. They talk over one local WebSocket (`ws://127.0.0.1:8765/v1/session`):
JSON envelopes for events, and binary frames with a 13-byte header (kind,
timestamp, sequence) for JPEG frames and microphone audio. Rust clients for
Windows and Linux exist and were not read.

### Planner lane

| Stage | What Freefall does |
| --- | --- |
| Voice | Push-to-talk (Control+Space). Audio is 24 kHz PCM in 40 ms chunks. On key release the whole clip goes to a speech-to-text service in one call. |
| Screen in | One JPEG per planning turn, long edge 1280, quality 0.7, plus text history: recent utterances, the last 12 commands with outcomes, notes. Each turn is a fresh two-message request. |
| Elements | When the session targets one app, a numbered accessibility list (up to 150 lines, role, name, value, position). In the default whole-screen mode there is no list and the model works from pixels. |
| Plan | The model streams one command per line (`click`, `type`, `press`, `drag`, `scroll`, `open`, `say`, `done`...), capped at 600 tokens and about six commands. |
| Run | Each finished line is parsed, risk-checked in parallel, and sent to the client in order. The client re-checks that the target has not gone stale, executes, and acknowledges. |
| Next | It waits up to 1.5 s for a changed frame and plans again from the newest one. A watcher can abort a turn when the screen changes under it. |
| End | `done` is verified by a separate yes/no model. Hard limits: 6 turns, 120 s, three identical turns, or any failed command. |

### Live lane (preview)

One realtime multimodal model (Gemini Live by default, OpenAI Realtime as an
option) holds a session: microphone audio streams in, frames go in at up to
1 frame a second while the owner speaks or tools run and one every 3 s when
idle, and the model acts through six tools: `act`, `find`, `check`, `say`,
`draw` and `task`. `find` turns a described target into a position by
accessibility match, then a decision model, then a grounding model. Raw
coordinates are refused unless they are within 16 px of something `find`
returned. Interruptions from the provider cancel running tools.

### Parts worth knowing

- **Capture**: ScreenCaptureKit at up to 4 frames a second. A 256×160
  brightness grid decides whether a frame changed; unchanged frames are not
  sent, apart from a heartbeat each second. Its own overlay windows are
  excluded. A private mode captures one app, bound to its process, masks the
  rest to black, and refuses to capture if the binding breaks.
- **Acting without taking the pointer** ("Background", the app default): it
  first performs the accessibility action on the element (press, focus, set
  text). Failing that it posts the event to the target process directly, so
  the owner's pointer does not move. "Drive" mode posts real pointer events.
- **Staleness**: before a pixel action it compares a small box around the
  target between the planned frame and the newest; before an element action it
  re-reads the element's role, name and position.
- **Takeover**: a listen-only event tap sees the owner's input; Freefall's own
  events carry a tag so they are ignored. Halting clears the queue, releases
  held keys, and rotates an id so queued work can never post.
- **Esc twice** within one second stops everything; one Esc stops speech and
  clears drawings.
- **Safety gate**, in order: a deny list for destructive typed text; forced
  confirmation for a few cases; a risk score from the decision model with a
  2.5 s timeout and a keyword fallback; and a floor that always confirms when
  the target element's own name is a risky word. Confirmation times out to
  "no".
- **Decision model**: bounded questions go to a small fast model: is this
  speech for me, is the request complete, is this risky, is the step done,
  does the plan need redoing. The author reports five such judgments in
  0.74 s against 2.6 s to first text from a general model. (Stated: T, one run)
- **Instant commands**: scroll, tab switching, zoom, key chords, click, typed
  text, open an app, and "again" run with no model. Whole-phrase patterns and
  a list of "task-like" words keep longer requests from matching.
- **Overlay**: a click-through panel above everything, with boxes, circles,
  arrows, labels, steps, cards and freehand ink, anchored to elements, with
  budgets and a 6 s default life. A Guide mode draws and explains and is
  barred from acting at three separate layers.

### Where the code falls short of its README

- Acting before the sentence ends exists only in the command-line and Live
  paths. The app is push-to-talk with one transcription after release.
- In the default Background mode the owner's mouse and keyboard do not
  interrupt it; only Esc twice does.
- The default whole-screen mode has no element list, so it guesses pixels on a
  1280-pixel JPEG.
- The pointer is not animated, so there is no action-speed control.
- A stopped task is cancelled, not paused.
- No prompt caching or connection warm-up was found.
- Live mode is marked preview, one backend is marked untested, and the list of
  benchmarked models is empty.

## 5. Skydive and Freefall side by side

| Capability | Skydive | Freefall |
| --- | --- | --- |
| Brain | One reasoning model taking audio and video in and emitting actions | Planner model plus decision model plus speech-to-text; or one realtime model with tools in the Live preview |
| Screen input | Continuous video of the whole desktop | One JPEG per turn; Live sends about 1 frame a second |
| Structure | Unknown | Accessibility list in single-app sessions only |
| Voice | Always listening, native audio, picks out speech meant for it | Push-to-talk in the app; open microphone only in Live |
| Starts mid-sentence | Yes | Only in the command line and Live |
| Cycle time | About 0.2 to 0.3 s (Derived) | A planning turn per batch of about six commands; first action after one model round trip |
| Steering mid-action | By voice or typing at any moment | New utterances amend the task; Live handles interruption |
| Takeover | Mouse or keyboard pauses it, then it can resume | Works in Drive mode; off in the default mode; task is cancelled |
| Stop | Stop button, Esc twice | Esc twice |
| Own cursor, owner's pointer free | Its own cursor | Accessibility actions or events posted to the process |
| Action speed setting | Three levels | None |
| Overlay | Text, drawings, annotations, restyled by voice | Rich drawing set with budgets and lifetimes; Guide mode |
| Review before send or delete | Yes, with a short hold | Confirmation gate with a risk floor |
| Safety checks | Activation probe then reasoning check, inline, server side | Deny list, risk score, keyword fallback, client-side |
| Memory and custom instructions | Both | Notes and a memory file |
| Speed with no model | None described | Instant commands |
| Privacy | No video or audio kept | Local logs; frames go to the chosen provider; private single-app capture |

## 6. What a faithful rebuild has to reproduce

Taken only from sections 1 to 3. Each item is something Skydive is stated or
shown to do.

1. Start from a button or a global shortcut and be listening immediately.
2. Accept speech and typing in the same session and switch between them.
3. Begin acting before the request is finished, and take corrections mid-action.
4. Tell instructions apart from other talk in the room.
5. See the screen continuously, including while its own actions run, and
   notice and fix its own misses.
6. React to a visual event when it happens ("pause when he is on stage").
7. Complete one perception-action cycle in a few tenths of a second.
8. Act with a cursor of its own, at a pace the owner can set.
9. Yield at once to the owner's mouse or keyboard and resume afterwards.
10. Stop on a button and on Esc twice within a second.
11. Write, draw and annotate over the whole screen; restyle and clear on request.
12. Hold for review before sending or permanently deleting.
13. Check every response and action inline before it takes effect.
14. Keep no screen video or microphone audio.
15. Carry standing instructions and resettable memory.

## 7. Open questions

1. Frame rate, resolution and whether Skydive sends only changed frames.
2. Whether Skydive uses accessibility structure as well as pixels.
3. The action vocabulary, and whether it acts in background windows.
4. Which actions trigger review and how the prompt is shown.
5. Which generally available realtime model comes closest to item 7 above.
   Freefall's Live lane is the only public attempt and reports no measurements.
6. What the four unviewed videos on the announcement page show.

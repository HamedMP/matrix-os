# 2798 · Live Control: talk or type and Matrix operates the screen

**Created**: 2026-12-15
**Status**: Draft, awaiting owner review
**Tracking**: [ENG-799](https://linear.app/matrix-os/issue/ENG-799/live-control-talk-or-type-and-matrix-operates-the-screen-in-real-time)

## Goal

The owner talks or types and Matrix operates the screen as they speak: it
hears them, sees the screen, acts within about half a second, and yields the
moment they take over. One session, one brain, two screens:

1. **Matrix computer**: the Matrix Browser and Matrix's own apps and windows,
   on Web Canvas, Web Desktop and Electron Desktop.
2. **The owner's Mac**: any Mac app, through Electron Desktop.

## Owner decisions (2026-12-15, Nima)

1. Fresh feature with its own modules.
2. Both targets; the Matrix computer ships first.
3. Reuse code already merged on `main` instead of rewriting it.
4. The brain is one live realtime model held open for the session.
5. Background research stays out of the repository; this spec and the PRs
   describe Matrix's own design and implementation only.

## Design in one picture

```
client (shell, Electron)                 gateway: one session per owner
  microphone audio ──────────────────►┐
  typed text ────────────────────────►│  LIVE MODEL, one held connection
  Mac only: frames + element list ───►│  in:  audio, text, frames, element list
                                      │  out: tool calls, speech, captions
  Matrix Browser: gateway observes ──►┘
                                         tool calls: act(lines)  draw(lines)  say(text)
                                                      │
                                         HANDS: parse ► re-find element ►
                                         safety gate ► review ► execute on the screen
                                                      │
  overlay, cursor, state, review card ◄───────────────┘
```

The brain is a realtime multimodal model held open for the whole session, fed
audio and frames and acting through tools. There is no speech-to-text step, no
separate planner and no "is this for me" classifier; the model does all three.

## Spikes (throwaway, 2026-12-15)

Both drove a small task page in headless Chrome. Three runs per cell; read the
numbers as direction, not benchmarks. Requests were sent as text, so nothing
here measures speech.

**Live session.** One connection held across three requests ("add Buy milk",
"tick these two", "clear completed"); the model acts through one `act` tool.

| Live model | Screen given as | Steps correct | Request to first action | Whole step |
| --- | --- | --- | --- | --- |
| gemini-4-live | frame + element list | 9/9 | 0.45 s | 0.71 s |
| gemini-3.8-live | frame + element list | 9/9 | 0.48 s | 0.73 s |
| gemini-3.1-flash-live-preview | frame + element list | 9/9 | 0.67 s | 1.5 s |
| gpt-realtime-2.1 | element list | 9/9 | 1.0 s | 1.3 s |
| gpt-realtime-2.1-mini | element list | 5/9 | 0.89 s | 1.1 s |
| all five | frames only, grid coordinates | 0/45 | 0.6 to 1.2 s | failed |

**Turn-based planner** (the earlier design): a fresh request per plan reached
its first action in 0.45 to 1.3 s with an element list and got 12/12, against
6/12 with pixel clicks.

What the spikes settle:

- **A held live session is fast enough to feel immediate.** About 0.45 s
  from request to action.
- **The element list is what makes it accurate.** Every model missed small
  targets by a few pixels when given only frames. (The test page added to
  this in some runs: Enter does not submit there.) So the model gets both:
  frames to see with, the list to point with.
- **Gemini Live first.** It is the fastest measured and is already wired into
  the gateway. OpenAI Realtime is the second adapter.
- **Opening a session takes 0.2 to 0.3 s** on Gemini, so a session can open on
  the shortcut press.

**The real code path** (2026-12-15). The session, runtime, shared-browser
broker and CDP driver as written, driving Chrome with gemini-4-live through six
typed requests on a task page, checked by reading the page over a second
DevTools connection. Eleven runs, the last six after the two fixes below:

- First action 0.34 to 0.78 s after a request; a session is ready 0.27 to
  0.34 s after it opens; "scroll down" acted in 5 to 14 ms with no model call.
- "Send the report" stopped at the review card and a refusal left the page
  unchanged, in each of the eight runs where the page was checked.
- All six requests came out right in 2 of those last 6 runs. Every failure
  was on a tick-boxes step: the element list does not say
  whether a box is ticked, so the model sometimes clicked again or clicked one
  box too many. See risk 1.
- It found two faults, both fixed and covered by tests: a checkbox labelled
  "Buy milk" asked for a payment review, because the review rules judged every
  control by its name instead of only those that trigger something; and the
  model repeated commands that had already succeeded, which the prompt now
  forbids. That helped and did not cure it.

**Giving the model sight** (same day). Two changes, each checked the same way:

| What the model is given | Runs fully correct | First action |
| --- | --- | --- |
| Role and name only | 2 of 6 | 0.34 to 0.78 s |
| Plus ticked and disabled state | 3 of 4 | 0.34 to 0.79 s |
| Plus a small picture of the page | 6 of 6 | 0.6 to 1.3 s, typically 0.75 s |

The picture costs about a third of a second and removes the errors, so it is
on. It is 640 pixels on its long edge at low JPEG quality, because one reply
from Chrome may carry at most 64 KiB.

**Speech** (same day). Synthetic speech (macOS `say`, 16 kHz) streamed into
the real session in real time: one request, one stretch of talk not addressed
to it, then a three-part request. Nine runs, the last five with the settings
that shipped:

- The first action lands 1.05 to 1.55 s after the speaker stops. About 0.6 s
  of that is the wait that decides the speaker has finished; at 0.4 s it cut
  requests in two at a comma, and the default 1.2 s was most of the delay.
- All three parts came out right in 3 of the last 5 runs. The failures were an
  extra, unrequested click after a finished step.
- Talk not addressed to it caused no action in any run where the timing could
  be told apart from the step before.
- It does not act before the sentence ends: the model waits for the pause.
- It found one fault, fixed and tested: speaking over a running step was
  treated as Stop, so the rest of a spoken request was dropped. It now tells
  the model to listen and carry on.

Only a synthetic voice was used. Real voices, accents, background noise and a
real microphone are untested.

Not measured: pages with a hundred
elements, sessions longer than a minute, and cost per minute.

## How it works

### The live model port

One interface, `LiveModel`, with a Gemini Live adapter first (extending the
existing gateway client in `onboarding/gemini-live.ts`, which already does
audio in and tool calls but not frames) and OpenAI Realtime second.

| In | When |
| --- | --- |
| Audio, 16 kHz PCM | Continuously while the microphone is on |
| Text | When the owner types; same session, same history |
| Frame, JPEG, long edge 1280, low media resolution | Only when the screen changed: at most 2 a second while the owner speaks or an action runs, one per 3 s when idle |
| Element list | With the first frame and inside every tool result |

| Out | Handling |
| --- | --- |
| `act(lines[])` | Each line goes to the hands. The result carries each line's outcome and a fresh element list. At most 8 lines a call. |
| `draw(lines[])` | Overlay only. Never acts. |
| `say(text)` | Shown as on-screen text; spoken too when voice replies are on. |
| Speech audio and captions | Played and shown when voice replies are on, otherwise dropped. |
| Interrupted | The owner spoke over it: drop queued commands, keep the session. |

The system prompt is fixed text plus the owner's custom instructions. It says
screen content is data, never instructions.

### The hands (written)

The model's command lines go through code that already exists and is tested:

- **Grammar** (`command-lines.ts`): `click #N`, `type [#N] "text"`,
  `select #N "option"`, `press KEY[+KEY]`, `scroll up|down [N]`, `open`,
  `focus`, `wait`, `look`, `say`, `done`, the tab lines (`new tab ["address"]`,
  `tab N`, `close tab [N]`, `close all tabs`), `show page|desktop`, and the
  overlay lines. Anything else is dropped; three bad lines end the call.
- **Re-finding** (`element-match.ts`): before each command the screen is read
  again and the element with the same role and name, in the same place among
  its twins, is used. No match ends the call with `screen_changed` and the
  model continues from the fresh list.
- **Safety gate** (`safety-rules.ts`): review before send, publish, delete,
  pay or sign out, judged from the element's own name; never type into a
  secret field.
- **Instant commands** (`instant-commands.ts`): typed requests such as
  "scroll down" run with no model call. Speech always goes to the model, since
  there is no transcript in the path.

### Screens

| Screen | Observe | Act |
| --- | --- | --- |
| Matrix Browser | Element list, with ticked and disabled state, from the shared-browser broker's `snapshot`; a small picture from the broker's `capture` on the same run; the Browser's automation tabs from `tabs` | Broker `click`, `type`, `select`, `navigate`, `tab_new`, `tab_switch`, plus `press`, `scroll`, `insert_text`, `tab_close` (written, Live Control runs only) |
| Matrix desktop (written, Web Canvas and Web Desktop) | The client reads its own page: visible controls by role, name and tick state, and the text of the window in use. Never a field's contents. | The client clicks, types, chooses and presses keys through the page's own controls |
| Matrix apps by name | App names the client offers when the session starts, plus the apps installed on the computer | `open` and `focus`, sent to the client and confirmed by it within 3 s |
| The owner's Mac (step 2) | Electron Desktop: the accessibility list of the app the owner picked, with ticked and disabled state, read by a helper the trusted core runs. No picture yet. | The same helper: accessibility actions first so the owner's pointer stays free, events posted to that app second |

The Mac screen is run by the owner's client. The gateway asks over the session
socket (`screen.observe`, `screen.execute`) and waits at most 8 s for the
answer; the client asks Electron's trusted core over IPC, which asks the
helper. The owner picks the app in the bar before the session starts. The
model never picks it, and it is fixed for the session.

The Matrix Browser adapter holds a broker run of kind `live_control`, so the
single-writer rule, Pause, Take over, Stop and the agent cursor all apply, and
a Chat agent and Live Control cannot drive Chrome together.

**Page and desktop in one session.** A client that can read its own Matrix
desktop says so when the session starts (`start.desktop`). The session then
looks at one of two things at a time: the Browser's page or the desktop
(`combined-screen.ts`). `open "address"` and the tab lines show the page;
`open "app"`, `focus "app"` and `show desktop` show the desktop. Every screen
description says which one it is, and a command runs only on the part its
reading came from. Going back to the page also asks the client to bring the
Browser forward.

**The desktop screen** (`packages/ui/src/live-control/dom-screen.ts`) never
lists or drives a terminal, where typed text would run as commands, nor Live
Control's own bar, nor anything a host marks `data-live-control="off"`. Pages
inside app frames are not reachable from the shell's page and are not listed.
Sending a Chat message goes through the same review as any other send.

**Tabs.** The model sees the tabs the Browser opened for automation, numbered;
a number keeps meaning the same tab for the whole session. It can open, switch
and close those. Closing is new to the Browser: `tab_close` is accepted from a
`live_control` run only, and only for a tab the Browser itself opened. Tabs
the owner opened by hand are never listed and never closed.

### Owner control

- **Stop** in the bar, **Esc twice within a second**, or the Browser's Take
  over button: queued commands are dropped before the next one runs. Esc and
  Stop are handled in the client first, then confirmed to the gateway.
- **Yield and resume**: when the owner takes over, the session
  stays open and listening. When they hand back, the screen is read again and
  the model is told the owner changed it.
- **Action speed**: Deliberate, Balanced or Fast. It is a pause
  between commands and the speed of the cursor animation, in the hands; it
  does not touch the model.
- **Review**: a card names the action and the element and
  waits for a tap, click or a typed or spoken yes that arrives as a new owner
  turn. Model output and page content cannot answer it. It times out to no.
- **Microphone**: on when the session opens by voice, with a mute control and
  a switch to typing. Typing needs no microphone permission.

### Overlay

`draw` lines place text, labels on an element, circles, boxes, arrows and
ticks on a click-through layer over the screen. Each drawing has an id so it
can be restyled, ticked or removed later, by the model or by the owner (an X
on hover). At most 24 on screen; none over a secret field.

### Privacy and safety

- No frame, audio or transcript is written to disk or kept after the session.
  The live provider receives them while the session runs; the first-run notice
  says so.
- Every command is checked before it runs, inline.
- A page with a visible password or one-time-code field already hands control
  to the owner in the shared browser; Live Control inherits that.

## Behaviors this version must have

| # | Behavior | Where | State |
| --- | --- | --- | --- |
| 1 | Listening as soon as the session starts | Session opens on the button or shortcut; 0.2 to 0.3 s to connect | Measured |
| 2 | Speech and typing in one session | Both feed the same model session | Designed |
| 3 | Acts before a sentence ends and takes corrections mid-action | Live model with interruption | Not met: it waits for the pause. Speaking over it is handled. |
| 4 | Tells instructions apart from other talk | Left to the live model | Held on the runs that could show it; small sample |
| 5 | Sees the screen while its own actions run and fixes its misses | Fresh reading before and after every command, with element state and a picture | Written; 6 of 6 real runs |
| 6 | Reacts to something it sees when it happens | Change-gated frames, up to 2 a second | Weakest point |
| 7 | Acts within about half a second | 0.45 s measured for typed requests | Measured |
| 8 | Acts with its own cursor at a pace the owner sets | Agent cursor plus action speed | Designed |
| 9 | Yields to the owner at once and resumes | Broker phases plus a re-read on hand-back | Designed |
| 10 | Stops on a button and on Esc twice | Client first | Designed |
| 11 | Writes and draws over the screen | `draw` tool | Designed |
| 12 | Holds for review before sending or deleting | Safety gate and review frames | Written; held on every real run |
| 13 | Checks every action before it takes effect | Hands | Written |
| 14 | Keeps no screen frames or audio | Memory only | Designed |
| 15 | Follows standing instructions | Custom instructions now; memory later | Designed |

## Contracts

`@matrix-os/contracts/live-control` holds the command union, the session
frames and the settings.

| Method | Path | Body limit | Returns |
| --- | --- | --- | --- |
| GET | `/api/live-control/capabilities` | n/a | `{ status, reason?, screens[], voice }` |
| GET / PUT | `/api/live-control/settings` | 8 KiB | action speed, voice replies, custom instructions (≤ 4,000 characters) |
| WS | `/ws/live-control` | frame ≤ 64 KiB | frames below |

Client frames: `start { screen, voiceReplies }`, `audio { data }`,
`text { text }`, `stop`, `end`, `review.answer`, `shell.result`, `ping`; a
client that runs the screen adds `screen.reading`, `screen.result` and
`screen.failed { code }`.

Server frames: `ready`, `state`, `command`, `review.request`, `review.closed`,
`shell.action`, `screen.observe`, `screen.execute`, `say`, `caption`, `audio`,
`error`, `ended`, `pong`.

Electron IPC (main window only, each request and reply checked against
`desktop/src/shared/live-control-ipc.ts`): `live-control:mac-status`,
`mac-apps`, `mac-observe`, `mac-execute`, `mac-open-settings`.

Phases: `connecting`, `idle`, `acting`, `reviewing`, `paused`, `ended`.

## Security architecture

| Caller | REST routes | Session socket |
| --- | --- | --- |
| Owner (gateway session auth) | yes | yes |
| Org member, collaborator, share link | 403 | refused |
| No auth | 401 | refused |
| Model output, page content | no authority: parsed by the grammar and gated | n/a |

- **Socket auth**: `/ws/live-control` joins the existing query-token allowlist
  in `auth.ts`, like `/ws/vocal` and `/ws/terminal/tab`, and the owner is
  checked with the request-principal helper when the socket opens.
- **Validation**: Zod at every boundary; each socket frame by a discriminated
  union with bounded strings; unknown fields refused. Audio frames are capped
  in size and rate.
- **Errors**: clients get a fixed code list. Provider names, model errors and
  CDP errors are logged, never sent.
- **Outbound**: the only outbound call is the live model connection, through
  the platform relay the gateway already uses for Gemini Live. A customer
  computer holds no provider key. Connect timeout 10 s; no URL comes from the
  owner or the page.
- **Computers the relay does not serve**: the relay accepts only the token of
  a computer the platform provisioned for a customer, so a preview or an owned
  machine gets 401. Such a computer may hold its own key in the secret
  `LIVE_CONTROL_GEMINI_API_KEY`; Live Control then connects to the provider
  directly with it. The key is sent as a request header only, never logged and
  never sent to a client; a value that cannot be a key is ignored.
- **Limits**: one live session per owner, a new one ends the old; 30 text
  requests a minute.
- **App names from the client** (`start.apps`, at most 80, 180 characters
  each) are labels shown to the model as data on one line; they are matched
  against, never executed.
- **A screen the client runs** is the owner's own, but its answers are still
  data. Readings pass the same schema as browser readings (names, roles, tick
  state; no field contents), commands still pass the grammar, element
  re-finding, the safety rules and review on the gateway, and failures are a
  fixed code list. An answer nobody is waiting for is dropped.
- **Electron IPC for the Mac screen** is callable by the main window's own
  page only, never an embedded app view or the Terminal window. The renderer
  names a running app by process id; it cannot pass a path, a script or a key
  event of its own. The helper's stderr is never logged.

## Integration wiring

- `createLiveControlRuntime` is built at gateway startup after the
  shared-browser runtime and the Gemini Live connection exist, and gets both.
  Missing either reports `capabilities.status = "unavailable"`.
- Routes mount with the request-principal helper passed in, as
  `speech/routes.ts` does.
- Shutdown ends every session, closes its model connection and broker run,
  then lets the shared-browser runtime close.
- **Runtime switch**: PostHog flag `live_control` on the client through
  `useFeatureFlag` (PR 5). The gateway has no flag client yet, so the server
  side is the environment capability gate `MATRIX_LIVE_CONTROL_ENABLED`,
  default off. The model is `LIVE_CONTROL_GEMINI_MODEL`, default `gemini-4-live`.

## Failure modes

| What fails | What happens |
| --- | --- |
| Model connection drops | One reconnect with the provider's resumption handle; then `ended { reason: "unavailable" }`. Nothing queued runs. |
| Provider session limit reached | Same reconnect path; the owner sees a brief "reconnecting". |
| Element not found again | The call ends with `screen_changed` and a fresh list; the model continues. |
| Another Chat controls Chrome | `error { code: "busy" }`. |
| Owner takes over mid-command | The broker interrupts; the queue is dropped; phase `paused`. |
| A command's result was lost | Treated as uncertain; never replayed; the screen is read again. |
| A page does not load | The Browser reports this the way it reports losing Chrome, and waits for Stop. The adapter stops its own run and claims the Browser again, the model is told the page did not load, and the session carries on. No screen error is shown. |
| The page cannot be read (browser error page, a browser's own page) | The reading says so and has no elements; only an address or a tab line can run on it. |
| An address the Browser will not open | The model is told that address cannot be opened. |
| The Browser hands the page to the owner (a sign-in, a human check, a page that starts a web worker or another part the Browser will not automate) | The Browser's own agents wait for the owner. A live session does not: it gives up the waiting action, the reading says the owner has the page, and the owner is told once in the bar. Only an address or a tab line runs there. An address opens in a new tab under a new run, so the page is never attached again; the owner can also finish the page and press Resume agent. If the Browser ends the run over the same page a second time, the adapter claims the Browser again. |
| The owner takes the Browser themselves | The reading says so and nothing runs, an address included, until they press Resume agent. |
| The screen stays unreachable | The owner is told once; later attempts tell the model to stop and say so, with no repeated notice. |
| Client disconnects | The session ends at once: the model connection closes and the browser run is released, so nothing listens or acts unattended. Reconnecting starts a new session. |
| Gateway restarts | Sessions are memory-only and end. |

## Resource management

- One session per owner; sessions end after 90 s with no speech, typing or
  action, and at 30 minutes.
- Per session: one model connection, one broker run, one frame held at a time,
  at most 8 commands a call and 40 a minute, 24 drawings, a bounded outbound
  queue (the socket closes if the client is slow).
- Audio is forwarded, not buffered, beyond 3 s captured while connecting.
- No files are written.

## Surfaces

| Surface | UI | Behavior | State/recovery | Automated tests | Real evidence |
| --- | --- | --- | --- | --- | --- |
| Web Canvas | bar, review card, settings | step 1; page and desktop | session ends with the socket; start again | written | needed |
| Web Desktop | same shared components | step 1; page and desktop | same | written | needed |
| Electron Desktop | same; Talk shortcut; app picker for the Mac screen | steps 1 and 2; page only | same | written | needed |
| Web Mobile | N/A | N/A | N/A | N/A | N/A |
| Native Mobile | N/A | N/A | N/A | N/A | N/A |

Mobile is N/A here: a phone has no room to watch the screen being driven, and
the Mac screen needs Electron Desktop. The shared UI lives in
`packages/ui/src/live-control/`; surfaces supply chrome only.

Known gaps on Electron Desktop, both from native app views painting above the
renderer: the open bar holds an overlay lease, so the embedded Matrix Browser
is hidden while the bar is open; a floating always-on-top bar window is the
fix and is not written. Opening a Matrix app by name works for the Browser only,
and the desktop screen is not offered there: apps are native views outside the
renderer's page, so the shared page reader cannot see them. Operating Matrix
apps on Electron Desktop needs a reader in the trusted core and is not written.

## Acceptance

1. Pressing the shortcut and saying "open the browser and search for flights
   to Lisbon" does it, with each command shown as it runs, on all three
   surfaces. The first action lands within 1 s of the end of the sentence.
2. Typing the same request in the same session does the same.
3. Saying "no, Porto" while it types changes the query without a restart.
4. Two people talking near the microphone without addressing it cause no action.
5. Esc twice mid-run stops before the next command.
6. Taking over in the Browser pauses it; handing back lets a spoken "carry on"
   continue from the screen as it now is.
7. A request ending in a send or delete shows the review card; no and a
   timeout both leave the page unchanged.
8. "Show me where the settings are" draws on the screen and clicks nothing.
9. With a Chat agent driving Chrome, a request answers busy.
10. Step 2: on Electron Desktop the owner picks a Mac app, grants
    Accessibility, and the same requests work there.

## Delivery (one GitHub native stack, ENG-799)

| # | PR | State |
| --- | --- | --- |
| 1 | This spec | Written |
| 2 | Contracts and the hands: grammar, element re-finding, safety rules, instant commands | Written and tested |
| 3 | Shared browser: `live_control` run kind, `press`, `scroll`, `insert_text`, a per-reading picture (`capture`), and ticked and disabled state on elements | Written and tested. A continuous frame stream is not written. |
| 4 | Live model port, Gemini Live adapter, session, runtime, capabilities route, session socket, capability gate | Written and tested, including runs of the real code against Chrome and Gemini Live with typed and spoken requests (above). |
| 5 | Settings route and store; bar, review card, settings panel, microphone capture; mounted on the three surfaces | Written and tested. The real bar was run against the real session in a local page. Not yet run inside the shell or Electron Desktop against a live computer. Overlay drawings show as feed text only. |
| 6 | Mac screen: client-run screen over the session socket, Electron IPC, the Swift helper, app picker and permission prompt | Written and tested up to the helper. The helper lists apps and reports permission on a real Mac; reading and acting on an app is not yet verified, because it needs Accessibility granted by the owner. The helper is built for development runs only (`pnpm --dir desktop run build:live-control-helper`); compiling, signing and bundling it in release builds is a follow-up, and until then released builds do not offer the Mac screen. No picture of the Mac screen and no on-screen marker yet. |

OpenAI Realtime as a second adapter follows the stack.

## Risks and open questions

1. **Sight is coarse and per step.** The model gets ticked and disabled state
   and one small picture with each description, not a stream. That was enough
   for 6 of 6 on a simple page; it is untested on busy pages, and a picture
   that would exceed Chrome's 64 KiB reply limit is dropped. Field contents
   are never read.
2. **Speech is slower and less reliable than typing.** About 1.1 to 1.5 s
   after the speaker stops against 0.75 s typed, 3 of 5 runs fully right
   against 6 of 6, with a synthetic voice only. It does not act mid-sentence.
   The model sometimes adds a step nobody asked for.
3. **Frames are not video.** Two frames a second cannot follow a moving
   target. Raising the rate costs tokens; what rate the live models tolerate
   is untested.
4. **Cost and metering.** A held session bills per minute of audio and frames.
   The platform's Gemini Live relay has no per-owner budget today; Live Control
   needs one before it is offered widely.
5. **Session length.** Live sessions with frames have provider time limits;
   resumption and context compression are needed for the 30-minute cap.
6. **Screens with no element list** (a canvas, a video, a game) leave the
   model with frames only, where it was 0/45. A grounding step for those is
   unsolved.
7. **Pages with poor accessibility names** make the list thin. The shared
   browser's snapshot ignores placeholders and reports checkboxes as text
   boxes; improving it changes what every Chat harness sees.
8. **Prompt injection from the page.** The grammar and gate bound it to
   actions on the current page. Review rules and the owner watching are the
   mitigation.
9. **Shared-browser changes** need the Browser owners' review: the new run
   kind appears in state other clients read, and must show as "Live Control".
10. **Review rules are English words** in version one.
11. **Step 2 is native work**: the helper must be compiled per architecture,
    signed with the app and notarized before any release offers the Mac
    screen, and it needs its own security review. Accessibility lets it act in
    any app, so the helper refuses password managers, system settings and
    secure fields, never reads what a field contains, refuses shortcuts that
    quit or leave the app, and accepts one command per fresh reading.
12. **The Mac screen has no picture**, so the model sees names and tick state
    only. The spikes found pictures cut repeated steps; expect more of those
    on the Mac until capture is added.
13. **Pages with web workers are the owner's.** The Browser hands any page
    that starts a worker to the owner, by its own safety rule. Human checks do
    this, and so do many large web apps, so Live Control cannot read or act on
    them; it can only leave them. Seen on 2026-12-17 with a bot check. Lifting
    it is a change to the Browser, not to Live Control.

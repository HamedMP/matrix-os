---
status: approved
date: 2026-12-02
---

# App OS API: let Matrix apps do what the Matrix shell does

Tracking: [ENG-635](https://linear.app/matrix-os/issue/ENG-635) (this spec and
project 1). [ENG-435](https://linear.app/matrix-os/issue/ENG-435) (Chat access,
PR #3134) covers project 2. Security background is in ENG-635.

## Intent

Owners should be able to build anything the Matrix shell can do as an ordinary
Matrix app: their own Terminal, their own Chat, or a new kind of desktop. Today
the app sandbox reaches app data, files, integrations and AI text. Almost
everything else is available only to first-party surfaces.

Owner-built apps come first. Imported and Gallery apps follow on the same API,
so scopes and versioning exist from the first release.

### Goals

- Every gateway capability a first-party surface uses is either available to
  apps under a named scope or explicitly marked "not for apps" with a reason.
- Request/reply and live streams work on Web Canvas, Web Desktop, Electron
  Desktop, Web Mobile and Native Mobile.
- Risky powers need one owner approval per app, remembered and revocable.

### Non-goals

- Access from outside Matrix (third-party servers, external clients).
- Credentials or bearer tokens in app code.
- Imported, shared, community or hidden apps before project 6.

### Anti-goals (a failure even if it works)

- Apps trail the shell because each feature needs separate wiring per host.
- An app gains terminal control without the owner having approved it.
- An internal route becomes a public contract by accident.
- A broken custom desktop locks the owner out of Matrix.

## Decisions

Made by Hamed on 2026-12-02:

1. Owner-built apps first, shared apps later, with scopes from day one.
2. One registry and one channel (approach B below).
3. Risky powers prompt once per app. Ordinary powers are automatic once
   declared in `matrix.json`.
4. `generate()` and `navigate()` come under the same permission model in
   project 1.

Everything else here is a proposal. Items marked **(call)** are the author's
choices and are the ones to check.

## Approaches considered

| | A. Hand-written per area | **B. Registry + one channel (picked)** | C. Scoped token, direct HTTP/WS |
| --- | --- | --- | --- |
| Shape | `MatrixOS.terminal`, `.projects`, ... each wired by hand | Each operation registered once; hosts implement `call` and `subscribe` | Apps call gateway routes themselves |
| Gain | Tightest control, cleanest methods | Parity is testable; existing routes keep validation; reuses #3134 | Least new API code; works outside Matrix |
| Cost | Wiring on Web, Electron and Native Mobile each time; apps trail the shell | More up-front work; names become a contract | Credentials in app code; looser sandbox; internal routes become public |

B was picked because it keeps apps level with the shell without moving
credentials into apps.

## What exists and what is missing

Verified on `main` at `c245137b5c`.

| Area | Apps today | Missing | Project |
| --- | --- | --- | --- |
| Live streams | Web: data, theme and collaboration change notices only | General subscriptions on every host | 1 |
| Permissions | `files` in the manifest; hand-edited `system/app-capabilities.json` and `system/app-ai.json` | Approval prompt, revoke screen, scopes | 1 |
| Terminal | Nothing | `/api/terminal/workspaces`, `/ws/terminal/tab`, `/ws/terminal/events`, preferences, layouts; Herdr terminals (`/api/terminal/herdr`, `/ws/terminal/herdr`) | 1 (list, attach), 3 (rest, Herdr) |
| Chat | Electron `openChat` for recipes only | Navigation, messages, turns, approvals, live content | 2 |
| Desktop | `openApp`, theme | Windows, layout, pins, hosting other apps, full-screen mode. `OS_VIEW_MODES` is fixed to `desktop` and `canvas` | 4 |
| Files | Web and Electron: list, stat, read, write, mkdir | Delete, rename, copy, search, trash, previews, change events; Native Mobile | 5 |
| Projects | Nothing | Projects, worktrees, branches, commits, PRs, previews, tasks | 5 |
| Agents | Nothing | Agents, bots, routines, cron, coding sessions and reviews | 5 |
| Notifications, settings, system | Resource Manager only: `/api/system/activity` | Notifications, theme and wallpaper, system info, usage | 5 |
| Native Mobile | Database, capabilities, AI | Key-value data, files, and all of the above | 1, then per area |

## Projects and order

Each project is its own PR stack (at most 6 PRs) with its own short spec. This
document fixes the shared rules and specifies project 1.

1. **Foundation.** Registry, `call` and `subscribe` on all hosts, scopes,
   approval prompt, revoke list, coverage test. Terminal list and attach ship
   here as the proof that streaming works.
2. **Chat.** Port #3134's operations onto the registry, then add live message
   streaming. #3134 is superseded, not merged as is.
3. **Full Terminal.** Create, rename, close and reorder tabs, pane actions,
   paste assets, preferences.
4. **Desktop.** Windows, layout, hosting other apps, full-screen mode, escape.
5. **Everything else.** The remaining rows above, one domain at a time.
6. **Sharing.** Permission screen for imported and Gallery apps, and review
   rules.

## Shared rules

### Registry

One module in `packages/contracts` declares each operation. It holds data and
schemas only; the gateway binds names to handlers.

```ts
{ name: "terminal.tabs.list", since: 1, kind: "call",
  scope: "terminal.list", input: Schema, output: Schema,
  target: "gateway", surfaces: "all" }
```

- `kind` is `call` or `subscribe`. `target` is `gateway`, or `host` for things
  only the shell knows, such as open windows (project 4).
- Names and schemas are the public contract. Fields may be added. Removing or
  changing one needs a new operation name. Internal routes stay free to change.
- Gateway handlers dispatch in process to existing routes or services, so
  validation, ownership and error mapping keep one implementation. #3134's
  `createAppChatRuntime` is the pattern.
- The gateway is the one place that checks replies. Hosts pass them on
  unchanged, so a field a newer gateway adds reaches apps without a host update.
- The input schema is strict. The output schema projects the reply, so a new
  internal field never leaks to apps.

### App-facing API

```ts
await MatrixOS.os.describe();                      // { version, operations: [{ name, state }] }
await MatrixOS.os.call("terminal.tabs.list", {});
const tab = await MatrixOS.os.subscribe("terminal.tab.attach", { ref, mode: "control", cols, rows }, {
  onEvent(frame) {}, onClose(reason) {},
});
tab.send({ type: "input", data: "ls\r" }); tab.close();
```

- `state` is `available`, `needs_approval`, `undeclared`, `denied` or
  `unavailable`.
- Typed helpers such as `MatrixOS.terminal.*` are generated from the registry,
  with TypeScript types for app builders.
- Existing methods keep their signatures. `capabilities()` keeps its strict shape
  because shipped Electron clients parse it. Apps detect support by checking
  for `MatrixOS.os` **(call)**.
- Errors carry a code (`invalid_request`, `undeclared`, `approval_required`,
  `denied`, `not_found`, `conflict`, `busy`, `too_large`, `unavailable`) and a
  generic message. No provider names, paths or raw errors.

### Who is eligible

Reuse the existing trust rule (`isTrustedFirstParty` in
`app-capabilities/policy.ts`): visible, personal, `listingTrust: "first_party"`,
not imported or forked. Trust is re-read from the manifest on every call and on
every stream open. Shared-app recipients and public sites never receive
`MatrixOS.os`.

### Scopes

An app lists scopes in the existing `permissions` array in `matrix.json`.
Undeclared scopes are refused without a prompt.

| Scope | Tier | Covers |
| --- | --- | --- |
| `terminal.list` | Ordinary | Workspace and tab names and status |
| `terminal.observe` | Risky **(call)** | Terminal output, which often contains secrets |
| `terminal.control` | Risky | Input, create, close. Includes `terminal.observe` |
| `chats.read`, `chats.organize` | Ordinary | Read; pin, rename, move |
| `chats.send` | Risky **(call)** | A Chat with full access runs commands, so sending can equal terminal control |
| `chats.approve`, `chats.delete` | Risky | Approve agent tool requests; delete |
| `desktop.windows` | Ordinary | Open, focus, move and close windows |
| `desktop.replace` | Risky **(call)** | Run as the full-screen desktop |
| `settings.write`, `agents.run` | Risky | Change settings; start agents or routines |
| `apps.write` | Risky **(call)** | Let the existing file API write under `apps/` |

**Open for project 2:** `chats.read` stays ordinary, as Hamed decided on
2026-12-02. Full Chat content can contain secrets, so project 2 must confirm
that tier, or split metadata from content, before any Chat operation ships.

Project 5 assigns scopes for its domains in its own specs, using the same test:
a scope is risky if it can run code, reveal secrets, approve on the owner's
behalf, or destroy data.

**App code is protected.** The app file API refuses `write` and `mkdir` under
`apps/` without `apps.write`, and without the loaded installation below. Owner-built app editors that use `MatrixOS.files`
get the prompt by calling `permissions.request` with `apps.write`, because the
file API itself only answers `forbidden`. The built-in editor uses the owner file routes and is unaffected.

**`generate()` and `navigate()`** start agent work, so they require `agents.run`.

- `kernel.submit` is the host's own operation. App code cannot call it, so only
  these two methods count as declaring `agents.run`.
- The host calls `kernel.submit` first, so the gateway checks trust, the grant and
  the rate. Only an accepted reply lets the host send the existing kernel message,
  which keeps the task's Chat thread and streaming unchanged.
- Ineligible apps, including imported ones, are refused.
- Eligible apps count as having declared `agents.run` for these two methods only,
  so existing apps keep working after one approval **(call)**.
- The task still appears in Chat as it does today, and Electron keeps its limit
  of 10 per minute. Web gets the same limit **(call)**.

**Never available to apps:** raw credentials and tokens, billing and spending
controls, account deletion, machine lifecycle and updates, and anything that
grants or changes app permissions, including its own.

**Honest limit:** `terminal.control` is full control of the computer. An app
that has it can get around every rule above. The approval prompt must say so in
plain words.

### Approval

1. A risky call without a grant returns `approval_required` to the host.
2. The host shows a Matrix prompt outside the app frame. Its text comes from the
   registry and the installed manifest name, never from the app's request.
   `os.describe` returns that name together with the installation it belongs to,
   and a host without a name shows no prompt.
3. **Allow** writes the grant and retries the call once. **Don't allow** returns
   `denied` and is not asked again until the app is reopened **(call)**.
4. One prompt at a time per app. Parallel calls for the same scope share it.
   An unanswered prompt times out after 5 minutes as `denied`.
5. Settings lists apps with approved powers and can revoke each one. Revoking
   refuses the next call and closes that app's affected streams within 5 seconds.

Grants live in `system/app-os-grants.json`, written atomically and serialized by
the gateway. They do **not** go in `system/app-capabilities.json`: an entry there
also restricts the app's integrations, so a terminal grant could silently revoke
them. The app file API refuses `system/`, `agents/` and the denied data
directories, compared by filesystem identity: another spelling or a second name
for the directory is refused too, and so is a hard link to an approval file.

The approval files (`system/app-os-grants.json` and
`system/app-os-installations.json`) belong to one computer. The gateway's
home sync never publishes them and never applies a peer's change or deletion of them, or
anything below their paths, in any spelling, and `.syncignore` cannot change that. Copies that were synced before
stay in the synced manifest and on peers, where nothing reads them. Owners can
delete them there. The CLI sync client does not leave them out yet. A computer's
home git can carry them where its `.gitignore` was customized.

Committed grants, revocations and endings are written to `system/activity.log`
with the other `[security]` events: action, app, scope, and the owner or what
ended the app (`removed`, `synced` or `missing`). A failed log write does not
undo the change.

The prompt, the owner's answer and the grant all name one installation. If the
app is replaced while the prompt is open, the grant is refused and nothing is
stored.

The host also notes the installation before it loads an app document, and sends
it with every call and socket. The gateway refuses a different one with
`conflict`, on calls, on opening a stream and as the close reason of one already
open, so a window
of a replaced app cannot use its successor's approvals.

A grant belongs to one installed app. A different app that later reuses the slug
must not inherit it. Asking again after a restore is acceptable; inheriting is
not. The mechanism is left to the builder. Editing or rebuilding the same app
keeps its grant, because the decision was once per app.

An installation ID is a hash of the app's identity, its directory and the
directory's generation. The generation goes up when the app there is confirmed
removed, so the next app in a kept directory has another ID and an open window
or prompt of the old one gets `conflict`. That also holds for a directory this
gateway process never named, because an ID can be older than the process. While
a synced manifest is being put in place, questions about that directory wait for
the outcome, so an ID is never taken back. Generations live in
`system/app-os-installations.json`, at most 256 of them. An older one that has
to go raises the floor for every directory without an entry. That renews the
IDs of those apps, which keep their grants, and never revives an ID. Directories
that the grants file still names go last, so that an ended grant stays ended. If
one of those has to go too, every earlier grant ends and the owner is asked again.

An installation is an app directory with its manifest. A grant ends when that
directory or manifest is deleted, trashed, renamed or moved through Matrix, when
a synced device deletes the manifest, or when the gateway finds it missing for
two seconds. A manifest that a peer creates where there is none ends it once
the file is published, and not if publishing fails. Only `matrix.json` counts,
or another spelling that names the same file. Replacing the manifest in place keeps the grant: editors, agents,
git and sync updates do that. The gateway cannot tell it from a new app put into
the same kept directory while the gateway is down, within the two seconds (or
between two file-watcher polls), or by a device that syncs both as one update.
When the app directories cannot be read completely, nothing is ended.

Only manifests in the installed apps tree count, where the app index looks. The
old approvals are refused before a renewed ID can be seen, and are off the disk
before it is written there. If they could not be removed, they still do not count
after a restart: an approval names the last ending in its directory, and a later
one outranks it. No ending of a stored approval is dropped, however
many apps are removed at once. A new generation is always above the stored ones.

## Project 1: foundation

### Delivery

| Layer | Scope |
| --- | --- |
| 1 | Registry, schemas, scopes (contracts) |
| 2 | Route coverage test |
| 3 | Gateway call route, trust and grant checks, grant store and routes |
| 4 | Approval lifecycle across reinstalls, shell-origin check, shared terminal session |
| 5 | Gateway stream socket and terminal attach |
| 6 | Stream and socket limits |
| 7 | Web host (Web Canvas, Web Desktop, Web Mobile): bridge, prompt, revoke list, `generate()` and `navigate()` gating |
| 8 | Electron Desktop host, including `generate()` gating, and web host fixes |
| 9 | Native Mobile host |
| 10 | Example Terminal app, builder skill, developer docs, and Native Mobile fixes |

Public docs ship as a separate PR in `FinnaAI/matrix-os-site`.

### Operations

`permissions.request` (call), `kernel.submit` (call), `terminal.tabs.list` (call), `terminal.events` (subscribe, metadata only) and
`terminal.tab.attach` (subscribe; `mode: "observe" | "control"` selects the
required scope).

### Auth matrix

| Boundary | Authentication and authorization | Public |
| --- | --- | --- |
| App frame -> host | Exact registered frame and document; host stamps app identity | No |
| `POST /api/app-os/call` | Computer owner principal; fresh trust, declaration and grant check | No |
| `GET /ws/app-os` | Owner principal (existing short-lived WS token in browsers); the same checks on each stream open | No |
| `GET /api/app-grants` | Computer owner principal; host only | No |
| `POST /api/app-grants`, `DELETE /api/app-grants/:app/:scope` | Computer owner principal; host only; `bodyLimit` | No |
| Operation -> native route or service | Same owner principal, existing checks unchanged | No |

- None of these paths sit under `/api/bridge/`. The web host's
  `isAllowedBridgeFetchUrl` admits unlisted paths there, so an app could
  otherwise call them directly through `gatewayFetch`. Tests must prove that
  every host refuses `/api/app-os/*` and `/api/app-grants*` through
  `gatewayFetch`.
- `/ws/app-os` is added to the exact WebSocket query-token allowlist.
- **Check before layer 3 ships:** a live test on every host proves that a direct
  `fetch` from app code to these routes and to existing owner routes is refused.
  If it is not, that fix comes first.
- Delegated run, Hermes, MCP and collaboration principals are refused on all of
  these routes.
- All of these routes also refuse a request that a page other than Matrix's shell
  started, whoever added the credentials. An Origin must be a configured one
  (`SHELL_ORIGIN` or the managed app's URL, and the tailnet name in a private
  access mode), or the host the platform names on a request it verified. Nothing
  a caller can set names the shell. "null" never counts. A request without an
  Origin is a native client's or the shell's own read, unless `Sec-Fetch-Site`
  says otherwise. A native client that sends an Origin sends the gateway's own.
- The POST routes take `application/json` only.

### Streams

- Each app document gets one host-owned WebSocket that carries all of its
  subscriptions. Every client and server frame is parsed with a bounded Zod
  schema. The app identity is fixed when the socket opens.
- Terminal attach logic is inside the `/ws/terminal/tab` upgrade handler today.
  Extract it into a transport-neutral session that both sockets use, so size
  leases, live ownership, project admission and Chat-bound tab rules stay
  identical. `/ws/terminal/tab` behavior must not change. The Chat event stream
  already has this shape (`stream.open({ principal, cursor, sink })`).
- `mode: "observe"` attaches as an observer. `mode: "control"` requests the
  exclusive lease, exactly as the built-in Terminal does **(call)**. Without it an
  approved app often could not type in a tab that is open elsewhere. The app gets
  `lease-revoked` when another client takes over, and takes the lease back by
  attaching again, which apps should do only when the user focuses them. Resize
  is `soft` only. The lease is claimed once the runtime confirmed the attach
  (`replay-end`), so a failed attach takes nothing, and a runtime that fails
  ends the claim at once. App input waits until then. `attached` names the role
  at that moment: a `control` stream first gets `observer`, and a second
  `attached` with `writer` once it holds the lease. Without that within 30 s of
  the attach, the stream fails and the waiting input is dropped.
- Chat-bound tabs stay refused. Herdr tabs are out of project 1: they are left
  out of lists and events, and attach returns `not_found` **(call)**.
- Snapshots can carry 5 MiB of ANSI text, and more once JSON-encoded. The gateway
  splits them into ordered chunks that the host reassembles before `onEvent`.
- Until the app has its stream, the client holds its events, at most 256 and
  1 MiB beside one snapshot. A stream that opened and then `ended` in that time
  is delivered in full and then closed. A refused open, an overflow or any other
  close in that time is a failed subscription, and nothing held is delivered.
- App input needs a passed check that started less than 5 s ago. Otherwise it is
  held, at most 32 frames or 1 MiB, until a new check passes. Output goes on
  during a check, which must answer within 5 s of the first unanswered one. So a
  revoke ends output within 5 s, and a change on disk within 5 s of the next
  timed check.
- At most two checks of one stream run at a time. Grant changes after that share
  one more, which starts once one of them answered and has the same 5 s.
  One that could only start after that asks nothing.
- Input is forwarded, and the lease claimed, only while the last check still
  counts in that same turn. The lease also needs the attach deadline to be ahead.
- `opened` means live: the runtime's `attached` frame, or the first snapshot of
  `terminal.events`. Without it the open answers `unavailable` after 30 s. The
  same 30 s go on for an attached terminal until its role is settled.
- The checks go on after a source ended, until its last frame is sent. A refusal,
  or the app closing the stream, drops what is unsent. The stream's ID is taken
  until then, and a check or app lookup that ran out of time counts until it settles.
  So does the setup of a terminal whose stream was closed.
- The 10 s for an upgrade, and its place, start before the app is looked up. A
  socket the gateway closed keeps its place until its transport is gone, at most
  10 s, when it is terminated. Shutdown answers upgrades that still wait.
- A client message over its limit is refused while it arrives. On shutdown each
  peer has 1 s to take its `closed` notices.
- `terminal.tab.attach` resumes with the existing `fromSeq`. Hosts reconnect the
  socket, but the app decides whether to resume a stream.

### Limits

| Resource | Limit |
| --- | --- |
| Call request / reply | 256 KiB / 8 MiB |
| Call deadline | 30 s gateway, 35 s host |
| Calls | 600 per minute and 16 in flight per app; 64 in flight overall |
| Lookups of names that prove to be no app | 600 per minute. Calls are charged before their app is looked up |
| Streams | 8 per app document; 32 overall |
| Sockets, with or without streams | 8 per app installation; 64 overall, refused before they register |
| Client stream frame | 64 KiB, of which an app may use 63 KiB (255 KiB of a call) |
| Snapshot chunk | 64 KiB; one snapshot in flight per stream |
| Outbound buffer | 1 MiB per stream, excluding the snapshot in flight, then close that stream (not the socket) with `overflow` |
| Idle socket | Evicted after 90 s without a ping |
| Grants file | 64 KiB, 256 apps |
| Ended installations file | 64 KiB, 256 directories |
| Terminal readiness check in `os.describe` | 1 s, one at a time |

These are starting values **(call)**. Per-app maps are capped and evicted.

### Startup and shutdown

`server.ts` is at 1,962 lines, so wiring goes in a new
`server/app-os-routes.ts`, called once from `server.ts`. Dependencies (terminal
runtime, project admission, grant store) are injected and checked at
registration. On shutdown the gateway stops new streams, closes app sockets,
then closes the terminal runtime. No `globalThis`.

### Failure modes

| Failure | Result |
| --- | --- |
| Grants file missing | No grants |
| Grants file malformed | Risky scopes refused with `unavailable`; the file is never overwritten automatically |
| Ended installations file malformed | Everything that names an installation is refused with `unavailable`; never overwritten automatically |
| Two grant writes at once | Serialized; both are kept |
| Trust or declaration lost mid-stream | Checked at least every 5 s; the stream closes with `denied` |
| App frame reloads or closes | Host aborts calls and closes that document's streams |
| Gateway restarts | Streams close with `unavailable`; terminal tabs survive as today |
| Terminal runtime missing or not answering | `unavailable`, never an empty list, and `os.describe` says so |
| Old host, new app | `MatrixOS.os` is absent and the app shows its own fallback |
| Old gateway, new host | `describe()` reports every operation `unavailable` |

### Coverage test

A CI test collects the gateway routes called by `shell/src`, `desktop/src`,
`apps/mobile` and `packages/ui/src` and requires each to be one of:

- `exposed`, with the operation name,
- `planned`, with the project number,
- `not_for_apps`, with a reason.

An unclassified route fails. The first version classifies every current route;
`planned` entries shrink as projects land. Collection method is left to the
builder, but dynamic path segments must be normalized, and the test must fail if
it collects nothing.

### Acceptance

1. An owner-built Terminal app lists tabs, asks once for terminal control,
   attaches, runs a command and shows its output. Reloading the app does not
   ask again.
2. Revoking in Settings stops that app's typing within 5 seconds.
3. The same app marked imported is refused everything, with no prompt.
4. An app that declares only `terminal.list` cannot attach.
5. Closing the app leaves no stream, and the built-in Terminal still works on
   the same tab.
6. Neither `gatewayFetch` nor a direct `fetch` from app code reaches the new
   routes on any host.
7. An app with `files` but not `apps.write` cannot change another app's code.
8. Attaching to a tab with a full scrollback works, and does not disturb the
   app's other streams.
9. `generate()` and `navigate()` from an imported app start nothing. From an
   owner-built app they ask once, then work.

Tests use a real gateway and terminal runtime for attach. Each authorization
test must fail when its check is removed. Live screenshots and a recording are
needed on all five surfaces.

| Surface | Project 1 |
| --- | --- |
| Web Canvas, Web Desktop, Electron Desktop | Full, including prompt and revoke list |
| Web Mobile, Native Mobile | Full, including prompt; revoke list where Settings exists |

## Project 4 constraints: custom desktop

Recorded now so that project 1 does not block it. Details need a spike first.

- A custom desktop is an app shown full screen. It asks Matrix to place other
  apps in rectangles it names. Matrix renders each as a sibling view, not nested
  inside the desktop app, so each keeps its own sandbox, identity and grants.
- The desktop app cannot read or script what it hosts.
- Escape is drawn and handled by Matrix, outside every app: a reserved shortcut
  plus an always-reachable control. If a custom desktop fails to load or stops
  responding, Matrix offers the standard desktop. Reopening Matrix in standard
  mode must always be possible without the custom desktop running.
- Built-in surfaces (Terminal, Chat, Files, Settings) can be hosted the same
  way. Settings and approval prompts always draw above a custom desktop.
- Electron currently keeps 3 embedded views live and 12 in total by default. The
  spike must decide whether to raise these limits or host app windows
  differently.
- Native Mobile and Web Mobile are proposed as N/A, because neither has a
  windowed desktop. That needs reviewer approval.

## Constitution

Principles VI and VIII give self-built apps full access. Decision 3 narrows that
to "full access, with one approval for each risky power". Project 1 therefore
includes a small constitution amendment in its first PR **(call)**.

## Left to the builder

File layout, generator design, socket frame encoding, route-collection method,
the grant-to-install binding, and prompt layout within the existing component
library.

## Risks

- **Names become permanent.** Review each operation name as public API.
- **Prompt fatigue.** Keep few risky scopes, and ask on use, not on launch.
- **Terminal regression.** Extracting attach touches a sensitive path; it ships
  as its own PR with existing terminal tests unchanged.
- **Agent-written apps.** An agent that already has shell access can edit the
  grants file. This design protects against app code, not against that agent.

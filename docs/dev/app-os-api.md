# App OS API

`window.MatrixOS.os` lets an owner-built Matrix app do what the Matrix shell does,
under named scopes. Version 1 covers terminals. The contract is
`packages/contracts/src/app-os`; the design is
[`specs/2732-app-os-api/spec.md`](../../specs/2732-app-os-api/spec.md).
[`examples/apps/terminal-lite`](../../examples/apps/terminal-lite) is a complete app
on top of it. Other app methods are in [connected app capabilities](app-capabilities.md).

## Who can use it

Only a visible, personal app with `listingTrust: "first_party"` that was not imported
or forked. The gateway reads the manifest again for every call and every stream
check. Shared-app recipients and public sites have no `MatrixOS.os`, and neither has a
Matrix version from before it, so check for it first. [Surfaces](#surfaces) lists the
hosts, and where they differ. App code never sees a credential, and cannot reach the App OS
routes with `fetch` or `gatewayFetch`.

## Scopes

List scopes in `permissions` in `matrix.json`. An ordinary scope works once it is
declared. A risky scope also needs one owner approval per app.

| Scope | Tier | Used by an operation today |
| --- | --- | --- |
| `terminal.list` | Ordinary | `terminal.tabs.list`, `terminal.events` |
| `terminal.observe` | Risky | `terminal.tab.attach` with `mode: "observe"` |
| `terminal.control` | Risky, includes `terminal.observe` | `terminal.tab.attach` with `mode: "control"` |
| `agents.run` | Risky | `generate()` and `navigate()`, where the host has them; these two need no declaration |
| `apps.write` | Risky | `MatrixOS.files` writes under `apps/` (declare `files` too) |
| `chats.read`, `chats.organize`, `desktop.windows` | Ordinary | None |
| `chats.send`, `chats.approve`, `chats.delete`, `desktop.replace`, `settings.write` | Risky | None |

Do not declare a scope that no operation uses. `terminal.control` is full control of
the owner's computer: ask for `terminal.observe` when the app only shows output.

## Approval and denial

Ask when the owner does something that needs the power, not when the app opens. The
call or subscription itself is the request: there is nothing else to ask with.

1. The gateway answers `approval_required` to the host, which shows a Matrix prompt.
   Its text comes from the registry and the installed app's name.
2. **Allow** stores the approval and the host retries once. The app only sees its
   call succeed.
3. **Don't allow**, or no answer for 5 minutes, rejects with `denied`. The same app
   window is not asked again until the owner closes and reopens it.

An approval belongs to one installed app directory. Editing or rebuilding the app
keeps it; deleting and recreating the directory does not. The owner can revoke it in
Settings, under **App permissions**. Open streams close within 5 seconds.

`permissions.request({ scope })` asks for a risky scope that no other operation uses,
in practice `apps.write`. Do not call it before every other operation.

## Operations

| Operation | Kind | Helper |
| --- | --- | --- |
| `permissions.request` | call | `os.call("permissions.request", { scope })` |
| `terminal.tabs.list` | call | `terminal.tabs.list()` |
| `terminal.events` | subscribe | `terminal.events({}, handlers)` |
| `terminal.tab.attach` | subscribe | `terminal.tab.attach(input, handlers)` |

`kernel.submit` is in the registry for hosts only. Apps use `generate()`.

```ts
const { os, terminal } = window.MatrixOS ?? {};
if (!os || !terminal) return showUnsupported();

const { workspaces } = await terminal.tabs.list();
// This runs only when the owner selects a tab. It asks for approval and takes the input from other windows.
showTabs(workspaces.flatMap(({ tabs }) => tabs), async ({ ref }) => {
  showOpening(); // No tab can be selected until this settles.
  try {
    const stream = await terminal.tab.attach({ ref, mode: "control", cols: 80, rows: 24 }, {
      onEvent(frame) {
        if (frame.type === "snapshot") { xterm.reset(); xterm.write(frame.ansi); }
        if (frame.type === "output") xterm.write(frame.data);
      },
      onClose(reason) { showClosed(reason); },
    });
    // Keep the stream open while the terminal is shown, and send only what the owner types or submits.
    showTerminal({
      send(text) { stream.send({ type: "input", data: text }); },
      close() { stream.close(); }, // The terminal keeps running.
    });
  } catch (error) { showRefused(error); }
});
```

`os.call(name, input)` and `os.subscribe(name, input, handlers)` are the general
forms. A left-out input is `{}`. `null` is too: every shipped host, Native Mobile
included, turns a `null` input into `{}` before it sends it. So `terminal.tabs.list`
and `terminal.events` accept `null`, and `terminal.tab.attach` and
`permissions.request` refuse it with `invalid_request`, because `{}` lacks their
fields. The client itself passes `null` on, so do not rely on this: leave the input out
or send `{}`. A `null` frame in `send` stays `null` and is never valid.

Events that arrive while a stream opens are held, in order, until the app has the
stream, so handlers can use it. The client holds 256: one more fails the subscription
with `unavailable`, or closes it with `overflow` if the app has the stream by then.

A stream can also end in that time. After a normal end, for example a program that
exits at once, the subscription still resolves. Then the held events are delivered, and
`onClose("ended")` comes last. `send` on that stream fails with `unavailable`. With any
other close reason the subscription rejects instead, and neither handler runs.
Otherwise `onClose` runs once, also after the app's own `close()`.

`os.dynamic.call(name, input)` and `os.dynamic.subscribe(name, input, handlers)` are
for operations that `describe()` names but the app's types do not know. Nothing about
their results is typed, so check every result and event before use. Every host passes
on a call it does not know. Web and Electron pass on a subscription they do not know
when the gateway advertises it: its name was in the description the host read before it
loaded the app, or in the last `describe()`. They reject any other name with
`not_found`. Native Mobile passes on every name, and the gateway answers.

### `os.describe()`

Returns `{ version, operations: [{ name, state }] }` and never asks the owner.

| State | Meaning |
| --- | --- |
| `available` | Usable now |
| `needs_approval` | Declared; the first use asks the owner |
| `undeclared` | Add the scope to `matrix.json` |
| `denied` | This app is not eligible |
| `unavailable` | This gateway cannot serve it, or approvals cannot be read |

The list can name operations that are newer than the host. Find an operation by name,
and ignore the ones the app does not know.

The state is a hint for the interface. `terminal.tab.attach` reports its weakest
scope, `terminal.observe`, so `available` can still lead to a prompt for `control`.
A failed `describe()` reports every operation as `unavailable`; the code of a real
call says why. A refusal in the prompt does not change the state.

## Errors

Every method rejects with `name: "AppOsError"`, a `code`, a fixed message and
sometimes a `scope`. Read `code`; `instanceof` does not work across the bridge.

| Code | What the app should do |
| --- | --- |
| `invalid_request` | Fix the app: the input failed its schema |
| `undeclared` | Add `error.scope` to `matrix.json` |
| `approval_required` | Handled by the host; treat it like `denied` if it appears |
| `denied` | Say what does not work without the power, and do not loop |
| `not_found` | Refresh the list. Herdr terminals are never found |
| `conflict` | The app was replaced. Final for this document, see below |
| `busy` | Wait, then let the user try again |
| `too_large` | Send less |
| `unavailable` | Offer a retry |

**`conflict` is final for the whole app**, wherever it comes from: a call, a refused
subscription or a close reason. Nothing works again in this document, so do not retry.
Replace the interface with one state that stays, "This app was updated. Reload it.",
and leave nothing to select from a stale list. `describe()` cannot report it: it
answers `unavailable` for every operation.

## Streams

| Close reason | Meaning |
| --- | --- |
| `closed` | The app or the host closed it |
| `ended` | The program finished |
| `overflow` | Input or output waited above the buffer limit; attach again |
| `denied` | Approval, declaration or eligibility was lost |
| `conflict` | The app was replaced; final for this document |
| `unavailable` | The connection, gateway or terminal runtime went away; attach again |

Treat a reason the app does not know as `unavailable`. Nothing reconnects by itself:
the app decides.

### Terminal attach

- `control` takes the input from any other window, so attach only when the user opens
  or takes over a tab.
- `attached` carries `ownership`: `writer` or `observer`. In `control` mode it comes
  twice: first `observer`, then the gateway's decision, usually `writer`. Show output
  after the first one, but treat the attach as pending until the second one,
  `lease-revoked` or a close. The gateway closes the stream if it cannot decide in 30 s.
- A pending attach cannot be withdrawn. If the user leaves, a later approval still
  takes the input before the app can close the stream. So show that it is pending,
  and do not let the user close the pane, switch tabs or attach again until it settles.
- Ask for the pane's size with `resize` after every `attached` as `writer`: the pane
  may have changed while the prompt was open.
- `lease-revoked` means another window took the input. The stream stays open for
  reading. Offer "Take over", which attaches again; never do it automatically.
- An `error` frame does not close the stream. In `control` mode `busy` means that the
  gateway refused input: usually the stream no longer holds it, also when no
  `lease-revoked` came, or the terminal is busy. Keep `lease-revoked` as the sign of
  who has the input, and offer "Take over" on `busy`. In `observe` mode input is
  answered with `denied`. `conflict` is never sent here.
- `snapshot` is the whole screen: reset the emulator, then write `ansi`. Hosts join
  its chunks before `onEvent`.
- `canonicalSize` and `canonical-size` are the grid programs draw for. Resize the
  emulator to it in output order: xterm.js parses writes later, so resize in the callback
  of the write before. `resize` only asks, and is always soft. Columns are 20-500 and
  rows 5-200.
- `exit` is followed by a close with `ended`.

**Resume.** Keep `nextSeq`: one more than the last `seq` of an `output` or `snapshot`,
or the `nextSeq` of `replay-end`. After a drop, attach with `fromSeq: nextSeq`. The
gateway sends its latest saved screen when it has one, then live output. Output that
arrived between the two is not replayed line by line. Keep the old screen until a
`snapshot` arrives.

**Large input.** One sent frame may be `MAX_APP_OS_SEND_BYTES` of JSON, counted in
UTF-8 after escaping, where ESC costs six bytes. Split pastes between characters.
`send` gives no back pressure, so also cap one paste, and refuse a larger one before
splitting all of it; `splitInput` in the example does both.

**Output is untrusted.** Write it only to a terminal emulator. Never log it, store
it, render it as HTML, put it in a prompt as instructions, or let its links open by
themselves. It often contains secrets. xterm.js logs sequences it cannot parse unless
`logLevel` is `"off"`.

### Terminal events

`terminal.events` sends names and status, never output: a `snapshot`, then `event`
frames, and `missed` before a new `snapshot` when changes were skipped. Refresh
`terminal.tabs.list` from it with a short delay instead of polling.

## Limits

| Resource | Limit |
| --- | --- |
| Call input / reply | 255 KiB / 8 MiB |
| Call deadline | 30 s gateway, 35 s host; time in the prompt does not count |
| Calls | 600 per minute and 16 in flight per app, 64 in flight overall |
| Agent tasks | 10 per minute per app |
| Streams | 8 per document, 32 overall |
| Sockets | 8 per app, 64 overall |
| Stream input or one sent frame | 63 KiB |
| Buffer per stream | 1 MiB, then `overflow` |
| Stream permission check | At least every 5 s |

The values are constants in `protocol.ts`, except the socket limits in
`packages/gateway/src/app-os/socket.ts`.

## For maintainers

### Request path

App code -> client (`createMatrixAppOs` or `MATRIX_APP_OS_SOURCE`) -> host bridge ->
`POST /api/app-os/call` or `GET /ws/app-os` -> `authorizeAppOs` -> handler -> output
schema. `GET|POST /api/app-grants` and `DELETE /api/app-grants/:app/:scope` are for
hosts. All accept only the owner's own session.

The host supplies the app identity and `installation`. It reads the installation and its name with
`os.describe` before it loads the document and sends it with every call, and in the
socket URL. The gateway refuses any other installation with `conflict`. Logical
failures are HTTP 200 with `ok: false`; a host maps any other status itself. Approvals
are in `system/app-os-grants.json`, which only the gateway writes.

### Add an operation

Names and schemas are public. Fields may be added; any other change needs a new name.

1. **Scope**: reuse one, or add it to `scopes.ts` with a tier, title and, when risky, a
   warning in plain words. Risky means it can run code, reveal secrets, approve on the
   owner's behalf or destroy data.
2. **Registry**: add the name to `AppOsOperationName` and an entry to `operations.ts`.
   `input` and `send` are strict; `output` and `event` list public fields only. Extend
   `requiredAppOsScope` when the input decides the scope.
3. **Gateway handler**: a call goes in `packages/gateway/src/app-os/dispatch.ts`, a
   stream in `terminal-stream.ts` or a source next to it. Dispatch in process to the
   existing service, with the same principal.
4. **Served state**: `server/app-os-routes.ts` decides whether this gateway can run it.
5. **Route coverage**: in `tests/contracts/app-os-route-coverage/classification/`, move
   the native route from `planned` to `exposed("<operation>", [...])`. A new client
   route needs `exposed`, `planned` or `notForApps` with a reason.
6. **Helpers**: names under a namespace in `APP_OS_HELPER_NAMESPACES` get a typed
   helper. Update `home/apps/_shared/matrix-os.d.ts` too.
7. **Tests**: both clients run one table in `tests/contracts/app-os.test.ts`. Each
   authorization test must fail when its check is removed.

### Surfaces

| Surface | Host |
| --- | --- |
| Web Canvas, Web Desktop, Web Mobile | `shell/src/lib/app-os-frame.ts` and `app-os-approvals.ts` |
| Electron Desktop | `desktop/src/main/embeds/native-app-os.ts`, with a native dialog |
| Native Mobile | `apps/mobile/lib/app-os-host.ts`, `app-os-page.ts` and `app-os-approvals.ts`, with a native alert |

Web and Electron share `packages/ui/src/app-os`; Native Mobile has its own host for the
same contract. `surfaces: "all"` means an operation must work on every one. Settings
has **App permissions** on the web, Electron Desktop and Native Mobile.

**Older versions.** A web shell, Electron Desktop or Native Mobile build from before
this API has no `MatrixOS.os`. A missing method needs a host update; rebuilding an app
cannot add it. With a gateway from before it, `describe()` reports every operation as
`unavailable`.

**Differences between hosts:**

- Native Mobile has no `generate()`, `navigate()` or `MatrixOS.files`, so `agents.run`
  and `apps.write` have no use there. Electron Desktop has no `navigate()`.
- An app that is not eligible gets `denied` from calls and subscriptions on web and
  Electron, and `unavailable` on Native Mobile. `describe()` says `denied` on all.
- Requests of one document that may wait for an answer, prompts included: 32 on web and
  Electron, 16 on Native Mobile. One more is `busy`.
- Unknown subscriptions: see [Operations](#operations).

## Not available

- Creating, renaming, closing or reordering terminals, pane actions and Herdr
  terminals. A terminal bound to a Chat is refused.
- Chat, desktop, settings, project and agent operations, apart from `generate()` and
  `navigate()`.
- Imported, forked, hidden, shared and community apps.
- Use from outside Matrix, and anything that reads credentials, spends money, deletes
  the account, manages the machine, or grants or changes app permissions.

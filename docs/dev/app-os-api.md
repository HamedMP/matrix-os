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
check. Shared-app recipients, public sites and older hosts have no `MatrixOS.os`, so
check for it first. App code never sees a credential, and cannot reach the App OS
routes with `fetch` or `gatewayFetch`.

## Scopes

List scopes in `permissions` in `matrix.json`. An ordinary scope works once it is
declared. A risky scope also needs one owner approval per app.

| Scope | Tier | Used by an operation today |
| --- | --- | --- |
| `terminal.list` | Ordinary | `terminal.tabs.list`, `terminal.events` |
| `terminal.observe` | Risky | `terminal.tab.attach` with `mode: "observe"` |
| `terminal.control` | Risky, includes `terminal.observe` | `terminal.tab.attach` with `mode: "control"` |
| `agents.run` | Risky | `generate()` and `navigate()`; these two need no declaration |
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
const ref = workspaces.flatMap(({ tabs }) => tabs)[0]?.ref;
if (!ref) return showEmpty();

const stream = await terminal.tab.attach({ ref, mode: "control", cols: 80, rows: 24 }, {
  onEvent(frame) {
    if (frame.type === "snapshot") { xterm.reset(); xterm.write(frame.ansi); }
    if (frame.type === "output") xterm.write(frame.data);
  },
  onClose(reason) { showClosed(reason); },
});
stream.send({ type: "input", data: "ls\r" });
// Output arrives until the stream closes, so keep it open. The terminal keeps running afterwards.
closeButton.addEventListener("click", () => { stream.close(); });
```

`os.call(name, input)` and `os.subscribe(name, input, handlers)` are the general
forms. A left-out input is `{}`; `null` is sent as it is, and these operations
refuse it with `invalid_request`.

Events that arrive while a stream opens are held, in order, until the app has the
stream, so handlers can use it. The client holds 256: one more fails the subscription
with `unavailable`, or closes it with `overflow` if the app has the stream by then. A
stream that ends before the app has it rejects instead, without `onClose`. Otherwise
`onClose` runs once, also after the app's own `close()`.

`os.dynamic.call(name, input)` and `os.dynamic.subscribe(name, input, handlers)` are
for operations that `describe()` names but the app's types do not know. Nothing about
their results is typed, so check every result and event before use.

### `os.describe()`

Returns `{ version, operations: [{ name, state }] }` and never asks the owner.

| State | Meaning |
| --- | --- |
| `available` | Usable now |
| `needs_approval` | Declared; the first use asks the owner |
| `undeclared` | Add the scope to `matrix.json` |
| `denied` | This app is not eligible |
| `unavailable` | This gateway cannot serve it, or approvals cannot be read |

The list can name operations that are newer than the host; hosts pass their calls
through. Find an operation by name, and ignore the ones the app does not know.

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
| `conflict` | "This app was updated. Reload it." Final for this document |
| `busy` | Wait, then let the user try again |
| `too_large` | Send less |
| `unavailable` | Offer a retry |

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

- `attached` carries `ownership`: `writer` or `observer`. `control` takes the input
  from any other window, so attach only when the user opens or takes over a tab.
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
  emulator to it. `resize` only asks, and is always soft. Columns are 20-500 and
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

The host supplies the app identity and `installation`. It reads the installation with
`os.describe` before it loads the document and sends it with every call, and in the
socket URL. The gateway refuses any other installation with `conflict`. Logical
failures are HTTP 200 with `ok: false`; a host maps 401, 403 and 413 itself. Approvals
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
| Native Mobile | Ships in its own layer of the stack; until then `MatrixOS.os` is absent |

Web and Electron share `packages/ui/src/app-os`. `surfaces: "all"` means an operation
must work on every one. A missing method needs a host update; rebuilding an app cannot
add it.

## Not available

- Creating, renaming, closing or reordering terminals, pane actions and Herdr
  terminals. A terminal bound to a Chat is refused.
- Chat, desktop, settings, project and agent operations, apart from `generate()` and
  `navigate()`.
- Imported, forked, hidden, shared and community apps.
- Use from outside Matrix, and anything that reads credentials, spends money, deletes
  the account, manages the machine, or grants or changes app permissions.

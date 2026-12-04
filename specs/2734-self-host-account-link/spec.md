# 2734 · Self-hosted server in my Matrix account

Status: draft for Hamed's review. Requester and owner: Hamed.
Linear: [ENG-524](https://linear.app/matrix-os/issue/ENG-524/featplatform-free-matrix-computers-on-peoples-own-laptops-and-servers) (reused; it already covers this goal).
Extends: [2707 owned machines](https://github.com/HamedMP/matrix-os/pull/3544)
(open stack #3544, #3560 to #3564), [2701 Herdr self-host](../2701-herdr-self-host/spec.md),
[103 self-host installer](../103-self-host-installer/spec.md).

## Why this spec is small

The request is: "Connect a self-hosted Matrix server to my Matrix account, so
it shows up at `app.matrix-os.com` (`/runtime`, the `matrix` CLI, Desktop)
next to my managed cloud computer, and I can open it from there."

Spec 2707 already designs this, and a six-PR native stack implements most of
it. None of it is merged yet. This spec does not redesign 2707. It:

1. maps the request onto 2707,
2. lists the gaps between the request and the stack,
3. defines the small extra work to close them, and
4. asks the decisions only Hamed can make.

If Hamed agrees, fold sections "Gaps" and "Acceptance" into 2707 and drop this
file, or keep it as a follow-up layer on the same stack.

## Goal

An owner who runs `install-server.sh` on their own Linux server (reachable
only over Tailscale, Headscale, or a public port) runs one command, approves
it in the browser, and the server then appears in every place the owner picks
a computer: `/runtime`, the Web Desktop and Web Canvas runtime switcher,
Electron Desktop, `matrix login`, and (if decided) Native Mobile. Opening it
works the same as opening the managed VPS. Removing it cuts platform access at
once and leaves local data on the server.

## What already exists (2707 stack, not merged)

| Layer | PR | State on 2026-12-04 | Covers |
| --- | --- | --- | --- |
| Spec 2707 | #3544 | Open | Design, D1 to D11 decisions |
| Contracts, schema, tokens | #3560 | Open | `owned` substrate, `owned_machine_links` (has `display_name`), enrollments, HMAC machine tokens bound to `runtime_token_epoch` |
| Enrollment, Cloudflare tunnels | #3561 | Open | `machine_enrollment` device grant, `/connect` page, tunnel worker, owner routes |
| Routing, offline state | #3562 | Draft | `owned` substrate in session routing, WS, shares, sites; offline page; `/api/auth/computers?include=owned` |
| Installer connect | #3563 | Open | `install-server.sh --connect`, `matrix-connect.mjs`, `matrix-cloudflared.service`, shell and gateway accept platform requests on a connected self-host |
| Settings, switchers | #3564 | Open, 1 failing check | Settings → Computers (shared `packages/ui`), Web runtime manager, Electron `RuntimeComputerMenu` with `include=owned` |

The stack already handles a self-host install in `tailscale` mode: the
connected gateway trusts both its tailnet origin and `app.matrix-os.com`
(`tests/gateway/connected-self-host-computer.test.ts` on #3563).

## Gaps between the request and the stack

| # | Gap | Evidence | Proposed fix |
| --- | --- | --- | --- |
| G1 | `matrix login` cannot pick an owned computer | `packages/platform/src/device-approval-page.ts` fetches `/api/auth/computers` without `include=owned`; owned rows never appear in the picker | Device approval page requests `?include=owned` and lists available owned computers. Device-flow approval (`getAccessibleRunningUserMachineByClerkIdForUpdate`) already accepts any running, authorized slot; add a test that an owned slot issues a token bound to that slot and that a revoked or offline one is refused |
| G2 | Picker shows every owned computer as "Own Computer" | `projectComputer()` in `computer-routes.ts` (#3562) uses a fixed label; two servers look the same | Project `owned_machine_links.display_name` as the label (already validated 1 to 64 chars at `/connect`) |
| G3 | Native Mobile and Web Mobile never see owned computers | `apps/mobile/lib/requests/computers.ts` calls `/api/auth/computers` without `include=owned`; 2707 marks mobile N/A | Decision Q2. If yes: send `include=owned`, render the offline state from `availability`, no add-computer flow on mobile |
| G4 | One CLI profile holds one computer | `packages/sync-client/src/cli/profiles.ts`: a profile is one `gatewayUrl` plus one token bound to one `runtimeSlot` | v1: document `matrix login --profile <name>` per computer (works once G1 lands). Later: `matrix computers` list and switch, out of scope here |
| G5 | Existing installs need a clear upgrade path | #3563 adds `--connect` to a fresh run of the installer; older self-host installs predate it | Document: re-run the one-liner with `--connect`; it keeps the existing access mode, data and Herdr setup. Add an installer test for "existing tailscale install, then `--connect`" |
| G6 | Stack is not landed | #3562 is draft; #3564 has a failing check; Greptile 5/5 not confirmed on every layer | Finish the stack first. G1 to G5 are one extra layer or small edits in #3562 and #3564 |

Known 2707 limits that stay as they are (listed in 2707 "Implementation
notes"): collaboration homes, custom MCP, Slack, journeys, routine proofs and
the code-editor domain fail closed on owned machines; signed auto-updates are
ENG-633; backups are ENG-634.

## Affected surfaces

| Surface | Scope | Why |
| --- | --- | --- |
| Platform pages (`/connect`, `/runtime`, offline page, `/auth/device`) | In | Approval, listing and CLI login all live here (pre-VPS platform shell, so deploying it needs a platform release) |
| Web Desktop, Web Canvas | In | Runtime switcher and Settings → Computers (#3564) plus G2 label |
| Electron Desktop | In | `RuntimeComputerMenu` and Settings via shared `packages/ui` (#3564) plus G2 label |
| `matrix` CLI (owner's laptop) | In | G1: log in to the owned computer through `/auth/device` |
| Installer and `matrix` on the server | In | `--connect`, `matrix status`, `matrix disconnect` (#3563), G5 |
| Web Mobile, Native Mobile | Decision Q2 | Same API; only the `include=owned` flag and offline rendering |

## User journey

1. **Install** (or already installed): `install-server.sh --access tailscale`
   as today.
2. **Connect**: re-run with `--connect` (or the one-liner from the site). The
   server prints `app.matrix-os.com/connect` and an 8-letter code.
3. **Approve**: the owner signs in with Clerk, sees hostname, OS and install
   time marked "reported by the machine", names it ("Home lab"), clicks
   Connect.
4. **Appears**: within 60 s it is listed as "Home lab" with status Online in
   `/runtime`, the Web and Electron switchers, Settings → Computers, and the
   `/auth/device` picker. The managed VPS stays the default when one exists.
5. **Open**: picking it routes through `app.matrix-os.com` (session cookie) or
   `/vm/<handle>?runtime=owned-xxxxxxxx`. `matrix login --profile homelab`
   then picking "Home lab" gives a CLI token for that computer.
6. **Offline**: power off shows "Your computer is offline. Last seen ..." on
   every path, never a raw 502.
7. **Disconnect**: Settings → Computers → Remove, or `sudo matrix disconnect`.
   Access through the platform stops at once; Tailscale access and local data
   stay.

## Approaches considered (connectivity)

The server often has no public address, so the server must dial out. 2707
compared the options and Hamed decided D1 = Cloudflare Tunnel on 2026-11-21.
This spec keeps that decision.

| Approach | Verdict |
| --- | --- |
| **Cloudflare Tunnel per machine (chosen, built in #3561)** | Outbound only, no TUN device, no clash with the owner's own Tailscale, one tunnel per machine so no path between owners, plain HTTPS from any platform host including Cloud Run previews |
| Platform joins a Tailscale or Headscale tailnet | Rejected: a Tailscale client is in one tailnet at a time, so joining ours drops the owner's own tailnet; one flat network between tenants protected only by ACLs; every proxying platform host must be a node; Headscale plus DERP is new stateful infra |
| Platform-run reverse relay (server dials a WebSocket, platform multiplexes) | Deferred: no per-tunnel cost and no third party, but we would build and run a multiplexing proxy with flow control, WS-in-WS and backpressure. Keep as the fallback if tunnel cost (D10) grows; the substrate interface allows it without client changes |

## Security architecture

Trust model (from 2707): the owner has root, so the server is untrusted and
holds only credentials scoped to itself. The platform enforces every limit.

### Auth matrix (new or changed by this spec)

| Route | Principal | Checks |
| --- | --- | --- |
| `GET /api/auth/computers?include=owned` | Clerk session or platform JWT | Owner rows only (`accessibleUserMachinePredicate`); Zod `include` literal; unknown values 400 |
| `/auth/device` approve with an owned `runtimeSlot` | Clerk session | CSRF as today; slot must be the owner's, `status='running'`, not revoked, heartbeat fresh; generic error otherwise |
| CLI requests to the owned computer | Sync JWT bound to `handle` and `runtimeSlot` | Platform verifies the JWT, resolves the upstream only through the substrate registry, and forwards with the machine's own bearer plus the signed user proof; the server never sees a platform-wide secret |

All other routes are 2707's auth matrix unchanged (enrollment, heartbeat,
disconnect, owner rename and remove).

### How the server proves identity

- Enrollment needs a Clerk-approved, single-use, 15 min `machine_enrollment`
  code. A CLI login code cannot enroll a machine and the reverse.
- After approval the server holds one HMAC machine token derived from machine
  id, slot and `runtime_token_epoch`, plus the tunnel connector token. Both
  live in `/etc/matrix/owned-machine.env` (root, 0600), loaded with systemd
  credentials, never in argv, logs or the home.
- Every machine-to-platform route derives the handle from the token, never
  from the request.

### Scope, rotation, revocation

- The machine token grants only: heartbeat, tunnel re-request, disconnect,
  and the broker and integration routes for its own handle.
- Rotation today is re-enrollment (2707 note); scheduled rotation is deferred.
- Revocation (Settings remove, `matrix disconnect`, account deletion) bumps the
  epoch in one platform transaction. Routing, CLI tokens bound to that slot,
  shares and sites stop at commit; tunnel deletion follows asynchronously.

### What the platform may and may not do on the server

- May: proxy the owner's own requests (and their verified collaborators where
  2707 allows) to the server's loopback nginx through the tunnel; read the
  heartbeat; render chat-share snapshots after schema validation.
- May not: run commands, push files, push updates, restart services, read
  data outside proxied owner requests, or SSH in. Support diagnostics come only
  from `matrix status` output the owner chooses to share.

### Error policy

Clients never see Cloudflare, tunnel ids, origin hostnames or provider errors.
The CLI and pickers get `computer_offline` or a generic "computer
unavailable". Logs keep the real error.

## Integration wiring

- No new platform components. G1 changes the device approval page script and
  its test; G2 changes `projectComputer()` and its query to join
  `owned_machine_links.display_name`; G3 changes one mobile request.
- Cross-package: label and availability come from `MatrixComputerSchema` in
  `@matrix-os/contracts`; no `globalThis`.
- Older released clients keep the strict list because owned rows stay opt-in
  (`include=owned`).

## Failure modes

| Failure | Outcome |
| --- | --- |
| Server offline | `availability: unavailable`; pickers show it greyed with last seen; `/auth/device` does not offer it; routing returns the 2707 offline response; CLI gets `computer_offline` and backs off |
| Machine token revoked | Platform rejects heartbeats (401); `matrix-connect` stops `cloudflared`; listed nowhere; CLI tokens bound to that slot rejected |
| Platform down or deploying | The server keeps working locally and over Tailscale; heartbeats retry with backoff; nothing is lost |
| Two servers | Two `owned-*` slots, each with its own tunnel and name; cap 3 per owner (D5); the fourth gets "limit reached" at `/connect` |
| Server reinstalled, credential file kept | Install keeps the connection (`connect_machine` in #3563) |
| Server reinstalled, credential file lost | `--connect` enrolls again; `/connect` offers to replace the old row (same handle); the old row is revoked in the same transaction |
| Cloudflare down | Enrollment waits and retries; existing routing to already-ready tunnels fails as offline; remove still cuts access at commit |

Timeouts as in 2707: Cloudflare API 10 s, heartbeat 10 s, device page
computer list 10 s (existing `fetchWithTimeout`).

## Resource management

- No new in-memory state. Heartbeats are one row per machine.
- The computer list stays capped at 20 rows (`COMPUTER_LIST_LIMIT`).
- Tunnel count is bounded by the 3-per-owner cap, 14-day reclaim and the
  reconciler (2707).
- Display names are bounded (64 chars) and rendered as text, never HTML.

## Acceptance

Each check names the surface and runs on a preview platform with a
disposable Ubuntu VM that is reachable only over Tailscale.

1. VM installed with `--access tailscale`, then `--connect`: listed as the
   owner-given name in `/runtime`, Web Desktop, Web Canvas and Electron
   Desktop within 60 s; the managed VPS still listed and still the default.
2. Opening it from each of those surfaces gives Chat, Terminal and Files.
3. `matrix login --profile homelab`, choose it at `/auth/device`, then
   `matrix shell list` and `matrix run -it -- bash` work on that computer;
   the default profile still targets the VPS.
4. Power off: each surface shows offline within 90 s; `/auth/device` does
   not offer it; recovers on power on without action.
5. Remove in Settings: within 10 s it disappears everywhere, the CLI token
   for that slot is rejected, and Tailscale access to the server still works.
6. Two connected servers show two distinct names; a fourth enrollment is
   refused with a clear message.
7. No platform-wide secret on the server (scan of `/etc`, `/opt/matrix`,
   env and home).
8. If Q2 is yes: Native Mobile and Web Mobile list it with the same
   availability and open it.
9. Live screenshots and a recording for every in-scope surface, per
   AGENTS.md.

## Non-goals

- Matrix AI funded gateway and billing on self-host beyond what 2707 D2
  already gives (one-time free allowance). No paid credit purchase for
  self-host in this work.
- Running commands or pushing updates from the platform (ENG-633 covers
  signed updates later).
- macOS and Windows servers, sleeping laptops (ENG-598).
- Machine-to-machine pairing (2701, PR #3532) and backups (ENG-634).
- A multi-computer CLI switcher (`matrix computers use ...`).
- Collaboration homes and the other fail-closed routes listed in 2707.

## Open questions for Hamed (ranked)

1. **Q1 Land 2707 first or fold this in?** Recommended: finish the 2707
   stack (#3562 out of draft, #3564 check green, Greptile 5/5 per layer) and
   add G1, G2 and G5 as small edits to #3562 and #3564, rather than a new
   layer. Then drop this spec into 2707.
2. **Q2 Mobile in v1?** Show owned computers on Native Mobile and Web Mobile
   (one flag plus offline rendering), or keep 2707's N/A. Recommended: yes,
   because "next to my cloud computer" is weaker if the phone hides it.
3. **Q3 Default computer.** When the owner has both a paid VPS and an owned
   server, should the VPS always stay default (recommended), or the
   last-opened computer?
4. **Q4 Open D-decisions in 2707.** D8 (free container and owned machine at
   once), D10 (tunnel budget past 1,000), D11 (invite gate for owned
   signup) are still "proposed". D11 decides whether any owner can connect a
   server or only invited ones.
5. **Q5 Public-mode installs.** A connected server installed with
   `--access public` still exposes its Basic Auth port. Keep it (owner's
   choice), or recommend switching to `tailscale` on connect?

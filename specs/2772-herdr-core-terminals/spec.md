# 2772: herdr-core terminals on Matrix computers

- Ticket: [ENG-741](https://linear.app/matrix-os/issue/ENG-741/make-herdr-core-the-terminal-engine-on-matrix-computers-and-retire)
- Status: draft, 2026-12-07. Requester and owner: Hamed.
- Builds on: [2692 Herdr parity](../2692-herdr-parity/spec.md), [2701 Herdr self-host](../2701-herdr-self-host/spec.md), [2706 Terminal window like Herdr](../2706-terminal-window-herdr/spec.md).
- Related: ENG-739 (gateway path speed fixes, in progress).

## Why

Matrix terminals feel slow next to Herdr. Measured on 2026-11-21 and again on 2026-12-07:

- Keystroke echo has a median of about 72 ms against a 31 ms network round trip. Zellij adds about 12 ms of that. The rest comes from the relay and per-keystroke gateway work, which ENG-739 addresses.
- Every attached client is repainted every 2 s while idle, because of the Zellij pane sweep.
- An attach takes about 600 ms of Zellij bootstrap. A Zellij plugin process is spawned for every scroll query.

Herdr has no multiplexer under the terminal and sends binary frames with credit flow control, so its echo is close to the network round trip and idle terminals send nothing. Hamed wants herdr-core to be Matrix's terminal engine, with no Zellij process left and none of its lag.

## Decisions (Hamed, 2026-12-07)

1. **Engine swap first, direct link second.**
   - Step 1: each Matrix computer runs herdr-core, and new terminals are herdr-core terminals. The gateway keeps its terminal API, so Web, Electron, mobile, the CLI and Chat tools keep working unchanged.
   - Step 2: Electron Desktop connects directly to the computer's herdr-core, with one connection per computer, binary frames and credit, as the Herdr app does. This reverses spec 2706, decision 2.
2. **Migrate on update; Zellij goes away.** A host-bundle update moves existing Zellij terminals into herdr-core. Zellij is then stopped and removed from the bundle.

## Calls made in this spec (correct any)

- **Migration never kills running work.** A running process cannot move between multiplexers, so migration restarts the shell. The migrator waits until a Zellij terminal is idle: no agent status of working or waiting, and no foreground process other than the shell. Then it:
  1. captures the scrollback through the existing snapshot path;
  2. closes the Zellij tab;
  3. starts a herdr-core terminal in the same cwd with the same name and labels;
  4. shows the captured scrollback above the new prompt.

  A terminal that is still busy after 24 hours is migrated anyway, and its owner gets a notification first.
- **Splits stay client-side.** One terminal per pane, as decided in spec 2706 and in AGENTS.md. Herdr's lack of panes is not a gap.
- **Matrix keeps its workspace model.** `TerminalRef { workspaceId, tabId }`, project workspaces, names, order and UI state stay in Matrix's workspace store. Each tab maps to one herdr-core terminal id. Herdr labels carry `matrix.workspace` and `matrix.tab` so state can be rebuilt from the core.
- **Scroll moves to the client.** `attach` with history plus the client's own scrollback replaces the native scroll plugin and `scroll-query` polling. `read` serves `matrix shell read` and Chat tools.
- **Resource limits live at slice level.** The herdr-core server runs as one user unit inside `matrix-terminal.slice`, which keeps the existing memory and task caps. The per-workspace caps go away. Admission control still counts terminals.
- **Existing Herdr users.** On self-host, a computer that already runs herdr-core under the same Unix account shares that core. Matrix terminals and the owner's own Herdr sessions sit side by side, told apart by labels. The "Herdr sessions" group from spec 2701 becomes "terminals without a Matrix tab".

## Goals

- Typing echo within 10 ms of the network round trip on the gateway path (step 1) and within 5 ms on the direct link (step 2).
- No repaint or traffic from idle terminals.
- A tab switch under 100 ms for warm tabs and under 300 ms for cold ones.
- No Zellij process on any computer after migration.

## Non-goals

- Changing the terminal UI. Studio (spec 2770) and the Terminal window consume this; they do not define it.
- Herdr panes or layouts.
- Migrating live processes.

## Design

### Step 1: herdr-core behind the gateway

- **Shipping:** `build-host-bundle.sh` downloads pinned, checksummed `hc` for linux-x64 and arm64 (the versions in `desktop/herdr-core.json`) into the terminal generation directory next to the runtime. Bundle smoke tests check `hc --version` and a run, attach and read round trip.
- **Process model:**
  - The `matrix-herdr-core.service` user unit runs the herdr-core server as the owner, inside `matrix-terminal.slice`, with linger on.
  - `server.restart` hands over to a new core on updates, and running programs survive.
- **terminal-runtime adapter:** a `HerdrCoreAdapter` implements the operations `terminal-runtime` exposes today. The mapping:

  | Runtime operation | herdr-core call |
  | --- | --- |
  | CreateTab | `terminal.run` with cwd, env, labels, name and size |
  | Attach | `terminal.attach` with history |
  | WriteInput | `send` / `keys` |
  | Resize | RESIZE frame |
  | CaptureScreen | `read` |
  | TerminateTab | `kill` / `rm` |
  | RenameTab | `label` |
  | Agent status | FACTS `status` (native OSC 7501) |
  | Exit | FACTS `exit_code` / `reason` |
  | Live cwd | FACTS `foreground.cwd` |

  The 2 s pane sweep, the scroll bridge plugin and the `matrix-status` file shim are deleted.
- **Gateway:** `/ws/terminal/tab` frames are unchanged at first. Output can use binary frames when the client advertises support.
- **Feature flag:** `MATRIX_TERMINAL_ENGINE=herdr|zellij`. It defaults to `zellij` until verified on preview VPSes, then flips to `herdr`.

### Migration

- A runtime migration job, `--migrate-engine`, follows the pattern of the existing `migration.ts`. It runs at startup and then every 10 minutes.
- **Per Zellij tab:**
  1. Check it is idle, as defined above.
  2. Capture its snapshot.
  3. Create the herdr-core terminal with the same tab id mapping.
  4. Seed its scrollback.
  5. Mark it migrated in the store, then close the Zellij tab.
- **Order:** the store is updated before the Zellij tab is closed. A crash in between leaves two terminals and never zero; the next pass removes the leftover Zellij tab.
- **Finish:** when no Zellij tabs remain, the job stops the `matrix-zellij@*` units, and a later bundle drops the zellij binary. It keeps a rollback path (`--rollback-engine`) for one release.

### Step 2: direct link (Electron)

- **Ticket:** the platform mints a short-lived, computer-scoped herdr ticket. Electron reaches the computer's herdr-core through a new, authenticated gateway route that upgrades to the herdr-core protocol.
- **Transport:** one connection per computer, binary frames, credit flow control, and every open terminal attached, as the Herdr app does. Electron already speaks this protocol (`packages/herdr-core-client`).
- **Fallback:** the relay path stays as the fallback. The relay is out of the keystroke path, but auth stays with the gateway.

## Security, failure and resources

- **Authentication:** herdr-core listens only on a Unix socket owned by the owner account. The gateway is the only network-facing entry. The direct link in step 2 is authenticated by a platform ticket (audience: computer and owner, TTL 60 s, single use) and re-checked on renewal.
- **Collaboration:** collaborators never get herdr-core access. They keep going through gateway live-ownership checks as today. The direct link is owner-only.
- **Failure:**
  - If herdr-core is unreachable, the gateway returns the existing generic `runtime_unavailable` error.
  - The systemd unit restarts herdr-core, and holders keep programs alive across a core restart.
  - If migration fails for a tab, that tab stays on Zellij and the job retries on its next pass.
- **Resources:**
  - Bounded maps for attachments and tickets, using the existing caps.
  - Scrollback seeding is capped at 10,000 lines per tab.
  - Captured migration snapshots are deleted after 7 days.

## Acceptance checks

- On a preview VPS with the herdr engine:
  - echo is within 10 ms of `ping`;
  - idle terminals send 0 bytes over 60 s;
  - every client (Web Desktop, Web Canvas, Electron Desktop, Native Mobile, the `matrix` CLI, Chat terminal tools) can create, attach, type, rename, read and end a terminal.
- Updating a preview VPS that has busy and idle Zellij tabs:
  - idle tabs move with their scrollback;
  - busy tabs wait;
  - after the last one, no `zellij` process remains;
  - rollback restores Zellij.
- With the step 2 direct link, Electron echo is within 5 ms of `ping`, and a warm tab switch takes under 100 ms.

## Open for the builder

- The exact label schema and the format of the `doc` used for workspace state.
- The binary frame negotiation on `/ws/terminal/tab`.
- How the stack is split. Suggested layers: the shipping and unit; the adapter behind the flag; migration; flipping the default and removing Zellij; then the direct link.

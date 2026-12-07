# 2735: Antigravity as a supported coding agent

Ticket: [ENG-731](https://linear.app/matrix-os/issue/ENG-731/add-antigravity-as-a-supported-coding-agent)

## Goal

Google's Antigravity CLI (`agy`) works in Matrix OS like the other coding agents. It shows its own logo, can be installed and launched from Terminal, can be preinstalled during Default installs, signs in with a Google account, and runs Chat turns.

## Decisions (Hamed, 2026-12-06)

- Scope: Terminal, Default installs, Agents & providers with **Sign in with Google**, and the Chat model picker. Shipped as one GitHub native stack.
- Install: Google's official installer, `https://antigravity.google/cli/install.sh`. No npm package exists. It runs as the owner with `--dir "$MATRIX_NODE_PREFIX/bin"`, and the Terminal "+" Install shows that same command.
- Default installs: Antigravity is offered but **not preselected**, because the native binary is about 300 MB. Plan preinstall limits keep counting from the original four agents.

## Surfaces

| Surface | Layer 1 (Terminal + installs) | Layer 2 (Settings) | Layer 3 (Chat) |
| --- | --- | --- | --- |
| Web Canvas / Web Desktop | "+" menu entry, install, launch, running logo/status | Harness row, Google sign-in | Model picker, turns |
| Electron Desktop | Same, plus local-terminal "+" entry | Same | Same |
| Web Mobile | Terminal list shows the agent | Same as web | Same |
| Native Mobile | N/A: no Terminal "+" menu on mobile | N/A: no Settings UI on mobile | Glyph in the model picker |
| Pre-VPS platform page | Default installs option, unchecked, inline mark | n/a | n/a |

## Journeys

1. **Default installs.** A paid owner sees Antigravity, unchecked, below Codex, Claude Code, OpenCode and Pi. If they select it, `MATRIX_DEVELOPER_TOOLS` includes `antigravity`. `matrix-install-developer-tools` then runs `matrix-install-tool-pack antigravity`, which downloads Google's installer with timeouts and runs it as the owner into the managed prefix. A failure is recorded in `failed-tools` and retried by systemd. It never blocks core readiness.
2. **Terminal.** "+" → Antigravity. If `agy` is missing, a visible tab runs the official installer. If it is present, a tab launches `agy` through the owner's login shell. The running tab shows the Antigravity logo, because the gateway maps the `agy` executable to agent `antigravity`. agy has no hook bridge, so the tab shows the running process but no turn-level phase.
3. **Sign in with Google (Layer 2).** Settings → Agents & providers → Antigravity → Sign in with Google opens a foreground Terminal running `agy`. agy offers "Google OAuth" and prints an `accounts.google.com` URL, with the callback at `https://antigravity.google/oauth-callback`. This works on a headless VPS. Readiness comes from a bounded `agy models` probe, never from reading token bytes.
4. **Chat (Layer 3).** The model list comes from bounded live discovery with `agy models` (for example Gemini 4 and Claude models offered by Antigravity). Each turn runs `agy acp` (Agent Client Protocol, JSON-RPC over stdio) inside bubblewrap: `initialize`, `session/new` (or `session/resume` with the saved session id for follow-ups), `session/set_model`, then `session/prompt`. `session/update` notifications are normalized into canonical Chat events. Each `session/request_permission` becomes a canonical Chat approval card (the same card and route as Codex). Allow answers `allow_once`; Deny or the 10-minute expiry answers `reject_once`; a turn that ends or is stopped answers `cancelled`. "Always" options are never chosen. An approved command runs inside the same read-only sandbox, so the card says it can read files but cannot change them. The command itself shows only through the bounded Codex command-preview policy, on the activity row and in its card (capped at 200 characters), so several pending cards can be told apart; a command the policy withholds keeps the generic copy. Antigravity needs a Project: Web, Electron and Native Mobile composers mark it "Project required" in a Chat without one and hold the send (no empty Chat is created) until a Project is chosen.

## Security architecture

- **Auth matrix.** Terminal launch and install reuse the owner-only managed-launch path (`TerminalManagedLaunchSchema`, a fixed server-owned command). Clients choose a harness id, never argv. `/api/agents` stays behind gateway auth.
- **Routine authority.** Antigravity Terminal tabs get no routine CLI source. Only harnesses that `RoutineCliSourceContextSchema` recognizes receive one.
- **Secrets at rest.** agy stores its Google OAuth token in `~/.gemini/antigravity-cli/antigravity-oauth-token` and its scope in `~/.config/antigravity/`. Both paths are hard sync exclusions, so the token, conversations and self-updated binaries never mirror to R2. Matrix never reads the token. Readiness is a process probe.
- **Supply chain.** The installer is fetched over HTTPS with `--connect-timeout 10 --max-time 120`. The installer itself verifies the release payload's sha512 against Google's manifest. It runs as the owner, never as root. agy then self-updates in place; that is upstream behavior and is recorded as a risk below.
- **Error policy.** Install and launch failures surface as `agent_missing` or `agent_check_failed` codes. Provider and installer text is never sent to clients.

## Integration wiring

- One terminal agent list, `@matrix-os/ui/terminal-launch`, feeds Web and Electron. The gateway lists `TerminalHarnessSchema` and launches `agy`. `launch-runtime.nativeStatuses()` reports Hermes and Antigravity to `/api/agents`.
- Provisioning goes: platform `DEVELOPER_TOOL_IDS` (from contracts `MATRIX_DEVELOPER_TOOL_IDS`) → host.env `MATRIX_DEVELOPER_TOOLS` → `matrix-install-developer-tools` → `matrix-install-tool-pack antigravity`.
- Layers 2 and 3 add `antigravity` to the Provider V3 harness kinds and the Chat driver kinds. Every `.max(4)` and `.max(2)` harness bound and every Pi fallthrough listed in the harness map must be updated in the same layer.

## Failure modes

- **Installer server down or slow:** curl times out. Provisioning records the failure and retries; Terminal shows the error in the visible tab.
- **Signed-out `agy -p` hangs** (observed with 1.5.25). Chat must probe auth with `agy models` before it spawns a turn, and must bound every turn with a timeout and cancellation.
- **Self-update changes the binary mid-session:** a running process is unaffected. The next launch uses the new version, and readiness re-reads `--version`.
- **Concurrent installs:** `with_pack_lock antigravity` serializes them. The installer exits early if `agy` already exists.

## Resource management

- The binary is about 300 MB and goes in the managed prefix. Staging lives in `~/.cache/antigravity/staging`; the installer removes it on exit, and `.cache` is never synced.
- No new in-memory registries in Layer 1. Status probes reuse the bounded `--version` check (5 s timeout, 128 KiB output).
- Layer 4b keeps one in-memory approval registry per gateway: at most 32 pending approvals, each removed on decision, 10-minute expiry, turn end or abort (the ACP client already caps undecided permissions at 8 per process).

## Acceptance checks

- [ ] Default installs (shell step and pre-VPS page) list Antigravity unchecked; selecting it provisions `agy`.
- [ ] Terminal "+" shows Antigravity with its logo in Web Canvas, Web Desktop and Electron Desktop. Install, then launch, work. The running tab shows the logo.
- [ ] The `~/.gemini/antigravity-cli` and `~/.config/antigravity` paths are never mirrored.
- [ ] Layer 2: Sign in with Google completes in a Terminal tab, and Settings shows Antigravity as ready.
- [ ] Layer 3: Chat lists Antigravity models and completes, resumes and cancels a turn.
- [ ] Layer 4b: Antigravity appears in the Chat picker with its mark on Web Canvas, Web Desktop, Electron Desktop, Web Mobile and Native Mobile, paid through "Antigravity account"; older clients that do not send `includeAntigravity=true` never receive it.
- [ ] Layer 4b: a turn that asks agy to run `ls` shows an approval card. Allow runs it inside the sandbox and the answer lists files; Deny refuses it; an edit still leaves files unchanged.
- [ ] Layer 4b: turning Antigravity off in Agents & providers makes the Chat instance unavailable.
- [ ] Public docs: a separate `FinnaAI/matrix-os-site` PR under `content/docs/` covers installing Antigravity (Terminal "+" and Default installs), launching it, and signing in with Google, linked from ENG-731 (constitution: documentation-driven development).

## Risks

- agy is new (1.5.x) and its CLI flags and stream-json shape may change. Pin the parser with fixtures and fail closed on unknown events.
- Self-update means the version on a VPS is not pinned by the host bundle.
- Chat confinement (Layer 4a). agy 1.5.25's own modes do not confine it: `--mode plan` is a prompt hint (resumed turns dropped it and ran `ls`), `--sandbox` blocked nothing, the default Agent Mode now approves edits headless, and file edits never raise an ACP permission request. Matrix therefore runs `agy acp` inside bubblewrap (`coding-agents/antigravity-sandbox.ts`): an empty root with read-only `/usr`, `/etc` and the agy binary, the workspace bound read-only, `~/.gemini/antigravity-cli` as the only writable host path (its `settings.json`, `bin`, `updater` and `builtin` re-bound read-only), a private 256 MiB `/tmp`, all namespaces but the network unshared, a cleared environment, and `--die-with-parent`. `/opt/matrix` (gateway secrets), `/run/user` (D-Bus/systemd) and the rest of the owner home are not visible. Bubblewrap must be root-owned (`/usr/local/libexec/matrix-sandbox/bwrap`, else `/usr/bin/bwrap`); if it is missing or the workspace resolves outside the owner home, the turn fails closed with `sandbox_unavailable` and agy never runs unconfined.
- Residual sandbox risk: the network stays shared, so agy can reach loopback services and abstract Unix sockets, and a turn can write inside agy's own state directory (conversations, history). With Chat approvals (Layer 4b) an owner-approved command can also use these paths, and can write inside agy's state directory; it still cannot write the workspace or see the rest of the home. This is accepted for read-only Chat; the approval card names the read-only limit but not the network.
- Turns use one confined process each, capped at 100 active, with a 30 s `initialize` deadline and a 60 min turn limit. Abort and timeouts send `session/cancel`, close stdin, then SIGTERM and SIGKILL after 2 s each.
- Google's installer appends a PATH line to the owner's shell profile (from `agy install`). That is harmless for the managed prefix, but it is a write to owner dotfiles.
- Rollback: once a gateway has saved an `antigravity` Settings row, an older gateway rejects that file (`HarnessConfigurationSchema.harness`) and Settings is unavailable until the row is removed or the newer bundle returns. Roll forward rather than back.
- Antigravity's brand mark is Google's trademark. It is used only to identify the integration, and is shipped locally from `antigravity.google/favicon.svg` with the favicon background removed.

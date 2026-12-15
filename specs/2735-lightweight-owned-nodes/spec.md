# 2735 · Lightweight Owned Nodes (`2707` Extension), Unified Fleet Inbox & Verified Approvals

- **Status**: Draft for PR review (owner decisions recorded 2026-12-07; reviewed by Claude Code and Codex `gpt-6.1-sol`)
- **Requester and owner**: Hamed
- **Linear**: [ENG-743](https://linear.app/matrix-os/issue/ENG-743/lightweight-owned-nodes-unified-fleet-inbox-and-verified-mobile) (parent: [ENG-524](https://linear.app/matrix-os/issue/ENG-524); project: `Computers, free plan and fleet`; related: `ENG-519`, `ENG-521`, `ENG-598`, `ENG-742`)
- **Builds directly on (`origin/main` @ `9db0e2f59`)**:
  - [2701 Herdr self-host](../2701-herdr-self-host/spec.md) (`ENG-519`): `packages/herdr-core-client`, gateway Herdr adapter
  - [2706 Terminal window like Herdr](../2706-terminal-window-herdr/spec.md) (`ENG-521`): Electron Herdr-style Terminal window (Spaces sidebar, `Needs you / Done / Working / Idle`, split panes, cross-device seen semantics)
  - [2707 Owned machines](../2707-owned-machines/spec.md) (`ENG-524`): Free owned machines, RFC 8628 `/connect` enrollment, `owned_machine_links`, free platform routing, cap & revoke semantics

---

## 1. Owner Decisions (Hamed, 2026-12-07)

| ID | Decision | Status | Answer |
| --- | --- | --- | --- |
| D1 | Unified free owned-machine cap (updates `2707` D5) | Decided | **5 total free machines per account**, combining `2707` `full` servers and `2735` `lightweight` nodes |
| D2 | macOS support (`2707` D6) | Decided | **Ship macOS in `lightweight` mode first** (no Postgres, nginx, or TUN required); `2707` full mode remains Linux-only |
| D3 | Free-tier approval limits & conversion trigger | Decided | **Keep mobile push approvals unlimited on the free tier.** Gate only **E2E remote writer sessions**, extended fleet history, and **Matrix Cloud compute** behind paid plans |
| D4 | Remote shell default & step-up | Decided | **Observe-only by default** (`remote_shell_enabled = false`). Interactive remote typing requires explicit local `--allow-remote-shell`, client-to-node E2E encryption, and passkey / Face ID step-up |
| D5 | Deferred capabilities | Decided | Node OAuth proxy (separate spec on `/api/integrations*`) and Cloud Handoff (`matrix handoff`, after harness portability spike) stay separate follow-on specs |

---

## 2. Goal & Focused MVP Scope

Extend [2707-owned-machines](../2707-owned-machines/spec.md) with a **lightweight unprivileged node mode** (`node_mode = "lightweight"`) so any developer on **macOS, Linux, Hetzner, AWS, or `exe.dev`** can connect an existing machine to Matrix OS in under 60 seconds with **zero `sudo`**, **zero local Postgres/nginx**, and **zero credit card** — reusing the **exact same `2707` enrollment, machine list, and CLI (`matrix connect`)**.

### What Ships in `2735` MVP
1. **Unified Lightweight Connect (`matrix connect --lightweight`)**: Extends `2707`'s RFC 8628 `/connect` flow and `owned_machine_links` table (no parallel registry, no second CLI verb, same `5 req/IP/hour` rate limit, unified 5-machine free cap per D1).
2. **NAT-Friendly Outbound Control Relay**: Lightweight nodes connect outbound over TLS WebSocket (`wss://relay.matrix-os.com/v1/node`) instead of provisioning a $4.50/mo Cloudflare Tunnel per laptop — resolving `2707` open question D10 for non-web-hosting nodes.
3. **Cross-Machine Fleet Inbox (`Needs you / Done / Working / Idle`)**: Aggregates status across all of the owner's online Matrix Cloud computers, `2707` full owned servers, and `2735` lightweight nodes into one view across **Electron (`2706`), Web Desktop/Canvas, Web Mobile, Native iOS, and CLI (`matrix top`)**, with unlimited background push notifications (D3) and synced cross-device `seen` state.
4. **Structured, Cryptographically Bound Approvals**: For supported harnesses (Claude Code, Codex, Matrix adapter), native structured approval requests push to iPhone/Desktop and bind every decision to `(nodeId, sessionId, sessionGeneration, requestId, exactActionDigest, expiresAt)`.
5. **Observe-Only Default + E2E-Encrypted Remote Shell (Paid Opt-In)**: Joined nodes default to **observe-only** (status + read-only terminal view). Interactive remote typing or creating new shells requires explicit local opt-in (`--allow-remote-shell`), **end-to-end encryption** between the owner's client device and the node (relay sees ciphertext only), **passkey / Face ID step-up**, and an eligible paid plan (D3, D4).

### Explicitly Out of Scope
- **Node OAuth Capability Proxy**: Separate follow-on spec built on existing `/api/integrations*` (Pipedream) with explicit OS-user isolation and data-exfiltration threat model (D5).
- **Cloud Handoff (`matrix handoff`)**: Separate follow-on spec using a quiesced git bundle (capturing unpushed commits + working tree diff, excluding secrets) + context summary into a fresh cloud session after a per-harness portability spike (D5).
- **Personal Laptop Dispatch for Org Software Factories**: Explicitly **forbidden** (see [2736](../2736-software-factory-phase-2/spec.md)). Personal lightweight nodes are strictly owner-only.

---

## 3. Competitive Positioning (Honest Baseline)

- **Herdr** ships a free mobile companion app (`herdr.dev/mobile`) over SSH; **Orca** documents SSH, remote servers, VMs, and mobile access (`orca.dev/docs`); **`exe.dev`** sells $15/mo pooled VMs; **Dots / Duet / Grok Build** market mobile supervision and cloud agents.
- **Matrix `2735`'s distinct edge**:
  1. **Zero-SSH / NAT-friendly enrollment** across macOS, Linux, and any cloud/VPS (`exe.dev`, Hetzner, AWS) into the **same** account as Matrix Cloud and `2707` computers — no Tailscale conflict, no port forwarding, no SSH key sprawl.
  2. **Unlimited background push notifications + cryptographically bound approval cards** across heterogeneous harnesses (Claude Code, Codex, Hermes, OpenCode, Pi) on machines the owner controls.
  3. **Direct on-ramp to paid E2E remote writer, Matrix Cloud computers, and `2736` Verified Software Factory** when a builder outgrows local supervision.

---

## 4. Architecture & Trust Boundaries

### 4.1 Unifying with `2707-owned-machines` (One Registry, One Cap, One Authority Model)
Extend `2707`'s `owned_machine_links` table (no parallel `mesh_nodes` table):
- `node_mode: "full" | "lightweight"` (default `"full"` for `2707` installs).
- `remote_shell_enabled: boolean` (default `false`, asserted locally by the node on handshake — platform UI can never remotely flip it to `true`).
- `node_e2e_public_key: text` (X25519 public key enrolled during `/connect` approval so client devices establish E2E sessions without trusting the relay).
- `connection_epoch: bigint` (monotonic per-node fencing counter for relay connections).
- **Single free cap (D1)**: Unified cap of **5 total free owned machines per account** across `full` and `lightweight` rows in `owned_machine_links`.
- **Zero-duplication upgrade**: Upgrading a Linux `lightweight` node to a `full` `2707` install reuses the same `owned_machine_links.id` via CAS (`node_mode: "lightweight" -> "full"`).

### 4.2 Honest Local Security Model & Process Isolation
- **Plain truth about `--allow-remote-shell`**: Enabling remote shell grants full Unix user shell access to that OS account; `files.read` path allowlists do **not** sandbox an interactive shell. Therefore:
  - Default join mode is **Observe + Structured Approvals only** (`remote_shell_enabled = false`).
  - Enabling `--allow-remote-shell` requires an explicit local confirmation prompt on the machine itself, locks writer leases behind **client-side E2E encryption + passkey/Face ID step-up** (15 min lease TTL), and requires an active paid plan (D3, D4).
- **Protecting node keys from local agents**:
  - Store the node Ed25519 identity key and X25519 private key in the OS keychain (`Keychain` on macOS, `libsecret` or dedicated `0600` credential store on Linux). Where an unprivileged Linux container/VM has no OS keychain, print an explicit warning during `matrix connect` explaining the same-user trust boundary and recommend isolating untrusted agent runs inside workspace sandboxes.
- **No arbitrary process adoption**: `matrix-node` manages terminals started through `matrix-node` or discovered via `packages/herdr-core-client` (`2701`). Arbitrary unmanaged shells are not hijacked.

### 4.3 Trustworthy Approvals (Status ≠ Approval Protocol)
- **OSC 7501 is display status ONLY** (`working`, `idle`, `done`). Raw terminal output MUST NEVER be parsed into an actionable approval prompt.
- Actionable approvals come **exclusively** from structured harness hook/IPC channels (Claude Code hook, Codex app-server elicitation, Matrix gateway adapter) running inside `matrix-node`.
- Unsupported harnesses show **Observe / Open Terminal** only — never synthetic approval buttons.
- **Exact-Prompt Cryptographic Binding**:
  - Every pending approval carries `{ nodeId, sessionId, sessionGeneration, requestId, actionSummary, actionDigestSha256, expiresAt }`.
  - Every decision submitted from iPhone/Desktop MUST include the exact `actionDigestSha256`, `sessionGeneration`, and `clientRequestId`.
  - `matrix-node` verifies `(sessionId, sessionGeneration, requestId, actionDigestSha256, now < expiresAt)` under an atomic pending-state CAS transition. If the prompt mutated, expired, or already resolved, the node rejects (`409 stale_approval`) and never applies the decision to a newer prompt.

### 4.4 Stateful Relay Routing, Fencing & Reconnect Recovery
- **Hosting**: Dedicated regional relay instances (co-located on regional metal ingress or stateful VM tier — never uncoordinated best-effort Cloud Run WS affinity) backed by a **Redis / Postgres connection directory** (`nodeId -> { relayInstanceId, connectionEpoch, connectedAt, lastHeartbeatAt }`, 30 s lease TTL).
- **Cross-replica routing**: Viewer requests on Relay B resolve `nodeId` from the directory and forward over internal authenticated mesh/gRPC to Relay A (owner of the live node socket), or return `offline` cleanly.
- **Connection fencing**: Every node connect increments `connectionEpoch` monotonically via CAS. Superseded sockets close immediately; frames with `epoch < currentEpoch` are dropped.
- **Reconnect storm protection**: Exponential backoff with full jitter (`1 s -> 60 s`) on relay restart; 15 s heartbeat, 45 s offline mark.
- **No blind replay of terminal keystrokes**: Control RPCs (`approval.decide`, `terminal.kill`) use `clientRequestId` idempotency; terminal input frames (`terminal.input`) are **strictly non-replayed** across disconnects (fail fast with visible reconnect banner so keystrokes never double-type).
- **End-to-End Terminal Encryption**: Client (Electron/Web/iOS) and `matrix-node` execute an ephemeral X25519 ECDH + HKDF-SHA256 + AES-256-GCM handshake using the enrolled `node_e2e_public_key` and verified owner device key. Terminal bytes (`stdout`/`stdin`) are opaque ciphertext to the relay.

### 4.5 Cross-Device `seen` State & Persistence (Principle I)
- **Platform Postgres** (`packages/platform`):
  - Extended `owned_machine_links` (`node_mode`, `remote_shell_enabled`, `node_e2e_public_key`, `connection_epoch`)
  - `fleet_seen_state`: `(owner_id, machine_id, session_id)` PK → `last_seen_event_id`, `seen_at`, `revision` (30-day TTL sweep, max 2,000 rows per owner)
  - `fleet_push_dedupe`: `(owner_id, machine_id, request_id)` PK → prevents duplicate APNs/WebPush delivery (7-day TTL)
- **Zero transcript/file storage on Platform**: Transcripts and terminal buffers live strictly on the owner's machine. Mobile clients keep only bounded in-memory projections (`docs/dev/coding-agent-shells.md`).

---

## 5. Defense-in-Depth Auth Matrix (Principle VIII)

| Surface / Endpoint | Auth Method | Public? | `bodyLimit` & Bounds | Security Controls |
| --- | --- | --- | --- | --- |
| `POST /api/owned-machines/enroll/start` | Unauthenticated (reuses `2707`) | Yes | 4 KiB | Strict `5 req/IP/hour` (matches `2707`); binds Ed25519 + X25519 pubkeys; 15 min TTL |
| `POST /api/owned-machines/enroll/approve` | Clerk owner session | No | 4 KiB | Explicit confirmation of hostname/OS/`node_mode`/`remote_shell_enabled`; CAS single-use; unified 5-machine cap (D1) |
| `POST /api/owned-machines/enroll/poll` | Enrollment secret + Ed25519 proof | Yes (code-bound) | 4 KiB | `timingSafeEqual`; single delivery; immediately invalidated on cancel/deny |
| `WS /v1/node` (Relay) | Ed25519 challenge-response + short-lived Node JWT (15 min) | No | 64 KiB/frame | Monotonic `connectionEpoch` fencing; revoked node disconnected in `< 5 s`; credit flow control |
| `GET /api/fleet/summary` | Owner Clerk session / Mobile Bearer | No | N/A | Bounded fan-out (max 10 machines, 2 s per-machine timeout); offline/stale returned gracefully (never 502) |
| `POST /api/fleet/seen` | Owner session / Mobile Bearer | No | 4 KiB | Optimistic monotonic event-id update; capped at 2,000 rows/owner |
| `POST /api/fleet/nodes/:id/approvals/:reqId` | Owner session / Mobile Bearer | No | 8 KiB | Strict Zod; requires `actionDigestSha256`, `sessionGeneration`, `clientRequestId`; atomic CAS on node |
| `WS /ws/fleet/terminal?machineId=&tabId=` | Owner session / query-token allowlist | No | 32 KiB/frame | E2E-encrypted payload; observe-only by default; writer lease requires paid plan (D3) + `remote_shell_enabled=true` + passkey/Face ID step-up token (15 min TTL) |
| `DELETE /api/owned-machines/:id` | Owner session | No | 4 KiB | Atomic DB revoke + relay disconnect (`< 5 s`) + delete `fleet_seen_state` rows |

---

## 6. Affected Surfaces Matrix & Failure Modes

| Surface | Scope in `2735` | Live Visual Evidence Required |
| --- | --- | --- |
| CLI (`packages/sync-client` + `packages/node-daemon`) | `matrix connect --lightweight`, `matrix disconnect`, `matrix status`, `matrix top` | Terminal recording on macOS + Ubuntu |
| Electron Desktop | Unified Fleet in `2706` Spaces/Agents sidebar + E2E observe/writer | Live capture |
| Web Desktop & Web Canvas | Fleet Inbox drawer + E2E observe/writer | Live captures |
| Web Mobile | Fleet Inbox + approval cards + observe-only terminal | Live capture |
| Native Mobile (iOS) | Fleet Inbox (`Needs you / Done / Working / Idle`), unlimited APNs push, digest-bound approve, Face ID writer step-up | Physical iOS device capture |

### Key Failure Modes
- **Relay replica dies**: Nodes reconnect with jittered backoff (`1–60 s`); UI displays `Reconnecting...`; in-flight terminal keystrokes fail closed (never replayed); pending approvals remain valid until `expiresAt` and re-sync on reconnect.
- **Agent swaps prompt mid-push**: Node rejects mismatched `actionDigestSha256` with `409 stale_approval`; mobile refreshes and renders the new prompt cleanly.
- **Node revoked while writer attached**: Relay receives pub/sub revoke event and closes node + viewer sockets within `< 5 s`; subsequent reconnect fails `401`.
- **Laptop sleeps mid-run**: Heartbeat times out at 45 s; Fleet Summary marks machine `Offline (last seen Xm ago)`; no 502 error; automatic recovery on wake.

---

## 7. Invariants & Startup/Recovery Wiring

- **Source of truth**: `owned_machine_links` (machine identity, mode, E2E pubkey, revocation), `fleet_seen_state` (cross-device seen), local node runtime (live sessions & pending approvals).
- **Lock / transaction scope**: Enrollment approval + unified cap enforcement + link creation commit in one Postgres transaction; node revoke deletes tokens and bumps revocation generation atomically; pending approval resolution uses atomic CAS on the node.
- **Acceptable orphan states**: Stale `fleet_seen_state` entries for deleted local tabs (swept by 30-day TTL); temporary offline status for ≤ 45 s during sleep/network drop.
- **Startup & recovery wiring**: Platform starts relay directory healthcheck and stale-lease sweeper on boot and drains active WS connections with `going_away` frames on `SIGTERM`. `matrix-node` verifies binary and key permissions (`0600`) at startup, reconciles existing `herdr-core` sessions, and refuses to enable remote shell unless explicitly confirmed locally by the owner.

---

## 8. Phased Delivery Plan (Bounded Stacks, Every PR ≤ 50 Files / ≤ 3000 Additions)

**Stack 1A — Enrollment & Relay Core (3 PRs)**
1. `packages/contracts` + `packages/platform`: `FleetSummarySchema`, `owned_machine_links` lightweight migration (`node_mode`, `node_e2e_public_key`, `remote_shell_enabled`, `connection_epoch`), `fleet_seen_state`, unified 5-machine cap & `2707` rate-limit reuse.
2. `packages/mesh-relay`: Regional WS relay, Ed25519 challenge-response, connection directory, monotonic epoch fencing, cross-replica routing, shutdown drain.
3. `packages/node-daemon` + `packages/sync-client`: `matrix connect --lightweight` (macOS `launchd` + Linux `systemd --user` + foreground container/`exe.dev` runner), `herdr-core` adapter (`2701`) + direct PTY, structured approval hook bridge (Claude Code / Codex) with digest CAS, `matrix top` TUI.

**Stack 1B — Cross-Device Fleet Surfaces & E2E Terminal (4 PRs)**
4. Shared E2E crypto helper (`packages/contracts` / `packages/ui`) + passkey/Face ID writer step-up contract & paid-plan writer gate.
5. Electron (`2706`) & Web Desktop/Canvas Fleet Inbox + E2E observe/writer attachment.
6. Web Mobile & Native iOS Fleet Inbox, unlimited APNs push notifications, digest-bound approval cards.
7. Separate Docs PR (`FinnaAI/matrix-os-site`): `matrix connect --lightweight` setup (macOS, Linux, `exe.dev`), E2E security model, troubleshooting.

---

## 9. Required Acceptance & Boundary Tests (Principle IX)

- **Enroll + Join E2E**: Unprivileged macOS & Ubuntu (plus container simulating `exe.dev`) runs `matrix connect --lightweight` → approves via Clerk → appears online in `GET /api/fleet/summary` within 10 s → zero `sudo`, unified 5-machine cap enforced on 6th attempt.
- **Exact-Prompt Approval CAS Test**: Harness emits pending approval `A` → mutates to `B` before mobile tap arrives → tap pinned to `A`'s `actionDigestSha256` fails `409 stale_approval` and never approves `B`; duplicate valid taps are idempotent.
- **E2E & Remote Shell Gate Test**: Default joined node refuses `terminal.input` / `terminal.create`; `--allow-remote-shell` without paid entitlement or without fresh passkey/Face ID step-up fails closed (`403`); relay traffic capture verifies terminal payload is opaque AES-256-GCM ciphertext.
- **Relay Fencing & Revoke Test**: Reconnect increments `connectionEpoch` and closes old socket; `DELETE /api/owned-machines/:id` terminates active viewer & node sockets within `< 5 s`; terminal keystrokes during disconnect fail closed without replay.
- **Live Visual Evidence**: Captures across CLI, Electron Desktop, Web Desktop, Web Canvas, Web Mobile, and physical Native iOS showing mixed macOS + remote Linux + Matrix Cloud machines.

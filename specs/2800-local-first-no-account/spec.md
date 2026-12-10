# 2800: Matrix with no account (local-first first run)

Status: Approved (Hamed 2026-12-10 15:1x; section 11) · r2 revised after WS-15 and matrix-node reviews: `studio-v2-swarm/reviews/ws15-2800-local-first.md`, `reviews/matrix-node-review-of-2800-local-first.md`) · Owner: fid-team (first-run/auth) · Program: Studio v2 (`specs/2780-studio-v2-program`) · Linear: ENG-756 (a child ticket on approval)
Coordinating: matrix-node (t1jc: launch contract, Rust supervisor), WS-15 (t1j6: platform auth, local-owner principal, linking), WS-3 (t1gx: shell entry), WS-5 (Chat on the selected computer). Gateway local-profile code: owner to be named by t14m (section 12).

Decision (Hamed, 2026-12-10 14:5x, via t14m): the app works without sign-up and with no user. It starts on the computer it runs on (Electron: This computer as a full local computer with terminals, chats, agents and projects). Everything else is progressive: adding computers, cloud computers, teams, sync and sharing ask for sign-in only at that moment.

Builds on, does not replace:
- `2781-studio-shell` R31–R36 (account-free first run, Welcome 3a.1, signed-out Studio 3a.6, Sign in later 3a.7/3a.8 with nothing lost). Today signed-out Studio has only herdr-core terminals; this spec puts a real computer behind it.
- `2798-compute-and-import` §3.4–3.6 (matrix-node; the same TypeScript gateway in a slim loopback profile; Chat runs on the selected computer; Chats live per computer; 93.6 harness home). 2798 binds This computer through an enrolled `owned-*` slot, which needs an account; this spec adds the account-free phase before it.
- `2707-owned-machines` (enrollment, per-machine tokens, G5 keep-data connect) and the self-host rekey (`packages/gateway/src/startup/owner-identity-rekey.ts`).

## 1. Goal and non-goals

Goal: download Electron, open it, and do real work on This computer (terminals, Chat with the harnesses installed there, agent runs, projects, files, Settings › Agents & providers) with no account. Signing in later adds cloud and collaboration and loses nothing.

Non-goals (v1): Web without a server; any network endpoint for the local computer; offline Matrix AI credit; multi-user local computers; unlinking after a committed link (no reverse transition).

## 2. Journey (no account)

1. Open Electron with no session: Welcome (3a.1): **Use this computer** (default), Add an SSH server, Get a Matrix computer. Only the third asks for an account (2781 R31).
2. Use this computer: the supervisor (section 4) starts the local computer; Studio opens with This computer as a full computer, "Not signed in" in the status bar (6.6) and a quiet "Sign in to sync" card (3a.6).
3. The user opens terminals, starts Claude/Codex/OpenCode/Pi from the first-agent card (L3.1), chats with a local harness using its own login, creates projects (L5), opens files and sets up providers. All of it is stored on This computer.
4. Restart the app: tabs, chats, projects and history are back. Terminals keep running (herdr-core). Chat turns or agent runs that were in flight are marked **interrupted** and offer Retry/Resume (section 9); scheduled jobs and channels resume when the gateway is back.
5. Later the user picks something that needs an account (section 3): the Sign in dialog (3a.7/3a.8, device flow) states what it unlocks and remembers the intent; after sign-in that intent resumes. Cancel returns to the same local place with drafts intact. Linking (section 6) is a separate, explicit step.

Every OS (macOS, Windows, Linux) is the same: the local computer is **"This computer"** (Hamed 15:2x); the OS shows only as an icon or subtitle.

## 3. Local features and sign-in entry points

| Feature | No account | Sign-in asked when |
| --- | --- | --- |
| Terminals, SSH machines (herdr-core) | Yes (works today) | never |
| Chat with harnesses installed on This computer (own keys or the harness's own login) | Yes | never |
| Agents: runs, goals, approvals on This computer | Yes | never |
| Projects, New project (scratch, clone with local git/gh), Files | Yes | never |
| Settings › Agents & providers for This computer | Yes (local V3 snapshot) | never |
| Apps, Desktop/Canvas views on This computer | Phase 2 | never |
| Matrix AI (managed, funded credit) | No | choosing a Matrix AI route |
| Cloud Matrix computer, Add a computer, compute nodes | No | Get a Matrix computer / Add a computer |
| Teams, organizations, invites, sharing, public links | No | Team, Share, Invite |
| Sync across devices, Mobile, Web access to This computer | No | Sync, Pair a phone, Open on Web |
| Store purchases and publishing, billing | No | buying, publishing, checkout |

Rules:
- Every "No" entry point stays visible and opens the same Sign in dialog with its one-line reason and a resumable intent. Nothing is a dead control.
- The server denies managed credit, teams, public sharing and sync until an authorized platform session exists (defence in depth; the UI is not the gate).
- Local harness credentials stay in the local gateway under their existing provider policies.
- Signing in or linking never triggers checkout, publishing or any other consequential action by itself.

## 4. The local computer

### 4.1 Process model

The local computer is the **same TypeScript gateway** every Matrix computer runs (2798; no forked logic) in a **local profile**, plus **one** herdr-core.

- **Supervisor v1: Electron main** (D2). It spawns the gateway with its bundled Node (`ELECTRON_RUN_AS_NODE`), so the first run needs no installer. That keeps Electron's RunAsNode fuse on (any local process could then run the signed app as plain Node with its macOS permissions); D6 records the decision.
- **One herdr-core.** Electron's herdr-core holds the user's terminals. When matrix-node later takes over, it adopts that core and never starts a second (matrix-node already leaves a core of another version alone).
- **Data folder outside the app folder** (matrix-node defines it in the launch contract): macOS `~/Library/Application Support/Matrix/home`, Linux `$XDG_DATA_HOME/matrix/home` (default `~/.local/share/matrix/home`), Windows `%LOCALAPPDATA%\Matrix\home`. The same path for every app channel and for the node, resolved from the OS account database (not `$HOME`), like the harness home; directory `0700`. Never under Electron `userData`, so a node or a canary build finds the same computer.
- **Single writer.** The running gateway's supervisor holds `<home>/.supervisor.lock`; the supervisor record is `<home>/.supervisor.json` (`0600`). A second app copy or OS session sees "Matrix is already running on this computer", not a start failure.

### 4.2 Launch contract (one protocol for Electron and matrix-node)

- **Environment:** an allow-list only (profile, data folder, private socket, bootstrap descriptor number and harness-home variables), never the parent's environment, so Electron's own env cannot carry dev flags. The descriptor carries the owner and runtime identity. No secrets in env or argv.
- **Bootstrap:** a single-use secret on an inherited descriptor (line 1 the secret, line 2 the identity); the gateway exits if it is not claimed within 10 s. The claim follows the launch contract §4: `POST /bootstrap` on the private socket, `Host: localhost`, exactly `Content-Type: application/json`, no `Origin` or `Authorization`, body `{"secret":"<43 base64url>"}` of at most 256 bytes, compared in constant time; `200 {"bearer":"<43 base64url>"}` with `Cache-Control: no-store`. Before a successful claim, any wrong claim is `401` with no detail and ends the gateway with exit 3. After it, `/bootstrap` is `401` and the gateway keeps running, so another process of the same user cannot stop a running computer.
- **Quiesce (supervisor only):** on the private socket with the local-owner bearer, `POST /supervisor/quiesce` with body `{"reason":"handover"|"restart"|"link"|"stop","waitMs":0..300000,"onTimeout":"report"|"interrupt"}` (strict, at most 1 KiB). The gateway stops taking writes at once: every non-GET request except `/supervisor/*` gets `503 {"error":{"code":"quiescing"}}` with `Retry-After: 5`; reads, `/health` and terminal output keep working. It then waits up to `waitMs` for gateway-owned work (Chat turns, agent runs) and answers `200 {"state":"quiesced","interrupted":n}`; at the limit, `report` answers `200 {"state":"busy","active":n|null}` (still quiescing; `null` means it couldn't be counted, never treated as idle) and `interrupt` marks the rest interrupted with their recovery, then answers `quiesced`. `POST /supervisor/resume` answers `200 {"state":"ready"}` and takes writes again (handover fallback); a wait it interrupts answers `{"state":"resumed"}`. Quiesce never exits the gateway: the supervisor stops it afterwards (§6). `400 invalid_request`, `401`, `413`, and `503 unavailable` if interruption fails. `/health` states are unchanged.
- **Gateway bundle (Hamed 2026-12-10 22:3x):** one self-contained, tsx-free archive per target (`linux-x64`, `linux-arm64`), entry `gateway/local-entry.mjs`, `bundle.json` naming the Node major (24) and target, regular files only, under 200 MB compressed (matrix-node's cap). The gateway is bundled to plain ESM; native and wasm dependencies (node-pty for the target, the gateway's C helpers, PGlite's files) ship as copied files, so first start needs no network. The Claude Agent SDK binary is not in it: it installs on demand at first use, with progress, like the other harnesses.
- **Parent death:** the gateway exits when that descriptor reaches EOF (macOS has no parent-death signal; without this an Electron crash leaves a gateway holding the lock).
- **Health:** `starting`, `migrating`, `ready`, `failing`, so a long first migration is not a failure. The health probe is the only unauthenticated route and exposes no owner state.
- **Exit codes:** `3` = do not restart (bad flags, lock held, corrupt data), matching matrix-node's supervisor.
- **Transport:** a Unix socket in a 0700 directory (a named pipe with an owner-only ACL on Windows) rather than loopback TCP (D5). A private socket is not reachable by other local accounts or browsers, which removes the Host/rebinding and port-race problems instead of defending against them. If TCP is chosen: loopback only (IPv4; `::1` refused unless explicit), `Host` and WebSocket `Origin` checked, constant-time bearer compare, rate-limited failures.
- **Handover (Electron → matrix-node, after sign-in and pairing):** one persisted supervisor record in `matrix-home` decides who supervises. After pairing and grant verification, Electron records the handover, stops its gateway and releases the lock. The node starts its gateway on the same folder, claims the bearer through `/bootstrap`, and proxies the allowed local client requests after Electron reattaches to the node's private control socket. Electron confirms `ready` before completing handover. The node injects the gateway bearer on forwarded requests and keeps it in its own memory. Client-session issuance stays disabled until the control socket's client admission, route scope and revocation are agreed. Any failure before handover completes resets the record to `electron` and Electron restarts its gateway. The record resolves an interrupted handover at the next start.

### 4.3 Identity and authority

- **Local owner id:** `local-<uuid v4>` (validated with the real UUID v4 validator), created on first start and stored in the data folder (`<home>/system/local-owner.json`) so a lost keychain entry cannot orphan the data.
- **Runtime slot:** a distinct `local` slot type in `@matrix-os/contracts` (the existing `OwnedMachineRuntimeSlotSchema` requires `owned-` + 8 hex and must not be loosened). Every per-computer record keys on it until linking moves it (section 6).
- **Local-owner principal (WS-15):** the gateway marks a request as `local-owner` only after the local-profile bearer and the private transport are verified. It is not the `configured-container` principal (which `isInteractiveOwnerPrincipal` excludes on purpose): the interactive-owner guard accepts `local-owner` for explicitly local owner actions (provider writes, Agents owner actions, Chat, projects), and Clerk/platform-backed operations keep requiring platform identity. Requests with an absent or wrong token, foreign transport, or conflicting forwarded identity are refused, on HTTP and WebSocket alike.
- **Harness home (D7, WS-15 direction agreed):** in the verified private local supervisor profile, the supervisor bootstrap supplies the native and Matrix-managed home pair for the actual non-root OS user and the `local` slot; the gateway rechecks both directories with the exact OS user and path checks of 93.6. The native home is the default for ordinary harnesses (so local Chat sees the harness's own login), with the Matrix-managed home as the alternative. The capability comes from the local bearer, the private transport and the verified supervisor together, never from an environment value alone. After linking, the normal full-computer grant rule applies. Isolated credential profiles keep precedence in both phases.
- **Renderer:** never holds the bearer. Electron main proxies an allow-list of routes to the local gateway; Studio's computers store gets This computer as `{ id: "local", kind: "local", connection }` with a real client, so Chat, Agents and Projects use the same code paths as any computer (2798 §3.6 already requires per-computer clients). The bearer and bootstrap secret are not inherited by harness or terminal processes the gateway starts.

### 4.4 Database (D1)

One owner Postgres, embedded. Hamed asked for PGlite: Postgres compiled to WASM, the same Kysely dialect and migrations; the gateway already runs ~184 test files on `kysely-pglite`. The constitution says "Kysely/Postgres only; never add alternative embedded databases": PGlite is Postgres but it is embedded, so D1 needs an explicit decision and a constitution note. Alternative: native Postgres bundled and supervised by matrix-node (2798 §3.4), which needs an installer.

**Phase 0 spike result (fid-team, 2026-12-10; receipt `studio-v2-swarm/testruns/fid-team-2800-pglite-spike/README.md`):** D1 holds **only with PGlite ≥ 0.6.1**. The repo pins 0.4.1, which hangs at 100% CPU on reopen (even after a clean close) once the data passes about 20k rows / 70 MB; periodic `CHECKPOINT` does not help. 0.6.1 (allowed by the 7-day release-age rule) wrote 80k rows in 1.6 s and reopened in 0.26 s, and reopened with every committed row after 4 SIGKILLs mid-write at 2–4 GB. On-disk boot of the core owner schema: 4.3 s fresh (113 tables, only the built-in `plpgsql` extension), 2.5 s reopen, 43 MB. Watch item: process RSS 0.85–1.2 GB with PGlite and the gateway modules loaded (measure in the real gateway; set the WASM heap cap if enforceable). One connection in one process: migration CLIs and sync agents go through the gateway.

## 5. Web

- **app.matrix-os.com** stays account-first (cloud product; 2781 Q6). Signed out: sign-in, then 81.4.
- **Self-hosted Web** already works without the platform (`scripts/install-server.sh`: `MATRIX_SELF_HOSTED`, `self-host-*` owner, random token, loopback Postgres, `MATRIX_BIND_HOST=127.0.0.1`; the shell skips Clerk). Only copy and first-run alignment.
- **Browser to the Electron local computer:** not in v1. Phase 2 (D3): "Open in browser" with a one-time token from Electron main over loopback; another device needs sign-in and the 2707 tunnel.

## 6. Linking local data to an account (strict cutover)

Linking is an explicit, retryable cutover. Until it commits, This computer keeps working as the local owner with all its data; after it commits there is no automatic way back (unlinking is a non-goal).

1. **Sign in** (device flow). Nothing changes locally.
2. **Enroll (D8: explicit approval):** sign-in alone leaves This computer local. Electron drives `matrix-node pair` and `host request` (the machine identity is the node's Ed25519 key, 2798). The linking screen shows the specific machine; one explicit **Link this computer** confirmation submits the owner's approval through the existing authenticated enrollment route, bound to the current enrollment generation and the pending machine's verified key. A signed-in session, a claimed same-machine status or a stale approval never grants remote reach (no ambient auto-approval). The platform returns `ownerId`, `machineId`, `runtimeSlot owned-xxxxxxxx` and the enrollment generation.
3. **Validate** the enrollment result against the existing local owner id, machine, new owner, runtime slot and generation; anything that does not match stops here.
4. **Stage:** write the new binding as pending; quiesce owner writes (new runs refused with "Linking this computer…"); wait for gateway-owned runs to finish (up to 5 min, then ask: wait longer, or interrupt and resume them after linking).
5. **Move (strict local-link mode)** over an explicit **inventory of authoritative owner keys** (not the generic column matcher alone): owner/user/actor/`*_by` columns, bare `owner` fields (Studio preferences, computer defaults, harness-home storage), revisioned preferences, Chat checkpoints and nested identity references in JSON, plus owner ids in files under `<home>`. The runtime slot and machine id move with them (per-computer records: Chats, 93.6 home choice).
   - **Files first, staged:** new file contents are written beside the originals and verified; nothing is replaced yet.
   - **One database transaction** moves every database key and records the pending **file manifest** (staged path → target path) with the committed owner move and the completion marker. In strict mode a conflict aborts the transaction: nothing is committed, the staged files are discarded and the local binding stays.
   - **Finish files from the journal:** after the commit, atomic replacements (rename) are applied from the manifest before anything is published or any new write is accepted.
   - Self-host linking keeps its current behaviour (compatible).
6. **Publish:** only after the commit and the journaled file replacements, the gateway restarts in place under the account (terminals stay in herdr-core; interrupted runs resume per section 9), the supervisor record and binding switch, and This computer appears in the account's fleet.
7. **Recovery:** an interruption **before** the commit returns to the intact standalone state (staged files discarded) and the same operation can be retried. An interruption **after** the commit recovers forward: the next start finishes the file manifest and publication; it never re-applies the rekey or serves a mixed-ownership state.

A computer already linked to another account refuses a second account in v1 ("This computer is linked to <email>").

## 7. Security architecture

- **Auth matrix:** every route requires the bootstrap-exchanged bearer over the private transport, except the health probe (section 4.2). The renderer reaches routes only through Electron main's allow-listed proxy. Public, webhook and channel-ingress routes are not mounted in the local profile.
- **No network:** private socket (D5); if TCP, the loopback/Host/Origin/rate-limit rules in 4.2.
- **Boot gate:** the local profile refuses to start, before listening, if `MATRIX_DEV_APP_AUTH_BYPASS` or `MATRIX_AUTH_ALLOW_INSECURE_DEV` is set (today the latter skips auth without a NODE_ENV check, `auth.ts:471-474`).
- **Principals:** `local-owner` only after bearer + transport verification; `configured-container` with `MATRIX_SELF_HOSTED=1` never treats a request without the bearer as the owner.
- **Secrets:** provider keys stay in the gateway's owner storage. The bootstrap bearer stays in the gateway and active supervisor's memory for the lifetime of that gateway, outside renderer state, control-socket responses, and child process environments.
- **Errors:** generic to the renderer, details in the local log; no paths or provider names in UI errors.
- **Linking:** runs only with a validated enrollment result; the platform receives no local data during linking.
- **RunAsNode fuse (D6):** recorded decision for v1, revisited when matrix-node ships its own Node runtime and gateway bundle.

## 8. Integration wiring (startup and quit)

Electron main, signed out, `studio_v2_first_run` on: read the supervisor record (start only if `electron` or absent) → resolve or create the local owner → take the `matrix-home` lock → spawn the gateway (allow-listed env, descriptor bootstrap, private socket) → follow health (`starting`/`migrating` keep a progress card; `failing` or 60 s without `ready` shows "This computer couldn't start Matrix" with Retry and Open log) → expose the proxy → the computers store adds This computer.

Quit: herdr-core terminals keep running. The gateway stops after in-flight requests (5 s): Chat turns and agent runs in flight are interrupted (section 9), cron jobs and channels stop and resume on the next start, queued runs stay queued.

## 9. Failure modes and resources

| Case | Behaviour |
| --- | --- |
| Gateway won't start / crashes | Card on This computer with Retry and Open log; terminals still work. Up to 5 automatic restarts with backoff; the count resets after 10 min healthy; after the fifth the card stays until Retry. |
| In-flight Chat turn or agent run when the gateway stops (quit, crash, link, handover) | Marked interrupted with the existing Retry/Fork recovery; harnesses with protected native resume resume, others restart from the last checkpoint. Not hidden, never silently re-sent. |
| Lock held | "Matrix is already running on this computer" (another copy or session). |
| Migration fails or data is corrupt | Gateway stays down (exit 3), data kept, a backup is taken before each migration (the last 3 kept), card offers Retry and Export. Never auto-delete. |
| Linking interrupted or conflicting | Strict mode rolls back; the local binding stays; retry is safe (section 6). |
| Disk full | Writes fail with a plain message; nothing truncated. |

Resources: one gateway and one herdr-core; PGlite memory capped if the spike shows it is enforceable (default 256 MB); logs rotated (5 × 10 MB); backups capped at 3; import temp files cleaned by existing gateway TTLs.

## 10. Acceptance checks

- Fresh macOS profile, no account: Use this computer → a Claude (or Codex) Chat on This computer answers through the harness's own local login; a scratch project opens a terminal in its repo; an agent run completes; after an app restart the history is there.
- Restart during work: a herdr terminal keeps the same PID; an in-progress Chat turn and an agent run each show their recorded outcome (interrupted with Retry/Resume, or resumed).
- Every account-required entry point opens the same signed-out dialog with its reason; after sign-in the intent resumes; Cancel keeps the active local computer and draft. The server denies managed credit, teams, public sharing and sync without a platform session.
- Linking: the happy path moves chats, projects, runs, preferences, per-computer records and owner-bearing files to the account and slot; a seeded conflict aborts and leaves everything local; an interruption before the commit returns to the standalone state and retries cleanly; an interruption after the commit finishes the file manifest on the next start without re-running the rekey; a revisioned preference and a Chat checkpoint survive with the right owner; a terminal started before sign-in has the same PID after.
- Security: HTTP and WebSocket with no token, a wrong token, a foreign transport/Host/Origin, or a conflicting forwarded identity are refused; the local profile with a dev bypass flag exits 3 before listening; the health probe shows no owner state.
- macOS, Windows and Linux: the same journey, always named "This computer".

## 11. Decisions (Hamed, 2026-12-10 15:1x, via t14m; all recommendations approved)

- **D1 Database:** PGlite in the local profile, after the phase 0 spike. Constitution note: PGlite is Postgres (same Kysely dialect, schema and migrations), embedded for the account-free local computer only; hosted and enrolled computers keep server Postgres.
- **D2 Supervisor:** Electron main supervises until matrix-node is installed and enrolled.
- **D3 Browser to This computer:** one-time-token loopback "Open in browser", phase 2.
- **D4 Analytics/flags signed out:** local defaults, no events until sign-in (closes 2781 Q8).
- **D5 Transport:** private Unix socket in a 0700 directory / owner-only named pipe on Windows.
- **D6 RunAsNode fuse:** on for v1, revisited when matrix-node bundles its own Node runtime and gateway.
- **D7 Harness home without a grant:** as agreed with WS-15 (section 4.3).
- **D8 Enrollment approval at linking:** explicit "Link this computer" confirmation (WS-15).
- **D9 Files root for This computer:** the user's real home (`~`) on macOS and Linux, set by the launcher as `MATRIX_FILES_ROOT` (resolved from the OS account database). Windows keeps Files in `MATRIX_HOME` for now, until path aliases (8.3 names, trailing dots, streams) are canonicalised. Enforced server-side by WS-9 (`packages/gateway/src/files-root.ts`, 83a7e5c3db) for every file route, not only hidden in the UI. Hidden from Files, with every descendant, compared ignoring case by both the given and the resolved spelling:
  - Every OS: `.ssh`, `.gnupg`, `.password-store`, `.netrc`, `.aws`, `.config/gcloud`, `.kube`, `.docker/config.json`, `.config/matrix-node`, `.local/state/matrix-node`, `.local/share/matrix-node`, and `MATRIX_HOME` itself.
  - macOS: all of `Library` (keychains, browser profiles, app data) for v1.
  - Linux: `.local/share/keyrings`, `.mozilla`, `.config/google-chrome`, `.config/chromium`, `.config/BraveSoftware`, `.config/microsoft-edge`.
  - Plus `MATRIX_FILES_EXCLUDE` (absolute paths, at most 64, can only add): the launcher passes matrix-node's relocated folders here.
  - Hamed decided `~/.ssh`, keychains, `MATRIX_HOME` and the node's state; the rest are matrix-node's and WS-9's recommendation.
  - Behaviour: listings omit these paths; reads, writes, moves and copies into them, and moving or deleting an ancestor of one, are refused (403, "Files doesn't show this folder"). Trash, versions, tags, recents, file jobs and search fail closed (503) until Files keeps their state in `MATRIX_HOME` (WS-9 Part B).

## 12. Ownership and phases

- **Phase 0:** PGlite spike (D1 inputs).
- **Phase 1:** gateway local profile: boot gate, private transport, health states, `local-owner` principal, `local` slot type, PGlite boot, D9 Files root (gateway local-profile owner: fid-team; WS-15 for the principal and slot; matrix-node for the launch contract); launch contract (matrix-node defines, both supervisors implement); Electron supervisor, lock, proxy allow-list and signed-out shell (fid-team); local client in the computers store and Chat/Agents/Projects on This computer (WS-3, WS-5); sign-in entry points and server-side gating (fid-team, WS-15).
- **Phase 2:** strict linking with the owner-key inventory and slot/machine move (WS-15, with gateway owner); handover to matrix-node and core adoption (matrix-node, fid-team); Apps/Desktop on the local gateway; browser loopback.
- Surfaces: Electron Desktop (primary), Web Desktop/Canvas (self-hosted only, copy alignment), Mobile N/A (pairing needs an account by design).

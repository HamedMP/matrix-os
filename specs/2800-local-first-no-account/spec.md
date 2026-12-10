# 2800: Matrix with no account (local-first first run)

Status: Draft for Hamed's approval · Owner: fid-team (first-run/auth) · Program: Studio v2 (`specs/2780-studio-v2-program`) · Linear: ENG-756 (program; a child ticket is created on approval)
Coordinating: matrix-node (t1jc, local computer supervisor), WS-15 (t1j6, platform auth, identity linking), WS-3 (t1gx, shell entry), WS-5 (Chat on the selected computer)

Decision (Hamed, 2026-12-10 14:5x, via t14m): the app works without sign-up and with no user. It starts on the computer it runs on (Electron: This Mac as a full local computer with terminals, chats, agents and projects). Everything else is progressive: adding computers, cloud computers, teams, sync and sharing ask for sign-in only at that moment.

Builds on, does not replace:
- `2781-studio-shell` R31–R36 (account-free first run, Welcome 3a.1, signed-out Studio 3a.6, Sign in later 3a.7/3a.8 with nothing lost). This spec makes R32's promise true: today signed-out Studio has only herdr-core terminals and no gateway behind "projects and coding agents".
- `2798-compute-and-import` §3.4–3.6 (matrix-node; the same TypeScript gateway in a slim loopback profile; Chat runs on the selected computer; Chats live per computer). 2798 binds This Mac through an enrolled `owned-*` slot, so it needs an account; this spec adds the account-free phase before enrollment.
- `2707-owned-machines` (enrollment, per-machine tokens, G5 "keep my data when connecting") and the existing self-host rekey (`packages/gateway/src/startup/owner-identity-rekey.ts`, `distro/customer-vps/host-bin/matrix-connect.mjs`).

## 1. Goal and non-goals

Goal: a new user downloads Electron, opens it, and does real work on This Mac (terminals, Chat with the harnesses installed there, agent runs, projects, files, Settings › Agents & providers) without creating an account. Signing in later adds cloud and collaboration on top and loses nothing.

Non-goals (v1): Web without any server (a browser cannot run the gateway); an always-on public endpoint for the local computer; offline use of Matrix AI credit; multi-user local computers.

## 2. Journey (no account)

1. Open Electron, no session. `FirstRunGate` shows Welcome (3a.1): **Use this Mac** (default), Add an SSH server, Get a Matrix computer. Only the third asks for an account (2781 R31, unchanged).
2. Use this Mac: Electron main starts the **local computer** (section 4) and opens Studio with This Mac as a full computer. The status bar says "Not signed in" (6.6). No sign-in card blocks anything; a quiet card offers "Sign in to sync" (3a.6).
3. The user opens terminals, starts Claude/Codex/OpenCode/Pi from the first-agent card (L3.1), chats with a local harness, creates projects (L5 New project on This Mac), opens files, sets up providers. All of it is stored on This Mac.
4. Restart the app: everything is back (tabs, chats, projects); running terminals and agents survived (herdr-core keeps them; "updates never stop agents").
5. Later the user picks something that needs an account (section 3). The Sign in dialog (3a.7/3a.8, device flow) explains what they get; Cancel keeps working locally. After sign-in, This Mac is linked to the account (section 6) and Matrix computers, teams and sync appear beside it.

Windows and Linux: the same, labelled "This computer".

## 3. What works locally, and where sign-in is asked

| Feature | No account | Sign-in asked when |
| --- | --- | --- |
| Terminals, SSH machines (herdr-core) | Yes (works today) | never |
| Chat with harnesses installed on This Mac (own API keys or the harness's own login) | Yes (local gateway, 2798 §3.6) | never |
| Agents: runs, goals, approvals on This Mac | Yes | never |
| Projects, New project (scratch, clone with local git/gh), Files | Yes | never |
| Settings › Agents & providers for This Mac | Yes (local V3 snapshot) | never |
| Apps, Desktop/Canvas views on This Mac | Yes, if the local gateway serves them (phase 2) | never |
| Matrix AI (managed, funded credit) | No | choosing a Matrix AI route |
| Cloud Matrix computer, Add a computer (another machine), compute nodes | No | Get a Matrix computer / Add a computer |
| Teams, organizations, invites, sharing, public links | No | opening Team, Share, Invite |
| Sync across devices, Mobile, Web access to This Mac | No | Sync / pair a phone / open on Web |
| Store installs and publishing, billing | No | install a paid app, publish, checkout |
| Analytics and flags | Local defaults only (2781 Q8 still open) | n/a |

Rule for every "No" row: the entry point stays visible, and selecting it opens the Sign in dialog with one sentence on what it unlocks. Nothing is hidden behind a dead control.

## 4. The local computer (architecture)

The local computer is the **same TypeScript gateway** that runs on every Matrix computer (2798 decision; no forked logic), started on This Mac in a **local profile**:

- **Supervisor (v1): Electron main.** Electron spawns the gateway with its bundled Node (`ELECTRON_RUN_AS_NODE`), as t3code does, so the first run needs no installer. When matrix-node is installed and the user enrolls (after sign-in), matrix-node takes over supervision through a handover that never stops running agents (2798 update rule). matrix-node (t1jc) owns the shared launch contract (env, health, handover) so there is one supervisor protocol.
- **Database: one owner Postgres, embedded.** Hamed asked for PGlite (Postgres compiled to WASM, the same Kysely dialect and migrations; the gateway already runs ~184 test files on `kysely-pglite`). The constitution says "Kysely/Postgres only; never add alternative embedded databases". PGlite is Postgres, not an alternative database, but it is embedded. **Decision needed (D1 below).** Alternative: bundle native Postgres supervised by matrix-node (2798 §3.4 :221), which needs an installer and ~100 MB. Data lives in `<userData>/matrix-home/` (MATRIX_HOME) and `<userData>/matrix-home/system/pglite/`.
- **Identity: a local owner.** On first launch Electron creates `local-<uuid v4>` and stores it with `safeStorage`. The gateway runs as a trusted single-user computer: `MATRIX_SELF_HOSTED=1`, `MATRIX_USER_ID=local-<uuid>` (the existing `configured-container` principal, `request-principal.ts:138-179`), `MATRIX_RUNTIME_SLOT=local`. No Clerk, no platform call.
- **Transport:** the gateway binds `127.0.0.1` on a random port. A bootstrap secret goes over an inherited fd (never argv/env), and Electron main exchanges it for the bearer token. The renderer never holds the token: it calls This Mac through a main-process proxy (the same pattern 2798 :239 sets for enrolled nodes), and Studio's computers store gets This Mac as `{ id: "local", kind: "local", connection }` with a real api client, so Chat/Agents/Projects use the same code paths they use for any computer.
- **Renderer changes (WS-3, fid-team):** `stores/connection.ts` gains a local api for This Mac while signed out; Chat, Agents and Projects take the selected computer's client instead of assuming `platformHost` (2798 §3.6 already requires this). Signed-out Studio's rail (`SignedOutStudio.tsx:22`, `["studio"]`) grows to the local features in section 3.

## 5. Web

- **app.matrix-os.com** stays account-first: it is a cloud product (2781 Q6 confirmed). Signed out it shows sign-in, then 81.4 (free cloud computer).
- **Self-hosted Web** already works without the platform: `scripts/install-server.sh` sets `MATRIX_SELF_HOSTED`, a `self-host-*` owner, a random `MATRIX_AUTH_TOKEN`, loopback Postgres and `MATRIX_BIND_HOST=127.0.0.1`; the shell skips Clerk (`shell/src/proxy.ts:198`). This spec only aligns its copy and first-run with Electron's.
- **Web to the Electron local computer:** not in v1 (no open network). Phase 2: "Open in browser" on This Mac serves the shell on loopback with a one-time token handed by Electron main; access from another device needs sign-in and the 2707 tunnel.

## 6. Linking local data to an account (merge, no loss)

1. The user signs in (device flow, 3a.7/3a.8). Nothing changes on This Mac until linking finishes; Cancel or a failure leaves the local computer untouched.
2. Electron enrolls This Mac as an owned machine (2707 / 2798 node session), receiving `ownerId`, `machineId` and `runtimeSlot owned-xxxxxxxx`.
3. The gateway restarts in place (agents keep running in herdr-core) with `MATRIX_USER_ID=<account id>` and `MATRIX_PREVIOUS_USER_ID=local-<uuid>`.
4. The existing transactional rekey (`owner-identity-rekey.ts`) moves every owner/user/actor/`*_by` column from the old id to the account id once, with per-column savepoints that keep conflicting rows under the old id rather than deleting them, and a marker table so it never runs twice. **Change:** accept `^local-[0-9a-f-]{36}$` alongside `^self-host-`; nothing else in the algorithm changes.
5. This Mac then appears in the account's fleet as an owned computer with its chats, projects and history; other devices see it through 2707 routing.
6. Second account on the same Mac: refused in v1 ("This Mac is linked to <email>"); unlinking keeps data under the local owner (reverse rekey is out of scope; documented).

## 7. Security architecture

- **Auth matrix:** every local gateway route requires the bearer from the bootstrap exchange; the renderer reaches routes only through Electron main's proxy. WebSocket routes use the same token via the main process. Public and webhook routes are not mounted in the local profile.
- **No open network:** the gateway refuses to start in the local profile unless bound to loopback; it rejects requests whose `Host` is not `127.0.0.1:<port>`/`localhost:<port>` (DNS rebinding) and sends no CORS allow headers.
- **Dev flags are fatal:** the local profile refuses to start if `MATRIX_DEV_APP_AUTH_BYPASS` or `MATRIX_AUTH_ALLOW_INSECURE_DEV` is set (today the latter skips auth without a NODE_ENV check, `auth.ts:471-474`).
- **Secrets:** provider keys stay in the gateway's existing owner storage on This Mac; no platform secrets exist locally; the local owner id and token are in `safeStorage`.
- **Errors:** generic messages to the renderer, details in the local gateway log; no paths or provider names in UI errors.
- **Linking:** the rekey runs only with a platform-verified enrollment result in hand; the platform never receives local data during linking.

## 8. Integration wiring (startup)

Electron main, signed out and `studio_v2_first_run` on: resolve or create the local owner → ensure `<userData>/matrix-home` → spawn gateway (local profile, PGlite path, loopback, fd bootstrap) → wait for `/health` (timeout 20 s, then a "This Mac couldn't start" card with Retry and log path) → expose the main-process proxy → renderer's computers store adds This Mac with a live client. Quit leaves herdr-core sessions running and stops the gateway after in-flight requests (5 s).

## 9. Failure modes and resources

| Case | Behaviour |
| --- | --- |
| Gateway won't start / crashes | Card on This Mac: "This Mac couldn't start Matrix." Retry, Open log. Terminals still work (herdr-core is separate). Up to 5 automatic restarts with backoff. |
| PGlite data corrupt or migration fails | Gateway stays down; the data folder is kept and backed up before any migration; card offers Retry and Export. Never auto-delete. |
| Port in use | Pick another random port. |
| Disk full | Writes fail with a plain message; nothing is truncated. |
| Linking fails mid-way | The marker is not written; the rekey transaction rolls back; local stays as it was; retry is safe. |
| App update while agents run | herdr-core keeps them; the gateway restarts on the new version and reattaches. |

Resources: one gateway process; PGlite memory capped (configurable, default 256 MB); logs rotated (5 × 10 MB); temp imports cleaned by the existing gateway TTLs.

## 10. Acceptance checks

- Fresh macOS profile, no account: Use this Mac → a Claude (or Codex) Chat on This Mac answers using the local harness login; a scratch project is created and opens a terminal in its repo; an agent run completes; all of it survives an app restart.
- Every "No" row in section 3 opens the Sign in dialog with its sentence; Cancel returns to the same place.
- Sign in, link: chats, projects and runs created signed out now belong to the account (owner columns rekeyed), This Mac appears in the fleet, nothing is lost; a terminal started before sign-in is the same PID afterwards.
- Security: a request from another host or with a foreign `Host` header is refused; the local profile with a dev bypass flag set refuses to start.
- Windows/Linux: the same journey with "This computer".

## 11. Decisions needed (Hamed)

- **D1 Database:** PGlite in the local profile (recommended: it is Postgres, same schema and migrations, no installer) with a constitution note, or bundled native Postgres via matrix-node.
- **D2 Supervisor:** Electron main supervises the local gateway until matrix-node is installed and enrolled (recommended), or require matrix-node from the first run.
- **D3 Web to This Mac:** loopback "Open in browser" in phase 2 (recommended), or never without sign-in.
- **D4 Analytics/flags signed out:** local defaults with no events until sign-in (recommended; closes 2781 Q8), or anonymous events.

## 12. Ownership and phases

- Phase 1 (this spec's core): local profile flags and loopback/Host enforcement in the gateway (matrix-node + WS-15), PGlite owner DB boot (matrix-node), Electron supervisor and main-process proxy (fid-team with matrix-node), local client in the computers store and Chat/Agents/Projects on This Mac (WS-3, WS-5, fid-team), signed-out rail and sign-in entry points (fid-team).
- Phase 2: linking (WS-15: rekey `local-` ids, enrollment handover with matrix-node), Apps/Desktop on the local gateway, Web loopback.
- Surfaces: Electron Desktop (primary), Web Desktop/Canvas (self-hosted only, copy alignment), Mobile N/A (needs an account by design: pairing).

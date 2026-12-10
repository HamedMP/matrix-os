# QA-only fake Chat harnesses (ENG-771)

Fake harness CLIs for the 5.5 mid-task account switch receipt (Figma 5.5, QA receipt #24e).
The receipt uses `codex` as the source and `pi` as the destination. `claude` is kept as the documented fallback source, for use only if the Codex proof hits a concrete blocker.
They run only on the isolated QA runtime and never ship in a host bundle:
`scripts/build-host-bundle.sh` stages scripts file by file and fails the build if any of these files reach the stage.

| Binary | Role | What it does |
| --- | --- | --- |
| `codex` | Source | `--version` prints `codex-cli 0.174.0`, the verified app-server contract. `login status` prints `Logged in using ChatGPT`. `app-server` answers JSON-RPC for the model catalog (one model, `gpt-5.6-sol`), the native account reader (a synthetic ChatGPT account on the keyring store, so no `auth.json`), and the background runner (thread/start, turn/start). Every turn streams one progress message and one tool step, then fails with the recorded `usageLimitExceeded` error. |
| `claude` | Fallback source | `--version` prints `0.0.1 (Claude Code)`. `auth status --json` prints a synthetic signed-in identity. Stream-json mode answers the SDK `initialize` with one model, `claude-sonnet-5`. Every user turn stops at Claude Code's weekly limit: a rejected `seven_day` `rate_limit_event`, then the weekly-limit error `result`, with the reset written in UTC two days ahead. |
| `pi` | Destination, no provider | `--version` prints `0.99.2`. `--list-models` prints one row, `anthropic claude-sonnet-5`, so Chat sees `anthropic:claude-sonnet-5`. In `--mode rpc` it answers every prompt with a fixed reply and writes a receipt. |

Neither fake contacts a provider, opens a socket, spawns a process or reads a credential.

## Ingress guard

Each fake exits 78 before writing to stdout unless all of these hold:

- It runs from `<prefix>/lib/matrix-qa-fake-harness/`, next to the `qa-identity.json` that the installer wrote.
- `MATRIX_NODE_PREFIX` names that prefix.
- `MATRIX_HOME` (the gateway's own environment, as the Codex event bridge's version check uses it) or else `HOME` (a harness launch) is one of the QA homes recorded at install, and the `system/handle.json` in that home names `studio-qa`.
- If `MATRIX_HANDLE` or `MATRIX_RUNTIME_SLOT` are set, they agree with the above.

## Install (qa-env only)

```bash
S=/home/hamed/projects/studio-v2-swarm
node scripts/qa/fake-harness/install.mjs install --prefix "$S/devnode-qa" \
  --home "$S/devhome-qa=primary" --home "$S/devhome-qa2=owned-9a7e0001"   # codex,pi; --harness claude,pi for the fallback
node scripts/qa/fake-harness/install.mjs status --prefix "$S/devnode-qa"
node scripts/qa/fake-harness/install.mjs uninstall --prefix "$S/devnode-qa" \
  [--purge-receipts --home "$S/devhome-qa=primary" --home "$S/devhome-qa2=owned-9a7e0001"]
```

The installer refuses these targets:

- a shared or global prefix (`/`, `/usr`, `/usr/local`, `/opt/matrix/runtime/node`, `$HOME`, `$HOME/.local`, the running Node's prefix, or any prefix that contains npm);
- a home whose handle is not `studio-qa`;
- a `bin/claude`, `bin/codex` or `bin/pi` that it did not write.

Uninstall removes only the files the installer wrote.

While installed, the fakes shadow any `claude`, `codex` or `pi` that appears later on the QA gateway's `PATH`, for every QA Chat, Settings check and model discovery. Uninstall them after the capture.

The installer records the sha256 of every file it writes in `qa-identity.json`.

## Preflight (before enabling the fixture)

```bash
node --conditions=development --import tsx scripts/qa/fake-harness/preflight.mts --gateway-pid <QA Main gateway pid> [--source codex|claude] [--require-pool]
```

Run it from a checkout whose gateway dependencies are built (`bun run test:prepare`), because `codex.account_proven` imports the Settings store and the run account proof.

The preflight reads the gateway's environment from `/proc/<pid>/environ`. It reports variable names only, never values.

It then resolves the source (default `codex`) and `pi` with the gateway's own code under that environment. Nothing is executed during resolution.

- Codex Chat, native admission, the event bridge, the model catalog and detection: `resolveWorkspaceProviderRuntime(...).codexExecutable`, the single path `server.ts` hands to all of them.
- The Settings Codex connection and account lifecycle: `resolveCodexNativeExecutable`.
- Claude: the Chat launch and the Provider V3 `claude auth status` resolution.
- Pi: the Pi provider and the Settings and Chat Pi model catalogs.

It exits non-zero, and the fixture must not be enabled, unless all of these hold:

- every resolution is the installed fake;
- every installed file matches its recorded hash and the reviewed source in the checkout;
- the gateway is QA Main (handle `studio-qa`, a registered home and slot, the install prefix);
- the gateway composes the source and Pi workspace providers (`MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS`);
- for Codex, the runner's control socket `<home>/system/coding-agents/provider-events/sess_<uuid>.sock` fits the 108-byte Unix socket path limit;
- the gateway environment has no `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_*`, `CODEX_*` or `CHATGPT_*` variable;
- `MATRIX_FUNDED_AI_ENABLED` and `MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED` are both exactly `false`;
- for Codex, `codex.admission_ready`: the gateway's real Codex Chat admission admits the runtime owner;
- for Codex, `codex.account_proven`: a Codex run would record `owner_codex`, a personal subscription.

### `codex.account_proven`

The check runs the gateway's run account proof: `proveRunAccount(createChatRunAccountProof(store), { driverKind: "codex", id: "codex_default" })` must return `owner_codex`, and the proof's `kindOf("owner_codex")` must return `personal_subscription`.

`store` is a real `ProviderSettingsStore`:

- Its canonical V3 reader is `AiProviderService`, which is file-backed.
- Its native Codex identity reader is the same native Codex runtime that `codex.admission_ready` builds.
- It has no coordinators. It never recovers a native connection and never probes usage.

It is read-only:

- The store runs on a private copy of the saved Provider Settings and the consent alias, so any reconciliation lands in the copy.
- Driver detection runs only the verified fake (`codex --version`). Other agents are reported missing without running.

The check also looks at the owner's account pool, but only when `DATABASE_URL` is a loopback or Unix-socket database:

- It opens a `default_transaction_read_only` session and creates no table.
- It then calls the gateway's `findPoolMember("codex", "owner_codex")`.
- Without a local owner database, or before the pools are installed, the check passes with a note. With `--require-pool`, those cases fail `no_pool_member`.

| Reason | Meaning |
| --- | --- |
| `consent_not_ready` | Settings has not yet saved the native login's consent (no single Codex row with a consent generation and revision). |
| `account_unproven` | The proof records no account, or another account, for a Codex run. |
| `wrong_kind` | `owner_codex` is not classified as a personal subscription. |
| `no_pool_member` | The codex pool has no `owner_codex` member. With `--require-pool`, also when the pool cannot be read (the note says why). |
| `read_failed` | Settings, the gateway modules or the pool could not be read (the note gives the error code). |

Notes on success: `pool_member_found`, `pools_not_installed`, `pool_member_not_checked_no_owner_database`, `pool_member_not_checked_owner_database_not_local`.

## Egress watch (the whole fixture window)

```bash
node scripts/qa/fake-harness/egress-watch.mjs --gateway-pid <pid> --log <file> [--interval-ms 100]
```

Start the watch before installing the fakes, and stop it with SIGINT or SIGTERM after uninstalling them. Every interval it maps the sockets of the gateway and all its descendants (fakes, probes, `systemd-run --scope` launches) to `/proc/net`. It also follows the gateway's background Chat jobs: systemd runs them as `matrix-chat-job-*.service` outside the gateway tree, so the watch matches any process whose command line names `$MATRIX_HOME/system/background-agents/`, plus its descendants. It logs every socket whose remote address is not loopback.

Exit codes:

- 0: no egress was seen;
- 1: egress was seen;
- 3: the gateway exited or was replaced, so the window is incomplete;
- 4: `/proc` became unreadable.

Limits: the watch polls, so a socket that opens and closes within one interval can be missed. An unconnected UDP `sendto` has no remote address to see.

## Receipts

Receipts are written to `$HOME/.matrix-qa-fake-harness/receipts/<harness>-<time>-<id>.json`. Files are mode 0600, and the newest 50 per harness are kept.

- The `pi` receipt records the instruction (the text before the summary header), the summary part, the launch mode, cwd, provider, model and tools, and the reply.
- The `codex` receipt records the thread launch (cwd, model, approval policy, sandbox, model provider), the turn's input text and the limit it reported.
- The `claude` receipt records the prompt, cwd, model and the limit it reported.

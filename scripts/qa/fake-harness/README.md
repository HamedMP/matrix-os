# QA-only fake Chat harnesses (ENG-771)

Two fake harness CLIs for the 5.5 mid-task account switch receipt (Figma 5.5, QA receipt #24e).
They run only on the isolated QA runtime and never ship in a host bundle:
`scripts/build-host-bundle.sh` stages scripts file by file and fails the build if any of these files reach the stage.

| Binary | Role | What it does |
| --- | --- | --- |
| `claude` | Source | `--version` prints `0.0.1 (Claude Code)`. `auth status --json` prints a synthetic signed-in identity. Stream-json mode answers the SDK `initialize` with one model, `claude-sonnet-5`. Every user turn stops at Claude Code's weekly limit: a rejected `seven_day` `rate_limit_event`, then the weekly-limit error `result`, with the reset written in UTC two days ahead. |
| `pi` | Destination, no provider | `--version` prints `0.99.2`. `--list-models` prints one row, `anthropic claude-sonnet-5`, so Chat sees `anthropic:claude-sonnet-5`. In `--mode rpc` it answers every prompt with a fixed reply and writes a receipt. |

Neither fake contacts a provider, opens a socket, spawns a process or reads a credential.

## Ingress guard

Each fake exits 78 before writing to stdout unless all of these hold:

- It runs from `<prefix>/lib/matrix-qa-fake-harness/`, next to the `qa-identity.json` that the installer wrote.
- `MATRIX_NODE_PREFIX` names that prefix.
- `HOME` is one of the QA homes recorded at install, and the `system/handle.json` in that home names `studio-qa`.
- If `MATRIX_HANDLE`, `MATRIX_RUNTIME_SLOT` or `MATRIX_HOME` are set, they agree with the above.

## Install (qa-env only)

```bash
S=/home/hamed/projects/studio-v2-swarm
node scripts/qa/fake-harness/install.mjs install --prefix "$S/devnode-qa" \
  --home "$S/devhome-qa=primary" --home "$S/devhome-qa2=owned-9a7e0001"   # add --harness pi to install one
node scripts/qa/fake-harness/install.mjs status --prefix "$S/devnode-qa"
node scripts/qa/fake-harness/install.mjs uninstall --prefix "$S/devnode-qa" \
  [--purge-receipts --home "$S/devhome-qa=primary" --home "$S/devhome-qa2=owned-9a7e0001"]
```

The installer refuses these targets:

- a shared or global prefix (`/`, `/usr`, `/usr/local`, `/opt/matrix/runtime/node`, `$HOME`, `$HOME/.local`, the running Node's prefix, or any prefix that contains npm);
- a home whose handle is not `studio-qa`;
- a `bin/claude` or `bin/pi` that it did not write.

Uninstall removes only the files the installer wrote.

While installed, the fakes shadow any `claude` or `pi` that appears later on the QA gateway's `PATH`, for every QA Chat, Settings check and model discovery. Uninstall them after the capture.

## Receipts

Receipts are written to `$HOME/.matrix-qa-fake-harness/receipts/<harness>-<time>-<id>.json`. Files are mode 0600, and the newest 50 per harness are kept.

- The `pi` receipt records the instruction (the text before the summary header), the summary part, the launch mode, cwd, provider, model and tools, and the reply.
- The `claude` receipt records the prompt, cwd, model and the limit it reported.

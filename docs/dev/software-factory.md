# Software factory: development and operator guide

Spec: [`specs/2730-software-factory/spec.md`](../../specs/2730-software-factory/spec.md). This guide covers how the factory is wired, how to try it on one development computer, and what an operator sets up before the hosted factory works.

## How it is wired

`packages/gateway/src/server/factory-services.ts` decides the role of each gateway at startup (`factory-env.ts`):

| Computer | Role | What runs |
| --- | --- | --- |
| Owner's main computer (`MATRIX_RUNTIME_SLOT=primary`, or no slot in development) | coordinator | factory and role files, coordinator, conversation (card chat, Control Tower, GitHub, Linear, Slack), `/api/factory/*`, the factory designer's kernel tools |
| Factory computer (`MATRIX_PROVISIONING_CLASS=factory`) | runner | the runner, `/api/factory/local/*` for `matrix-factory`, signed delivery |
| Any other computer | off | nothing |

- The factory store lives in the owner database (`bootstrapFactoryDatabase` runs after the board schema in `startup/owner-database.ts`). If the schema cannot come up, `/api/factory/*` answers `503 factory_unavailable` and the rest of the gateway runs.
- Relayed messages arrive at `POST /api/internal/factory/deliver`, verified with the computer's envelope secret.
- Card chats in factory mode, board signals and the designer binding are wired through `createFactoryWiring()` in `server.ts`.
- On the platform, `packages/platform/src/factory-startup.ts` mounts the relay, GitHub token and webhook, provisioning, the Linear agent and the factory Slack path. Each group mounts only when its configuration is present; otherwise it answers `503 factory_unavailable` and logs once. The `factory` migration scope runs with the other platform migrations.

## Local test mode (development and preview computers)

Local test mode runs the whole loop on one computer: the coordinator and local employees in one process, joined by an in-memory relay. Linear and Slack are off.

1. Use a development gateway or a preview computer.
   - Development gateway: `NODE_ENV` must not be `production`, and `MATRIX_HANDLE` and `MATRIX_PROVISIONING_CLASS` must be unset; start it with `MATRIX_FACTORY_LOCAL_EMPLOYEES=1`.
   - Preview computer (`preview` or `private-preview` class, for example a `preview-vps` PR preview): local test mode is on by default, because the platform writes `MATRIX_PREVIEW_RUNTIME=true` into its host.env. Set `MATRIX_FACTORY_LOCAL_EMPLOYEES=0` to turn it off.
   - Customer and factory computers refuse `MATRIX_FACTORY_LOCAL_EMPLOYEES=1`: the gateway does not start until it is unset.
2. Create a fine-grained GitHub token for one test repository (contents and pull requests read/write, checks read). Either start the gateway with `MATRIX_FACTORY_DEV_GITHUB_TOKEN=<token>`, or open Control Tower as the owner and paste it into the "Local employees need GitHub access" notice. The notice saves it to `~/system/factory/dev-github-token` (mode 0600) and it is used without a restart. No route returns it.

   ```bash
   MATRIX_FACTORY_LOCAL_EMPLOYEES=1 bun run dev:gateway
   ```

3. Ask Matrix Chat to set up a factory for the test repo, or copy `home/agents/factories/_template.yaml` to `~/agents/factories/<id>.yaml` and edit `repo`, `project` and the checks `command`.
4. Hire local employees in Control Tower or with `POST /api/factory/employees` and `"local": true` (for example an Engineer and a Reviewer). Local employees get a `local-<hash>` slot and run their harness in its normal interactive permission mode, never full-auto.
5. Assign a card on the factory's project board to `factory:<id>`.

Limits of local test mode:

- Local employees may run `claude` and `codex` before the idle-signal spike (`scripts/factory/harness-spike.ts`) is recorded in `packages/gateway/src/factory/runner/harness-support.ts`. Each such stage gets an "Unverified harness" note in its run thread. Factory computers still need a recorded passing spike and fail `harness_unsupported` without one.
- Commits made with the development token count as the factory's own commits, so a clean run is `merged_clean`.
- With more than one local employee, restart reconciliation runs once for all of them; stages it cannot reattach fail `runner_restarted` and are retried.

The end-to-end test `tests/gateway/factory/e2e/loop.integration.test.ts` drives this mode with a fake harness, a local bare remote and a fake GitHub.

## Operator setup (hosted)

### Platform secrets

| Variable | Purpose |
| --- | --- |
| `PLATFORM_SECRET` | Relay, per-machine runtime tokens and envelope secrets |
| `MATRIX_FACTORY_GITHUB_APP_ID`, `MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY`, `MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET` | The Matrix Factory GitHub App |
| `MATRIX_FACTORY_GITHUB_BOT_LOGIN` | The app's bot login (default `matrix-factory[bot]`), used for outcomes |
| `MATRIX_FACTORY_GITHUB_SOURCES` | JSON: `{ "<clerk user id>": [{ "repo": "owner/name", "installationId": 123 }] }` |
| `MATRIX_FACTORY_INTERNAL_OWNERS` | Comma-separated Clerk user ids allowed to hire factory computers, run Linear and bind Slack factory channels |
| `MATRIX_FACTORY_INTERNAL_COMPUTER_LIMIT` | Factory computers per owner (default 3, max 20) |
| `MATRIX_FACTORY_SERVER_TYPE` | Server type of factory computers (16 GB or more, default `cpx42`) |
| `MATRIX_FACTORY_LINEAR_CLIENT_ID`, `_CLIENT_SECRET`, `_WEBHOOK_SECRET`, `_TOKEN_ENCRYPTION_KEY`, `_PUBLIC_BASE_URL` | The Matrix Linear agent. Set all five or none; a partial set stops platform startup |

GitHub and provisioning need `PLATFORM_SECRET` as well. Linear and the factory Slack path need the relay.

### Computers

- Factory computers receive `MATRIX_PROVISIONING_CLASS=factory`, `MATRIX_FACTORY_RUNTIME_TOKEN` and `MATRIX_FACTORY_RELAY_SECRET` in `host.env` at provisioning, and never the handle token.
- The main computer needs `MATRIX_FACTORY_RUNTIME_TOKEN`, `MATRIX_FACTORY_RELAY_SECRET`, `MATRIX_MACHINE_ID`, `MATRIX_RUNTIME_SLOT` and `PLATFORM_INTERNAL_URL`. Main computers provisioned before the factory do not have the two factory secrets in `host.env`. There are two ways to get them:
  - **At gateway startup (automatic).** When the two variables are missing, a customer main computer (slot `primary`) calls `POST /internal/factory/coordinator-secrets` with the handle token it already has. It keeps the answer in memory only. The platform refuses factory computers and other slots. It also refuses the handle token while another computer shares the handle, such as a preview computer. The route allows 12 calls per machine per hour. If the call fails, the coordinator's routes still work, but relayed delivery answers `503 factory_unavailable` until the next restart.
  - **Host configuration re-render.** The next provisioning or recovery render writes both variables into `host.env`. After that the gateway does not call the platform for them. Use this option for a main computer that shares its handle with another computer.
- Factory computers get `MATRIX_FUNDED_AI_RUNTIME_TOKEN` only when the employee is hired on Matrix AI (`accessSource: "matrix_ai"` on `POST /api/auth/factory/computers`). Otherwise the variable is set to `withheld` and `MATRIX_FUNDED_AI_ENABLED=false`.
- Factory computers have no integrations. Their gateway refuses `/api/integrations`, `/api/bridge/service`, `/api/bridge/capabilities`, `/api/data-imports` and `/api/mcp-servers`. It does not start a local Pipedream client and never proxies to the platform's integration API.
- The main computer must stay awake: use a paid or internal main computer.

### Prerequisites only the owner can do

- Create the **Matrix Factory** GitHub App:
  - Permissions: contents, pull requests and issues read/write; checks, statuses and actions read; metadata read. No workflows permission.
  - Webhooks: pull requests, pull request reviews and review comments, issue comments, check runs, check suites, sent to `https://<platform>/webhooks/factory/github`.
  - Install it on the factory repository.
- Create the **Matrix** Linear OAuth app (`actor=app`, scopes `app:assignable` and `app:mentionable`, agent session and comment webhooks to `/webhooks/factory/linear`) and install it in the workspace.
- Add `message.channels` and `channels:history` to the Matrix Slack app, reinstall it, and bind the factory channel with `POST /api/organizations/:orgId/slack/factory-channels`.
- Put the app ids, keys and secrets in platform secrets and set `MATRIX_FACTORY_INTERNAL_OWNERS` and `MATRIX_FACTORY_GITHUB_SOURCES`.
- Approve deploying the preview platform revision and publishing the host bundle used for the test.

## Known gaps (Phase 1 build)

- Project members: boards have one owner in Phase 1, so only the owner counts as a project member. Linear and Slack authors are delivered as "not a project member" until the spec 2689 member lookup and the Linear email mapping are wired.
- The factory's card moves are made directly as `factory:<id>`; registering them as 2699 automation rules is not done.
- Dispatch retries an unreachable employee once on another employee; the 30 s / 2 m / 10 m backoff is not done.

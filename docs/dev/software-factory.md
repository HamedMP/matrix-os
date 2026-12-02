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

### Platform secrets (GCP Secret Manager)

The factory adds no GitHub repository secrets. Every credential lives in GCP Secret Manager and is bound into Cloud Run by `scripts/ci/platform-factory-env.sh`, the same way Slack's are, only when the GitHub Actions **variable** `FACTORY_ENABLED` is `true` (default `false`). Access is capability AND flag: without the GitHub app credentials the factory is off for everyone, so hiring answers `factory_unavailable` and the access check reports it disabled whatever the `software-factory` flag says.

| Secret Manager secret | Cloud Run variable | Value |
| --- | --- | --- |
| `factory-github-app-id` | `MATRIX_FACTORY_GITHUB_APP_ID` | The Matrix Factory GitHub App id (digits) |
| `factory-github-app-private-key` | `MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY` | The app's PEM private key |
| `factory-github-webhook-secret` | `MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET` | The app's webhook secret (20-256 characters) |
| `factory-linear-client-id` | `MATRIX_FACTORY_LINEAR_CLIENT_ID` | The Matrix Linear OAuth app client id |
| `factory-linear-client-secret` | `MATRIX_FACTORY_LINEAR_CLIENT_SECRET` | Its client secret |
| `factory-linear-webhook-secret` | `MATRIX_FACTORY_LINEAR_WEBHOOK_SECRET` | Its webhook signing secret |
| `factory-linear-token-encryption-key` | `MATRIX_FACTORY_LINEAR_TOKEN_ENCRYPTION_KEY` | 32 random bytes, base64 (`openssl rand -base64 32`). Pinned to a numeric version: the optional variable `FACTORY_LINEAR_TOKEN_ENCRYPTION_KEY_VERSION` (default `1`) |

The deploy preflights every secret (an enabled version, a valid value, read access for the Cloud Run runtime identity) without printing values, and checks that the candidate, production and worker revisions carry exactly these bindings. `PLATFORM_SECRET` (already bound) signs the relay and per-machine tokens.

Non-secret settings have code defaults and need no variable:

| Setting | Default | Optional override |
| --- | --- | --- |
| Bot login for attribution | `<app slug>[bot]`, from `GET /app` at startup (`matrix-factory[bot]` while GitHub cannot be reached) | `MATRIX_FACTORY_GITHUB_BOT_LOGIN` |
| Linear OAuth origin | The platform's app origin (`NEXT_PUBLIC_MATRIX_APP_URL`, already set) | `MATRIX_FACTORY_LINEAR_PUBLIC_BASE_URL` |
| Factory computer size | `cpx42` (16 GB or more) | `MATRIX_FACTORY_SERVER_TYPE` |
| Factory computers per owner | 3 (max 20) | `MATRIX_FACTORY_INTERNAL_COMPUTER_LIMIT` |
| GitHub accounts repos may be linked from | `HamedMP`, `FinnaAI` | `MATRIX_FACTORY_GITHUB_ALLOWED_ACCOUNTS` (comma-separated logins) |
| Public origin of employee avatar URLs | The platform's API origin (`MATRIX_API_ORIGIN` / `PLATFORM_PUBLIC_URL`) | `MATRIX_FACTORY_AVATAR_PUBLIC_ORIGIN` |

GitHub and provisioning need `PLATFORM_SECRET` as well. Linear and the factory Slack path need the relay. The Linear secrets are all-or-none: a partial set stops platform startup.

### Who may use the factory (PostHog flag)

The server-side PostHog flag `software-factory` (`PLATFORM_FEATURE_FLAGS.softwareFactory`, [feature-flags.md](feature-flags.md)) decides, per Clerk user, who may hire factory computers, install Linear, bind a factory Slack channel and connect GitHub repos. Control Tower's `/api/factory/status` reports `available: false` with `factory_not_enabled` when the flag is off for the owner (the main computer asks `GET /internal/factory/access`, cached for a minute).

- It fails closed: before definitions load, for a flag missing from PostHog, or when evaluation fails, nobody gets the factory.
- It needs the flags key (`POSTHOG_SERVER_FLAGS_ENABLED=true` and the `posthog-feature-flags-secure-api-key` secret).
- `MATRIX_FACTORY_INTERNAL_OWNERS` (comma-separated Clerk user ids) is only the fallback when no flags key is configured: local development and self-hosted platforms. Do not set it in production.

### Connecting GitHub repos

Which owner a repo belongs to lives in the platform DB table `factory_github_repo_links` (one owner per repo). Token minting and webhook routing read it. The owner manages links from Control Tower (the "Connect GitHub repo" step, built on `@matrix-os/contracts/factory/client`):

| Route (Clerk session or Electron Desktop device bearer, flag on) | What it does |
| --- | --- |
| `GET /api/auth/factory/github/installations` | Installations of the app on allowlisted accounts, with the first 100 repos of each and which are linked |
| `GET /api/auth/factory/github/repos` | The owner's links (at most 64) |
| `POST /api/auth/factory/github/repos` `{ "repo": "owner/name" }` | Links a repo. The platform asks GitHub which installation reaches it and accepts only an installation on an allowlisted account (`github_repo_unavailable` otherwise, `github_repo_taken` when another owner linked it) |
| `DELETE /api/auth/factory/github/repos/:owner/:name` | Unlinks a repo; webhooks stop at once and the tokens the platform cached for it are revoked (a token evicted from that cache lives until expiry, at most one hour) |

Self-serve proof that a person controls a GitHub installation is not built, so linking is limited to installations on the operator's own accounts (the allowlist above). Anyone the flag allows can link any repo the app reaches on those accounts; keep the flag internal until ownership proof exists. `MATRIX_FACTORY_GITHUB_SOURCES` (JSON `{ "<clerk user id>": [{ "repo": "owner/name", "installationId": 123 }] }`) is now only a startup seed: links it names are written when absent and never move an existing link.

### Employee identity and linked accounts

- **Slack persona.** An AI Employee's Slack posts use its display name (`username`) and, once uploaded, its avatar (`icon_url`). This needs the Slack bot scope `chat:write.customize`, now part of the requested scopes: **reinstall the Matrix Slack app in each existing workspace**. Until then, employee posts show the app's own name and icon. Factory messages always keep the app identity.
- **Avatars.** Slack cannot reach an owner's computer, so the main computer uploads each uploaded avatar with `PUT /internal/factory/employee-avatars/:employeeId` (runtime token, primary slot only, PNG/JPEG/WebP of at most 512 KiB checked by magic bytes, 120 writes per machine per hour) and removes it with `DELETE`. The platform stores only the image, keyed by owner and employee, in `factory_employee_avatars`, and serves it at `GET /factory/avatars/<token>`: an unguessable token that rotates on each upload, `Cache-Control: public, max-age=31536000, immutable`, no listing. The publish route passes an `iconUrl` to Slack only when it is on that path of the avatar origin; any other icon URL is dropped and the post keeps the app icon. Account deletion removes the owner's rows.
- **Linked accounts** (Control Tower), main computer only, rate limited to 240 calls per machine per hour:

| Route | What it returns |
| --- | --- |
| `GET /internal/factory/linked-accounts` | The owner and the active members of the organizations the owner is still a current member of (checked like the organization routes; at most 200): display name, whether they linked Slack (`slack_employee_links` on an active installation, in an organization of the owner's that they are an active member of), and whether their email matches exactly one user in the owner's Linear workspace (with Linear's display name). Emails never leave the platform. Linear lookups are cached 10 minutes; one listing makes at most 40 uncached lookups with one access token, the rest show `unknown` |
| `POST /internal/factory/linear/user-lookup` `{ "email" }` | One Linear user in the owner's workspace (the owner's manual link), `404 link_not_found` otherwise |
| `POST /internal/factory/github/permission` `{ "repo", "login" }` | The login's permission on one of the owner's linked repos (`404` for any other repo) |

- **Linear session link.** When the main computer sends a run URL with an activity, the platform sets it as the session's external URL ("Run in Control Tower") once per session, best effort.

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
- Add `message.channels`, `channels:history` and `chat:write.customize` to the Matrix Slack app, reinstall it, and bind the factory channel with `POST /api/organizations/:orgId/slack/factory-channels`.
- Store the seven credentials in GCP Secret Manager under the names above, grant the Cloud Run runtime service account `roles/secretmanager.secretAccessor` on each, and set the GitHub Actions variable `FACTORY_ENABLED=true` for the environment. Do not add GitHub repository secrets.
- Create the `software-factory` flag in PostHog (server-side, released to the internal Clerk user ids first) and make sure `POSTHOG_SERVER_FLAGS_ENABLED=true`.
- Point the GitHub App webhook at `https://<platform>/webhooks/factory/github`, then link the factory repo from Control Tower.
- Approve deploying the preview platform revision and publishing the host bundle used for the test.

## Known gaps (Phase 1 build)

- Project members: boards have one owner in Phase 1, so only the owner counts as a project member. Linear and Slack authors are delivered as "not a project member" until the spec 2689 member lookup and the Linear email mapping are wired.
- The factory's card moves are made directly as `factory:<id>`; registering them as 2699 automation rules is not done.
- Dispatch retries an unreachable employee once on another employee; the 30 s / 2 m / 10 m backoff is not done.

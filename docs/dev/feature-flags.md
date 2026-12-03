# Feature flags

Matrix OS turns runtime features on and off with PostHog feature flags, so a
feature can be switched or rolled out without a deploy (ENG-608). Env vars and
Secret Manager keep everything that is not a runtime switch.

| Layer | Holds | Examples |
| --- | --- | --- |
| Env / Secret Manager | Secrets, infrastructure config, capacity numbers, "is this capability installed here" gates | `METAL_HOSTS_ENABLED`, hostd tokens and CA, `METAL_GOLDEN_VERSION`, `MATRIX_FREE_TIER_MAX_RUNTIMES`, `MATRIX_FREE_TIER_DAILY_FUNDED_SPEND_MICROUSD` |
| PostHog flag | Runtime on/off and rollout (internal first, percentage, everyone) | `free-tier-enabled`, `free-tier-sleep`, `free-tier-invite-required` |

The effective state is **env capability AND flag**. Never put secrets, numeric
limits, email addresses or other personal data in a flag.

## Server-side flags (platform)

`packages/platform/src/feature-flags/server-flags.ts` evaluates flags locally:

- Definitions are polled every 15 s from
  `/api/feature_flag/local_evaluation` with the PostHog feature-flags secure API
  key. A request never waits on PostHog.
- Each poll has a 10 s timeout and refuses redirects. The client may make no
  other request, so no capture events, no remote evaluation, and no distinct id
  ever leave the platform.
- **Cold start fails closed**: until definitions first load, a flag is unknown
  and the switch takes its `whenUnknown` value.
- **Outages keep the last known definitions**: a failed or 5xx poll leaves the
  loaded definitions in place.
- A flag missing from the project is unknown, so create each flag in PostHog
  **before** configuring the key.
- The distinct id is the Clerk user id (`user_...`) or a fixed platform id. Ids
  containing `@` or spaces are refused. Target internal-first rollouts with a
  `distinct_id` condition listing Clerk user ids, or with a percentage.
  Conditions on person properties or cohorts cannot be evaluated locally and
  read as unknown.

### Settings

| Name | Kind | Purpose |
| --- | --- | --- |
| `POSTHOG_FEATURE_FLAGS_SECURE_API_KEY` | Secret Manager `posthog-feature-flags-secure-api-key` | Feature-flags secure API key (`phs_...`). Unset: flags are unconfigured and every switch keeps its env behavior. |
| `POSTHOG_PROJECT_TOKEN` (or `POSTHOG_TOKEN`) | existing secret | Public project token the definitions request names. |
| `POSTHOG_FEATURE_FLAGS_HOST` | optional env | Private API host for definitions. Defaults to `POSTHOG_API_HOST`, then `POSTHOG_HOST`, then `https://eu.i.posthog.com`. Must be an absolute `https` origin (never the `/relay` client path). |
| `POSTHOG_SERVER_FLAGS_ENABLED` | GitHub variable for `platform-cloud-run.yml` | `true` preflights and binds the secret on the Cloud Run service (and the worker, whose manifest is copied from it). Default `false`. |

A key with an invalid companion setting fails closed (every flag unknown) and
logs the setting name only.

### Using a switch

```ts
import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch } from '../feature-flags/server-flags.js';

const enabled = await resolveRuntimeSwitch(flags, {
  flag: PLATFORM_FEATURE_FLAGS.myFeature, // add the key to PLATFORM_FEATURE_FLAGS
  whenUnconfigured: envSaysOn,             // today's env behavior when no key is configured
  whenUnknown: false,                      // cold start or missing flag: the safe side
}, { distinctId: clerkUserId });
```

Keep the env capability gate in front: compose the feature only when its env
capability is on, then ask the switch.

### Google Workspace rollout

| Connector | Matrix consent and execution | Legacy retirement |
| --- | --- | --- |
| Google Calendar | `google-calendar-matrix-oauth` | `google-calendar-pipedream-retired` |
| Google Drive | `google-drive-matrix-oauth` | `google-drive-pipedream-retired` |
| Google Docs | `google-docs-matrix-oauth` | `google-docs-pipedream-retired` |
| Google Sheets | `google-sheets-matrix-oauth` | `google-sheets-pipedream-retired` |
| Google Contacts | `google-contacts-matrix-oauth` | `google-contacts-pipedream-retired` |
| Google Slides | `google-slides-matrix-oauth` | `google-slides-pipedream-retired` |

Each consent flag applies to owners after the connector's dedicated Google
credentials are installed. After owners reconnect, its retirement flag stops
legacy routing for the selected owners. Owners can still disconnect legacy
grants. Each flag defaults to off, including with no server flag configuration.

### Linear into Matrix OAuth

`linear-matrix-oauth` controls owner consent and direct Linear actions when the
dedicated Linear client is installed. `linear-pipedream-retired` blocks existing
Pipedream Linear use and import for those same owners after reconnection.
Owners can still disconnect the old grant. Both switches default off.
See the [Linear rollout spec](../../specs/2735-matrix-linear/spec.md).

### Slack Connect Apps into Matrix OAuth

`slack-connect-matrix-oauth` controls owner consent and direct Slack actions when
its dedicated OAuth client is installed. `slack-connect-pipedream-retired`
blocks the owner's legacy Slack action and import paths after reconnection.
Owners can still disconnect the legacy grant. Both switches default off.
See the [Slack rollout spec](../../specs/2739-matrix-slack/spec.md).

### Discord Connect Apps into Matrix OAuth

`discord-connect-matrix-oauth` controls owner consent and direct Discord actions
when the dedicated client and bot are installed. `discord-connect-pipedream-retired`
blocks the owner's legacy Discord actions and imports after reconnection.

See the [Discord rollout spec](../../specs/2742-matrix-discord/spec.md).

### GitHub Connect Apps into Matrix OAuth

`github-connect-matrix-oauth` controls owner consent and direct GitHub actions
when its dedicated OAuth client is installed. `github-connect-pipedream-retired`
blocks the owner's legacy GitHub action and import paths after reconnection.
Owners can still disconnect the legacy grant. Both switches default off. Verify
Notifications against the exact OAuth app before enabling retirement. See the
[GitHub rollout spec](../../specs/2740-matrix-github-connect/spec.md).

### Jira Connect Apps into Matrix OAuth

`jira-connect-matrix-oauth` controls first-party Jira consent and actions for
owners after installing the dedicated OAuth client. After reconnection,
`jira-connect-pipedream-retired` blocks legacy actions, sync, and webhook import
for the same owners. Both flags default off. Owners can explicitly disconnect
legacy grants during rollout. Matrix disconnect removes the stored first-party
credentials. The Atlassian grant is managed in [Connected Apps](https://id.atlassian.com/manage-profile/apps).

See the [Jira rollout spec](../../specs/2744-matrix-jira-connect/spec.md).

### Dropbox Connect Apps into Matrix OAuth

`dropbox-connect-matrix-oauth` enables first-party Dropbox consent and actions for
eligible owners when the dedicated Dropbox OAuth app is configured.
`dropbox-connect-pipedream-retired` blocks legacy Dropbox actions, refresh, sync,
and webhook import for those owners. They can still disconnect legacy accounts.
Both switches default off. See the [Dropbox rollout spec](../../specs/2749-matrix-dropbox-connect/spec.md).

### Box Connect Apps into Matrix OAuth

`box-connect-matrix-oauth` enables first-party Box consent and actions for
eligible owners when the dedicated Box OAuth app is configured.
`box-connect-pipedream-retired` blocks legacy Box actions, refresh, sync, and
webhook import for those owners. They can still disconnect legacy accounts.
Both switches default off. See the [Box rollout spec](../../specs/2751-matrix-box-connect/spec.md).

### Asana Connect Apps into Matrix OAuth

`asana-connect-matrix-oauth` controls owner consent and direct Asana actions
when the dedicated REST OAuth app is configured. `asana-connect-pipedream-retired`
blocks legacy actions, refresh, and imports for the enabled owner. Explicit
legacy disconnect remains available. Both flags default off.

See the [Asana rollout spec](../../specs/2745-matrix-asana-connect/spec.md).

### Airtable into Matrix OAuth

`airtable-matrix-oauth` controls owner consent and direct Airtable actions
when the dedicated client is installed. `airtable-pipedream-retired` blocks
the owner's legacy Airtable execution and import paths after reconnection.
Both switches default off. Explicit legacy disconnect still retries Pipedream
cleanup. See the [Airtable rollout spec](../../specs/2746-matrix-airtable/spec.md).

### ClickUp Connect Apps into Matrix OAuth

`clickup-connect-matrix-oauth` controls first-party ClickUp consent and actions
for owners after installing the dedicated OAuth client. After reconnection,
`clickup-connect-pipedream-retired` blocks legacy actions, sync, and webhook
import for those owners. Both flags default off. Explicit legacy disconnect
continues to revoke the legacy grant. Matrix disconnect removes the stored
first-party credential.

See the [ClickUp rollout spec](../../specs/2747-matrix-clickup-connect/spec.md).

### Todoist Connect Apps into Matrix OAuth

`todoist-connect-matrix-oauth` enables Todoist consent and direct actions for
owners after installing the dedicated OAuth client.
`todoist-connect-pipedream-retired` blocks legacy actions, sync, and webhook
imports after those owners reconnect. Both flags default off. Owners can still
disconnect legacy grants during rollout.

See the [Todoist rollout spec](../../specs/2748-matrix-todoist-connect/spec.md).

### HubSpot Connect Apps into Matrix OAuth

`hubspot-connect-matrix-oauth` enables consent and CRM actions for owners when
the dedicated user-level HubSpot app is installed. After an owner reconnects
and selects the new portal connection, `hubspot-connect-pipedream-retired`
blocks legacy HubSpot actions, refresh, sync and webhook imports. Explicit
legacy disconnect remains available. Both flags default off.
[HubSpot rollout spec](../../specs/2752-matrix-hubspot-connect/spec.md)


### QuickBooks Connect Apps into Matrix OAuth

`quickbooks-connect-matrix-oauth` controls new consent and direct actions for eligible
owners after a dedicated Intuit app is installed. `quickbooks-connect-pipedream-retired`
blocks legacy actions, refresh, and account import for those owners after reconnection.
Owners can still explicitly disconnect existing legacy grants. Both switches default off.
See the [QuickBooks rollout spec](../../specs/2755-matrix-quickbooks-connect/spec.md).

### X Connect Apps into Matrix OAuth

`x-connect-matrix-oauth` enables owner consent and execution through an installed
X OAuth app. `x-connect-pipedream-retired` blocks the owner's legacy X actions,
refresh and account imports after reconnect. Both flags default off. Explicit
legacy disconnect remains available. See the [X rollout spec](../../specs/2758-matrix-x-connect/spec.md).

### Matrix AI Bedrock rollout (ENG-297)

`funded-ai-bedrock-upstream` controls which owners are in the rollout. PostgreSQL
stores the default upstream, allowed models, and any developer overrides.
Platform applies the stored policy for flagged owners only when the exact
Bedrock route is healthy and its price review is current. The expiring cohort
controls who can change the developer override. Customer routing continues
independently of cohort expiry. Older Gateway builds need an update to use the
customer Bedrock catalog. An off or unknown flag keeps owners on Cloudflare
while preserving the stored policy.

The funded operator API returns the stored default via
`GET /api/operator/ai/funded/global-policy?includeDefaultUpstream=1`. Its
revision-checked `PUT /api/operator/ai/funded/global-policy` accepts
`defaultUpstream` as `cloudflare` or `aws_bedrock` with the global model policy.
An omitted `defaultUpstream` preserves the stored choice. The migration
initializes it to `cloudflare`.

Production requires `POSTHOG_SERVER_FLAGS_ENABLED=true` when the Bedrock
capability is enabled. Preview uses `posthog-feature-flags-secure-api-key-preview`
and `posthog-project-token-preview` from its own PostHog project. The Preview
runtime service account needs access to those two Secret Manager entries. The
deployment checks the references on the tagged revision before reporting success.

## Free tier flags (ENG-520)

| Flag | Gates | Flag known | Cold start / missing | No key configured |
| --- | --- | --- | --- | --- |
| `free-tier-enabled` | New free admission and the Free offer on the signup journey. Admitted owners keep their runtime. | flag | no new admission | open (`MATRIX_FREE_TIER_ENABLED` already enabled the tier) |
| `free-tier-invite-required` | Whether admission needs an invite | flag | invites required | `MATRIX_FREE_TIER_INVITE_REQUIRED` |
| `free-tier-sleep` | The idle sleeper's suspends. Scheduled wakes and resumes keep running. | flag | no suspends | sleeps (`MATRIX_FREE_TIER_SLEEP_ENABLED` already installed the sleeper) |

A change to `free-tier-sleep` triggers a sleeper pass as soon as the poll
applies it (`onFlagChange`), so it takes effect within one 15 s poll plus the
pass already in flight (at most 30 s), rather than waiting for the 60 s interval.

`MATRIX_FREE_TIER_ENABLED` and `MATRIX_FREE_TIER_SLEEP_ENABLED` stay as the
capability layer: with either off, the flag cannot turn that part on.
Recommended rollout: create all three flags (enabled for nobody, invite
required for everyone), set the secret and `POSTHOG_SERVER_FLAGS_ENABLED=true`,
deploy, then target internal Clerk user ids before widening.

## Owned computer flags (ENG-524)

| Flag | Gates | Flag known | Cold start / missing | No key configured |
| --- | --- | --- | --- | --- |
| `owned-machines-enrollment` | Kill switch for new owned-computer connections: `enroll/start` and owner approval, both evaluated for the subject `platform:owned-machines-enrollment` (never per owner: anyone may connect a server, D11). Connected computers keep heartbeats, routing, credential pickup and removal. | flag | open | open (`MATRIX_OWNED_MACHINES_ENABLED` already installed the feature) |

The flag is optional: without it new connections stay open. Create it and turn it off for `platform:owned-machines-enrollment` only to pause new connections.


## Gmail retirement flag

`gmail-legacy-connector-retired` targets reviewed owners in the existing Matrix Gmail pilot. It blocks legacy Gmail execution and consent only when native Gmail is installed and the owner is already eligible. An unknown or disabled flag preserves mixed-mode behavior. Existing grants remain revocable, and the flag does not extend Google data or pilot access. See the [Gmail retirement spec](../../specs/551-direct-gmail/native-only-retirement.md).

## Client-side flags

Web and Electron gates use `useFeatureFlag` from `packages/ui/src/feature-flags.ts`.
A client flag hides or shows UI only; the server decides access.

## Inventory of env toggles

Env-based toggles found in `packages/platform`, `packages/gateway` and `shell`
(Nov 2026). This PR migrates only the free tier. Recommendations:
**migrate** (a runtime switch or rollout that belongs in a flag; keep any
capability half in env), **capability** (needs secrets or infrastructure, keep
in env), **config** (deployment, debug, or third-party tool setting).

| Setting | Where | Recommendation |
| --- | --- | --- |
| `MATRIX_FREE_TIER_ENABLED` | platform free tier | capability; runtime switch moved to `free-tier-enabled` (this PR) |
| `MATRIX_FREE_TIER_SLEEP_ENABLED` | platform metal sleeper | capability; runtime switch moved to `free-tier-sleep` (this PR) |
| `MATRIX_FREE_TIER_INVITE_REQUIRED` | platform free tier | default when unconfigured; runtime switch moved to `free-tier-invite-required` (this PR) |
| `MATRIX_PREBILLING_PROVISIONING_ENABLED`, `MATRIX_PREBILLING_PROVISIONING_ROLLOUT_PERCENT` | platform | migrate (`_MAX_ACTIVE` stays config) |
| `GOLDEN_SNAPSHOTS_ENABLED`, `GOLDEN_SNAPSHOT_ROLLOUT_PERCENT` | platform customer VPS | migrate |
| `MATRIX_CARD_TRIALS_ENABLED` | platform billing | migrate (trial day counts stay config) |
| `MATRIX_FUNDED_AI_ADDON_CHECKOUT_ENABLED` | platform AI credit checkout | migrate |
| `AI_FUNDED_PROMOTIONAL_GRANT_ENABLED` | platform funded AI | migrate |
| `MATRIX_FUNDED_AI_RUNTIME_ENABLED` | platform funded AI | migrate |
| `MATRIX_PAGE_EMAIL_INVITATIONS_ENABLED` | platform Sites | migrate (edge/satellite verification stays env) |
| `ACCOUNT_DELETION_ENABLED` | platform account deletion | migrate (`ACCOUNT_DELETION_CONFIGURED` stays capability) |
| `PLATFORM_SPEECH_OWNER_AUDIO_ENABLED` | platform speech | migrate |
| `MATRIX_PLATFORM_SPEECH_RUNTIME_ENABLED` | platform customer VPS config | migrate |
| `MATRIX_GET_STARTED_ENABLED` | platform, forwarded to VPS host env | migrate (client flag) |
| `MATRIX_COLLABORATION_DISABLED` | gateway, platform host config | migrate (kill switch) |
| `MATRIX_SUPERVISED_BROWSER_APPROVALS_ENABLED` | gateway, platform | migrate (needs a gateway-side flag client) |
| `MATRIX_DESKTOP_PAIRING_ENABLED` | gateway | migrate (needs a gateway-side flag client) |
| `CUSTOMER_VPS_ENABLED` | platform | capability |
| `METAL_HOSTS_ENABLED` | platform | capability |
| `MATRIX_LEGACY_CONTAINER_ROUTING_ENABLED` | platform | capability |
| `MATRIX_STRIPE_BILLING_ENABLED` | platform entitlements | capability |
| `CUSTOM_MCP_ENABLED` | platform | capability (encryption key secret) |
| `MATRIX_MCP_ENABLED` | platform | capability (OAuth issuer config) |
| `MATRIX_PUBLIC_SITES_ENABLED` | platform | capability (dedicated edge and storage secrets) |
| `MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED` | platform | capability (relay secrets) |
| `MATRIX_FUNDED_AI_ENABLED` | platform host config, VPS | capability |
| `MATRIX_FUNDED_HOST_CONFIG_ENABLED` | platform | capability (pinned machine ids) |
| `MATRIX_FUNDED_AI_PRICING_REGISTRY_ENABLED` | platform | capability |
| `PLATFORM_SPEECH_ENABLED` | platform speech | capability (provider secrets) |
| `MATRIX_PLATFORM_SPEECH_ENABLED` | platform host config, gateway | capability |
| `MATRIX_PREVIEW_PAIR_ENABLED` | platform preview pairs | capability |
| `MATRIX_PREVIEW_RUNTIME_ACCESS_ENABLED` | platform previews | capability |
| `GOLDEN_SNAPSHOT_BUILDS_ENABLED` | platform | capability (build infrastructure) |
| `TERMINAL_USER_SYSTEMD_ENABLED` | gateway | capability (host support) |
| `PLATFORM_BACKGROUND_WORKERS_ENABLED` | platform | config (process role) |
| `MATRIX_PREVIEW_PAIR_MAINTENANCE_ENABLED` | platform | config (worker placement) |
| `MATRIX_FUNDED_AI_PRICING_REVIEW_JOB_ENABLED` | platform | config (job placement) |
| `TERMINAL_DEBUG_ENABLED` | gateway | config (debug) |
| `POSTHOG_DISABLE_REPLAY`, `NEXT_PUBLIC_POSTHOG_DISABLE_REPLAY` | shell | config (kill switch for PostHog itself; must not depend on PostHog) |
| `GH_PROMPT_DISABLED` | gateway | config (third-party tool env) |
| `OPENCODE_DISABLE_PROJECT_CONFIG`, `OPENCODE_DISABLE_AUTOUPDATE`, `OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER` | gateway | config (third-party tool env) |
| `CLAUDE_CODE_DISABLE_CRON`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | gateway | config (third-party tool env) |
| `HERMES_DISABLE_TELEMETRY`, `HERMES_DISABLE_LAZY_INSTALLS` | gateway | config (third-party tool env) |

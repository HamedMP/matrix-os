# GitHub Actions Workflows

This directory owns the GitHub Actions workflows for Matrix OS. Keep workflow
changes small and explicit: PR checks optimize for actionable signal, while
main, release, and scheduled workflows preserve comprehensive validation.

Automatic Claude Code Review is removed from CI. The separate `claude.yml`
workflow remains available for explicit `@claude` requests. Codex automatic
reviews are managed in Codex repository settings, outside GitHub Actions.

## Required Checks

The branch protection rule should require `CI Results` from `ci.yml` as the stable
aggregate gate. Do not require every internal shard directly unless branch
protection is also updated when the shard list changes.

`CI Results` depends on:

- `Detect CI-relevant changes`
- `Type Check`
- `Shell Production Build`
- `Pattern Scan`
- `React Doctor`
- `Sync Client Package (Node 20)`
- `Agent SDK Compatibility`
- `Unit Tests`
- `Funded Settlement PostgreSQL`
- `Protected Funded Host Root Contracts`
- `Docs Contract Tests`
- `OS View Parity`
- `E2E Tests` (general and Electron lanes)
- `Mobile Tests`
- `Mobile Root Tests`

The aggregate job writes a summary table and fails when any required internal
job fails or is cancelled. Internal jobs may still be inspected directly for
logs and artifacts.

Docs-only changes still run targeted docs contract tests through `Docs Contract Tests`.
Source-only jobs (including the unit-test matrix) are skipped before runner allocation for docs-only changes. Documentation and OS-view parity jobs run only when their respective path planners select them; `CI Results` accepts intentional skips and still fails on a selected check's failure.
Expensive jobs remain path-aware.

Mobile-only changes (every changed file under `apps/mobile/`, apart from
Markdown under `docs/` or `specs/`) skip the web, gateway, Postgres and E2E
lanes, which cannot test them. Other Markdown, such as agent prompts and skills,
is product input and keeps every lane.
`Mobile Tests` runs the app's tests, native guard and bundle check from the
shared `mobile-tests.yml` whenever their inputs change (`apps/mobile/`,
`packages/contracts/`, `pnpm-lock.yaml`, the guard and the mobile
workflows), and `CI Results` requires it then. A mobile-only change also runs
`Mobile Root Tests`: only the root Vitest suites that import or read
`apps/mobile`, listed by `scripts/ci/mobile-root-tests.mjs`, in place of the
unit shards. A change that also touches the lockfile, a package, a workflow or
any other source runs every lane as before. `main` keeps every lane.

### Main and PR concurrency

Every main push runs CI to completion in its own concurrency group
(`ci-refs/heads/main-<sha>`), so a newer merge never cancels or delays an
older commit's run and each main commit keeps its own green or red result. Main plans
against the commit before the push: docs-only pushes skip source lanes, and a
first push or unreachable base runs everything. A new PR head cancels that PR's
older run through native `cancel-in-progress`. Title and body edits do not start
CI; stack retargets arrive with a rebase push.

A manual (`workflow_dispatch`) run on any ref other than `main` shares one group per
ref (`ci-<ref>-dispatch`), so a newer dispatch on that branch cancels the older
queued or running one. PR runs use the PR's merge ref, so they never cancel a
branch dispatch or the reverse. Manual runs on `main` and merge-queue runs keep
their per-SHA group like main pushes.

### Parallel validation and profiling

Unit tests, sync-client validation, shell production builds and E2E lanes start
independently after change classification. `CI Results` still waits for every
selected check; this removes scheduling dependencies without removing coverage.
General E2E and explicit Electron Desktop regressions run in separate lanes.
Each E2E and funded PostgreSQL job builds shared prerequisites once with
`bun run test:prepare`; subsequent invocations use direct Vitest execution.
Local `bun run test:e2e` retains its prerequisite build for convenience.

The PostgreSQL lanes split across runners, each with its own database, and stay
serial inside a runner: funded (`settlement`, `gmail`, `remaining-1`,
`remaining-2`), routine (`lifecycle`, `cli-1`, `cli-2`) and collaboration (three
shards). `POSTGRES_SHARD=<index>/<count>` selects a runner script's share;
`tests/scripts/postgres-shards.test.ts` checks that the shards cover every suite.

Next incremental compilation and Playwright browser revisions are cached by
OS, architecture, Node/pnpm toolchain and the frozen lockfile. The shell bundle
is rebuilt on every run. Both Playwright workspace installs still run on cache
hits so different browser revisions and system dependencies stay complete.
Caches are accelerators, never a substitute for validation.

Every unit shard uploads `unit-profile-<shard>` with Vitest JSON, including on
test failure, retained for seven days. Profile timings describe execution;
measure runner queue and installation separately.

Unit tests run in 16 hosted shards. `scripts/ci/test-sequencer.ts` balances them
from `scripts/ci/test-durations.json`, which lists only files that take a second
or more; an unlisted file counts as import cost only. When shard times drift
apart, download the `unit-profile-*` artifacts of a few recent runs and refresh:

```sh
node scripts/ci/test-profile.mjs --min-ms 1000 \
  --root /home/runner/work/matrix-os/matrix-os <unit-*.json files>
```

Core workflows stay GitHub-hosted, with one exception: Pattern Scan
and both E2E lanes use the dedicated host's runner pool (`matrix-ci`) when its
heartbeat is fresh and a slot is idle ([spec 633](../../specs/633-ci-runner-pool/spec.md),
[`scripts/ci/runner-pool`](../../scripts/ci/runner-pool/README.md)). A public
repository must not expose a reusable self-hosted runner to PR workflow code,
so pool runners are single-use containers with no host access, and the runner
image itself rejects fork and manual-dispatch jobs. The three jobs fit
in the four slots. The prepared image supplies ripgrep, Chromium/Electron OS
libraries and Xvfb, so these jobs do not contact apt mirrors on the pool; each
Playwright workspace still installs its exact browser revision. Fork PRs, manual
dispatches and runs admitted while the pool is busy or offline use hosted
runners (Ubuntu 24.04 for E2E), including their normal OS dependency setup.
`CI Results` requires the same assertions on either runner.

## Release Artifacts

Native mobile beta releases run manually from `main`:
`mobile-ios-testflight.yml` builds and submits to TestFlight, and
`mobile-android-internal.yml` builds an AAB and submits to Google Play internal
testing. Both use EAS cloud builds from Ubuntu GitHub runners, separate GitHub
environments, and EAS-managed signing/submission credentials. See the
[operator setup and recovery guide](../../docs/dev/mobile-shell.md#native-beta-releases).

Matrix OS does not publish customer runtime Docker images. The customer runtime
ships only as immutable VPS host bundles registered in platform Postgres.
Docker remains supported for local development and CI validation only;
`docker-test.yml` build artifacts are ephemeral and are never pushed to a
container registry.

The platform service still uses a container image because Cloud Run consumes
one. That image is a control-plane deployment artifact in Google Artifact
Registry, not a Matrix customer-runtime package.

| Surface | Released artifact | Destination | Publisher |
| --- | --- | --- | --- |
| Customer runtime | VPS host bundle | R2 bundle storage plus platform release/channel metadata | `host-bundle-release.yml` |
| Platform | Platform service image | Google Artifact Registry, then Cloud Run | `platform-cloud-run.yml` |
| Funded AI relay | Dedicated relay service image | Google Artifact Registry, then Cloud Run | `ai-relay-cloud-run.yml` |
| Mobile native | Mobile native builds | EAS Build, then App Store Connect/TestFlight or Google Play | EAS operator flow in `docs/dev/mobile-shell.md` |
| Mobile OTA | Mobile OTA update | EAS Update `preview` channel, promoted to `production` | `mobile-ota-update.yml` |
| Desktop | Desktop installers and OTA metadata | GitHub Releases | `desktop-release.yml` and `desktop-release-canary.yml` |
| CLI | `@finnaai/matrix` CLI plus standalone binaries | npm, GitHub Releases, and Homebrew | `release.yml` and `cli-release.yml` |

Only `@finnaai/matrix` is a language package published to a package registry.
The other rows are bundles, service deployment artifacts, native installers, or
OTA payloads.

## Workflow Ownership

| Workflow | Owner | When it runs | Required? |
| --- | --- | --- | --- |
| `ci.yml` | Core code validation | Every non-draft PR head, merge queue, `main`, manual | Yes, via `CI Results` |
| `codeql.yml` | CodeQL code scanning (TypeScript and workflow definitions) | Weekly (Sunday 03:17 UTC), manual | No; findings land in Security → Code scanning |
| `docker-test.yml` | Legacy/local Docker scenario validation | Docker/local-runtime changes on every non-draft PR head and `main`; every merge queue, nightly, and manual run | Required when Docker/local-runtime paths are touched |
| `host-bundle-release.yml` | VPS-native customer runtime release | `main`, `v*` tags, manual | Required for host bundle publishing |
| `platform-cloud-run.yml` | Platform/app-shell Cloud Run deployment | `main` when platform/auth-shell inputs change, manual | Required for app.matrix-os.com platform changes |
| `ai-relay-cloud-run.yml` | Dedicated Matrix-funded AI relay deployment | Manual preview deployment | Required before funded AI can be enabled in a preview platform |
| `release.yml` / `cli-release.yml` | Installable `@finnaai/matrix` CLI release plus standalone binaries | Manual CLI release | Required for CLI publishing |
| `mobile-ota-update.yml` | Mobile app tests and EAS Update releases | Draft mobile-app PRs (tests and bundle check), manual only for releases (publish `main` to `preview`, promote to `production`, or roll back); merging to `main` publishes nothing | Required for mobile OTA publishing; not a required PR check, because `ci.yml` runs the same tests for ready PRs |
| `mobile-tests.yml` | Mobile app tests, native guard and bundle check | Called by `ci.yml` (`Mobile Tests`) and `mobile-ota-update.yml` | Yes for ready PRs that change mobile inputs, via `CI Results` |
| `pr-evidence-playback.yml` | PR evidence video playback in Chromium and WebKit on a GitHub-hosted runner | Non-draft PRs touching `packages/pr-evidence-worker/` or its tests, manual | No; path-filtered |
| `pr-title.yml` | Conventional Commit PR title policy | PR title changes | Yes |
| `review-receipt.yml` | Records the base each Greptile-reviewed commit forked from, for `scripts/review/review-carryover.mjs` | Greptile summary comments on PRs | No; merge-readiness tooling reads it |

For an unpublished numbered verification bundle, dispatch `host-bundle-release.yml`
on the reviewed branch with `channel=none` and `deploy_after_publish=false`.
The same-SHA CI gate still applies; registration promotes no channel pointer.

Full PR validation runs on every non-draft PR head: opening a ready PR, marking a draft ready
for review, pushing and reopening run core CI and Docker classification; retargeting the base
reruns core CI only. Labels never start or gate it. Keep a PR as a draft while it is still being
reviewed to avoid CI on every intermediate push. Drafts and title or body edits publish no
`CI Results` check at all, so the required check shows as expected rather than red; a draft
cannot be merged. A draft run skips every job before a runner is allocated, so draft pushes do
not wait in or lengthen the hosted queue. Reviewers must use the checks attached to the exact head SHA rather than an
earlier green commit.

## Delivery Lane Router

Use `scripts/delivery/resolve-lanes.mjs` before lane-specific build or deploy
jobs. The router accepts either a git diff range:

```bash
node scripts/delivery/resolve-lanes.mjs --base "$BASE_SHA" --head "$HEAD_SHA"
```

or explicit operator inputs:

```bash
node scripts/delivery/resolve-lanes.mjs --selector deploy/shell --tag shell/v2026.06.16.1
```

It emits a JSON object with `lanes`, `reason`, `requires`, and `blocked`.
Workflows must fail closed if the script exits non-zero, emits invalid JSON, or
returns an unknown lane. `runtime/*` tags are intentionally invalid until the
host-bundle release workflow migrates away from the existing `v*` runtime tag
contract.

## Docker Relevance Router

Use `scripts/ci/docker-relevance.mjs` as the source of truth for whether a PR or
`main` push needs the legacy/local Docker validation. It has two scopes:

- `--scope full` (pushes to `main`): the dev image, Compose and startup
  configuration, Docker scenario harness, root workspace metadata,
  gateway/kernel/shell dependencies, home templates, and the shared sync-client
  protocol and package export manifest imported by the gateway.
- `--scope pr` (pull requests): Docker build inputs only — Dockerfiles, root
  workspace/lock manifests, Compose files, the Docker scenario harness and
  observability config. App source (gateway, kernel, shell, home, ui, skills)
  is covered on `main` and nightly instead, because production is VPS-native and
  the dev image is local-only.

Platform-only, proxy-only, installable CLI, desktop/mobile, docs/specs, and
unrelated workflow changes do not spend a Docker runner in either scope.

The PR and `main` paths are relevance-filtered for cost and signal. The merge
queue, nightly, and manual runs remain comprehensive so an incomplete path rule
cannot silently remove the recurring full scenario coverage. Classification
errors fail the workflow instead of being interpreted as an irrelevant change.

## Release Rules

The `Host Bundle Release` workflow publishes code that customer VPSes install
under `/opt/matrix/app`. For that reason, host bundle release tests are blocking:
typecheck or unit-test failures must stop the workflow before build or publish.

Release workflows must not skip host-bundle, shell, or default-app validation
based only on changed-file heuristics. Path-aware skips are acceptable for PR
speed, but `main`, tag, and manual release paths should stay comprehensive.

The host bundle workflow may skip a dev bundle only for an explicit manual
maintenance dispatch using `skip_dev_bundle`. Commit-message markers and
metadata-only path detection are not accepted release skips.

## Visual Evidence

Screenshot workflow removed: visual evidence should be attached manually to PRs
that change shell UI behavior until a cheaper, reliable visual check is added.

For UI PRs, reviewers may still require screenshot evidence in the PR body.

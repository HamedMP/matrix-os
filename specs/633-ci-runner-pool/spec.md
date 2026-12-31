# CI runner pool on the dedicated Linux host

Ticket: [ENG-240](https://linear.app/matrix-os/issue/ENG-240/ship-opt-in-queued-linux-ci-and-native-typescript-checks)
Replaces: [spec 605](../605-priority-linux-ci/spec.md) (fast-ci lease/controller system)

## Goal

Keep the dedicated 32-CPU Hetzner host's speed for CI while removing the custom
lease, controller and qualification system that delivers work to it. The host
runs ephemeral GitHub Actions runners; GitHub does queueing, cancellation and
check reporting. Hosted runners remain the fallback, so the host is never a
single point of failure.

## Why

- The host runs the full suite in about 11.5 minutes, versus about 25 on
  hosted runners.
- Only 28 PRs opted in during two weeks (17 passed, 5 failed, 3 found the host
  unavailable). Admission is serialized, one workload at a time.
- The routing system tripled `ci.yml` (478 to 1565 lines), added about 35
  scripts and about 90 contract tests, and caused most red runs that never
  executed a test. Its controller workflow ran about 1000 times a day on
  hosted runners, taking slots from real CI.

## Behavior

1. **Runner pool.** A root-owned systemd service on the host keeps `N` runner
   slots (default 4, each pinned to its own CPU set and memory limit). Each
   slot loops: mint a just-in-time runner configuration through a GitHub App,
   start a fresh container from the pinned runner image, run exactly one job,
   remove the container. No state survives between jobs.
2. **Heartbeat.** While slot services are active, the service sets the
   repository variable `MATRIX_CI_POOL_HEARTBEAT` to `<unix seconds> <idle
   slots>` every minute, counting this host's online, idle runners. Stopping
   the service stops the heartbeat.
3. **Routing.** The `changes` job sends the eight unit shards, Pattern Scan and
   both E2E lanes to `matrix-ci` when the run is a `main` push, merge-queue run
   or same-repository PR, the heartbeat was under three minutes old when the
   run attempt started (GitHub resolves `vars` then, and the `changes` job may
   queue for a hosted runner long after) and at least one slot is idle. A freed
   slot takes the next queued pool job at once, so an idle slot means no pool backlog. The eleven jobs may queue within the four slots; no slot
   runs two jobs concurrently. Otherwise unit/pattern jobs use `ubuntu-latest`
   and E2E uses `ubuntu-24.04`. Manual dispatches stay hosted because an
   exact-source refresh can check out a fork PR. Other lanes always stay hosted.
   Pool shards use four Vitest workers on eight CPUs.
   The prepared image supplies ripgrep, browser/Electron system libraries and
   Xvfb. Pool setup must not call apt: check ripgrep and install only the exact
   Chromium revisions required by the workspace lockfile. Hosted fallback keeps
   its dependency installation. Missing image dependencies fail qualification.
4. **Forks never reach the host.** Routing sends fork PRs to hosted runners,
   but a fork PR can edit `ci.yml`, so the runner image enforces it: a
   job-started hook kills the runner, before any step starts, for any job
   that is not a push, a merge-queue run or a same-repository PR. Fork workflows also require maintainer approval for
   every external contributor (`all_external_contributors`).
5. **One required check.** `CI Results` stays the only required check, with
   the same job inventory whichever runner executed it.
6. **Retire fast-ci.** Delete `ci-dedicated.yml`, the `dedicated-*` scripts,
   the lease runtime under `scripts/ci/runner/`, the qualification harness,
   the `MATRIX_CI_DEDICATED_*` and `MATRIX_CI_RUNNER_*` variables and their
   contract tests. Remove routing hooks from `ci.yml`. The preview workflow's
   isolated execution origin (`MATRIX_CI_ISOLATED_EXECUTION`,
   `MATRIX_CI_CONTROLLER_SHA`, `ci-execution/*`) is a separate mechanism and
   stays; see `docs/dev/preview-environments.md`.

## Failure modes

- **Timeouts.** Every GitHub API call from the host (token, JIT configuration,
  runner list and delete, heartbeat) is capped at 30 seconds. A job container
  is killed after its idle wait plus 2 hours (`JOB_TIMEOUT_SECONDS`), above the
  longest job timeout in `ci.yml`. A runner still idle after 30 minutes
  (`IDLE_RECYCLE_SECONDS`) is deregistered, then its container is stopped and
  the slot starts a fresh one; a runner that took a job is left alone. A job
  GitHub assigns in the second between the idle check and deregistration fails
  and needs a re-run.
- **API or Docker failure.** The slot backs off 30 seconds per consecutive
  failure, up to 5 minutes, and resets after one successful job.
- **Crash or restart.** systemd restarts a failed slot or heartbeat service,
  and slots start again when Docker does. A slot holds no state: before each
  job it removes its own leftover container by name and deletes its own
  offline runner registrations. Stopping a slot removes its container.
- **Host down.** The heartbeat stops, so runs that start more than 3 minutes
  later route hosted. Jobs already routed wait for a runner until re-run.

## Documentation

The pool is contributor-facing CI infrastructure, not a product surface. Update
`scripts/ci/runner-pool/README.md` and `.github/workflows/README.md` in this
repository when routing lands, and open a `FinnaAI/matrix-os-site` PR under `content/docs/`
for the contributor CI page once the pool carries `main`.

## Isolation

- Runner containers: no Docker socket, no host mounts, no privileged mode,
  dropped capabilities beyond the runner's own `sudo` inside the container,
  CPU/memory/PID limits, a read-only image, and a fresh writable work volume
  that is deleted with the container.
- The GitHub App private key stays on the host as a root-only file. Containers
  receive only a single-use JIT configuration, which GitHub invalidates after
  one job.
- App: a dedicated GitHub App installed only on this repository, holding only
  Administration (write) to mint JIT runners and Variables (write) for the
  heartbeat. The CI gate app is not reused: its key is passed into CI jobs,
  and it must not gain repository administration. The pool requests
  installation tokens limited to this repository and those two permissions.
- Slots cannot reach each other (`enable_icc=false`, no `NET_RAW`) and have
  IPv6 disabled.

## Acceptance

- `main` push or same-repository PR with the pool online and idle: all eight unit
  shards, Pattern Scan and both E2E lanes run on `matrix-ci`; system setup makes
  no apt request; real browser/Electron assertions execute and `CI Results` passes.
- Reproduce the setup fault with workflow command tests: the original commands
  invoke apt/`--with-deps` on a prepared runner; the fixed commands do not.
  Fork/manual/stale/busy cases retain hosted routing.
- Stop the pool service: within 3 minutes new runs route hosted and pass; no
  job waits for a self-hosted runner.
- Fork PR: every job runs hosted.
- Cancelling a run or pushing a new head removes the slot's container and the
  slot returns to idle.
- `ci.yml` has no lease, controller, isolation or metadata-verification code.

## Rollout

1. Spec (this layer).
2. Runner image, pool service and installer under `scripts/ci/runner-pool/`.
3. Routing in `ci.yml` behind the heartbeat (no effect until the host runs).
4. Operator: create the pool's dedicated GitHub App, install the pool on the
   host, and compare pool and hosted shard times over one PR and one `main`
   run.
5. Retire fast-ci once pool runs are stable (the retirement stack under
   ENG-240). After it merges, the operator deletes the `MATRIX_CI_DEDICATED_*`
   and `MATRIX_CI_RUNNER_*_DIGEST` variables, stops the old lease and
   controller services on the host, and uninstalls the `matrix-ci-qualification`
   app.

## Risks

- **Malicious same-repo code.** Anyone with push access can run code on the
  host. That is already true of hosted runners with repository secrets; the
  host holds no secrets reachable from jobs.
- **Image drift.** Jobs install their own toolchains through setup actions,
  as on hosted runners; the image only supplies OS packages and browsers'
  system libraries. Rebuild it when Playwright or Ubuntu changes.
- **Capacity.** The idle count can be up to a minute old, so two runs that
  start together may both route and queue briefly on the host.
- **Mid-run outage.** Shards already routed to a pool that then goes down wait
  for a runner until the job times out; re-run the job once the heartbeat
  routes new runs hosted.
- **Shared host during rollout.** Until the old lease services are stopped on
  the host, they and the pool share its 32 CPUs.

# DRAFT, not enabled: isolated builds for sandboxed views (spec 2773 B5, option a)

Status: a reviewed draft only. Nothing here ships in the host bundle (it lives under `specs/`), nothing is
installed, enabled or deployed. Until Hamed approves option (a) in NEEDS-HAMED, view installs are
**prebuilt-only** (`packages/gateway/src/views/install.ts`): the repo commits its build output and no build or
install command runs anywhere.

## What (a) adds

- `matrix-viewbuild.sysusers.conf`: a system user `matrix-viewbuild` with no login shell, no home and no groups.
- `matrix-view-build`: run by the gateway (as the owner `matrix`) through `sudo` with one fixed command. It copies
  the fetched source into a fresh throwaway directory owned by `matrix-viewbuild`, runs the build in a transient
  systemd unit with the protections below, and copies **only** the build output back after the unit exits.
- `matrix-view-build.sudoers`: lets `matrix` run exactly `/opt/matrix/app/bin/matrix-view-build` as root, nothing else.

Protections on the transient unit (`systemd-run --wait --pipe`):

| Property | Why |
| --- | --- |
| `User=matrix-viewbuild`, `NoNewPrivileges=yes` | never the owner, never root |
| `ProtectHome=yes`, `ProtectSystem=strict`, `ReadWritePaths=<throwaway dir>` | owner files, `~/.ssh`, `~/matrixos` and `/opt/matrix/env/host.env` are unreadable/unwritable |
| `PrivateTmp=yes`, `PrivateDevices=yes`, `ProtectKernel*=yes`, `RestrictSUIDSGID=yes` | no shared temp, no devices |
| environment: only `PATH`, `HOME=<throwaway>/home`, `CI=1`, `npm_config_ignore_scripts=true` | no tokens, provider keys or host env |
| `MemoryMax=1G`, `CPUQuota=100%`, `TasksMax=256`, `RuntimeMaxSec=300` | resource and 5-minute limits; killed after |
| `IPAddressDeny=any` + `IPAddressAllow=` the package registry only (see open question) | no SSRF to the VPS network |

## Open questions for review

1. Network during the build: dependency installs need the npm registry. Allowlisting by IP is brittle (CDN).
   Alternative: require a lockfile and pre-fetch with `pnpm fetch` in a separate, network-only step without
   running any scripts, then build with `PrivateNetwork=yes`.
2. Who installs the user and sudoers rule: first-boot provisioning (`distro/customer-vps/`), with a host-bundle
   migration for existing VPSes.
3. Test plan: the hostile build fixture from spec 2773 (`tests/views/isolated-build.test.ts`) has to run on a
   disposable VPS with systemd, not in CI containers.

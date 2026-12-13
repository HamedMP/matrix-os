# 2798: Compute Onboarding & Coding-Agent Migration (Bring Your Computers and Tools)

Status: Draft · Owner: Hamed · Program: Studio v2 (`specs/2780-studio-v2-program`) · Owning Workstreams: **WS-1** (terminal engine / running-pane adoption), **WS-2** (CLI `matrix join` / `matrix node` / `matrix import` & SDK), **WS-3** (Studio shell, Add a computer, Computers fleet & capacity UI), **WS-15** (platform pairing, device approval, Vault handoff & capacity catalog), **WS-16** (Bring your setup import pipeline, parsers & AI Insights Welcome Report), **WS-17** (Mobile M19 QR/code pairing) · Public Docs: `site-docs` (`FinnaAI/matrix-os-site`)

Feature Flags (fail closed via `resolveRuntimeSwitch` / `useFeatureFlag`):
- `studio_v2` AND `studio_v2_compute_nodes` (lightweight compute node onboarding, pairing, capacity reporting)
- `studio_v2` AND `studio_v2_setup_import` (Bring your setup detection, live-pane adoption, migration & Welcome AI Insights report)

Design: Figma [`USFVlYYFZ3WKJBAzFZSceC`](https://www.figma.com/design/USFVlYYFZ3WKJBAzFZSceC) (Studio page `3026:2`):
- **87 · Bring your computers and tools** (`3381:230835`): frames `87.1`–`87.12` (Light + Dark modes, plush 3D rabbit `Mascot/Rabbit 3D` with no background).
- **82 · Mobile · M19 Pair a computer** (`3383:236649`): frames `M19.1`–`M19.5` (Light + Dark modes).

Builds on (no duplication or contradiction):
- `specs/2707-owned-machines/spec.md` (Full self-hosted primary Matrix host over Cloudflare Tunnel, `/api/machines/enroll/*`, `owned_machine_links`)
- `specs/2701-herdr-self-host/spec.md` (`scripts/install-server.sh`, non-root run user, Browser Use sidecar, Tailscale/Headscale pairing)
- `specs/2716-desktop-link/spec.md` (Electron outbound WS link, Ed25519 `safeStorage`, Windows ConPTY `node-pty` fallback)
- `specs/2772-herdr-core-terminals/spec.md` (WS-1: `herdr-core` `0.1.23`, A5 idle-fenced engine migration, C4–C6 Direct Link, B5 theme parsers)
- `specs/2781-studio-shell/spec.md` (WS-3: All-computers sidebar cap 85, account-free first run, `studio.computerSummary`)
- `specs/2782-agents-orchestration/capacity-and-job-computers.md` (WS-4: CJ-1 15 s capacity headroom schema, CJ-3 20% free placement rule, CJ-7 early pressure pause)
- `specs/2792-lifecycle-billing/spec.md` (WS-15: Free plan unlimited own machines LC-5, device approval metadata & Deny LC-2, `GET /api/system/capacity`)
- `specs/2793-launch-growth/spec.md` (WS-16 Stack D: streaming owner-computer staging in `$MATRIX_HOME/.cache/imports/`, never R2)
- `specs/2796-education/spec.md` (Matrix Academy D2 / ED-1 / ED-2: full history uploaded to `~/history/<source>/`, analyzed locally by pinned `ai-insights` v0.8.0)

---

## 1. Goal & Product Decisions

Make Matrix Studio v2 the fastest way to (A) turn **any machine you already own** — old laptops, headless Linux servers, Raspberry Pis, Windows WSL boxes, MacBooks, and Mac minis — into free Matrix compute, and (B) **migrate off any coding-agent tool** (Herdr, t3code, Codex CLI, Claude Code, Orca, Conductor, Cursor, OpenCode, Pi, OpenClaw, Antigravity, or any agent with transcripts on disk) without losing running work, leaking secrets, or leaving history behind.

### Decisions (Hamed, 2026-12-08, onboarding-import pane)

| # | Decision | Scope & Consequence |
|---|---|---|
| **CI-D1** | **Lightweight Compute Node by default; Full Host & Browser Use opt-in.** | Installing via the one-liner or Mac app installs `matrix-node` + `herdr-core` + 15 s capacity reporter into user space (`~/.local/bin` or Mac app bundle) with no root and no Postgres required (works from 512 MB RAM). Full Matrix Host (`--full`, spec 2707/2701: gateway + Postgres + shell + Cloudflare Tunnel, requires Linux + root + systemd + ≥4 GB RAM) and Browser Use (`--browser`, requires ≥4 GB RAM) are explicit opt-ins. |
| **CI-D2** | **Unlimited free compute nodes (rate-limited only), reached over SSH or Tailscale (Rex model).** | Reconciles 2792 LC-5 ("own machines are never capped") with 2707 D5: lightweight compute nodes are **unlimited and always free** (per-account rate-limited against abuse) and use SSH (user's keys/`~/.ssh/config`) or Tailscale/Headscale (system `tailscaled` or built-in user-space Tailscale node for behind-NAT reachability, plus Electron Desktop Link / LAN when local). Spec 2707's 3-host cap remains scoped only to `--full` Cloudflare-tunneled primary gateways. |
| **CI-D3** | **Non-destructive attach-in-place for RUNNING sessions, plus one-click Move later.** | Active Herdr, tmux, and zellij panes are attached via a same-UID socket proxy without killing or restarting the running agent/process. Each adopted pane shows an `Attached · <multiplexer>` chip and a one-click **Move to Matrix engine** action reusing WS-1 A5's idle-fenced scrollback+resume handoff when the user chooses. |
| **CI-D4** | **Strip secrets across machines; optional encrypted same-desktop OS-Keychain → Matrix Vault handoff.** | Secrets and inline env tokens in MCP/provider configs are never copied in clear across machines or written into Postgres; affected MCPs are flagged with a one-click Vault fix, while already-signed-in local CLIs (`claude`, `codex`, `agy`) continue working in place on that machine. When migrating on the same Electron desktop, users may explicitly opt in per secret to transfer keys via OS Keychain (`safeStorage`) directly into encrypted Matrix Vault. |
| **CI-D5** | **Unified owner-computer history pipeline + AI Insights Welcome Report.** | Transcripts stream directly to `~/history/<source>/` on the owner's Matrix computer (never R2, unifying WS-16 D2 and Academy D2). All imported sessions are indexed for instant search and analyzed locally by pinned `ai-insights` to render the Welcome Report and auto-seed Matrix Academy. Only the **recent 30 days** (or explicitly selected projects) materialize as active Studio Chat threads; older sessions remain searchable and one-click "Open as chat". |
| **CI-D6** | **`matrix-node` is a single static Rust binary (like `herdr-core`); core stays TypeScript.** | The lightweight compute node (`matrix-node`: pairing, CJ-1 capacity & memory-pressure reporting, health, self-update, same-UID live-pane proxy) ships as a single static Rust binary for macOS (`arm64`/`x86_64`), Linux (`x86_64`/`arm64`/`armv7` Pi), and WSL. Gateway, kernel, platform, and shell remain TypeScript. `matrix-sync-agent` is noted as a later Rust candidate; Laravel Rust is explicitly out of scope for core. |

---

## 2. Research Summary (Primary Sources — Facts Only)

### 2.1 Rex (`superlogical.com/rex/docs/*` & `pkgs.superlogical.com/rex/install.sh`)
Verified against `https://www.superlogical.com/rex/docs/llms-full.txt`, `/installation`, and `install.sh` (2026-12-08):
- **Single binary (`rex`)** combines server + CLI; macOS 15+ app bundles its own local server; Linux/FreeBSD/Windows ship server-only builds (Windows 10 1809+ via WinGet/MSI/Zip; FreeBSD 14+).
- **Zero-mutation pre-flight (`install.sh`):** checks architecture (`x86_64` SSE4.2 / `arm64`), C library (`glibc >= 2.26` or `musl`), and required utilities (`tar`, `gzip`) *before* changing anything; prints exact install commands if missing ("Nothing was installed or changed"). Supports `--dry-run`, `--channel`, `--tarball`, `--user` (no root, writes only `~/.local/bin`), and `--tarball-file` (offline/air-gapped with SHA-256 verification).
- **Read-only `/usr` image-based distros:** detects Fedora Silverblue/Kinoite/CoreOS and Universal Blue (Bluefin/Bazzite/Aurora) automatically and falls back to `--user` or `/usr/local/bin` instead of failing on `dnf`. Handles Arch/Omarchy (`omarchy update`), Alpine (OpenRC + musl, no `sudo`), and Nix/NixOS/home-manager flakes.
- **No-root persistence:** `rex server install` writes `~/.config/systemd/user/` socket+service units and enables `loginctl enable-linger` without sudo; falls back to `rex server start` on containers/Alpine without systemd. On Windows, `rex server install` creates a Windows Service that drops admin privileges to a reduced non-admin token (`--user` uses `HKCU\...\Run`).
- **Remote bootstrap & reachability:** `rex server install ssh://user@host` previews each remote command with confirmation (`--yes` to automate); `ssh://` uses native system `ssh` (existing keys & `~/.ssh/config`). Behind NAT: built-in Tailscale (`--tailscale`, `--tailscale-auth-key-file`), Tailscale Serve (`tailnet-serve://`), or `tailnet://`. Pairing QR (`rex server tailscale pair`) encodes only the tailnet address, never credentials.
- **Diagnostics, policy & upgrades:** `rex hosts check` probes reachability and flags host-identity mismatch; `rex server device-policy` enforces root-owned / MDM / HKLM enterprise lockdown (fails closed if user-writable or symlink); personal/account servers survive upgrades without killing sessions; `rex skill setup` idempotently installs agent skills/hooks without clobbering foreign files.

### 2.2 Comparable Products
- **Tailscale (`tailscale.com/kb`):** Headless onboarding uses either one-off/reusable auth keys passed via stdin/file (avoiding shell history leaks) or `tailscale up --qr` rendering an ASCII block QR code directly in SSH/WSL/Pi terminals for smartphone camera approval.
- **Orca & Conductor (`orca.dev`, `conductor.build`):** Both isolate parallel coding agents via Git worktrees (`~/conductor/workspaces/<repo>/<workspace>`, `orca.yaml` / `.worktreeinclude` / `.conductor/settings.toml`). Orca bootstraps remote SSH boxes on first connect by pushing a user-space helper (`~/.orca-remote`) over existing SSH keys with `ServerAliveInterval` keep-alives.

### 2.3 Matrix OS Existing Baseline (Repo Truth)
- **Compute:** Spec `2707` platform/contracts are live (`POST /api/machines/enroll/{start,poll}`, `/api/machines/heartbeat`, `owned_machine_links`), currently Linux Ubuntu/Debian systemd ≥4 GB RAM only. Spec `2701` (`scripts/install-server.sh`) handles non-root run-user drop-ins, `matrix-browser` sidecar, and Tailscale/Headscale pairing. Spec `2716` handles Electron outbound WS + Windows ConPTY. Spec `2772` pins `herdr-core` `0.1.23`, A5 engine migration, C4–C6 Direct Link, and B5 theme import. Spec `2781` owns the all-computers sidebar (cap 85) and account-free first run. Spec `2782` addendum defines `CJ-1` 15 s capacity headroom & `CJ-7` early pressure pause.
- **Import & Insights:** Live `packages/gateway/src/chat/local-import` parses only `codex` and `claude` JSONL and stages to R2; WS-16 Stack D (`2793`) moves export staging directly onto the owner's Main computer (`$MATRIX_HOME/.cache/imports/`, 8 MiB parts, never R2); Academy (`2796` D2) streams full history to `~/history/<source>/` and runs pinned `ai-insights` v0.8.0 (`/home/hamed/projects/hindsight`, already parses `claude-code`, `codex`, `cursor`, `opencode`, `pi`, `gemini`, `claude-chat` with built-in regex secret redaction, zero network, 16 `FINDING_KINDS`, 5 `WORK_RATIO_KEYS`, 21 recap cards). No importers currently exist for Herdr, t3code, Orca, Conductor, OpenClaw, Antigravity, or generic disk transcripts.

---

## 3. Part A: Any Machine as Compute

### 3.1 Support Matrix

| Target Platform | Arch | Oldest Supported Version | Default Footprint (`matrix-node`) | Init / Persistence | Sleep / Lid-Closed Handling | Root Required? | Optional Upgrades |
|---|---|---|---|---|---|---|---|
| **macOS (MacBook / Mac mini)** | Apple Silicon (`arm64`), Intel (`x86_64`) | **macOS 13 Ventura** (CLI/launchd node); **macOS 14 Sonoma** (Electron Desktop); macOS 15+ for Rex material | Mac app bundled `herdr-core` + `matrix-node` OR CLI (`brew` / `install.sh --user`) + LaunchAgent (`~/Library/LaunchAgents/com.matrixos.node.plist`) | `launchd` user agent (auto-starts at login; survives app quit) | `caffeinate -i -s` while agents run on AC power; optional Clamshell AC warning; pauses new placements on battery sleep (never kills active work) | **No** | `--browser` (Chrome/Electron profile, ≥4 GB RAM); Direct Link (C4–C6) |
| **Linux servers & old laptops** | `x86_64`, `arm64`, `armv7` | Static musl Rust binary (runs on Ubuntu 18.04+/20.04+, Debian 10+/11+, RHEL/Rocky/Alma 8+, Fedora 36+, AL2023, Arch/Omarchy, openSUSE, Alpine 3.18+, NixOS — zero glibc runtime dependency for `matrix-node`; `herdr-core` needs glibc ≥ 2.26 or musl) | Single static Rust `matrix-node` + `herdr-core` in `~/.local/bin` (native `.deb`/`.rpm`/`.apk`/`.pkg.tar.zst` optional with sudo; image-based read-only `/usr` like Silverblue/CoreOS/Bazzite/SteamOS auto-select `--user`) | `systemd --user` + `loginctl enable-linger` (no sudo when polkit allows); OpenRC user/service on Alpine; no-init/container on-demand start (`matrix node start`) | Laptop battery/lid detected via `/sys/class/power_supply` + `logind`: runs `systemd-inhibit --what=idle:handle-lid-switch --mode=block` on AC while agents run (no root needed for `idle`; prints exact `logind.conf` snippet if lid-switch inhibit requires polkit); pauses placements on suspend | **No** (`--user` default); Yes only for system repo / `--full` | `--full` (spec 2707/2701: Debian 12 / Ubuntu 22.04+, systemd, root, ≥4 GB RAM, ≥20 GB disk); `--browser` (≥4 GB RAM) |
| **Windows (WSL2)** | `x86_64`, `arm64` | Windows 10 1903+ / Windows 11 with **WSL2** (Ubuntu/Debian/Fedora distro) | Single static Linux musl Rust `matrix-node` + `herdr-core` inside WSL2 (`~/.local/bin`) | WSL2 `systemd` (when enabled in `/etc/wsl.conf`) OR login-triggered daemon + Windows keep-alive task (`matrix-wsl-keepalive`) | Detects WSL2 idle termination; recommends `/etc/wsl.conf` `[boot] systemd=true` + Windows power profile on AC; handles Windows sleep cleanly | **No** (inside WSL2) | Native Windows fallback (Windows 10 1809+) via Electron Desktop Link ConPTY (`node-pty`, spec 2716) when WSL2 absent |
| **Raspberry Pi / SBC** | `arm64` **and** `armv7` (32-bit Pi 3/4/Zero 2 W) | Raspberry Pi OS 64-bit (`arm64`) or 32-bit (`armv7`, Bookworm/Bullseye) or Ubuntu Server arm64; ≥512 MB RAM (1 GB+ recommended) | Single static Rust `matrix-node` (`aarch64-unknown-linux-musl` or `armv7-unknown-linux-musleabihf`) + `herdr-core` in **Low-RAM Profile** automatically when RAM < 4 GB | `systemd --user` + `loginctl enable-linger` | Always-on SBC (no lid/battery); SD-card write-sparing mode (reduces scrollback/log flushes to `/tmp` tmpfs) | **No** | `--full` only on Pi 5 8 GB+ 64-bit with SSD/NVMe; `--browser` disabled < 4 GB RAM or on `armv7` |

### 3.2 Operational Constraints Matrix

| Dimension | Policy & Behavior |
|---|---|
| **RAM Tiers** | **< 512 MB:** Pre-flight refuses install with plain message ("Needs at least 512 MB RAM"). **512 MB – 1.9 GB (shell-only):** Terminal + lightweight scripts only; heavy coding agents warn before launch; browser off. **2 GB – 3.9 GB (Low-RAM profile):** `max_concurrent_agents = 1`, `--browser` disabled, `--full` disabled, 20% headroom guard active. **≥ 4 GB:** Standard compute node; unlocks optional `--browser` and `--full`. |
| **Headless vs Desktop** | Headless (no `DISPLAY`/`WAYLAND_DISPLAY` and not macOS GUI) defaults to terminal + CLI + headless/container tasks; `--browser` runs isolated Xvfb/headless Chrome sidecar (`matrix-browser` user, spec 2701) only when explicitly enabled and ≥4 GB RAM. Desktop machines also support Electron Desktop Link (2716) and local tool detection. |
| **Behind NAT (CI-D2)** | No router port forwarding required. Reachability order: (1) **Tailscale / Headscale** (uses existing `tailscaled` if logged in, OR user-space built-in Tailscale node via `matrix node tailscale on`, supporting `tailscale://` / `tailnet-serve://` / Headscale `--login-server`), (2) **SSH** (existing keys & `~/.ssh/config`, direct or via Tailnet/jump host, with mandatory SHA-256 host-key pin), (3) **Electron Desktop Link** (local/LAN when Electron Desktop runs). `--full` gateways additionally support Cloudflare Tunnel (spec 2707). |
| **No Root / Read-Only `/usr`** | Default installer NEVER requires `sudo`. Writes strictly under `~/.local/bin/matrix-node`, `~/.local/bin/matrix`, `~/.local/share/matrix-node/herdr-core`, `~/.config/matrix-node/`, and `~/.local/state/matrix-node/` (mode `0700`). Auto-detects Silverblue/CoreOS/Bazzite/SteamOS read-only `/usr` and containers without systemd. |
| **What Matrix Installs** | **Default (Compute Node, ~18–24 MB total, zero Node.js required):** `matrix-node` single static Rust binary (pairing, health, 15 s CJ-1 capacity & memory-pressure reporter, self-updater, SSH/Tailscale listener, same-UID live-pane proxy) + pinned `herdr-core` (`0.1.23`, SHA-256 verified) + thin `matrix` CLI shim. **Opt-in `--browser`:** `matrix-browser-runtime` + pinned Chromium profile (spec 2701/2787). **Opt-in `--full`:** Full Matrix OS host bundle (TypeScript gateway/kernel/shell, Postgres, nginx, optional Cloudflare Tunnel — spec 2707/2701). |

### 3.3 End-to-End Compute Onboarding Flow (Frames `87.1`–`87.4`, `M19.1`–`M19.5`)

1. **Entry (`87.1` / `87.10` dark):** Reached from First Run (`3a.1`), Computers sidebar `+`, Settings › Computers (`3g.8`), or Mobile Settings › Computers (`M12.4`). User picks OS tab (Linux / macOS / Windows WSL / Raspberry Pi), footprint (**Lightweight Compute Node** default; `--full` / `--browser` opt-in), and reachability (**Tailscale/Headscale** or **SSH**).
2. **Install & Pre-flight:** User copies one command:
   ```sh
   curl -fsSL https://get.matrix-os.com | sh -s -- --join --pair K7M4-P9Q2
   ```
   Supported flags: `--dry-run` (prints every action without mutating), `--user` (force no-root), `--full`, `--browser`, `--tailscale`, `--login-server <url>`, `--tarball-file <path>` (air-gapped with SHA-256 verification), `--channel stable|preview`. Also supports **Push over SSH** (`matrix join ssh://user@host`, showing remote plan + confirmation, `--yes` to automate) and **Mac app one-click** (Mac app pairs local node automatically on sign-in).
   - **Pre-flight invariant:** Verifies arch, glibc/musl, required tools (`tar`, `gzip`/`xz`), RAM ≥ 512 MB, disk ≥ 500 MB (20 GB for `--full`), and device policy (`/etc/matrix/device-policy.json` or macOS MDM) **before writing a single file**. Fails cleanly with exact remediation.
3. **Pairing (`87.2`, `M19.1`–`M19.2`):**
   - Machine generates Ed25519 keypair in `~/.config/matrix-node/identity.key` (`0600`, `{ flag: 'wx' }`), starts enrollment (`POST /api/compute-nodes/enroll/start`), and displays both the 8-char code (`K7M4-P9Q2`, 15 min TTL) and an ASCII QR code (`matrix join --qr`) encoding ONLY the pairing URL + opaque session handle (never credentials).
   - User approves on Desktop (`87.2`) or scans QR on phone (`M19.1` → `M19.2` with Face ID). Approval screen displays hostname, OS/arch, RAM/disk, non-root UID, transport (`Tailscale` / `SSH`), Ed25519 SHA-256 fingerprint, and coarse requester IP prefix (`/24` or `/48`). Human-only Approve / Deny (`POST /api/auth/compute-enrollments/{approve,deny}`).
4. **Live Readiness Checks (`87.2`, `M19.3`):** 5 sequential checks (10 s timeout each, 60 s total):
   1. Transport reachable (Tailscale RTT or SSH auth + host-key verification)
   2. Identity & non-root boundary verified
   3. `herdr-core` `0.1.23` running & persistence verified (`systemd --user` linger / `launchd` / on-demand notice)
   4. Capacity reporter streaming (`CJ-1` sample received)
   5. Power / lid-closed guard checked (laptop/WSL warning if needed)
5. **Capacity Report Feeding Mission Control (`87.3`):**
   - `matrix-node` emits the exact **CJ-1 headroom payload** (`specs/2782-agents-orchestration/capacity-and-job-computers.md`) every **15 s** while agents run (60 s idle heartbeat) to WS-3 computer health & WS-15 `GET /api/system/capacity`:
     - `memory: { totalBytes, availableBytes, swapUsedBytes, swapGrowthBytesPerMin }`
     - `pressure: { kind: "linux_psi" | "macos_level" | "unknown", someAvg10?, fullAvg10?, macosLevel? }`
     - `cpu: { cores, load1m }`, `disk: { freeBytes, mount }`, `power: { onAc, batteryPct?, lidInhibitActive }`
     - `agentFootprints: [{ nodeId, rssBytes }]` (cgroup on Linux systemd, process tree on macOS/WSL/no-systemd)
     - `profile: "standard" | "low_ram" | "shell_only"`, `maxConcurrentAgents`
   - Directly feeds WS-4 `PlacementService` (20% memory free rule, CJ-7 early pressure pause, CJ-8 one-tap reclaim).
6. **Update & Remove (`87.3`):**
   - **Update:** `matrix node update` or UI **Update** downloads SHA-256 + Ed25519 verified static Rust binary, swaps atomically, runs `herdr-core` live handover (running terminals & agents survive), and records version in `GET /api/computers`. Supports `matrix node rollback` if the new binary fails self-check within 30 s.
   - **Remove:** Requires typing the computer's display name in Desktop/Mobile UI or `matrix node disconnect --yes`. Immediately revokes the node's Ed25519 key in Platform Postgres, stops `matrix-node` services on the machine (if reachable), and removes it from the sidebar. **Never deletes user files, git repos, or transcripts on that machine.**

### 3.4 `matrix-node` Single Static Rust Binary Architecture (CI-D6)

Modeled directly on `herdr-core`'s zero-runtime distribution model so any old laptop, headless Linux server, Raspberry Pi (`arm64` or `armv7`), WSL2 distro, or Mac can join as compute in seconds with **zero Node.js/Bun runtime requirement**, tiny RSS footprint (~12–20 MB idle), and zero glibc-version breakage.

#### Language & Architectural Boundary
- **`matrix-node` (Rust):** Single static binary owning pairing/enrollment, Ed25519 node identity, 15 s `CJ-1` capacity & memory-pressure reporting, health probes, power/lid inhibit, device-policy enforcement, signed self-update/rollback, and same-UID live-pane socket proxying.
- **Core OS stays TypeScript:** Gateway (`packages/gateway`), AI Kernel (`packages/kernel`), Platform (`packages/platform`), Contracts (`packages/contracts`), and Shell (`shell/`, `packages/ui`, `desktop/`) remain **TypeScript** per the Matrix OS Constitution.
- **Later Rust candidate:** `matrix-sync-agent` (the background file-mirroring daemon currently in `packages/sync-client`) is explicitly noted as a **later Rust candidate** for low-RAM/SBC memory reduction, separate from v1 scope.
- **Out of scope:** Laravel Rust is explicitly **out of scope** for Matrix core.

#### Crate Layout (`crates/matrix-node/`)
```text
crates/
  matrix-node/
    Cargo.toml                 # Workspace member, locked Cargo.lock, release profile (LTO=thin, strip=symbols, panic=abort)
    src/
      main.rs                  # CLI entrypoint (`join`, `run`, `status`, `health`, `capacity`, `update`, `rollback`, `disconnect`, `tailscale`, `power`, `device-policy`)
      identity.rs              # Ed25519 keypair gen (O_EXCL / 0600), domain-separated signing (`matrix-compute-node-v1`)
      enroll.rs                # Device-code enrollment, ASCII QR rendering (`matrix join --qr`), single-delivery CAS poll
      capacity/
        mod.rs                 # CJ-1 15 s headroom sampler (RAM, swap, swap growth, CPU load, disk free, per-agent RSS)
        linux.rs               # /proc/meminfo, /proc/pressure/memory (PSI some/full avg10), cgroup v2 memory.current
        macos.rs               # Mach host_statistics64, sysctl vm.swapusage, DISPATCH_SOURCE_TYPE_MEMORYPRESSURE
        fallback.rs            # WSL / container / armv7 fallback (`pressure.kind = "unknown"`, proc-tree RSS)
      health.rs                # 5 readiness probes, heartbeat loop (15 s active / 60 s idle), herdr-core liveness check
      transport.rs             # SSH known_hosts SHA-256 verification, Tailscale / Headscale status & user-space toggle
      policy.rs                # Root-owned non-symlink device-policy reader (Linux /etc/matrix, macOS /Library & MDM); fail closed
      power.rs                 # AC/battery detection, Linux systemd-inhibit, macOS caffeinate -i -s, WSL keep-alive hint
      live_adopt.rs            # Same-UID Unix socket verification (lstat <= 0600 + SO_PEERCRED / LOCAL_PEERCRED) & allowlisted tmux/zellij/herdr proxy
      updater.rs               # Channel manifest fetch (timeout 10 s), SHA-256 + Ed25519 sig verify, atomic rename, 30 s self-check + .prev rollback, herdr-core handover
```

#### Build & Release Targets (CI Matrix)
Built reproducibly with `cargo build --release --locked` in a dedicated GitHub Actions release workflow (`.github/workflows/matrix-node-release.yml`, matching `scripts/host-bundle/herdr-core-artifact.mjs` pinning conventions):

| Target Triple | Platform | Linking / Notes |
|---|---|---|
| `aarch64-apple-darwin` | macOS Apple Silicon (macOS 13+) | Universal or per-arch Mach-O; bundled in Mac app & standalone archive |
| `x86_64-apple-darwin` | macOS Intel (macOS 13+) | Mach-O; bundled in Mac app & standalone archive |
| `x86_64-unknown-linux-musl` | Linux `x86_64` + WSL2 `x86_64` | Fully static binary (`+crt-static`), zero glibc dependency |
| `aarch64-unknown-linux-musl` | Linux `arm64` + WSL2 `arm64` + Raspberry Pi 64-bit | Fully static binary (`+crt-static`), zero glibc dependency |
| `armv7-unknown-linux-musleabihf` | Raspberry Pi 32-bit (`armv7`: Pi 3 / Pi 4 / Pi Zero 2 W) | Fully static hard-float musl binary; forces Low-RAM profile (`--browser` & `--full` disabled) |

#### Signing & Supply-Chain Verification
- **macOS:** Signed with Apple Developer ID Application certificate (hardened runtime) and notarized via `notarytool` before publication; Gatekeeper-clean on macOS 13+.
- **All targets (manifest signing):** CI computes SHA-256 for every target archive and signs `manifest.json` with an offline/HSM-held release **Ed25519 signing key** (`manifest.json.sig`). The corresponding Ed25519 verifying public key is compiled directly into `matrix-node` (and embedded in `install.sh` + `desktop/matrix-node.json` pin).
- **Tamper rejection:** Both `install.sh` (`--tarball-file` included) and `matrix node update` refuse to extract or swap any binary whose SHA-256 or Ed25519 signature fails verification.

#### Update Channels & Safe Self-Update
- **Channels:** `stable` (default, tagged releases) and `preview` (pre-release channel), published to immutable R2/CDN paths:
  - `https://releases.matrix-os.com/node/<channel>/manifest.json` (+ `.sig`)
  - `https://releases.matrix-os.com/node/<channel>/<version>/matrix-node-<target>.tar.gz`
- **Channel persistence:** Re-running `install.sh` or `matrix node update` preserves the installed channel unless `--channel <name>` is passed explicitly.
- **Zero-downtime swap + auto-rollback:**
  1. Downloads archive with 30 s timeout and verifies Ed25519 manifest signature + SHA-256 checksum.
  2. Unpacks to `~/.local/bin/.matrix-node.new` (`0755`), runs `.matrix-node.new --self-check` (verifies binary executes on host arch and passes ABI/policy sanity).
  3. Preserves current binary at `~/.local/bin/.matrix-node.prev`, atomically `rename()`s new binary into `~/.local/bin/matrix-node`.
  4. Signals running daemon for graceful reload + `herdr-core` live handover (existing terminals & agents stay alive).
  5. If the reloaded daemon fails health check within 30 s, automatically restores `.matrix-node.prev` and emits `node_update_rolled_back`. Manual rollback anytime via `matrix node rollback`.

---

### 3.5 Provider Settings on the selected computer (ENG-771)

In Studio, selecting **This Mac** and opening Settings → Agents & providers shows the signed-in owner's Provider Settings V3 snapshot from the enrolled Mac. Selecting Main Computer shows its own snapshot. The same computer supplies the model catalog used by Chat and the setup actions offered in Settings. Owners can have different installations, sign-ins and default models on each computer.

The host resolves the selection to an authenticated runtime before reading provider data. The sidebar label and the local terminal inventory identify a selection only. The runtime binding must identify the approved node, current owner and connection generation. An owner switch, node removal, lost connection or change of selection invalidates the binding and its outstanding reads. Cached snapshots are scoped to that binding. A desktop session with only a local terminal can still open that terminal. Its provider page explains how to connect the computer and offers no provider actions until the node runtime is available.

Every enrolled computer runs the same TypeScript gateway. The local profile binds to loopback and receives its bootstrap credential through an inherited file descriptor. Matrix-node supervises that gateway. The driver registry and V3 projection are shared with hosted computers.

The registry covers Codex, Claude, OpenCode, Pi, Cursor, Antigravity, Kiro, Fx, Muse and owner-configured ACP agents. Existing Matrix routes remain available. Drivers obtain the live models and capabilities from each harness's native protocol. Settings and Chat preserve the driver's model IDs, including newly discovered models. A model's presence in a list does not grant permission to execute it. The selected computer still checks its local credentials, runtime availability, execution policy and requested capabilities.

Discovery runs under the local OS account. The gateway uses a bounded login-shell PATH probe, recognizes fnm, mise, Volta, asdf and nvm installations and accepts a per-harness executable override on that computer. Discovery refreshes after wake or an explicit retry. The probe passes only allowlisted path information to the gateway. Credential files, environment values and raw discovery output stay on the computer. Opening Settings does not initiate a Chat turn or sign-in. Provider changes and terminal handoffs require the same live target as the displayed snapshot and the existing owner authorization at the destination.

Acceptance uses two distinguishable inventories. Switch from Main Computer to This Mac while the hosted response is pending. Only the local inventory may appear. Disconnect or remove the Mac and verify the hosted computer receives zero reads or writes while This Mac remains selected. Switch back to Main Computer and verify its original inventory is available. The final macOS receipt uses an enrolled node with local tools and the same selected computer in Chat.

#### 3.5.1 Harness discovery and executable paths (Figma 93.7, ENG-771)

Settings lists the harnesses detected on the selected computer independently of whether that runtime has a runnable Chat driver. Discover Claude, Codex, OpenCode, Pi, Cursor, Antigravity, Kiro, Fx and Muse from known executable names. Discover ACP agents from bounded, owner-configured local descriptors. A registry listing or package available to install does not count as detection. Adding discovery for a harness does not add a Chat driver or mark it runnable.

Read `harnessDiscovery` only when requested on the Provider Settings V3 snapshot. Old clients retain their current response shape. The discovery state is `checking`, `ready` or `unavailable`. Each row includes a stable harness ID, display label and a `binary` state. A found binary reports its version when verified, a redacted location label and whether the path came from the owner override, the runtime's PATH or a known install directory. A missing binary reports `not_found_on_path`. While probing, show `checking`. Model counts come only from the selected computer's observed provider catalog when one exists. Detection alone makes no claim about model access or sign-in.

| Route | Authorization | Purpose |
|---|---|---|
| `GET /api/ai/provider-settings?includeHarnessDiscovery=true` | Existing authenticated provider snapshot policy on the selected runtime | Read bounded inventory with redacted locations. |
| `PUT /api/ai/provider-settings/harnesses/:id/path` | Interactive owner on the selected runtime with the existing expected-target binding | Save or clear one executable path with its base revision. |

An override is an absolute executable path or an explicit `~/` path on the selected computer. Resolve it against the runtime owner's home, verify the resolved regular executable and use it as one argument to direct process execution. A path is neither a command nor an argument list. Reject relative paths, control characters, untrusted or non-executable targets, unknown harness IDs and stale target or revision writes. Clearing an override returns that harness to auto-discovery. Changes persist on the selected computer and invalidate its discovery cache. An invalid existing override stays visible as unavailable until the owner sets another path or clears it. Return only redacted location labels, bounded version text and safe errors.

Probe candidates in override, runtime PATH, Matrix Node prefix and explicitly supported installation-directory order. Ignore relative or empty PATH entries. Use only a bounded PATH result from the runtime's login-shell probe and scan a bounded set of known version-manager directories for missing commands. Deduplicate paths and outstanding work, cap version subprocess time and output, use the runtime owner's unprivileged user and a minimal environment, and never invoke shell evaluation for version probes. Serve the cached discovery result or the `checking` state during cold probes. Owner mutations must verify the live expected target and return a conflict on a stale revision. Limit discovery subprocess concurrency and startup work so a CLI cannot block the Settings snapshot. A probe cannot install a package, sign in, launch a Chat turn or call a provider on the owner's behalf.

Acceptance uses disposable local executables and a real Settings route. Verify PATH, Matrix Node prefix and common install discovery, an installed but unconfigured harness, an exact version, an unknown version, a missing program, and a slow program with a bounded wait. A set or clear request must persist across restart, preserve unrelated overrides, invalidate the scoped result and refuse stale or foreign writes. Verify independent computers and that raw executable paths and process output never appear in the response. The separate public docs change describes the Harnesses page and path override workflow on the selected computer.

#### 3.5.2 Native harness home (Figma 93.6, ENG-771)

A paired full computer starts with **Use my home folder** enabled. Ordinary native harnesses use the verified OS home of the non-root owner running that computer. The owner can opt for its supervised Matrix-managed home for new launches. The selected computer stores its own choice and revision in owner Postgres. GET and PUT `/api/studio/harness-home` use the interactive owner session, and PUT requires the same owner, machine and runtime slot in the D69 target header. The API carries `revision`, `supported` and `useMyHomeFolder` as public state. It accepts a revision and boolean on write. It never accepts or returns a home directory path.

Full-node capability comes from the authenticated local supervisor. The runtime verifies the native home against the process user's OS identity and keeps Matrix data and project roots separate. An unavailable or unsupported runtime does not switch computers. Already-running sessions and verified isolated credential profiles keep the HOME selected at admission. New launches recheck the selected account against the effective home. Qualify against two bound computers, a revision conflict and a long-lived run before accepting the mounted UI.

### 3.6 Chat runs on the selected computer (ENG-761, WS-5)

**Goal.** In Studio, a new Chat turn on **This Mac** runs that Mac's own Pi, OpenCode, Claude or Codex, under the user's account and local sign-ins. The same turn on Main Computer runs there. Chat never runs on a different computer from the one shown, and never falls back to another computer.

**Binding.** Chat uses the runtime binding defined in 3.5 (approved node, current owner, connection generation) for every Chat request on This Mac:
- list
- open
- send
- retry
- fork and rewind
- approvals and input
- side chats
- defaults
- memory switches
- the run event stream

The binding goes into the Chat client's identity alongside the base URL, runtime slot and auth generation used today. Changing the binding remounts the client, drops its in-flight reads and ignores late responses. Drafts are keyed by computer and chat, so a draft never moves to another computer.

**Target guard.** Each run-creating write carries the expected target `{ownerId, machineId, runtimeSlot}`. This is the D61 `expectedTarget` shape already used for new-chat defaults. The receiving runtime:
- refuses a mismatch with `409 chat_unavailable`;
- returns 503 when its machine identity is missing;
- never accepts a run meant for another computer.

**Catalog and setup.** The Chat model picker reads the selected computer's V3 catalog (3.5). Routes for a harness that is missing or signed out on This Mac show that computer's setup action, which is a Terminal tab on This Mac, not a cloud fix. Execution uses the same runnable-route predicate as Settings. Matrix injects no provider secrets for harness-owned sign-ins ("Paid through" the harness).

**Where Chats live: per computer.** Hamed, 2026-12-09, following the t3code study in `requests/this-mac-full-computer.md`:
- `matrix-node` runs the same TypeScript gateway on the user's machine, in a slim profile bound to loopback, with the bootstrap secret passed over an inherited file descriptor.
- This Mac serves the canonical Chat routes exactly as every other runtime does. A Chat belongs to one computer and is listed under it.
- The client registry is keyed by computer.
- Fork, rewind, approvals, side chats and privacy rules are unchanged, because the code is the same.
- Constraint: persistence stays Kysely/Postgres (the constitution forbids embedded alternatives, so t3code's SQLite is not an option). The slim profile needs an owner Postgres on the Mac, bundled and supervised by `matrix-node`. Its footprint and lifecycle are matrix-node's to specify in 3.4.
- Memory works the same way: each computer reads its own owner memory store. Sharing memory across computers is out of scope here.
- Rejected: keeping Chats on Main Computer and delegating only harness execution to This Mac. It would need a second run protocol, and Chat would stop on This Mac whenever Main is offline.

**Harnesses.** Hamed: "support any harness/model it has".
- Chat offers every harness that the selected computer's V3 catalog reports runnable: Codex, Claude, OpenCode, Pi, Cursor, Antigravity, Kiro, Fx, Muse and ACP agents.
- Each harness's model list comes from live discovery through its native protocol, for example:
  - `codex app-server`
  - Agent SDK `query()`
  - `opencode serve`
  - `pi --mode rpc`
- The harness drivers and the registry belong to WS-15.
- Chat handles any of them through the canonical run-event contract. A new harness needs no new Chat UI.
- Binary discovery uses login-shell PATH probing (`$SHELL -ilc`, with an allowlist for fnm, mise, volta, asdf and nvm, re-probed after sleep or wake) plus a per-harness binary override. Chat surfaces the result through the catalog's availability, never by probing itself.

**Security.**
- The renderer reaches This Mac through the host's authenticated binding: Electron's main-process transport to the node runtime, or `app.matrix-os.com/vm/<handle>/~runtime/owned-<id>` from Web (2707).
- The node holds only its own epoch-bound token. It never receives the owner's Clerk session, the handle-wide verification token or platform secrets.
- Loopback access needs the node session token held by Electron's main process. The renderer never reads it.
- The packaged CSP stays gateway-scoped: add only the exact node origin.
- Harness credentials and raw discovery stay on the Mac. Errors shown in Chat use the existing allowlisted copy.

**Limits.**
- Concurrent Chat runs per node default to 2, or 1 in the low-RAM profile. Extra turns queue, up to the existing per-Chat queue cap.
- Run timeouts, event buffer caps and subscriber eviction are the gateway's existing values.
- A node shutdown drains subscribers before stopping the harnesses.

**Failure modes.**

| Failure | What the user sees | Behaviour |
|---|---|---|
| This Mac asleep, offline or removed | "This Mac is offline. Your draft is kept." | Send is disabled. Open Chats stay readable from cache. An explicit "Run on Main computer" moves only the draft. Nothing is sent automatically. |
| Harness not found after login-shell probing (for example Pi under a non-default fnm Node) | "Pi isn't on This Mac's PATH." | Offers the per-harness binary override and a Terminal action on This Mac. The route stays unavailable until discovery succeeds; a later re-probe (for example after wake) makes it available without a restart. |
| Run interrupted by sleep or a node restart | "This run stopped when This Mac went to sleep." | The run is marked interrupted. Retry and Fork recovery work as for any failed run. |
| Binding changed mid-send | The send is not shown as sent. | It is refused with `409 chat_unavailable`, and the draft is restored. |
| Node and app version skew | "Update Matrix on This Mac to use Chat here." | Matched to the node capability version. No partial routes. |

**Acceptance.**
- Two computers with distinguishable harness inventories. A run started with This Mac selected executes on This Mac and appears only there.
- Switching computers while a send is pending lands nothing on the other computer.
- Removing the Mac leaves zero Chat reads or writes against Main Computer while This Mac is selected.
- Final macOS receipt: Electron Desktop with an enrolled node runs one Pi or OpenCode turn and one Claude or Codex turn end to end, with Light and Dark captures.

## 4. Part B: Migration & Import ("Bring Your Setup")

### 4.1 Supported Sources & Reusable Mapping Tables (for `site-docs`)

`site-docs` can lift these exact mapping tables into `FinnaAI/matrix-os-site/content/docs/migrate/*` guides.

#### Source 1: Herdr
| In Herdr | On-Disk / Live Source | In Matrix Studio | Notes / Limits |
|---|---|---|---|
| Running Herdr panes & tabs | Live `herdr-core` socket (`~/.local/state/herdr-core/<session>/*.sock`, `terminal.list`) | **Attached live Studio panes** (badge `Attached · Herdr`) + one-click **Move to Matrix engine** | Same-UID only; unlabeled owner panes are never auto-killed (CI-D3) |
| Saved sessions & history | `session.json`, `session-history.json`, `session-snapshots/` | `~/history/herdr/` + recent 30 d Studio session history | Underlying Claude/Codex transcripts imported via their native parsers |
| Worktrees | `~/.herdr/worktrees/*` | Matrix Studio project worktrees (registered in place, not moved) | Git branches & uncommitted changes untouched |
| Config, themes, keybindings | `~/.config/herdr/config.toml` (`HERDR_CONFIG_PATH`), `~/.config/herdr-app/` | `~/system/terminal-themes/` (WS-1 B5) + Studio terminal keybindings | Unknown keys logged as skipped warnings |

#### Source 2: t3code
| In t3code | On-Disk Source | In Matrix Studio | Notes / Limits |
|---|---|---|---|
| Projects & workspaces | `~/.t3/userdata/{state.sqlite,statev2.sqlite}`, repo `t3.json` | Studio projects & worktree bindings | Read-only SQLite snapshot (`node:sqlite`, `immutable=1` on copy) |
| Threads & messages | `projection_threads`, `projection_thread_messages` | `~/history/t3code/` → searchable + AI Insights + recent 30 d Studio chats | Deduped against underlying `~/.claude` / `~/.codex` by session UUID/hash |
| Settings & provider prefs | `~/.t3/userdata/settings.json` | Non-secret model/harness defaults in Studio settings | Inline tokens stripped (CI-D4) |
| Skills | `~/.t3/skills/`, `.agents/skills/` | `~/agents/skills/` (validated YAML frontmatter) | Conflict policy: Keep both / Replace / Skip |

#### Source 3: Claude Code (CLI & Claude Desktop)
| In Claude Code | On-Disk Source | In Matrix Studio | Notes / Limits |
|---|---|---|---|
| Sessions & subagents | `$CLAUDE_CONFIG_DIR/projects/<proj>/*.jsonl` (default `~/.claude/projects`), `$XDG_CONFIG_HOME/claude/projects`, Claude Desktop `local-agent-mode-sessions` & `claude-code-sessions` | `~/history/claude-code/` → AI Insights + Academy + recent 30 d Studio chats | Folds subagents; preserves full tokens/thinking/approvals for Insights; excludes internal bookkeeping from shared chat prose |
| Live running `claude` pane | Detected in Herdr/tmux/zellij process tree | **Attached live pane** (non-destructive) + optional A5 `claude --resume <id>` move | Never interrupts active turn |
| Skills, slash commands, subagents | `~/.claude/skills/`, `~/.claude/commands/`, `~/.claude/agents/`, repo `.claude/` | `~/agents/skills/` & `~/agents/custom/` | Validated frontmatter; conflict resolution in preview |
| MCP servers & settings | `~/.claude.json` (`mcpServers`), `~/.claude/settings.json` (`permissions`, `hooks`, `model`) | Matrix MCP registry + standing permission rules (filtered against MC-D1a hard denies) | Inline env secrets stripped (CI-D4); `bypassPermissions` never imported |
| `CLAUDE.md` instructions | `~/.claude/CLAUDE.md`, repo `CLAUDE.md` | Kept in place & linked in project context / Brain | Read-only reference; never overwritten |

#### Source 4: Codex CLI
| In Codex CLI | On-Disk Source | In Matrix Studio | Notes / Limits |
|---|---|---|---|
| Sessions & archived rollouts | `$CODEX_HOME/{sessions,archived_sessions}/YYYY/MM/DD/rollout-*.{jsonl,jsonl.zst,json}` (default `~/.codex`), titles in `session_index.jsonl` | `~/history/codex/` → AI Insights + Academy + recent 30 d Studio chats | Supports `.jsonl`, `.jsonl.zst` (zstd), and legacy `.json`; folds subagents |
| Live running `codex` pane | Detected in Herdr/tmux/zellij | **Attached live pane** + optional A5 `codex resume <id>` move | Non-destructive (CI-D3) |
| Skills & `AGENTS.md` | `$CODEX_HOME/skills/`, `.agents/skills/`, `AGENTS.md` | `~/agents/skills/` & project instructions | Deduplicated by content SHA-256 |
| Config & MCP servers | `$CODEX_HOME/config.toml` (`mcp_servers`, `model`, `approval_policy`) | Matrix MCP registry + non-secret model/approval prefs | `auth.json` & inline keys stripped (CI-D4); local CLI login kept working in place |

#### Source 5: Orca
| In Orca | On-Disk Source | In Matrix Studio | Notes / Limits |
|---|---|---|---|
| Workspaces & worktrees | Repo `orca.yaml`, `.worktreeinclude`, Orca state (`~/.local/share/orca/`, `~/Library/Application Support/Orca`) | Studio projects, worktrees, and setup hooks | Registered in place |
| Orca Bots (`SOUL.md`, `MEMORY.md`, schedules) | Orca bot definitions & state | **Matrix Rabbits** (`~/agents/rabbits/` via WS-6 Hatch import; schedules start OFF per Pass 9 rule) | Bot credentials stripped; user activates schedules explicitly |
| Keybindings & terminal themes | `~/.orca/keybindings.json` | Studio shortcuts & terminal settings | Conflicts reported in preview |
| Underlying agent sessions | `~/.claude`, `~/.codex`, `~/.local/share/opencode/opencode.db` | Imported through respective native parsers with deduplication | Avoids double-counting in AI Insights |

#### Source 6: Conductor
| In Conductor | On-Disk Source | In Matrix Studio | Notes / Limits |
|---|---|---|---|
| Workspaces (Git worktrees) | `~/conductor/workspaces/<repo>/<workspace>`, `~/Library/Application Support/com.conductor.app` | Studio projects & worktrees | Registered in place; dirty worktrees preserved untouched |
| Repo setup scripts & config | `conductor.json`, `.conductor/settings.toml` | Studio project setup commands & quick commands | Shell commands shown in preview & validated before execution |
| Agent sessions | Underlying `~/.claude` & `~/.codex` sessions matched by worktree `cwd` | `~/history/{claude-code,codex}/` linked to imported project | Deduped by session hash |

#### Source 7: Cursor (incl. Grok Build)
| In Cursor | On-Disk Source | In Matrix Studio | Notes / Limits |
|---|---|---|---|
| Agent transcripts | `$CURSOR_CONFIG_DIR/projects/<slug>/agent-transcripts/<id>/<id>.jsonl` + `subagents/*.jsonl` (default `~/.cursor`) | `~/history/cursor/` → searchable + AI Insights (prompts & tool calls; labeled "tokens/cost not measured by Cursor") | Reuses `hindsight` Cursor parser |
| Rules & MCP servers | `.cursor/rules/*.mdc`, `.cursorrules`, `~/.cursor/mcp.json` | `~/agents/skills/` (converted from `.mdc`) + Matrix MCP registry | Inline secrets stripped (CI-D4) |
| Keybindings (optional) | `~/Library/Application Support/Cursor/User/keybindings.json` / `~/.config/Cursor/User/` | Studio editor/shortcut bindings (best-effort allowlist) | `state.vscdb` credentials never read |

#### Source 8: OpenCode
| In OpenCode | On-Disk Source | In Matrix Studio | Notes / Limits |
|---|---|---|---|
| Sessions & messages | `$OPENCODE_DB` or `$XDG_DATA_HOME/opencode/opencode*.db` (`session`, `message`, `part`, `session_message`) + legacy `storage/**/*.json` | `~/history/opencode/` → AI Insights (full tokens + `costUsd`) + recent 30 d Studio chats | Read-only SQLite snapshot; explicitly ignores credential tables |
| Skills & config | `~/.opencode/skills/`, `.opencode/skills/`, `~/.opencode/config.json` | `~/agents/skills/` + Matrix MCP/model defaults | API keys stripped (CI-D4) |

#### Source 9: Pi (and OMP)
| In Pi / OMP | On-Disk Source | In Matrix Studio | Notes / Limits |
|---|---|---|---|
| Sessions & transcripts | `$PI_CODING_AGENT_SESSION_DIR` / `~/.pi/agent/sessions/**/*.jsonl` + `~/.omp/{agent/sessions,profiles}` | `~/history/pi/` → AI Insights (full tokens + `cost.total` + thinking) + recent 30 d Studio chats | Reuses `hindsight` Pi parser |
| Model routing & extensions | `~/.pi/agent/models.json`, `~/.pi/` skills | Matrix model/provider config (non-secret base URLs/aliases) + `~/agents/skills/` | Inline API keys stripped (CI-D4) |

#### Source 10: OpenClaw
| In OpenClaw | On-Disk Source | In Matrix Studio | Notes / Limits |
|---|---|---|---|
| Identity & memory (`SOUL.md`, `MEMORY.md`, `USER.md`, `IDENTITY.md`, `memory/YYYY-MM-DD.md`) | `$OPENCLAW_STATE_DIR/workspace/` (default `~/.openclaw/workspace`) | **Matrix Rabbit** profile (`~/system/soul.md` or new Rabbit) + **Brain / Memory** (opt-in review before writing to active memory) | Preserves daily notes in `~/brain/` |
| Skills & config | `~/.openclaw/openclaw.json` (`skills.load.extraDirs`, gateway defaults), `workspace/skills/` | `~/agents/skills/` + non-secret Rabbit routines (schedules start OFF) | Channel/provider tokens stripped (CI-D4) |
| Agent transcripts | `~/.openclaw/agents/<agentId>/agent/openclaw-agent.sqlite` (legacy `.../sessions/`) | `~/history/openclaw/` → AI Insights + recent 30 d Studio chats | Read-only SQLite copy |

#### Source 11: Antigravity (`agy`)
| In Antigravity | On-Disk Source | In Matrix Studio | Notes / Limits |
|---|---|---|---|
| Conversations & transcripts | `~/.gemini/antigravity-cli/brain/<conversation-id>/.system_generated/logs/transcript.jsonl`, `history.jsonl` | `~/history/antigravity/` → AI Insights + recent 30 d Studio chats | Redacts tool outputs/secrets before insights |
| Skills & MCP definitions | `~/.gemini/antigravity-cli/builtin/skills/`, user skills, `~/.gemini/antigravity-cli/mcp/`, `settings.json` | `~/agents/skills/` + Matrix MCP registry (server definitions only) | `antigravity-oauth-token` and `mcp_oauth_tokens.json` NEVER read or copied |
| Live `agy` pane | Detected in Herdr/tmux/zellij | **Attached live pane** (non-destructive) | Uses existing ENG-731 harness detection |

#### Source 12: Generic (Any Agent with Transcripts on Disk)
| In Generic Tool | Input Format | In Matrix Studio | Notes / Limits |
|---|---|---|---|
| Any transcript folder / file | User-picked directory or file(s): `.jsonl`, `.json`, `.md` chat logs, `.zip` exports (also covers WS-16 ChatGPT/Claude/Gemini web exports) | `~/history/generic/<source-slug>/` → normalized `{role, timestamp, text, toolCalls?}` for search, AI Insights (counts/activity/prompts), and optional Studio chats | Strict schema & size caps (64 MiB/record, 2 GiB/job); unknown fields preserved as opaque archive only, never injected into system prompt |

---

### 4.2 End-to-End Migration Journey (Frames `87.5`–`87.9`, `87.11`–`87.12`)

1. **Detect (`87.5`):** Available in First Run (right after adding/connecting a computer) and Settings › Bring your setup. User selects any connected computer (`This Mac`, `old-thinkpad`, `build-server`, etc.) or drops a generic folder. Discovery runs locally on that computer (Electron main or `matrix-node`), scanning only fixed known roots (`lstat`, skipping symlinks, depth ≤ 8, cap 20,000 entries, 2 min deadline), returning counts only — zero file bytes leave the machine during scan.
2. **Preview (`87.6`, `87.11` dark):** Shows exact counts and policies before mutating anything:
   - **Running sessions:** Lists every live Herdr/tmux/zellij pane with PID/cwd/agent; defaults to **Attach in place (non-destructive)** (CI-D3).
   - **Skills / agents / commands:** Highlights name collisions against existing Matrix skills or across imported tools with explicit resolution (`Keep both (suffix)`, `Replace`, `Skip`).
   - **Config & MCPs:** Flags every stripped inline secret (`3 inline secrets stripped — never copied in clear`). On same-desktop Electron runs, offers an unchecked-by-default opt-in: *"Transfer these 3 keys from OS Keychain into encrypted Matrix Vault"* (CI-D4). Shows any rejected unsafe rules (e.g. `bypassPermissions`, destructive wildcard allows).
   - **History & storage:** Confirms direct streaming into `~/history/<source>/` on the owner's Main computer (never R2), byte size, recent 30 days (or user-selected projects) materialized as Studio chats, older sessions searchable & one-click openable (CI-D5).
3. **Import with Progress & Per-Item Undo (`87.7`):**
   - Streams history archives in **8 MiB parts** directly to Main computer gateway (`POST /api/setup-import/jobs/...`, SHA-256 per file + resumable checkpoint, max 20 GiB/owner matching Academy ED-1).
   - Registers projects/worktrees, attaches live panes, writes validated skills/Rabbits/sanitized MCPs, and records every created/modified artifact in an `import_run_items` ledger (`import_run_id`, `item_kind`, `target_ref`, `previous_state_snapshot`, `undone_at`).
   - **Idempotent & re-runnable:** Content SHA-256 + `(source_tool, source_id)` deduplication skips already-imported sessions/skills ("Imported N, skipped M duplicates, failed K"; never reports 0 imported as success).
   - **Undo per item:** Any individual item (or whole source/run) can be undone cleanly — detaching adopted panes (never killing them), removing imported skill files/Rabbit drafts/MCP entries, or deleting the `~/history/<source>/` copy and re-running insights.
4. **Welcome Report with AI Insights & Usage (`87.8`, `87.12` dark):**
   - Gateway invokes pinned `ai-insights` locally over `~/history/` (no network, 10 min cap, single-flight per owner — reusing Academy ED-2).
   - Renders celebratory Welcome Report with plush 3D rabbit (`Done` pose, no background): total sessions across tools, active hours, peak rhythm & parallelism, estimated API value + cache hit rate (explicitly labeled API list pricing; `null`/omitted for unmeasured tools like Cursor), harness breakdown, top imported skills, top 3 actionable AI Insights findings, **"Matrix Academy skill profile seeded"** badge, and CTAs: **Open Studio with everything in place**, **Fix N MCP keys in Vault**, **Explore Matrix Academy**, and **Undo any item**.
5. **Studio Ready (`87.9`):** Opens Studio with all computers live in the sidebar, adopted live panes running untouched with `Attached · <tmux|Herdr|zellij>` chip and **Move to Matrix engine** button, imported skills active, and a dismissible banner linking back to the Welcome Report and Undo log.

---

## 5. Data Model, Contracts, Routes & CLI Parity

### 5.1 Persistence (PostgreSQL via Kysely Only — Constitution Principle I & Tech Constraints)

**Platform Postgres (`packages/platform/src/compute-nodes/` — WS-15):**
- `compute_nodes`: `id (uuid)`, `owner_id`, `display_name (1–64)`, `os`, `arch`, `footprint ('lightweight'|'full')`, `transport ('tailscale'|'ssh'|'desktop_link'|'tunnel')`, `endpoint_hint`, `ed25519_pubkey`, `pubkey_sha256`, `agent_version`, `herdr_version`, `ram_bytes`, `profile ('standard'|'low_ram'|'shell_only')`, `has_browser`, `last_seen_at`, `paired_at`, `revoked_at`, `revision`.
- `compute_node_enrollments`: `device_code_hash`, `user_code`, `pubkey`, `host_meta jsonb`, `requester_ip_prefix`, `status ('pending'|'approved'|'denied'|'delivered'|'expired')`, `expires_at`, `approved_by`, `approved_at`, `delivered_at`. (15 min TTL; single-delivery CAS.)

**Owner Postgres (`packages/gateway/src/setup-import/` — WS-16):**
- `setup_import_runs`: `id (uuid)`, `owner_id`, `computer_id`, `status ('preview'|'running'|'completed'|'partial'|'cancelled'|'failed')`, `sources jsonb`, `counts jsonb`, `insights_run_id`, `created_at`, `completed_at`, `revision`.
- `setup_import_items`: `id (uuid)`, `run_id`, `owner_id`, `source_tool`, `item_kind ('project'|'worktree'|'live_pane'|'skill'|'agent'|'mcp'|'config'|'rabbit'|'transcript_batch')`, `source_key`, `content_sha256`, `target_ref`, `status ('imported'|'skipped'|'failed'|'undone')`, `error_code`, `undo_payload jsonb (<= 16 KB)`, `undone_at`; UNIQUE `(owner_id, source_tool, item_kind, source_key, content_sha256)` for idempotency.
- `adopted_live_panes`: `id (uuid)`, `owner_id`, `computer_id`, `multiplexer ('herdr'|'tmux'|'zellij')`, `external_ref`, `socket_path`, `owner_uid`, `cwd`, `agent_kind`, `state ('attached'|'migrating'|'migrated'|'detached'|'exited')`, `herdr_terminal_id`, `created_at`, `revision`.

### 5.2 Routes & Contracts (Zod 4 in `packages/contracts/src/{compute-nodes,setup-import}/`)

Every mutating route (`POST`, `PATCH`, `PUT`, `DELETE`) enforces Hono `bodyLimit` middleware, strict Zod path/query/body schemas, `SAFE_SLUG` IDs, `resolveWithinHome` for file paths, and generic client errors (detailed logs server-side only).

| Surface | Route | Method | Auth | Body Limit | Purpose |
|---|---|---|---|---|---|
| Platform | `/api/compute-nodes/enroll/start` | `POST` | Public (rate-limited 10/min/IP) | 8 KiB | Start pairing; returns `deviceCode`, `userCode`, `qrUri`, 15 min TTL |
| Platform | `/api/compute-nodes/enroll/poll` | `POST` | `deviceCode` (constant-time hash) | 4 KiB | Single-delivery CAS poll returning signed node certificate/config |
| Platform | `/api/auth/compute-enrollments/lookup` | `POST` | Clerk Owner Bearer | 4 KiB | Fetch pending node metadata + fingerprint by `userCode` |
| Platform | `/api/auth/compute-enrollments/approve` | `POST` | Clerk Owner Bearer / Mobile Face ID (`mobile_action`) | 4 KiB | Human-only approval; creates `compute_nodes` row |
| Platform | `/api/auth/compute-enrollments/deny` | `POST` | Clerk Owner Bearer + CSRF | 4 KiB | Human-only denial; poll returns `denied` |
| Platform | `/api/compute-nodes/heartbeat` | `POST` | Node Ed25519 signed header + `x-matrix-node-id` | 16 KiB | 60 s idle / 15 s active liveness + CJ-1 capacity summary |
| Platform | `/api/auth/compute-nodes` | `GET` | Clerk Owner Bearer | — | List owner's compute nodes (merged into WS-3 `/api/auth/computers` v2) |
| Platform | `/api/auth/compute-nodes/:nodeId` | `PATCH`, `DELETE` | Clerk Owner Bearer | 4 KiB | Rename/configure or revoke node (DELETE requires confirm name + revokes key immediately) |
| Gateway | `/api/setup-import/scan` | `POST` | Exact Owner | 8 KiB | Trigger bounded local/remote scan across selected computer(s) |
| Gateway | `/api/setup-import/runs` | `POST`, `GET` | Exact Owner | 64 KiB | Create preview/import run or list prior runs |
| Gateway | `/api/setup-import/runs/:runId/parts` | `POST` | Exact Owner | 8 MiB + header | Stream 8 MiB history archive part directly to `$MATRIX_HOME/.cache/imports/` (never R2) |
| Gateway | `/api/setup-import/runs/:runId/apply` | `POST` | Exact Owner | 32 KiB | Execute previewed import with conflict choices & optional Vault handoff |
| Gateway | `/api/setup-import/runs/:runId/items/:itemId/undo` | `POST` | Exact Owner | 4 KiB | Idempotent per-item undo (revision-guarded transaction) |
| Gateway | `/api/setup-import/runs/:runId/welcome-report` | `GET` | Exact Owner | — | Fetch AI Insights Welcome Report (`Report` v1 + imported counts) |
| Gateway | `/api/terminal/adopted/:paneId/move` | `POST` | Exact Owner | 4 KiB | Trigger WS-1 A5 idle-fenced migration from attached tmux/zellij/Herdr pane into Matrix `herdr-core` |
| Gateway | `/api/terminal/adopted/:paneId` | `DELETE` | Exact Owner | 4 KiB | Detach adopted pane cleanly (never kills external process) |
| Gateway | `/ws/setup-import/:runId` | `GET` (WS) | Owner (registered in `WS_QUERY_TOKEN_PATHS`) | 64 KiB frame | Live import progress, checkpoint, and insights completion events |

### 5.3 CLI Parity (`packages/sync-client` — WS-2)

- `matrix join [--pair CODE] [--qr] [--full] [--browser] [--tailscale] [--user] [--dry-run] [--tarball-file PATH]`
- `matrix join ssh://[USER@]HOST[:PORT] [--yes] [--full]` (remote SSH bootstrap with preview)
- `matrix node status|health|capacity|update|rollback|disconnect`
- `matrix node tailscale on|off|status`
- `matrix node power --keep-awake-ac on|off`
- `matrix computers ls|check|rm <name>` (health probe across fleet, Rex `hosts check` parity)
- `matrix import scan [--computer <id>] [--json]`
- `matrix import preview [--source <tool>...] [--computer <id>] [--json]`
- `matrix import apply [--run <id>] [--attach-live] [--recent-days 30]`
- `matrix import undo <runId> [--item <itemId>]`
- `matrix import report [<runId>]` (prints Welcome AI Insights summary in terminal)

---

## 6. Security Architecture (Constitution Principle VIII — NON-NEGOTIABLE)

### 6.1 Auth Matrix

| Principal | Allowed | Denied (403 / 404) |
|---|---|---|
| **Anonymous (unauthenticated)** | `POST /api/compute-nodes/enroll/start` (strict IP rate limit 10/min), `POST /api/compute-nodes/enroll/poll` (valid `deviceCode` only) | All owner, gateway, import, Vault, and fleet routes |
| **Paired Compute Node (Ed25519 signature)** | `POST /api/compute-nodes/heartbeat`, `DELETE /api/compute-nodes/self`, receive owner-authorized sessions over Tailscale/SSH | Reading/writing other nodes, approving enrollments, reading Matrix Vault secrets, modifying platform billing |
| **Owner (Clerk session / trusted Desktop / Mobile Face ID)** | Enrollment lookup/approve/deny, node management, setup scan/preview/apply/undo, Vault opt-in handoff, live-pane attach/move/detach | Cross-owner resources (404 on unknown IDs, never leaks existence) |
| **Org Admin / Collaborators / Agents** | Read-only computer health where already permitted by WS-3/WS-4 | **Cannot** pair/remove personal compute nodes, approve enrollments, trigger local machine scans, access raw `~/history/`, or perform Keychain → Vault handoff |

### 6.2 Pairing Auth & Device Policy
- Device codes have ≥40 bits entropy (`XXXX-XXXX` human code backed by 256-bit `deviceCode` token hashed with SHA-256 at rest), 15 min TTL, single-delivery CAS (`delivered_at IS NULL`), and constant-time comparison (`timingSafeEqual`).
- Every node generates its own Ed25519 keypair (`0600`, `{ flag: 'wx' }`). Subsequent heartbeats and SSH/Tailscale handshakes verify domain-separated signatures (`["matrix-compute-node-v1", ownerId, nodeId, revision, nonce]`). SSH connections strictly verify pinned `known_hosts` SHA-256 fingerprints — `StrictHostKeyChecking=no` is banned.
- **Enterprise Device Policy:** Before enabling Tailscale, pairing, or remote listeners, `matrix-node` checks root-owned, non-symlink policy files (`/etc/matrix/device-policy.json`, `/Library/Application Support/Matrix/device-policy.json`, or macOS MDM forced profile). An invalid or user-writable policy fails closed and disables all remote listeners.

### 6.3 No Secrets in Clear (CI-D4)
- **Scanner & redactor:** Before any MCP server definition, config file, or transcript leaves the source computer (or enters Postgres/Insights), the shared secret scanner strips: `API_KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `PRIVATE_KEY`, `ACCESS_KEY`, `sk-*`/`sk-ant-*`/`pk-*`, GitHub `gh*`/`github_pat_*`, Slack `xox*`, AWS `AKIA*`, JWTs, PEM blocks, `Authorization: Bearer/Basic`, and credential files (`.env*`, `auth.json`, `credentials.json`, `antigravity-oauth-token`, `mcp_oauth_tokens.json`, `id_ed25519`, `*.pem`, `*.p12`).
- **Storage boundary:** History transcripts stream strictly to the owner's Main computer (`~/history/<source>/`) over authenticated HTTPS/Tailscale — **never** to R2, platform servers, or PostHog.
- **Optional same-desktop OS-Keychain → Matrix Vault handoff:** Available **only** when source and target run on the same Electron desktop (`desktop/src/main/`), requires explicit per-secret checkbox + human confirmation, encrypts via OS `safeStorage` (refuses Linux `basic_text` fallback per 2716 D4), and writes straight into the owner's encrypted Matrix Vault. Renderer processes never receive plaintext secrets.

### 6.4 Imported Config Validation
- Every imported skill (`SKILL.md`), Rabbit (`SOUL.md`), MCP definition, keybinding, and permission rule passes strict Zod 4 validation before writing:
  - **MCP servers:** Stdio `command` + `args` and remote `url` are validated (remote URLs checked against SSRF ranges; stdio commands are registered in **disabled / needs-approval** state if they reference binaries outside standard PATH or pass shell-eval flags like `sh -c`).
  - **Permission / allow rules:** Mapped onto MC-D1 structured command kinds only; **hard denies (MC-D1a)** — push to protected branches, merge, force-push, deploy/publish, wildcard kill, secrets, spending, and `bypassPermissions` — are **always rejected** and reported in Preview.
  - **Skills & themes:** Parsed with strict byte/depth caps (1 MiB/file, max 200 files, no XML entity expansion, no external `config-file` includes, `lstat` skips symlinks, writes resolved via `resolveWithinHome`).
  - **Schedules / Bots (Orca/OpenClaw):** Always imported with schedules **OFF** until the owner enables them.

### 6.5 Running-Session Adoption Without Privilege Escalation (CI-D3)
- `matrix-node` runs strictly as the invoking unprivileged user (refuses `uid === 0` unless `--allow-root` in root-only containers, never `setuid`, never invokes `sudo`).
- Before attaching to an external Herdr, tmux, or zellij socket:
  1. `lstat()` verifies the socket is a genuine Unix socket owned by `process.getuid()` with permissions `<= 0600` (not group/world writable, not a symlink).
  2. Connects and verifies peer credentials (`SO_PEERCRED` on Linux / `LOCAL_PEERCRED` on macOS) match `process.getuid()`. Any mismatch is refused with `uid_mismatch`.
  3. Exposes only an allowlisted data-plane proxy (`list`, `read`, `attach`, `input`, `resize`, `detach`); **never** sends `kill-server`, `kill-session`, or destructive control commands during attach or undo.
  4. Moving a live pane into Matrix `herdr-core` invokes the existing WS-1 A5 9-step idle-fenced protocol (checks idle, fences input ≤2 s, captures scrollback sanitized of dangerous escapes, spawns resume command, releases input; aborts safely back to original pane on any race).

---

## 7. Resource Limits & Integration Wiring

### 7.1 Resource Limits
- **Compute node enrollments:** Rate limit 10/min/IP; 15 min TTL; hourly expired-row sweeper; max 20 pending enrollments/owner.
- **Compute node heartbeats & fleet:** Unlimited free compute nodes per account (CI-D2), rate-limited to 1 heartbeat / 10 s per node; WS-3 sidebar keeps ≤10 live event sockets (LRU) and polls summaries every 30 s for the rest (existing 2781 §9 cap).
- **Import staging & history:** Max 2 concurrent active import runs per owner; 8 MiB upload parts; 64 MiB max single JSONL record; 2 GiB max single export zip; 20 GiB total `~/history/` cap per owner (matching Academy ED-1); 24 h staging TTL with hourly symlink-safe `lstat` sweeper (timer cleared on shutdown).
- **AI Insights Welcome Report:** Single-flight per owner, 10 min hard timeout, zero outbound network, bounded RSS (< 512 MiB).
- **In-memory registries:** Every scan catalog, WebSocket subscriber map, and live-pane proxy registry is size-capped with TTL eviction and explicit shutdown drain.

### 7.2 Integration Wiring
1. **Gateway startup (`packages/gateway/src/startup/setup-import.ts`):** Registers `/api/setup-import/*`, `/ws/setup-import/:runId` (in `WS_QUERY_TOKEN_PATHS`), and the 24 h staging sweeper; fails closed (503) if owner Postgres is absent. Invokes Academy's AI Insights runner (`specs/2796-education` ED-2) directly so Welcome Report and Academy share one `~/history/.insights/` artifact.
2. **Platform (`packages/platform/src/compute-nodes/`):** Mounts enrollment + heartbeat routes under existing auth/rate-limit middleware and merges active `compute_nodes` into `/api/auth/computers` (gated behind `X-Matrix-Client-Capabilities: computer-list-v2` per 2781 §5).
3. **WS-1 & WS-3:** `matrix-node` speaks the existing `herdr-core` protocol (`packages/herdr-core-client`) and publishes `CJ-1` capacity telemetry into WS-3 `studio.computerSummary` + WS-15 `GET /api/system/capacity`, which WS-4 `PlacementService` consumes with zero contract forks. Adopted live panes register in WS-1's terminal registry with `engine: "adopted_tmux" | "adopted_zellij" | "adopted_herdr"` and call WS-1 A5 on **Move to Matrix engine**.
4. **UI (`packages/ui/src/{compute-onboarding,setup-import}/`):** Mounted via single-line additive registrations in WS-3 first-run & Computers sidebar (`+`), WS-15 Settings (`Computers` & `Bring your setup`), WS-9 Canvas built-in, and WS-17 Mobile `M19`.

---

## 8. Failure Modes (Every Failure Has a Plain Message & Fix)

| Area | Failure Scenario | Plain User Message | Concrete Fix / Recovery |
|---|---|---|---|
| **Install** | Unsupported CPU arch (e.g. `armv6` Pi Zero 1, `i386`) or old glibc for `herdr-core` | "`matrix-node` needs `x86_64`, `arm64`, or `armv7`; `herdr-core` needs glibc ≥ 2.26 or musl. Nothing was changed." | Static musl `matrix-node` runs on old Linux & `armv7` Pi with zero glibc requirement; if `herdr-core` isn't available on the arch, prints exact compatibility note. |
| **Install** | Missing `tar` or `gzip` in minimal image | "Install needs `tar` and `gzip`, which aren't installed. Nothing was changed." | Prints exact distro install command (`apt/dnf/apk install -y tar gzip`). |
| **Install** | Read-only `/usr` (Silverblue / CoreOS / SteamOS) or no `sudo` | "Installed cleanly into `~/.local/bin` without sudo." | If `~/.local/bin` not on PATH, prints 1-line shell profile export + Verify button. |
| **Install** | Machine has < 512 MB RAM | "This machine has 384 MB RAM; Matrix Compute Node needs at least 512 MB. Nothing was installed." | Suggests using a 1 GB+ machine or free cloud computer. |
| **Install** | Low RAM (1–3.9 GB, e.g. Raspberry Pi) | "2 GB RAM detected — Browser Use skipped; Compute Node enabled in Low-RAM profile (max 1 agent)." | Offers "Route browser to Main computer" or "Keep terminal-only". |
| **Pairing** | Behind NAT without Tailscale (`87.4`, `M19.4`) | "Can't reach `old-thinkpad` from outside your network — your router blocks SSH and Tailscale is off." | One-line fix `matrix node tailscale on` + Copy + Retry on LAN. |
| **Pairing** | Device code expired (15 min) or denied | "Pairing code expired — run `matrix join --qr` again for a fresh code." | Fresh code generated; old code invalidated permanently. |
| **Pairing** | SSH host key mismatch | "Host key for `build-server` changed. Connection refused for safety." | Shows old vs new SHA-256 fingerprint; never bypasses `StrictHostKeyChecking`. |
| **Pairing** | Blocked by enterprise device policy | "Remote access is disabled by `<org>` device policy on this machine." | Shows policy path and admin contact; `matrix node device-policy` inspects it. |
| **Runtime** | Laptop lid closed / sleep (`87.4`) | "`old-thinkpad` went to sleep 14 min ago. Queued jobs are held; nothing was lost." | Offers "Move queued jobs to Main computer" + `matrix node power --keep-awake-ac on`. |
| **Runtime** | WSL2 idle shutdown | "Windows paused WSL2 while idle." | Offers `/etc/wsl.conf` systemd keep-alive guide + auto-reconnect on next start. |
| **Import** | External tmux/Herdr pane exits mid-attach | "Pane `fix-billing` exited before attach finished." | Automatically falls back to importing its finished transcript; never errors fatally. |
| **Import** | Live pane owned by another UID / root | "Skipped pane `root:0` — Matrix only attaches sessions owned by your user account." | Explains non-root security boundary; unaffected panes continue. |
| **Import** | Inline secrets found in MCP/config | "3 inline secrets were stripped and never copied in clear." | Lists affected MCPs with 1-click "Paste into Matrix Vault" (or same-desktop Keychain opt-in). |
| **Import** | Corrupt lines / unsupported format in transcript | "Imported 1,968 sessions; skipped 2 corrupt lines in Cursor log (view details)." | Partial-success summary with Retry failed only; never shows 0 imported as success. |
| **Import** | Upload interrupted / disk full on Main computer | "Import paused at 62% — Main computer is low on disk (or connection dropped)." | Resumes from SHA-256 checkpoint once space/network returns (`import_disk_full`). |
| **Import** | AI Insights timed out (>10 min) or < 10 sessions | "Your setup is imported! Welcome insights couldn't finish yet (or need 10+ sessions)." | Studio opens normally with everything imported; offers "Retry insights" button. |
| **Import** | Undo after live pane already migrated | "Pane `ws-perf` was moved to Matrix engine — Undo detaches without killing it." | Offers safe detach or keep; other run items still undo cleanly. |

---

## 9. Acceptance Matrix per Surface

Every required lane must execute real assertions against production paths (no silent skips, no local replicas — Constitution Principle IX & `docs/dev/testing-effectiveness.md`).

| Journey | Web Desktop | Web Canvas | Electron Desktop | Web Mobile | Native Mobile |
|---|---|---|---|---|---|
| **CI-A Add any machine (compute node)** — Pre-flight (`--dry-run`, `--user`, low-RAM, read-only `/usr`), pairing code/QR, Ed25519 proof, 5 health checks, appears in sidebar (`87.1`–`87.2`) | e2e `compute-pair-web` (fake node) | e2e (Computers surface) | Electron lane + real local `herdr-core` | M19.1–M19.3 code entry + approve | M19.1–M19.3 camera QR scan + Face ID approve |
| **CI-B Capacity & failure recovery** — 15 s `CJ-1` capacity stream feeds Mission Control placement (20% rule); NAT/sleep/low-RAM failures render plain message + fix (`87.3`–`87.4`) | e2e `compute-capacity-failures` | e2e | Electron lane | M19.4 NAT/offline fix | M19.4 NAT/offline fix + push on critical pressure |
| **CI-C Update & remove** — Live update preserves running `herdr-core` session; Remove requires typed name, revokes key immediately, leaves local files untouched (`87.3`) | integration `compute-lifecycle` + e2e | e2e | Electron lane | Remove w/ confirm in M12.4 | Remove w/ Face ID in M12.4 |
| **CI-D Bring your setup (detect → preview → import → undo)** — Multi-tool detection, conflict policy, secret stripping (zero plaintext in DB/network), optional same-desktop Keychain→Vault, streaming to `~/history/` (never R2), idempotent re-run, per-item Undo (`87.5`–`87.7`) | e2e `setup-import-web` (remote node + generic drop) | e2e | Electron lane (real local fixtures + `safeStorage` Vault test) | Read-only status ("Import from a computer", matching WS-16 §13) | Read-only status ("Import from a computer") |
| **CI-E Live running-pane adoption** — Attach live tmux/Herdr pane under same UID without killing process; refuse foreign UID; one-click Move to Matrix engine via WS-1 A5 (`87.6`, `87.9`) | e2e `live-pane-adopt` | e2e | Electron lane (real tmux/Herdr fixture) | Observe attached pane via M3 | Observe attached pane via M3 |
| **CI-F Welcome AI Insights report & Academy seed** — Local `ai-insights` computes Welcome Report over `~/history/` with zero network, seeds Academy profile (`87.8`, `87.12` dark) | e2e `welcome-insights-report` | e2e | Electron lane | View Welcome summary card | View Welcome summary card |

---

## 10. Owning Workstreams & Documentation Deliverable

| Workstream | Owns |
|---|---|
| **WS-1 (Terminal Engine · 2772)** | `crates/matrix-node` Rust live-pane proxy (`live_adopt.rs`: same-UID `adopted_herdr` / `adopted_tmux` / `adopted_zellij`), `POST /api/terminal/adopted/:paneId/move` wiring into A5 idle-fenced migration, `herdr-core` live handover on `matrix-node` update, Herdr/Orca/Cursor theme/keybinding reuse of B5 parsers. |
| **WS-2 (Client SDK & CLI · 2773)** | `crates/matrix-node` Rust binary build/release workflow (`.github/workflows/matrix-node-release.yml`: macOS `arm64`/`x86_64`, Linux `x86_64`/`arm64`/`armv7` musl, signing & update channels), `install.sh` (`get.matrix-os.com`) with zero-mutation pre-flight & `--user`/`--dry-run`/`--tarball-file`, `matrix join` (incl. `--qr`, `ssh://`), `matrix node *`, `matrix computers check|rm`, `matrix import scan|preview|apply|undo|report`, SDK namespaces `client.computeNodes.*` & `client.setupImport.*`. (`matrix-sync-agent` noted as a later Rust candidate; gateway/kernel/shell stay TypeScript.) |
| **WS-3 (Studio Shell · 2781)** | Frames `87.1`–`87.4`, `87.9`–`87.10` (`Add a computer` wizard, live 5-check pairing UI, mixed fleet capacity/power rows, failure fix cards, adopted-pane header chip + Move button), merging compute nodes into `StudioComputerId` store & fleet health. |
| **WS-15 (Lifecycle, Billing & Platform · 2792)** | Platform `compute_nodes` + `compute_node_enrollments` tables & routes (unlimited free compute nodes CI-D2, keeping 2707's 3-host cap for `--full` Cloudflare gateways), device approval metadata & Deny, `GET /api/system/capacity` ingestion of compute-node `CJ-1` samples, encrypted Matrix Vault same-desktop Keychain handoff endpoint, Settings › Computers & Bring your setup nav entries. |
| **WS-16 (Launch, Growth & Import · 2793)** | Frames `87.5`–`87.8`, `87.11`–`87.12` (`Bring your setup` detector, Preview with secret guard & conflict UI, streaming owner-computer import into `~/history/<source>/`, `setup_import_runs` / `setup_import_items` idempotent undo ledger, parsers for all 12 sources, local `ai-insights` Welcome Report & Academy seed handoff). |
| **WS-17 (Mobile · 2794)** | Band `82 · Mobile · M19` (`M19.1`–`M19.5`: camera QR scanner for `matrix join --qr`, manual 8-char code, Face ID approve/deny, live health checks, NAT/offline error recovery). |
| **`site-docs` (`FinnaAI/matrix-os-site`, Constitution §Workflow)** | Separate docs PR adding `/docs/compute/add-any-machine` (OS support matrix, Linux/macOS/WSL/Pi guides, behind-NAT Tailscale/SSH, troubleshooting) and `/docs/migrate/*` guides (one page per source using §4.1 mapping tables: Herdr, t3code, Claude Code, Codex CLI, Orca, Conductor, Cursor, OpenCode, Pi, OpenClaw, Antigravity, Generic). |

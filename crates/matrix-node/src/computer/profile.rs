//! Opt-in to the Linux computer runtime and supervise it beside heartbeats.

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::keep::{self, Event, Outcome, StopWhy};
use super::{bundle, launch, runtime, Binding, Epoch, State};
use crate::cli::{print, Context};
use crate::env::{process_env, EnvLookup};
use crate::error::{Error, Result};
use crate::fsutil;
use crate::host::{self, Collected, HostRecord};
use crate::log::{Level, Logger};
use crate::node::NodeRecord;
use crate::paths::NodePaths;
use crate::policy::{self, Action};

const CHECK_EVERY: Duration = Duration::from_millis(250);
const MIN_RAM: u64 = 4_000_000_000;
const MIN_DISK: u64 = 2_000_000_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Authority {
    owner_id: String,
    machine_id: String,
    revision: u64,
    runtime_slot: String,
    host_epoch: u64,
}

impl Authority {
    fn current(paths: &NodePaths, env: EnvLookup<'_>) -> Option<Self> {
        policy::load(env).check(Action::RemoteAccess).ok()?;
        let node = NodeRecord::load(paths).ok().flatten()?;
        let grant = HostRecord::load(paths).grant?;
        if node.owner_id.starts_with("local-") || !(1..=i32::MAX as u64).contains(&node.revision) {
            return None;
        }
        Some(Self {
            owner_id: node.owner_id,
            machine_id: node.node_id,
            revision: node.revision,
            runtime_slot: grant.runtime_slot,
            host_epoch: grant.host_epoch,
        })
    }

    fn matches(&self, binding: &Binding) -> bool {
        binding.state == State::Off
            && binding.owner_id.as_ref() == Some(&self.owner_id)
            && binding.machine_id.as_ref() == Some(&self.machine_id)
            && binding.revision == Some(self.revision)
            && binding.runtime_slot.as_ref() == Some(&self.runtime_slot)
            && binding.host_epoch == Some(self.host_epoch)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Enabled {
    authority: Authority,
    request: u64,
}

impl Enabled {
    fn path(paths: &NodePaths) -> PathBuf {
        paths.config_dir.join("computer-enabled.json")
    }

    fn load(paths: &NodePaths) -> Option<Self> {
        let bytes = fsutil::read_private_file(&Self::path(paths), 4096).ok().flatten()?;
        serde_json::from_slice(&bytes).ok()
    }

    fn save(paths: &NodePaths, authority: Authority) -> Result<()> {
        let mut nonce = [0; 8];
        getrandom::fill(&mut nonce)
            .map_err(|err| Error::local(format!("Could not record approval: {err}")))?;
        let record = Self { authority, request: u64::from_le_bytes(nonce) };
        let bytes = serde_json::to_vec(&record).map_err(|err| Error::local(err.to_string()))?;
        fsutil::write_private_atomic(&Self::path(paths), &bytes)
    }
}

fn target() -> Result<&'static str> {
    bundle::target_key(std::env::consts::OS, std::env::consts::ARCH).ok_or_else(|| {
        Error::local(
            "The computer runtime supports Linux x86-64 and arm64. This machine can remain a compute node.",
        )
    })
}

fn account_home() -> Result<PathBuf> {
    let uid = crate::privilege::current_uid();
    if uid == 0 {
        return Err(Error::local("Run the computer runtime from your own account, without root."));
    }
    let home = crate::harness_home::account_home(uid);
    crate::harness_home::checked_home(home.as_deref(), uid)
        .map_err(|_| Error::local("The computer runtime needs a home directory owned by this account."))
}

fn require_grant(paths: &NodePaths, env: EnvLookup<'_>) -> Result<Authority> {
    match host::collect(paths)? {
        Collected::Granted(_) => Authority::current(paths, env)
            .ok_or_else(|| Error::local("This machine no longer has a current full-computer grant.")),
        Collected::Unknown(reason) => {
            Err(Error::remote(format!("Could not verify the host grant: {reason}.")))
        }
        _ => Err(Error::local("Run `matrix-node host request` and approve this computer in Matrix first.")),
    }
}

pub(crate) fn enable(
    ctx: &Context<'_, '_>,
    yes: bool,
    input: &mut dyn BufRead,
    interactive: bool,
    out: &mut dyn Write,
) -> Result<()> {
    let target = target()?;
    policy::load(ctx.env).check(Action::RemoteAccess)?;
    if NodeRecord::load(&ctx.paths)?.is_none() {
        return Err(Error::local("Pair this machine first with `matrix-node pair`."));
    }
    print(out, "This enables the local Matrix computer runtime. It can download Node.js and the signed gateway bundle, and runs as your account.\n")?;
    if !yes {
        if !interactive {
            return Err(Error::local("Run `matrix-node computer on --yes` to confirm without being asked."));
        }
        print(out, "Continue? [y/N] ")?;
        let mut answer = String::new();
        let _ = input.read_line(&mut answer);
        if !matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes") {
            return print(out, "Cancelled.\n");
        }
    }

    let authority = require_grant(&ctx.paths, ctx.env)?;
    let current = super::server::read_status(&ctx.paths);
    if current.as_ref().is_some_and(|binding| matches!(binding.state, State::Ready | State::Starting))
        && Enabled::load(&ctx.paths).is_some_and(|enabled| enabled.authority == authority)
    {
        return print(out, "The computer runtime is already enabled.\n");
    }

    let account = account_home()?;
    if crate::hostinfo::total_ram_bytes() < MIN_RAM {
        return Err(Error::local(
            "The computer runtime needs at least 4 GB of RAM. This machine can remain a compute node.",
        ));
    }
    let home = launch::gateway_home(&account);
    let runtime_dir = runtime::default_dir(ctx.env)?;
    let bundle_root = bundle::default_root(ctx.env)?;
    if [&home, &runtime_dir, &bundle_root]
        .into_iter()
        .any(|dir| crate::hostinfo::disk_free_bytes(dir) < MIN_DISK)
    {
        return Err(Error::local("The computer runtime needs at least 2 GB of free disk space."));
    }
    launch::prepare_home(&home, crate::privilege::current_uid())?;
    let pin =
        runtime::pin().ok_or_else(|| Error::local("There is no pinned Node.js runtime for this machine."))?;
    let have_runtime = runtime::Runtime::load(&ctx.paths)
        .is_some_and(|runtime| runtime.version == pin.version && runtime.verify().is_ok());
    let installed = bundle::Installed::load(&ctx.paths).current;
    let have_bundle =
        installed.as_ref().is_some_and(|bundle| bundle.target == target && bundle.verify().is_ok());
    if !have_bundle {
        let key = crate::updater::release_key().ok_or_else(|| {
            Error::local("Install an official matrix-node build to verify the gateway bundle.")
        })?;
        let client = crate::http::PlatformClient::with_timeout(
            &crate::updater::release_base(ctx.env)?,
            Duration::from_secs(30),
        );
        let channel = ctx.config.channel;
        let offer = bundle::offered(
            &client,
            channel,
            &key,
            target,
            installed.as_ref().map(|bundle| bundle.version.as_str()),
        )?
        .ok_or_else(|| Error::remote("The release channel has no usable gateway bundle for this machine."))?;
        bundle::install(&ctx.paths, &client, channel, &offer, &bundle_root)?;
    }
    if !have_runtime {
        runtime::fetch(&ctx.paths, &pin, &runtime_dir)?;
    }
    // Installation may have taken a while. Never carry the opt-in over to a
    // different owner, pairing or slot.
    let current = if have_runtime && have_bundle {
        Authority::current(&ctx.paths, ctx.env)
    } else {
        Some(require_grant(&ctx.paths, ctx.env)?)
    };
    if current.as_ref() != Some(&authority) {
        return Err(Error::local("The full-computer grant changed during setup. Confirm it and try again."));
    }
    Enabled::save(&ctx.paths, authority)?;
    let text = if crate::daemon::is_running(&ctx.paths)? {
        "Computer runtime enabled. Check its progress with `matrix-node computer`.\n"
    } else {
        "Computer runtime enabled. Start the node with `matrix-node start` or `matrix-node run`.\n"
    };
    print(out, text)
}

pub(crate) fn disable(paths: &NodePaths, out: &mut dyn Write) -> Result<()> {
    fsutil::remove_file_if_exists(&Enabled::path(paths))?;
    print(out, "Computer runtime disabled. A running gateway will drain and stop.\n")
}

pub(crate) fn uninstall(paths: &NodePaths) -> Result<Option<Vec<String>>> {
    let installed = bundle::Installed::load(paths);
    if installed == bundle::Installed::default()
        && runtime::Runtime::load(paths).is_none()
        && !fsutil::regular_file_exists(&Enabled::path(paths))?
    {
        return Ok(None);
    }
    let Some(_stopped) = crate::daemon::try_lock(paths)? else {
        return Err(Error::local("Stop the running node before uninstalling its computer runtime."));
    };
    fsutil::remove_file_if_exists(&Enabled::path(paths))?;
    let mut notes = runtime::uninstall(paths)?;
    notes.extend(bundle::uninstall(paths)?);
    Ok(Some(notes))
}

fn installed_launch(
    paths: &NodePaths,
    authority: &Authority,
    epoch: u64,
    account: PathBuf,
) -> Result<launch::Launch> {
    let target = target()?;
    let runtime =
        runtime::Runtime::load(paths).filter(|runtime| runtime.version == runtime::VERSION).ok_or_else(
            || Error::local("The pinned Node.js runtime is missing. Run `matrix-node computer on`."),
        )?;
    let bundle =
        bundle::Installed::load(paths).current.filter(|bundle| bundle.target == target).ok_or_else(|| {
            Error::local("The signed gateway bundle is missing. Run `matrix-node computer on`.")
        })?;
    runtime.verify()?;
    bundle.verify()?;
    let mut identity = serde_json::to_value(authority).map_err(|err| Error::local(err.to_string()))?;
    identity["connectionEpoch"] = json!(epoch);
    let data_root = |dir: &Path| -> PathBuf {
        dir.ancestors()
            .find(|path| path.ends_with("matrix-node/computer"))
            .and_then(Path::parent)
            .unwrap_or(dir)
            .to_path_buf()
    };
    let mut exclude =
        [&paths.config_dir, &paths.state_dir, &data_root(&runtime.dir), &data_root(&bundle.dir)]
            .into_iter()
            .map(|path| path.canonicalize().map_err(|err| Error::io("resolve", path, err)))
            .collect::<Result<Vec<_>>>()?;
    exclude.sort();
    exclude.dedup();
    Ok(launch::Launch {
        program: runtime.node(),
        args: vec![bundle.entry().into_os_string()],
        home: launch::gateway_home(&account),
        account_home: account.clone(),
        identity,
        harness_homes: crate::harness_home::gateway_env(paths),
        files_root: Some(account),
        files_exclude: exclude,
        inherited: launch::inheritable(
            std::env::vars_os()
                .filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?))),
        ),
    })
}

#[derive(Clone, Default)]
pub(crate) struct Live(Arc<Mutex<Option<Binding>>>);

impl Live {
    fn set(&self, binding: Option<Binding>) {
        *self.0.lock().unwrap_or_else(|err| err.into_inner()) = binding;
    }

    pub(crate) fn status(&self, paths: &NodePaths, env: EnvLookup<'_>) -> Binding {
        let disk = super::status(paths, env, Epoch::Settle);
        let live = self.0.lock().unwrap_or_else(|err| err.into_inner());
        live.as_ref()
            .filter(|binding| {
                disk.state == State::Off
                    && binding.owner_id == disk.owner_id
                    && binding.machine_id == disk.machine_id
                    && binding.revision == disk.revision
                    && binding.runtime_slot == disk.runtime_slot
                    && binding.host_epoch == disk.host_epoch
                    && binding.connection_epoch == disk.connection_epoch
            })
            .cloned()
            .unwrap_or(disk)
    }
}

pub(crate) struct Worker {
    shutdown: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Worker {
    pub(crate) fn start(paths: NodePaths, live: Live) -> Result<Option<Self>> {
        if target().is_err() {
            return Ok(None);
        }
        let shutdown = Arc::new(AtomicBool::new(false));
        let stopping = Arc::clone(&shutdown);
        let thread = std::thread::Builder::new()
            .name("computer-runtime".into())
            .spawn(move || {
                let stop = || stopping.load(Ordering::Acquire) || crate::daemon::shutdown_requested();
                let mut stderr = std::io::stderr();
                let level = process_env("MATRIX_NODE_LOG").map_or(Level::Info, |s| Level::parse(Some(&s)));
                let logger = Logger::new(level, &mut stderr);
                supervise(
                    &paths,
                    &process_env,
                    &live,
                    &stop,
                    |paths, authority, epoch| {
                        // Only the gateway can prove an offline linked
                        // binding is committed. Until it hands that evidence
                        // to the node, require a fresh grant before spawn.
                        if &require_grant(paths, &process_env)? != authority {
                            return Err(Error::local("The full-computer grant changed before launch."));
                        }
                        installed_launch(paths, authority, epoch, account_home()?)
                    },
                    &keep::Policy::default(),
                    &logger,
                );
            })
            .map_err(|err| Error::local(format!("Could not start the computer runtime supervisor: {err}")))?;
        Ok(Some(Self { shutdown, thread: Some(thread) }))
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            thread.thread().unpark();
            let _ = thread.join();
        }
    }
}

fn supervise(
    paths: &NodePaths,
    env: EnvLookup<'_>,
    live: &Live,
    shutdown: &dyn Fn() -> bool,
    launch_plan: impl Fn(&NodePaths, &Authority, u64) -> Result<launch::Launch>,
    policy: &keep::Policy,
    logger: &Logger<'_>,
) {
    let mut attempted = None;
    while !shutdown() {
        let enabled = Enabled::load(paths);
        let request_removed = enabled.is_none();
        if enabled != attempted {
            live.set(None);
        }
        if let Some(enabled) = enabled.filter(|enabled| {
            Some(enabled) != attempted.as_ref()
                && Authority::current(paths, env).as_ref() == Some(&enabled.authority)
        }) {
            let stop = || {
                if shutdown() || Authority::current(paths, env).as_ref() != Some(&enabled.authority) {
                    Some(StopWhy::Shutdown)
                } else if Enabled::load(paths).as_ref() != Some(&enabled) {
                    Some(StopWhy::Owner)
                } else {
                    None
                }
            };
            let plan = &mut || {
                let mut binding = super::status(paths, env, Epoch::Peek);
                if !enabled.authority.matches(&binding) {
                    return Err(Error::local("The full-computer grant changed before launch."));
                }
                let epoch = super::new_launch_epoch(paths, &binding)?;
                binding.connection_epoch = Some(epoch);
                binding.state = State::Starting;
                live.set(Some(binding));
                launch_plan(paths, &enabled.authority, epoch)
            };
            let outcome = keep::keep_running(plan, policy, &stop, &mut |event| {
                let state = match event {
                    Event::Ready { .. } => State::Ready,
                    Event::Draining | Event::Drained(_) => State::Draining,
                    _ => State::Starting,
                };
                update_state(live, state);
            });
            match outcome {
                Outcome::Stopped => live.set(None),
                failure => {
                    logger.warn("computer_runtime_failed", &[("reason", json!(format!("{failure:?}")))]);
                    update_state(live, State::Failing);
                }
            }
            attempted = Some(enabled);
        } else if request_removed {
            attempted = None;
        }
        std::thread::park_timeout(CHECK_EVERY);
    }
    live.set(None);
}

fn update_state(live: &Live, state: State) {
    if let Some(binding) = live.0.lock().unwrap_or_else(|err| err.into_inner()).as_mut() {
        binding.state = state;
    }
}

#[cfg(all(test, target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
#[path = "profile_tests.rs"]
mod tests;

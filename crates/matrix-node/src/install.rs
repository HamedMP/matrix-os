//! `matrix-node install | uninstall | start | stop`: putting the binary in
//! place and keeping it running as the owner's own service, with no root.
//! Uninstall removes only what install created.

use std::io::Write;
use std::path::Path;

use crate::cli::{print, Context};
use crate::error::{Error, Result};
use crate::fsutil;
use crate::node::NodeRecord;
use crate::service::{self, Manager, ServiceEnv, SystemRunner};
use crate::{daemon, privilege, supervise};

fn manager_for(ctx: &Context<'_, '_>, runner: &mut SystemRunner) -> Result<Manager> {
    service::detect(ctx.env, std::env::consts::OS, runner)
}

/// Copies the running executable to `~/.local/bin/matrix-node`, unless it
/// already runs from there. Returns true when a copy was made.
fn place_binary(ctx: &Context<'_, '_>) -> Result<bool> {
    let destination = ctx.paths.binary();
    let current = std::env::current_exe()
        .and_then(|path| path.canonicalize())
        .map_err(|err| Error::local(format!("Could not find the running matrix-node binary: {err}")))?;
    if destination.canonicalize().is_ok_and(|installed| installed == current) {
        return Ok(false);
    }
    // `~/.local/bin` is shared with the owner's other tools: create it if
    // missing, but never change its permissions.
    std::fs::create_dir_all(&ctx.paths.bin_dir)
        .map_err(|err| Error::io("create", &ctx.paths.bin_dir, err))?;
    let staging = ctx.paths.bin_dir.join(format!(".matrix-node.install.{}", std::process::id()));
    let copied = std::fs::copy(&current, &staging)
        .map_err(|err| Error::io("copy the binary to", &staging, err))
        .and_then(|_| {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&staging, std::fs::Permissions::from_mode(0o755))
                .map_err(|err| Error::io("mark executable", &staging, err))
        })
        .and_then(|()| {
            std::fs::rename(&staging, &destination).map_err(|err| Error::io("replace", &destination, err))
        });
    if let Err(err) = copied {
        // Leave nothing half-installed behind; the original error is what matters.
        let _ = fsutil::remove_file_if_exists(&staging);
        return Err(err);
    }
    Ok(true)
}

fn on_path(env: crate::env::EnvLookup<'_>, dir: &Path) -> bool {
    env("PATH").is_some_and(|path| std::env::split_paths(&path).any(|entry| entry == dir))
}

pub fn install(ctx: &Context<'_, '_>, out: &mut dyn Write) -> Result<()> {
    let node = NodeRecord::load(&ctx.paths)?.ok_or_else(|| {
        Error::local("Pair this machine first with `matrix-node pair`, then run `matrix-node install`.")
    })?;
    let mut runner = SystemRunner;
    let manager = manager_for(ctx, &mut runner)?;
    let registered = match manager {
        Manager::Systemd => fsutil::regular_file_exists(&service::systemd_unit_path(ctx.env)?)?,
        Manager::Launchd => fsutil::regular_file_exists(&service::launchd_plist_path(ctx.env)?)?,
        Manager::Builtin => supervise::is_running(&ctx.paths)?,
    };
    if !registered && daemon::is_running(&ctx.paths)? {
        return Err(Error::local(
            "matrix-node is already running in a terminal. Stop it there (Ctrl-C), then run `matrix-node install`.",
        ));
    }
    place_binary(ctx)?;
    let mut service =
        ServiceEnv { paths: &ctx.paths, env: ctx.env, uid: privilege::current_uid(), runner: &mut runner };
    let notes = service::install(&mut service, manager)?;

    let mut text = format!(
        "Installed. \"{}\" now runs as {} from {}.\n",
        node.display_name,
        manager.describe(),
        ctx.paths.binary().display()
    );
    for note in notes {
        text.push_str(&format!("Note: {note}\n"));
    }
    if !on_path(ctx.env, &ctx.paths.bin_dir) {
        text.push_str(&format!(
            "Note: {dir} is not on your PATH. Add it with: export PATH=\"{dir}:$PATH\"\n",
            dir = ctx.paths.bin_dir.display()
        ));
    }
    text.push_str("Check it any time with `matrix-node health`.\n");
    print(out, &text)
}

pub fn start(ctx: &Context<'_, '_>, out: &mut dyn Write) -> Result<()> {
    if !fsutil::regular_file_exists(&ctx.paths.binary())? {
        return Err(Error::local("matrix-node is not installed yet. Run `matrix-node install`."));
    }
    let mut runner = SystemRunner;
    let manager = manager_for(ctx, &mut runner)?;
    let mut service =
        ServiceEnv { paths: &ctx.paths, env: ctx.env, uid: privilege::current_uid(), runner: &mut runner };
    service::start(&mut service, manager)?;
    print(out, "Started matrix-node.\n")
}

pub fn stop(ctx: &Context<'_, '_>, out: &mut dyn Write) -> Result<()> {
    let mut runner = SystemRunner;
    let manager = manager_for(ctx, &mut runner)?;
    let mut service =
        ServiceEnv { paths: &ctx.paths, env: ctx.env, uid: privilege::current_uid(), runner: &mut runner };
    service::stop(&mut service, manager)?;
    print(out, "Stopped matrix-node. Start it again with `matrix-node start`.\n")
}

/// The files install and the running node create under the state directory.
/// Uninstall removes exactly these, never the directory's other contents:
/// `MATRIX_NODE_STATE_DIR` may point somewhere the owner also uses.
const STATE_FILES: [&str; 7] = [
    "state.json",
    "run.lock",
    "supervisor.lock",
    "node.log",
    "node.log.1",
    "stop.request",
    "restart.request",
];
const BINARY_FILES: [&str; 3] = ["matrix-node", ".matrix-node.prev", ".matrix-node.new"];

pub fn uninstall(ctx: &Context<'_, '_>, keep_pairing: bool, out: &mut dyn Write) -> Result<()> {
    let node = NodeRecord::load(&ctx.paths)?;
    if let (Some(node), false) = (&node, keep_pairing) {
        return Err(Error::local(format!(
            "This machine is still paired as \"{}\". Run `matrix-node disconnect --yes` first so it also leaves \
             your Matrix, or pass --keep-pairing to keep the pairing for a reinstall.",
            node.display_name
        )));
    }
    let mut runner = SystemRunner;
    let manager = manager_for(ctx, &mut runner)?;
    let mut service =
        ServiceEnv { paths: &ctx.paths, env: ctx.env, uid: privilege::current_uid(), runner: &mut runner };
    service::uninstall(&mut service, manager)?;
    // A supervisor may be running even where a service manager now exists
    // (it was started before systemd was enabled, say).
    supervise::stop(&ctx.paths)?;
    if daemon::is_running(&ctx.paths)? {
        return Err(Error::local(
            "matrix-node is still running in a terminal. Stop it there (Ctrl-C), then run uninstall again.",
        ));
    }
    for name in BINARY_FILES {
        fsutil::remove_file_if_exists(&ctx.paths.bin_dir.join(name))?;
    }
    for name in STATE_FILES {
        fsutil::remove_file_if_exists(&ctx.paths.state_dir.join(name))?;
    }
    // Only removes the directory if nothing else lives there.
    let _ = std::fs::remove_dir(&ctx.paths.state_dir);

    let mut text =
        "Uninstalled matrix-node. Your files, projects and transcripts were not touched.\n".to_string();
    if let Some(node) = node {
        text.push_str(&format!(
            "The pairing for \"{}\" was kept in {}. Reinstall and run `matrix-node install` to bring it back.\n",
            node.display_name,
            ctx.paths.config_dir.display()
        ));
    }
    print(out, &text)
}

//! Keeping a plugged-in machine awake (spec 2798 §3.4, §8 "laptop lid
//! closed").
//!
//! A laptop that joins as a compute node goes to sleep when its lid closes,
//! and the work it was doing stops. With `keep awake on AC` switched on,
//! the running node asks the system not to sleep, but only while the
//! machine is plugged in: on battery it lets go, so it never drains one.
//!
//! The request is a small helper process the system already ships
//! (`systemd-inhibit` on Linux, `caffeinate` on macOS). It is tied to this
//! process: it ends when the node ends, however the node ends.

use std::process::{Child, Command, Stdio};

use serde::Serialize;

use crate::capacity::Power;
use crate::config::Config;
use crate::error::{Error, Result};

/// After an inhibitor could not be started, or ended by itself, this many
/// updates pass before the next attempt (about ten minutes at one update
/// every 15 s). A machine that refuses is not asked again every few seconds.
const RETRY_AFTER_UPDATES: u32 = 40;

/// How long a helper must stay up before the machine counts as held.
const GRANT_WAIT: std::time::Duration = std::time::Duration::from_millis(300);

/// Something that keeps the machine awake for as long as it exists.
pub trait Hold {
    /// False once the system has stopped honouring it.
    fn alive(&mut self) -> bool;
}

/// Starts a [`Hold`]. `None` when this machine has no way to, or refused.
pub trait Inhibitor {
    fn acquire(&mut self) -> Option<Box<dyn Hold>>;
}

/// Decides, at every capacity sample, whether the machine should be held
/// awake, and holds or lets go accordingly.
pub struct KeepAwake<'a> {
    /// Read at every update, so `power --keep-awake-ac` takes effect on a
    /// running node without a restart.
    enabled: Box<dyn Fn() -> bool + 'a>,
    inhibitor: Box<dyn Inhibitor + 'a>,
    hold: Option<Box<dyn Hold>>,
    wait: u32,
}

impl<'a> KeepAwake<'a> {
    pub fn new(enabled: Box<dyn Fn() -> bool + 'a>, inhibitor: Box<dyn Inhibitor + 'a>) -> KeepAwake<'a> {
        KeepAwake { enabled, inhibitor, hold: None, wait: 0 }
    }

    /// Call with the machine's current power source. Returns whether the
    /// machine is being held awake right now.
    pub fn update(&mut self, on_ac: bool) -> bool {
        if !(on_ac && (self.enabled)()) {
            // Dropping the hold releases it.
            self.hold = None;
            return false;
        }
        if let Some(hold) = &mut self.hold {
            if hold.alive() {
                return true;
            }
            self.hold = None;
            self.wait = RETRY_AFTER_UPDATES;
            return false;
        }
        if self.wait > 0 {
            self.wait -= 1;
            return false;
        }
        self.hold = self.inhibitor.acquire();
        if self.hold.is_none() {
            self.wait = RETRY_AFTER_UPDATES;
        }
        self.hold.is_some()
    }
}

/// How this kind of machine can be kept awake.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Method {
    /// Linux with systemd-logind.
    SystemdInhibit,
    /// macOS.
    Caffeinate,
    /// WSL2: Windows decides when the Linux side pauses.
    Wsl,
    /// Nothing known.
    Unsupported,
}

impl Method {
    pub fn detect(os: &str, wsl: bool) -> Method {
        match os {
            "macos" => Method::Caffeinate,
            "linux" if wsl => Method::Wsl,
            "linux" => Method::SystemdInhibit,
            _ => Method::Unsupported,
        }
    }

    /// The helper that holds the machine awake while process `pid` lives.
    /// `None` when there is none for this kind of machine.
    pub fn command(self, pid: u32) -> Option<(&'static str, Vec<String>)> {
        match self {
            Method::SystemdInhibit => Some((
                "systemd-inhibit",
                vec![
                    "--what=sleep:handle-lid-switch".to_string(),
                    "--who=matrix-node".to_string(),
                    "--why=This Matrix compute node is plugged in and set to stay awake".to_string(),
                    "--mode=block".to_string(),
                    // Lives exactly as long as the node: a node that is
                    // killed outright cannot leave the machine awake.
                    "sh".to_string(),
                    "-c".to_string(),
                    "while kill -0 \"$0\" 2>/dev/null; do sleep 5; done".to_string(),
                    pid.to_string(),
                ],
            )),
            // -i: no idle sleep; -s: no system sleep on AC; -w: until pid ends.
            Method::Caffeinate => Some((
                "caffeinate",
                vec!["-i".to_string(), "-s".to_string(), "-w".to_string(), pid.to_string()],
            )),
            Method::Wsl | Method::Unsupported => None,
        }
    }

    fn describe(self) -> &'static str {
        match self {
            Method::SystemdInhibit => "systemd-inhibit (sleep and lid switch)",
            Method::Caffeinate => "caffeinate",
            Method::Wsl => {
                "not available inside WSL2: Windows pauses WSL when it is idle. To keep it running, enable \
                 systemd in /etc/wsl.conf and keep a Windows terminal open, or set vmIdleTimeout=-1 in \
                 .wslconfig"
            }
            Method::Unsupported => "not available on this kind of machine",
        }
    }
}

/// Starts the system's own helper as a child of this process.
pub struct SystemInhibitor {
    method: Method,
}

impl SystemInhibitor {
    pub fn new(method: Method) -> SystemInhibitor {
        SystemInhibitor { method }
    }
}

impl Inhibitor for SystemInhibitor {
    fn acquire(&mut self) -> Option<Box<dyn Hold>> {
        let (program, args) = self.method.command(std::process::id())?;
        let mut command = Command::new(program);
        command.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        // Its own process group, so letting go can end the helper and
        // whatever it started in one step.
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let child = command.spawn().ok()?;
        let mut hold = ChildHold { child };
        // A system that refuses (no right to inhibit, no logind) ends the
        // helper at once. Give it a moment before calling it held.
        std::thread::sleep(GRANT_WAIT);
        hold.alive().then(|| Box::new(hold) as Box<dyn Hold>)
    }
}

struct ChildHold {
    child: Child,
}

impl Hold for ChildHold {
    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for ChildHold {
    fn drop(&mut self) {
        if let Ok(pid) = i32::try_from(self.child.id()) {
            // SAFETY: killpg only sends a signal. The group is the one this
            // child was started in, and the child has not been reaped, so
            // the id cannot have been reused.
            unsafe {
                libc::killpg(pid, libc::SIGTERM);
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// What `matrix-node power` shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerStatus {
    pub on_ac: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub battery_pct: Option<u8>,
    pub keep_awake_on_ac: bool,
    pub method: Method,
}

impl PowerStatus {
    pub fn to_text(&self) -> String {
        let source = match (self.on_ac, self.battery_pct) {
            (true, Some(pct)) => format!("plugged in (battery {pct}%)"),
            (true, None) => "plugged in".to_string(),
            (false, Some(pct)) => format!("on battery ({pct}%)"),
            (false, None) => "on battery".to_string(),
        };
        let setting = if self.keep_awake_on_ac { "on" } else { "off" };
        let mut text = format!("Power:            {source}\nKeep awake on AC: {setting}\n");
        text.push_str(&format!("How:              {}\n", self.method.describe()));
        if !self.keep_awake_on_ac && matches!(self.method, Method::SystemdInhibit | Method::Caffeinate) {
            text.push_str(
                "This machine may sleep when idle or when its lid closes. To keep it working while plugged in: \
                 matrix-node power --keep-awake-ac on\n",
            );
        }
        text
    }
}

/// `matrix-node power [--json] [--keep-awake-ac on|off]`.
pub fn command(
    ctx: &crate::cli::Context<'_, '_>,
    set: Option<bool>,
    json: bool,
    out: &mut dyn std::io::Write,
) -> Result<()> {
    let mut config = ctx.config.clone();
    if let Some(keep_awake_on_ac) = set {
        // Saved from the file, not from this run's view of it: the platform
        // URL may come from the environment and must not be written back.
        let mut saved = Config::load(&ctx.paths, &|_| None)?;
        saved.keep_awake_on_ac = keep_awake_on_ac;
        saved.save(&ctx.paths)?;
        config.keep_awake_on_ac = keep_awake_on_ac;
    }
    // A machine whose power cannot be read is shown as plugged in, which is
    // also what a machine without a battery reports.
    let power = crate::capacity::system_sampler(&ctx.paths.config_dir)
        .sample()
        .map(|sample| sample.power)
        .unwrap_or(Power { on_ac: true, battery_pct: None, lid_inhibit_active: false });
    let status = PowerStatus {
        on_ac: power.on_ac,
        battery_pct: power.battery_pct,
        keep_awake_on_ac: config.keep_awake_on_ac,
        method: Method::detect(std::env::consts::OS, crate::hostinfo::running_in_wsl()),
    };
    let text = if json {
        let mut text = serde_json::to_string_pretty(&status)
            .map_err(|err| Error::local(format!("Could not encode power status: {err}")))?;
        text.push('\n');
        text
    } else {
        status.to_text()
    };
    out.write_all(text.as_bytes()).map_err(|err| Error::local(format!("Could not write output: {err}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::rc::Rc;

    /// Counts holds that exist, so a test can see one being released.
    struct FakeHold {
        live: Rc<Cell<u32>>,
        alive: Rc<Cell<bool>>,
    }

    impl Hold for FakeHold {
        fn alive(&mut self) -> bool {
            self.alive.get()
        }
    }

    impl Drop for FakeHold {
        fn drop(&mut self) {
            self.live.set(self.live.get() - 1);
        }
    }

    #[derive(Clone, Default)]
    struct Fake {
        live: Rc<Cell<u32>>,
        attempts: Rc<Cell<u32>>,
        refuses: Rc<Cell<bool>>,
        alive: Rc<RefCell<Rc<Cell<bool>>>>,
    }

    impl Inhibitor for Fake {
        fn acquire(&mut self) -> Option<Box<dyn Hold>> {
            self.attempts.set(self.attempts.get() + 1);
            if self.refuses.get() {
                return None;
            }
            self.live.set(self.live.get() + 1);
            let alive = Rc::new(Cell::new(true));
            *self.alive.borrow_mut() = Rc::clone(&alive);
            Some(Box::new(FakeHold { live: Rc::clone(&self.live), alive }))
        }
    }

    fn keep_awake(fake: &Fake, enabled: Rc<Cell<bool>>) -> KeepAwake<'static> {
        KeepAwake::new(Box::new(move || enabled.get()), Box::new(fake.clone()))
    }

    #[test]
    fn holds_only_while_switched_on_and_plugged_in() {
        let fake = Fake::default();
        let enabled = Rc::new(Cell::new(false));
        let mut awake = keep_awake(&fake, Rc::clone(&enabled));
        // Switched off: nothing is asked of the system, even on AC.
        assert!(!awake.update(true));
        assert_eq!(fake.attempts.get(), 0);
        // Switched on while running: picked up at the next update.
        enabled.set(true);
        assert!(awake.update(true));
        assert!(awake.update(true));
        assert_eq!((fake.attempts.get(), fake.live.get()), (1, 1), "one hold, kept");
        // On battery it lets go at once.
        assert!(!awake.update(false));
        assert_eq!(fake.live.get(), 0);
        // Plugged in again: held again.
        assert!(awake.update(true));
        assert_eq!((fake.attempts.get(), fake.live.get()), (2, 1));
        // Switched off: released.
        enabled.set(false);
        assert!(!awake.update(true));
        assert_eq!(fake.live.get(), 0);
    }

    #[test]
    fn dropping_it_releases_the_hold() {
        let fake = Fake::default();
        let mut awake = keep_awake(&fake, Rc::new(Cell::new(true)));
        assert!(awake.update(true));
        drop(awake);
        assert_eq!(fake.live.get(), 0);
    }

    #[test]
    fn a_machine_that_refuses_is_not_asked_again_for_a_while() {
        let fake = Fake::default();
        fake.refuses.set(true);
        let mut awake = keep_awake(&fake, Rc::new(Cell::new(true)));
        for _ in 0..=RETRY_AFTER_UPDATES {
            assert!(!awake.update(true));
        }
        assert_eq!(fake.attempts.get(), 1);
        // The wait is over: one more attempt, which now works.
        fake.refuses.set(false);
        assert!(awake.update(true));
        assert_eq!(fake.attempts.get(), 2);
    }

    #[test]
    fn a_hold_the_system_dropped_is_reported_and_retried_later() {
        let fake = Fake::default();
        let mut awake = keep_awake(&fake, Rc::new(Cell::new(true)));
        assert!(awake.update(true));
        // The helper exited (for example the session lost the right).
        fake.alive.borrow().set(false);
        assert!(!awake.update(true), "not reported as held once it is gone");
        assert_eq!(fake.live.get(), 0);
        for _ in 0..RETRY_AFTER_UPDATES {
            assert!(!awake.update(true));
        }
        assert_eq!(fake.attempts.get(), 1);
        assert!(awake.update(true));
        assert_eq!(fake.attempts.get(), 2);
    }

    #[test]
    fn each_kind_of_machine_gets_its_own_helper_tied_to_the_node() {
        assert_eq!(Method::detect("macos", false), Method::Caffeinate);
        assert_eq!(Method::detect("linux", false), Method::SystemdInhibit);
        assert_eq!(Method::detect("linux", true), Method::Wsl);
        assert_eq!(Method::detect("freebsd", false), Method::Unsupported);

        let (program, args) = Method::Caffeinate.command(4242).unwrap();
        assert_eq!((program, args.join(" ").as_str()), ("caffeinate", "-i -s -w 4242"));

        let (program, args) = Method::SystemdInhibit.command(4242).unwrap();
        assert_eq!(program, "systemd-inhibit");
        assert!(args.contains(&"--what=sleep:handle-lid-switch".to_string()), "{args:?}");
        assert!(args.contains(&"--mode=block".to_string()), "{args:?}");
        // The watched pid is the last argument, read by the loop as `$0`.
        assert_eq!(args.last().unwrap(), "4242");
        assert!(args.iter().any(|arg| arg.contains("kill -0 \"$0\"")), "{args:?}");

        assert_eq!(Method::Wsl.command(1), None);
        assert_eq!(Method::Unsupported.command(1), None);
    }

    #[test]
    fn a_real_helper_process_ends_when_the_hold_is_dropped() {
        // The same shape as the Linux helper, without needing logind: a
        // parent that starts a waiting child, all in one process group.
        let mut command = Command::new("sh");
        command.args(["-c", "sleep 600 & wait"]).stdin(Stdio::null());
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let child = command.spawn().unwrap();
        let pid = i32::try_from(child.id()).unwrap();
        let mut hold = ChildHold { child };
        assert!(hold.alive());
        drop(hold);
        // The helper itself is reaped by the drop; what it started was
        // signalled and may take a moment to go.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        // SAFETY: signal 0 only asks whether the group still has members.
        while unsafe { libc::killpg(pid, 0) } != -1 {
            assert!(std::time::Instant::now() < deadline, "the helper and what it started are gone");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    #[test]
    fn the_status_text_says_what_to_do_about_sleep() {
        let off = PowerStatus {
            on_ac: false,
            battery_pct: Some(81),
            keep_awake_on_ac: false,
            method: Method::SystemdInhibit,
        };
        let text = off.to_text();
        assert!(text.contains("on battery (81%)") && text.contains("Keep awake on AC: off"), "{text}");
        assert!(text.contains("matrix-node power --keep-awake-ac on"), "{text}");

        let on = PowerStatus { on_ac: true, battery_pct: None, keep_awake_on_ac: true, ..off.clone() };
        let text = on.to_text();
        assert!(text.contains("plugged in\n") && text.contains("Keep awake on AC: on"), "{text}");
        assert!(!text.contains("--keep-awake-ac on"), "{text}");

        let wsl = PowerStatus { method: Method::Wsl, ..off };
        assert!(wsl.to_text().contains("Windows pauses WSL"), "{}", wsl.to_text());
        assert!(!wsl.to_text().contains("--keep-awake-ac on"));
    }
}

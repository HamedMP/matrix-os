//! What kind of machine this is, in the words an owner would use for it:
//! "Ubuntu 24.04" and "laptop". Read once when the node starts and sent
//! with each heartbeat so the list of computers can describe each one.
//! Nothing here identifies the machine or its user: no serial numbers, no
//! model names, no kernel build.

use serde::Serialize;

/// The longest label the platform keeps.
pub const MAX_OS_LABEL: usize = 48;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MachineType {
    Laptop,
    Desktop,
    Server,
    /// A virtual machine, whatever it runs on.
    Virtual,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Machine {
    pub os_label: Option<String>,
    pub machine_type: Option<MachineType>,
}

impl Machine {
    /// Reads this machine. Anything that cannot be read is left out: a
    /// wrong label is worse than none.
    pub fn collect() -> Machine {
        #[cfg(target_os = "macos")]
        {
            macos::collect()
        }
        #[cfg(not(target_os = "macos"))]
        {
            linux::collect()
        }
    }
}

/// Printable ASCII only, single spaces, at most [`MAX_OS_LABEL`] characters.
/// `None` when nothing printable is left.
pub fn clean_label(raw: &str) -> Option<String> {
    let printable: String = raw.chars().map(|c| if c.is_ascii_graphic() { c } else { ' ' }).collect();
    let joined = printable.split_whitespace().collect::<Vec<_>>().join(" ");
    let label: String = joined.chars().take(MAX_OS_LABEL).collect();
    let label = label.trim_end().to_string();
    (!label.is_empty()).then_some(label)
}

/// The label for a Linux system from the text of its `os-release` file:
/// name and version number ("Ubuntu 24.04") when both are given, otherwise
/// the distribution's own description ("Arch Linux").
pub fn os_label_from_os_release(text: &str) -> Option<String> {
    let field = |key: &str| {
        text.lines().find_map(|line| {
            let (name, value) = line.split_once('=')?;
            (name.trim() == key).then(|| unquote(value.trim()))
        })
    };
    let name = field("NAME").filter(|value| !value.is_empty());
    let version = field("VERSION_ID").filter(|value| !value.is_empty());
    match (name, version) {
        (Some(name), Some(version)) => clean_label(&format!("{name} {version}")),
        (name, _) => clean_label(&field("PRETTY_NAME").or(name)?),
    }
}

/// Removes one pair of shell quotes and the backslashes inside them.
fn unquote(value: &str) -> String {
    let inner = value
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
        .or_else(|| value.strip_prefix('\'').and_then(|rest| rest.strip_suffix('\'')))
        .unwrap_or(value);
    inner.replace('\\', "")
}

/// "macOS 15.2" from what `sw_vers -productVersion` prints.
pub fn os_label_from_sw_vers(version: &str) -> Option<String> {
    let version = version.trim();
    let plausible =
        !version.is_empty() && version.len() <= 16 && version.chars().all(|c| c.is_ascii_digit() || c == '.');
    plausible.then(|| format!("macOS {version}"))
}

/// What a Linux machine says about its own hardware.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LinuxHardware {
    /// The SMBIOS chassis type, when the firmware gives one.
    pub chassis: Option<u32>,
    /// The processor says it runs under a hypervisor.
    pub hypervisor: bool,
    /// A battery that powers the machine itself (not a mouse or a UPS).
    pub battery: bool,
    /// Inside Windows Subsystem for Linux.
    pub wsl: bool,
}

/// Portable, laptop, notebook, sub-notebook, convertible, detachable.
const LAPTOP_CHASSIS: &[u32] = &[8, 9, 10, 14, 31, 32];
/// Desktop, low-profile desktop, pizza box, mini tower, tower, all-in-one,
/// space-saving, lunch box, mini PC, stick PC.
const DESKTOP_CHASSIS: &[u32] = &[3, 4, 5, 6, 7, 13, 15, 16, 35, 36];
/// Main server chassis, rack mount, blade, blade enclosure.
const SERVER_CHASSIS: &[u32] = &[17, 23, 28, 29];

/// `None` when the machine does not say: a single-board computer has no
/// chassis type, and Windows describes a WSL machine better than Linux can.
pub fn classify_linux(hardware: &LinuxHardware) -> Option<MachineType> {
    if hardware.wsl {
        return None;
    }
    let chassis = hardware.chassis.unwrap_or(0);
    if LAPTOP_CHASSIS.contains(&chassis) {
        return Some(MachineType::Laptop);
    }
    // Before the desktop and server types: a virtual machine often claims
    // to be one of those.
    if hardware.hypervisor {
        return Some(MachineType::Virtual);
    }
    if SERVER_CHASSIS.contains(&chassis) {
        return Some(MachineType::Server);
    }
    if DESKTOP_CHASSIS.contains(&chassis) {
        return Some(MachineType::Desktop);
    }
    hardware.battery.then_some(MachineType::Laptop)
}

/// True when the `flags` line of `/proc/cpuinfo` lists `hypervisor`.
pub fn cpu_reports_hypervisor(cpuinfo: &str) -> bool {
    cpuinfo
        .lines()
        .filter(|line| line.starts_with("flags") || line.starts_with("Features"))
        .any(|line| line.split_whitespace().any(|flag| flag == "hypervisor"))
}

/// A Mac that says it is virtual is; otherwise one with a battery is a
/// laptop and one without a desktop. `None` for a question that could not
/// be asked: a Mac is only called a laptop or a desktop once it is known
/// not to be virtual.
pub fn classify_mac(virtual_machine: Option<bool>, pmset_batt: Option<&str>) -> Option<MachineType> {
    match (virtual_machine, pmset_batt) {
        (Some(true), _) => Some(MachineType::Virtual),
        (Some(false), Some(batt)) if batt.contains("InternalBattery") => Some(MachineType::Laptop),
        (Some(false), Some(_)) => Some(MachineType::Desktop),
        _ => None,
    }
}

#[cfg(not(target_os = "macos"))]
mod linux {
    use super::*;
    use std::fs;
    use std::io::Read;
    use std::path::Path;

    /// At most this much of any one file is read: the answer is near the
    /// top of each, and nothing here may hold up the node's start.
    const MAX_READ: u64 = 64 * 1024;

    fn read_start(path: &str) -> Option<String> {
        let mut bytes = Vec::new();
        fs::File::open(path).ok()?.take(MAX_READ).read_to_end(&mut bytes).ok()?;
        Some(String::from_utf8_lossy(&bytes).into_owned())
    }

    pub fn collect() -> Machine {
        let os_label = ["/etc/os-release", "/usr/lib/os-release"]
            .iter()
            .find_map(|path| read_start(path))
            .and_then(|text| os_label_from_os_release(&text));
        let hardware = LinuxHardware {
            chassis: read_start("/sys/class/dmi/id/chassis_type").and_then(|text| text.trim().parse().ok()),
            hypervisor: cpu_reports_hypervisor(&read_start("/proc/cpuinfo").unwrap_or_default()),
            battery: has_system_battery(Path::new("/sys/class/power_supply")),
            wsl: crate::hostinfo::running_in_wsl(),
        };
        Machine { os_label, machine_type: classify_linux(&hardware) }
    }

    /// A supply of type `Battery` whose scope is not `Device` (a mouse or a
    /// keyboard reports its own battery that way).
    pub fn has_system_battery(dir: &Path) -> bool {
        let Ok(entries) = fs::read_dir(dir) else {
            return false;
        };
        entries.flatten().take(64).any(|entry| {
            let read = |name: &str| entry.path().join(name).to_str().and_then(read_start).unwrap_or_default();
            read("type").trim() == "Battery" && read("scope").trim() != "Device"
        })
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use std::process::Command;
    use std::time::Duration;

    /// Each of the three questions gets this long. A tool that hangs
    /// costs the label, never the node's start.
    const TOOL_TIMEOUT: Duration = Duration::from_secs(3);

    fn output_of(program: &str, args: &[&str]) -> Option<String> {
        let mut command = Command::new(program);
        command.args(args);
        let output = crate::exec::run_with_timeout(&mut command, TOOL_TIMEOUT).ok()?;
        output.success.then_some(output.stdout)
    }

    pub fn collect() -> Machine {
        let os_label =
            output_of("/usr/bin/sw_vers", &["-productVersion"]).and_then(|text| os_label_from_sw_vers(&text));
        let virtual_machine =
            output_of("/usr/sbin/sysctl", &["-n", "kern.hv_vmm_present"]).map(|text| text.trim() == "1");
        let machine_type =
            classify_mac(virtual_machine, output_of("/usr/bin/pmset", &["-g", "batt"]).as_deref());
        Machine { os_label, machine_type }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_linux_label_is_the_name_and_version_number() {
        let ubuntu = "PRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\nNAME=\"Ubuntu\"\nVERSION_ID=\"24.04\"\nID=ubuntu\n";
        assert_eq!(os_label_from_os_release(ubuntu).as_deref(), Some("Ubuntu 24.04"));
        let debian =
            "PRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"\nNAME=\"Debian GNU/Linux\"\nVERSION_ID=\"12\"\n";
        assert_eq!(os_label_from_os_release(debian).as_deref(), Some("Debian GNU/Linux 12"));
        let fedora = "NAME='Fedora Linux'\nVERSION_ID=41\n";
        assert_eq!(os_label_from_os_release(fedora).as_deref(), Some("Fedora Linux 41"));
    }

    #[test]
    fn a_rolling_distribution_uses_its_own_description() {
        let arch = "NAME=\"Arch Linux\"\nPRETTY_NAME=\"Arch Linux\"\nID=arch\n";
        assert_eq!(os_label_from_os_release(arch).as_deref(), Some("Arch Linux"));
        assert_eq!(os_label_from_os_release("NAME=Void\n").as_deref(), Some("Void"));
        assert_eq!(os_label_from_os_release("ID=thing\n"), None);
        assert_eq!(os_label_from_os_release(""), None);
    }

    #[test]
    fn a_label_is_printable_and_short() {
        let hostile = format!("NAME=\"Evil\u{1b}[31m\tOS\u{202e}\"\nVERSION_ID=\"{}\"\n", "9".repeat(200));
        let label = os_label_from_os_release(&hostile).unwrap();
        assert!(label.len() <= MAX_OS_LABEL, "{label}");
        assert!(label.chars().all(|c| c.is_ascii_graphic() || c == ' '), "{label}");
        assert!(label.starts_with("Evil [31m OS"), "{label}");
        assert_eq!(clean_label(" \u{7f}\n "), None);
    }

    #[test]
    fn a_mac_label_needs_a_plain_version_number() {
        assert_eq!(os_label_from_sw_vers("15.2\n").as_deref(), Some("macOS 15.2"));
        assert_eq!(os_label_from_sw_vers(""), None);
        assert_eq!(os_label_from_sw_vers("15.2; rm -rf"), None);
    }

    fn hardware(chassis: Option<u32>) -> LinuxHardware {
        LinuxHardware { chassis, ..LinuxHardware::default() }
    }

    #[test]
    fn the_chassis_type_names_the_machine() {
        assert_eq!(classify_linux(&hardware(Some(10))), Some(MachineType::Laptop));
        assert_eq!(classify_linux(&hardware(Some(31))), Some(MachineType::Laptop));
        assert_eq!(classify_linux(&hardware(Some(3))), Some(MachineType::Desktop));
        assert_eq!(classify_linux(&hardware(Some(35))), Some(MachineType::Desktop));
        assert_eq!(classify_linux(&hardware(Some(23))), Some(MachineType::Server));
        // "Other" and "Unknown" say nothing.
        assert_eq!(classify_linux(&hardware(Some(1))), None);
        assert_eq!(classify_linux(&hardware(None)), None);
    }

    #[test]
    fn a_virtual_machine_is_not_taken_for_the_desktop_it_claims_to_be() {
        let vm = LinuxHardware { chassis: Some(3), hypervisor: true, ..LinuxHardware::default() };
        assert_eq!(classify_linux(&vm), Some(MachineType::Virtual));
        let cloud = LinuxHardware { chassis: Some(1), hypervisor: true, ..LinuxHardware::default() };
        assert_eq!(classify_linux(&cloud), Some(MachineType::Virtual));
    }

    #[test]
    fn a_battery_makes_a_laptop_when_the_firmware_is_silent() {
        let board = LinuxHardware { battery: true, ..LinuxHardware::default() };
        assert_eq!(classify_linux(&board), Some(MachineType::Laptop));
    }

    #[test]
    fn a_wsl_machine_is_left_for_windows_to_describe() {
        let wsl = LinuxHardware { hypervisor: true, wsl: true, battery: true, ..LinuxHardware::default() };
        assert_eq!(classify_linux(&wsl), None);
    }

    #[test]
    fn the_hypervisor_flag_is_read_as_a_whole_word() {
        assert!(cpu_reports_hypervisor("processor : 0\nflags\t\t: fpu vme hypervisor lahf_lm\n"));
        assert!(!cpu_reports_hypervisor("flags\t\t: fpu vme nohypervisorx\n"));
        assert!(!cpu_reports_hypervisor("model name : hypervisor special\n"));
    }

    #[test]
    fn a_mac_with_a_battery_is_a_laptop() {
        let batt = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged\n";
        assert_eq!(classify_mac(Some(false), Some(batt)), Some(MachineType::Laptop));
        assert_eq!(
            classify_mac(Some(false), Some("Now drawing from 'AC Power'\n")),
            Some(MachineType::Desktop)
        );
        assert_eq!(classify_mac(Some(true), Some(batt)), Some(MachineType::Virtual));
        // A virtual Mac is known as one even when the battery cannot be asked about.
        assert_eq!(classify_mac(Some(true), None), Some(MachineType::Virtual));
        // Not known to be real: no guess.
        assert_eq!(classify_mac(None, Some(batt)), None);
        assert_eq!(classify_mac(Some(false), None), None);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn a_mouse_battery_does_not_make_a_laptop() {
        let dir = tempfile::tempdir().unwrap();
        let supply = |name: &str, kind: &str, scope: Option<&str>| {
            let path = dir.path().join(name);
            std::fs::create_dir(&path).unwrap();
            std::fs::write(path.join("type"), format!("{kind}\n")).unwrap();
            if let Some(scope) = scope {
                std::fs::write(path.join("scope"), format!("{scope}\n")).unwrap();
            }
        };
        supply("AC", "Mains", None);
        supply("hidpp_battery_0", "Battery", Some("Device"));
        assert!(!linux::has_system_battery(dir.path()));
        supply("BAT0", "Battery", None);
        assert!(linux::has_system_battery(dir.path()));
        assert!(!linux::has_system_battery(&dir.path().join("missing")));
    }

    #[test]
    fn this_machine_can_be_read_without_failing() {
        let machine = Machine::collect();
        if let Some(label) = machine.os_label {
            assert!(!label.is_empty() && label.len() <= MAX_OS_LABEL, "{label}");
        }
    }
}

//! What this machine tells the owner about itself on the approval screen
//! (spec 2798 §3.3 step 3): enough to recognise it, nothing sensitive.

use std::path::Path;

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostReport {
    pub hostname: String,
    /// `linux` or `macos`.
    pub os: &'static str,
    /// `x86_64`, `arm64` or `armv7`.
    pub arch: &'static str,
    pub ram_bytes: u64,
    pub disk_free_bytes: u64,
    pub uid: u32,
    pub agent_version: &'static str,
    /// True inside Windows Subsystem for Linux.
    pub wsl: bool,
}

impl HostReport {
    /// `home_dir` is where the free-disk figure is measured.
    pub fn collect(home_dir: &Path) -> HostReport {
        HostReport {
            hostname: sanitize_hostname(&raw_hostname()),
            os: os_name(),
            arch: arch_name(std::env::consts::ARCH),
            ram_bytes: total_ram_bytes(),
            disk_free_bytes: disk_free_bytes(home_dir),
            uid: crate::privilege::current_uid(),
            agent_version: crate::VERSION,
            wsl: running_in_wsl(),
        }
    }
}

fn os_name() -> &'static str {
    // Only Linux and macOS are built; the Rust names match the contract.
    std::env::consts::OS
}

pub fn arch_name(rust_arch: &str) -> &'static str {
    match rust_arch {
        "x86_64" => "x86_64",
        "aarch64" => "arm64",
        "arm" => "armv7",
        _ => "unknown",
    }
}

/// True when this process runs inside WSL.
pub fn running_in_wsl() -> bool {
    is_wsl(&std::fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default())
}

pub fn is_wsl(kernel_release: &str) -> bool {
    kernel_release.to_ascii_lowercase().contains("microsoft")
}

/// Keeps a hostname printable and short: anything outside `[A-Za-z0-9._-]`
/// becomes `-`, and an empty name becomes `unknown`.
pub fn sanitize_hostname(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .take(253)
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '-' })
        .collect();
    if cleaned.is_empty() {
        "unknown".to_string()
    } else {
        cleaned
    }
}

fn raw_hostname() -> String {
    let mut buffer = [0u8; 256];
    // SAFETY: the pointer and length describe `buffer`, which outlives the call.
    let rc = unsafe { libc::gethostname(buffer.as_mut_ptr().cast(), buffer.len()) };
    if rc != 0 {
        return String::new();
    }
    let end = buffer.iter().position(|b| *b == 0).unwrap_or(buffer.len());
    String::from_utf8_lossy(&buffer[..end]).into_owned()
}

pub(crate) fn total_ram_bytes() -> u64 {
    // SAFETY: sysconf takes no pointers and only reads system configuration.
    let (pages, page_size) =
        unsafe { (libc::sysconf(libc::_SC_PHYS_PAGES), libc::sysconf(libc::_SC_PAGESIZE)) };
    if pages <= 0 || page_size <= 0 {
        return 0;
    }
    (pages as u64).saturating_mul(page_size as u64)
}

/// Free bytes available to this user on the filesystem holding `dir` (or its
/// nearest existing parent). Zero when it cannot be measured.
#[allow(clippy::unnecessary_cast)] // statvfs field widths differ per platform
pub fn disk_free_bytes(dir: &Path) -> u64 {
    use std::os::unix::ffi::OsStrExt;
    let Some(existing) = dir.ancestors().find(|path| path.exists()) else {
        return 0;
    };
    let Ok(c_path) = std::ffi::CString::new(existing.as_os_str().as_bytes()) else {
        return 0;
    };
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: `c_path` is a valid NUL-terminated string and `stats` points to
    // writable memory of the right size; it is only read after success.
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), stats.as_mut_ptr()) };
    if rc != 0 {
        return 0;
    }
    // SAFETY: statvfs returned 0, so it initialised `stats`.
    let stats = unsafe { stats.assume_init() };
    (stats.f_bavail as u64).saturating_mul(stats.f_frsize as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_plausible_facts_about_this_machine() {
        let report = HostReport::collect(Path::new("/"));
        assert!(!report.hostname.is_empty() && report.hostname.len() <= 253);
        assert!(report.ram_bytes > 64 * 1024 * 1024, "ram {}", report.ram_bytes);
        assert!(report.disk_free_bytes > 0);
        assert_eq!(report.agent_version, crate::VERSION);
        assert!(["linux", "macos"].contains(&report.os));
        assert!(["x86_64", "arm64", "armv7"].contains(&report.arch));
    }

    #[test]
    fn hostnames_are_made_printable() {
        assert_eq!(sanitize_hostname("old-thinkpad.local"), "old-thinkpad.local");
        assert_eq!(sanitize_hostname("Hamed's Mac\u{1b}[2J"), "Hamed-s-Mac--2J");
        assert_eq!(sanitize_hostname("  "), "unknown");
        assert_eq!(sanitize_hostname(&"a".repeat(400)).len(), 253);
    }

    #[test]
    fn arch_and_wsl_mapping() {
        assert_eq!(arch_name("aarch64"), "arm64");
        assert_eq!(arch_name("arm"), "armv7");
        assert_eq!(arch_name("x86_64"), "x86_64");
        assert_eq!(arch_name("riscv64"), "unknown");
        assert!(is_wsl("5.15.167.4-microsoft-standard-WSL2\n"));
        assert!(!is_wsl("6.8.0-139-generic\n"));
    }

    #[test]
    fn disk_free_uses_the_nearest_existing_parent() {
        let root = tempfile::tempdir().unwrap();
        assert!(disk_free_bytes(&root.path().join("not/yet/created")) > 0);
    }
}

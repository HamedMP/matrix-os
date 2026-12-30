//! Linux, WSL and container readings from `/proc` and `/sys`. The roots are
//! parameters so tests can replay captured files. Where the kernel offers no
//! pressure information the reading degrades to `unknown` instead of failing.

use std::fs;
use std::path::{Path, PathBuf};

use super::{
    disk_for, fold_footprints, is_agent_node_id, AgentFootprint, Cpu, Memory, Power, PressureReading, Sample,
    Sampler, AGENT_NODE_ENV, MAX_PROCESSES_SCANNED,
};
use crate::error::{Error, Result};

const MAX_SMALL_FILE_BYTES: u64 = 64 * 1024;
const MAX_ENVIRON_BYTES: u64 = 256 * 1024;

pub struct LinuxSampler {
    proc_root: PathBuf,
    sys_root: PathBuf,
    home: PathBuf,
    page_size: u64,
}

impl LinuxSampler {
    pub fn new(proc_root: &Path, sys_root: &Path, home: &Path) -> LinuxSampler {
        // SAFETY: sysconf takes no pointers and only reads system configuration.
        let page_size = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
        LinuxSampler {
            proc_root: proc_root.to_path_buf(),
            sys_root: sys_root.to_path_buf(),
            home: home.to_path_buf(),
            page_size: u64::try_from(page_size).unwrap_or(4096),
        }
    }

    fn agent_footprints(&self) -> Vec<AgentFootprint> {
        let Ok(entries) = fs::read_dir(&self.proc_root) else {
            return Vec::new();
        };
        let mut readings = Vec::new();
        for entry in entries.flatten().take(MAX_PROCESSES_SCANNED) {
            let name = entry.file_name();
            let Some(pid) = name.to_str().filter(|name| name.bytes().all(|b| b.is_ascii_digit())) else {
                continue;
            };
            let dir = self.proc_root.join(pid);
            // Other users' processes are unreadable and processes exit while
            // we scan; both are normal and simply skipped.
            let Some(environ) = read_capped(&dir.join("environ"), MAX_ENVIRON_BYTES) else {
                continue;
            };
            let Some(node_id) = agent_node_id(&environ) else {
                continue;
            };
            let Some(statm) = read_capped(&dir.join("statm"), MAX_SMALL_FILE_BYTES) else {
                continue;
            };
            if let Some(pages) = parse_statm_resident_pages(&String::from_utf8_lossy(&statm)) {
                readings.push((node_id, pages.saturating_mul(self.page_size)));
            }
        }
        fold_footprints(readings)
    }
}

/// What cgroup v2 memory limits leave this node: the smallest limit among
/// its cgroup and ancestors, and the smallest room left under any of them.
/// The two can come from different levels: a roomy leaf under a nearly full
/// parent has only the parent's headroom.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CgroupLimit {
    pub max_bytes: u64,
    pub headroom_bytes: u64,
}

impl LinuxSampler {
    /// The limits on this process's cgroup and its ancestors (cgroup v2). `None` when nothing limits it, which is the
    /// normal case outside containers and resource-limited services.
    fn cgroup_limit(&self) -> Option<CgroupLimit> {
        let membership = read_text(&self.proc_root.join("self/cgroup"))?;
        let relative = cgroup_v2_path(&membership)?;
        let root = self.sys_root.join("fs/cgroup");
        let mut dir = root.join(relative.trim_start_matches('/'));
        let mut tightest: Option<CgroupLimit> = None;
        // Bounded walk up to the cgroup root.
        for _ in 0..64 {
            let limit = read_text(&dir.join("memory.max")).and_then(|text| text.trim().parse::<u64>().ok());
            let current =
                read_text(&dir.join("memory.current")).and_then(|text| text.trim().parse::<u64>().ok());
            if let (Some(max_bytes), Some(current_bytes)) = (limit, current) {
                let headroom_bytes = max_bytes.saturating_sub(current_bytes);
                tightest = Some(match tightest {
                    None => CgroupLimit { max_bytes, headroom_bytes },
                    Some(known) => CgroupLimit {
                        max_bytes: known.max_bytes.min(max_bytes),
                        headroom_bytes: known.headroom_bytes.min(headroom_bytes),
                    },
                });
            }
            if dir == root || !dir.pop() || !dir.starts_with(&root) {
                break;
            }
        }
        tightest
    }
}

/// The path of the cgroup v2 membership line, `0::/user.slice/...`.
pub fn cgroup_v2_path(membership: &str) -> Option<&str> {
    membership
        .lines()
        .find_map(|line| line.strip_prefix("0::"))
        .filter(|path| path.starts_with('/') && !path.contains(".."))
}

/// Inside a memory-limited cgroup the host's free memory is not this
/// node's to give: report the limit as the total and what is left under it
/// as available, so placement does not schedule into a box that is full.
pub fn apply_cgroup_limit(memory: Memory, limit: Option<CgroupLimit>) -> Memory {
    match limit {
        Some(limit) => Memory {
            total_bytes: memory.total_bytes.min(limit.max_bytes),
            available_bytes: memory.available_bytes.min(limit.headroom_bytes),
            ..memory
        },
        None => memory,
    }
}

impl Sampler for LinuxSampler {
    fn sample(&mut self) -> Result<Sample> {
        let meminfo_path = self.proc_root.join("meminfo");
        let meminfo =
            fs::read_to_string(&meminfo_path).map_err(|err| Error::io("read", &meminfo_path, err))?;
        let memory = parse_meminfo(&meminfo).ok_or_else(|| {
            Error::local(format!("{} has no MemTotal, so memory cannot be measured.", meminfo_path.display()))
        })?;
        let memory = apply_cgroup_limit(memory, self.cgroup_limit());
        let pressure = read_text(&self.proc_root.join("pressure/memory"))
            .and_then(|text| parse_psi_memory(&text))
            .unwrap_or(PressureReading::Unknown);
        let load_1m =
            read_text(&self.proc_root.join("loadavg")).and_then(|text| parse_loadavg(&text)).unwrap_or(0.0);
        let cores =
            std::thread::available_parallelism().map_or(1, |n| u32::try_from(n.get()).unwrap_or(u32::MAX));
        Ok(Sample {
            memory,
            pressure,
            cpu: Cpu { cores, load_1m },
            disk: disk_for(&self.home),
            power: read_power(&self.sys_root.join("class/power_supply")),
            agent_footprints: self.agent_footprints(),
        })
    }
}

fn read_capped(path: &Path, max_bytes: u64) -> Option<Vec<u8>> {
    use std::io::Read;
    let file = fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    file.take(max_bytes).read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

fn read_text(path: &Path) -> Option<String> {
    read_capped(path, MAX_SMALL_FILE_BYTES).map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

/// Parses `/proc/meminfo`. `MemAvailable` (kernel 3.14+) is preferred; older
/// kernels fall back to free + buffers + cached. `None` without `MemTotal`.
pub fn parse_meminfo(text: &str) -> Option<Memory> {
    let field = |name: &str| -> Option<u64> {
        text.lines().find_map(|line| {
            let rest = line.strip_prefix(name)?.strip_prefix(':')?;
            let kib: u64 = rest.split_whitespace().next()?.parse().ok()?;
            Some(kib.saturating_mul(1024))
        })
    };
    let total_bytes = field("MemTotal")?;
    let available = field("MemAvailable").unwrap_or_else(|| {
        field("MemFree")
            .unwrap_or(0)
            .saturating_add(field("Buffers").unwrap_or(0))
            .saturating_add(field("Cached").unwrap_or(0))
    });
    let swap_total_bytes = field("SwapTotal").unwrap_or(0);
    let swap_free = field("SwapFree").unwrap_or(0);
    Some(Memory {
        total_bytes,
        available_bytes: available.min(total_bytes),
        swap_total_bytes,
        swap_used_bytes: swap_total_bytes.saturating_sub(swap_free),
        swap_growth_bytes_per_min: 0,
    })
}

/// Parses `/proc/pressure/memory`:
/// `some avg10=0.00 avg60=0.00 avg300=0.00 total=0` and the same for `full`.
/// Some kernels only print the `some` line; `full` then reads as zero.
pub fn parse_psi_memory(text: &str) -> Option<PressureReading> {
    let avg10 = |kind: &str| -> Option<f64> {
        text.lines().find_map(|line| {
            let mut words = line.split_whitespace();
            if words.next()? != kind {
                return None;
            }
            let value: f64 = words.find_map(|word| word.strip_prefix("avg10="))?.parse().ok()?;
            (value.is_finite() && (0.0..=100.0).contains(&value)).then_some(value)
        })
    };
    let some_avg10 = avg10("some")?;
    Some(PressureReading::LinuxPsi { some_avg10, full_avg10: avg10("full").unwrap_or(0.0) })
}

pub fn parse_loadavg(text: &str) -> Option<f64> {
    let value: f64 = text.split_whitespace().next()?.parse().ok()?;
    (value.is_finite() && value >= 0.0).then_some(value)
}

/// The second field of `/proc/<pid>/statm` is resident pages.
pub fn parse_statm_resident_pages(text: &str) -> Option<u64> {
    text.split_whitespace().nth(1)?.parse().ok()
}

/// Finds a valid agent node id in a NUL-separated process environment.
pub fn agent_node_id(environ: &[u8]) -> Option<String> {
    environ.split(|byte| *byte == 0).find_map(|entry| {
        let value = entry.strip_prefix(AGENT_NODE_ENV.as_bytes())?.strip_prefix(b"=")?;
        let value = std::str::from_utf8(value).ok()?;
        is_agent_node_id(value).then(|| value.to_string())
    })
}

/// Reads `/sys/class/power_supply`. A machine with no system battery (a
/// server, a Pi) counts as on AC. Peripheral batteries (`scope` = `Device`,
/// such as a wireless mouse) are ignored.
pub fn read_power(power_supply_dir: &Path) -> Power {
    let mut mains_online = false;
    let mut battery_pct: Option<u8> = None;
    let mut has_battery = false;
    if let Ok(entries) = fs::read_dir(power_supply_dir) {
        for entry in entries.flatten().take(64) {
            let dir = entry.path();
            let read = |name: &str| read_text(&dir.join(name)).map(|text| text.trim().to_string());
            if read("scope").as_deref() == Some("Device") {
                continue;
            }
            match read("type").as_deref() {
                Some("Battery") => {
                    has_battery = true;
                    if battery_pct.is_none() {
                        battery_pct =
                            read("capacity").and_then(|text| text.parse::<u8>().ok()).map(|pct| pct.min(100));
                    }
                }
                Some("Mains" | "USB" | "USB_C" | "USB_PD" | "Wireless") => {
                    mains_online |= read("online").as_deref() == Some("1");
                }
                _ => {}
            }
        }
    }
    Power { on_ac: mains_online || !has_battery, battery_pct, lid_inhibit_active: false }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MEMINFO: &str = "\
MemTotal:       16303428 kB
MemFree:         1203524 kB
MemAvailable:    9876540 kB
Buffers:          512000 kB
Cached:          6000000 kB
SwapCached:        12345 kB
SwapTotal:       4194300 kB
SwapFree:        3145728 kB
";

    #[test]
    fn meminfo_modern_kernel() {
        let memory = parse_meminfo(MEMINFO).unwrap();
        assert_eq!(memory.total_bytes, 16_303_428 * 1024);
        assert_eq!(memory.available_bytes, 9_876_540 * 1024);
        assert_eq!(memory.swap_total_bytes, 4_194_300 * 1024);
        assert_eq!(memory.swap_used_bytes, (4_194_300 - 3_145_728) * 1024);
    }

    #[test]
    fn meminfo_old_kernel_without_memavailable_and_without_swap() {
        let text = "MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 250 kB\n";
        let memory = parse_meminfo(text).unwrap();
        assert_eq!(memory.available_bytes, 400 * 1024);
        assert_eq!((memory.swap_total_bytes, memory.swap_used_bytes), (0, 0));
    }

    #[test]
    fn meminfo_garbage_is_none_not_a_panic() {
        assert_eq!(parse_meminfo(""), None);
        assert_eq!(parse_meminfo("MemTotal: lots kB\n"), None);
        assert_eq!(parse_meminfo("MemTotalish: 5 kB\n"), None);
        let clamped = parse_meminfo("MemTotal: 10 kB\nMemAvailable: 99 kB\n").unwrap();
        assert_eq!(clamped.available_bytes, clamped.total_bytes);
    }

    #[test]
    fn psi_parses_some_and_full() {
        let text = "some avg10=12.34 avg60=5.00 avg300=1.00 total=123456\nfull avg10=2.50 avg60=1.00 avg300=0.10 total=999\n";
        assert_eq!(
            parse_psi_memory(text),
            Some(PressureReading::LinuxPsi { some_avg10: 12.34, full_avg10: 2.5 })
        );
        assert_eq!(
            parse_psi_memory("some avg10=1.00 avg60=0.00 avg300=0.00 total=1\n"),
            Some(PressureReading::LinuxPsi { some_avg10: 1.0, full_avg10: 0.0 })
        );
    }

    #[test]
    fn psi_rejects_garbage() {
        for text in
            ["", "full avg10=1.00\n", "some avg10=NaN\n", "some avg10=250.0\n", "some avg10=-1\n", "some\n"]
        {
            assert_eq!(parse_psi_memory(text), None, "{text:?}");
        }
    }

    #[test]
    fn loadavg_and_statm() {
        assert_eq!(parse_loadavg("1.25 0.80 0.50 2/1234 5678\n"), Some(1.25));
        assert_eq!(parse_loadavg("nope"), None);
        assert_eq!(parse_loadavg("-1.0 0 0"), None);
        assert_eq!(parse_statm_resident_pages("25000 1200 300 1 0 800 0\n"), Some(1200));
        assert_eq!(parse_statm_resident_pages("25000"), None);
    }

    #[test]
    fn agent_id_is_found_only_as_an_exact_variable_with_a_valid_value() {
        assert_eq!(
            agent_node_id(b"PATH=/bin\0MATRIX_AGENT_NODE_ID=node-1\0HOME=/h\0"),
            Some("node-1".into())
        );
        assert_eq!(agent_node_id(b"XMATRIX_AGENT_NODE_ID=node-1\0"), None);
        assert_eq!(agent_node_id(b"MATRIX_AGENT_NODE_ID_OTHER=node-1\0"), None);
        assert_eq!(agent_node_id(b"MATRIX_AGENT_NODE_ID=bad id\0"), None);
        assert_eq!(agent_node_id(b"MATRIX_AGENT_NODE_ID=\0"), None);
        assert_eq!(agent_node_id(b""), None);
    }

    fn supply(dir: &Path, name: &str, files: &[(&str, &str)]) {
        let supply = dir.join(name);
        fs::create_dir_all(&supply).unwrap();
        for (file, content) in files {
            fs::write(supply.join(file), content).unwrap();
        }
    }

    #[test]
    fn power_on_battery_on_ac_and_without_a_battery() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(
            read_power(&root.path().join("missing")),
            Power { on_ac: true, battery_pct: None, lid_inhibit_active: false }
        );
        supply(root.path(), "BAT0", &[("type", "Battery\n"), ("capacity", "81\n")]);
        supply(root.path(), "AC", &[("type", "Mains\n"), ("online", "0\n")]);
        supply(
            root.path(),
            "hidpp_battery_0",
            &[("type", "Battery\n"), ("scope", "Device\n"), ("capacity", "5\n")],
        );
        assert_eq!(
            read_power(root.path()),
            Power { on_ac: false, battery_pct: Some(81), lid_inhibit_active: false }
        );
        fs::write(root.path().join("AC/online"), "1\n").unwrap();
        assert_eq!(
            read_power(root.path()),
            Power { on_ac: true, battery_pct: Some(81), lid_inhibit_active: false }
        );
    }

    /// A whole fake machine: the sampler must attribute memory to agents by
    /// the inherited environment variable and ignore everything else.
    #[test]
    fn sampler_reads_a_fixture_tree() {
        let root = tempfile::tempdir().unwrap();
        let proc_root = root.path().join("proc");
        let sys_root = root.path().join("sys");
        fs::create_dir_all(proc_root.join("pressure")).unwrap();
        fs::write(proc_root.join("meminfo"), MEMINFO).unwrap();
        fs::write(
            proc_root.join("pressure/memory"),
            "some avg10=11.00 avg60=0 avg300=0 total=1\nfull avg10=0.50 avg60=0 avg300=0 total=1\n",
        )
        .unwrap();
        fs::write(proc_root.join("loadavg"), "3.50 1.00 0.50 1/100 42\n").unwrap();
        let process = |pid: &str, environ: &[u8], statm: &str| {
            fs::create_dir_all(proc_root.join(pid)).unwrap();
            fs::write(proc_root.join(pid).join("environ"), environ).unwrap();
            fs::write(proc_root.join(pid).join("statm"), statm).unwrap();
        };
        process("100", b"MATRIX_AGENT_NODE_ID=node-a\0", "9 1000 0 0 0 0 0\n");
        process("101", b"X=1\0MATRIX_AGENT_NODE_ID=node-a\0", "9 500 0 0 0 0 0\n");
        process("200", b"MATRIX_AGENT_NODE_ID=node-b\0", "9 10 0 0 0 0 0\n");
        process("300", b"PATH=/bin\0", "9 99999 0 0 0 0 0\n");
        fs::create_dir_all(proc_root.join("400")).unwrap(); // exited mid-scan: no files
        fs::create_dir_all(proc_root.join("self")).unwrap();
        supply(&sys_root.join("class/power_supply"), "BAT0", &[("type", "Battery"), ("capacity", "40")]);

        let mut sampler = LinuxSampler::new(&proc_root, &sys_root, root.path());
        let page = sampler.page_size;
        let sample = sampler.sample().unwrap();
        assert_eq!(sample.pressure, PressureReading::LinuxPsi { some_avg10: 11.0, full_avg10: 0.5 });
        assert_eq!(sample.cpu.load_1m, 3.5);
        assert_eq!(sample.power, Power { on_ac: false, battery_pct: Some(40), lid_inhibit_active: false });
        assert_eq!(
            sample.agent_footprints,
            vec![
                AgentFootprint { node_id: "node-a".into(), rss_bytes: 1500 * page },
                AgentFootprint { node_id: "node-b".into(), rss_bytes: 10 * page },
            ]
        );
        assert!(sample.disk.free_bytes > 0);
    }

    #[test]
    fn a_memory_limited_cgroup_caps_what_the_node_reports() {
        const GIB: u64 = 1024 * 1024 * 1024;
        let root = tempfile::tempdir().unwrap();
        let (proc_root, sys_root) = (root.path().join("proc"), root.path().join("sys"));
        fs::create_dir_all(proc_root.join("self")).unwrap();
        fs::write(proc_root.join("meminfo"), MEMINFO).unwrap();
        fs::write(proc_root.join("self/cgroup"), "0::/user.slice/user-1000.slice/matrix.service\n").unwrap();
        let cgroup = sys_root.join("fs/cgroup");
        let leaf = cgroup.join("user.slice/user-1000.slice/matrix.service");
        fs::create_dir_all(&leaf).unwrap();
        // The leaf has no limit of its own; its parent allows 2 GiB, of
        // which 1.5 GiB is used. The host has ~9.4 GiB available.
        fs::write(leaf.join("memory.max"), "max\n").unwrap();
        fs::write(leaf.join("memory.current"), "1000\n").unwrap();
        let parent = cgroup.join("user.slice/user-1000.slice");
        fs::write(parent.join("memory.max"), format!("{}\n", 2 * GIB)).unwrap();
        fs::write(parent.join("memory.current"), format!("{}\n", 3 * GIB / 2)).unwrap();
        fs::write(cgroup.join("user.slice/memory.max"), "max\n").unwrap();

        let mut sampler = LinuxSampler::new(&proc_root, &sys_root, root.path());
        let memory = sampler.sample().unwrap().memory;
        assert_eq!(memory.total_bytes, 2 * GIB);
        assert_eq!(memory.available_bytes, GIB / 2);

        // A roomy leaf under a nearly full parent only has the parent's room:
        // the leaf may use 1 GiB and has used almost none of it.
        fs::write(leaf.join("memory.max"), format!("{GIB}\n")).unwrap();
        let memory = sampler.sample().unwrap().memory;
        assert_eq!(memory.total_bytes, GIB, "the smallest limit");
        assert_eq!(memory.available_bytes, GIB / 2, "the smallest headroom, which is the parent's");
        fs::write(leaf.join("memory.max"), "max\n").unwrap();

        // Without a limit the host figures stand.
        fs::write(parent.join("memory.max"), "max\n").unwrap();
        let memory = sampler.sample().unwrap().memory;
        assert_eq!(memory.total_bytes, 16_303_428 * 1024);
        assert_eq!(memory.available_bytes, 9_876_540 * 1024);
    }

    #[test]
    fn cgroup_membership_parsing_ignores_v1_lines_and_odd_paths() {
        assert_eq!(cgroup_v2_path("0::/user.slice/a.service\n"), Some("/user.slice/a.service"));
        assert_eq!(cgroup_v2_path("12:memory:/docker/abc\n0::/\n"), Some("/"));
        assert_eq!(cgroup_v2_path("12:memory:/docker/abc\n"), None);
        assert_eq!(cgroup_v2_path("0::/../../etc\n"), None);
        assert_eq!(cgroup_v2_path(""), None);
        let memory = parse_meminfo(MEMINFO).unwrap();
        let roomy = CgroupLimit { max_bytes: u64::MAX, headroom_bytes: u64::MAX };
        assert_eq!(apply_cgroup_limit(memory.clone(), Some(roomy)), memory);
        assert_eq!(apply_cgroup_limit(memory.clone(), None), memory);
    }

    #[test]
    fn missing_psi_degrades_to_unknown_and_missing_meminfo_is_an_error() {
        let root = tempfile::tempdir().unwrap();
        let proc_root = root.path().join("proc");
        fs::create_dir_all(&proc_root).unwrap();
        let mut sampler = LinuxSampler::new(&proc_root, &root.path().join("sys"), root.path());
        assert!(sampler.sample().unwrap_err().to_string().contains("meminfo"));
        fs::write(proc_root.join("meminfo"), MEMINFO).unwrap();
        let sample = sampler.sample().unwrap();
        assert_eq!(sample.pressure, PressureReading::Unknown);
        assert_eq!(sample.cpu.load_1m, 0.0);
        assert!(sample.agent_footprints.is_empty());
    }
}

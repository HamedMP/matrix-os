//! Capacity and memory-pressure reporting: the CJ-1 headroom payload that
//! capacity-aware job placement reads (spec 2798 §3.3 step 5, 2782 addendum
//! CJ-1 and CJ-7). Sampling only reads; it never changes the machine.

pub mod linux;
#[cfg(target_os = "macos")]
pub mod macos;
pub mod macos_parse;
pub mod pressure;
pub mod text;

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::Serialize;

use crate::error::Result;
use crate::log::rfc3339_utc;
use pressure::{PressureState, PressureTracker};

/// Agent processes carry this variable (children inherit it), so their
/// memory can be attributed to one agent node without a registry.
pub const AGENT_NODE_ENV: &str = "MATRIX_AGENT_NODE_ID";
/// Matches the placement side's cap on tracked nodes per computer.
pub const MAX_AGENT_FOOTPRINTS: usize = 1024;
pub const MAX_PROCESSES_SCANNED: usize = 20_000;

const SWAP_WINDOW_MS: u64 = 60_000;
const SWAP_MIN_SPAN_MS: u64 = 10_000;
const SWAP_HISTORY_CAP: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub swap_total_bytes: u64,
    pub swap_used_bytes: u64,
    pub swap_growth_bytes_per_min: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MacosLevel {
    Normal,
    Warn,
    Critical,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum PressureReading {
    /// Linux pressure stall information: percent of the last 10 s in which
    /// some / all tasks were stalled on memory.
    LinuxPsi {
        some_avg10: f64,
        full_avg10: f64,
    },
    MacosLevel {
        macos_level: MacosLevel,
    },
    /// No pressure source here (old kernel, some containers and WSL builds).
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cpu {
    pub cores: u32,
    #[serde(rename = "load1m")]
    pub load_1m: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Disk {
    pub free_bytes: u64,
    pub mount: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Power {
    pub on_ac: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub battery_pct: Option<u8>,
    /// The running node is holding the machine awake (plugged in, and the
    /// owner switched `keep awake on AC` on).
    pub lid_inhibit_active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFootprint {
    /// The agent node's id, from [`AGENT_NODE_ENV`].
    pub node_id: String,
    /// Resident memory of every process carrying that id.
    pub rss_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Profile {
    Standard,
    LowRam,
    ShellOnly,
}

/// One reading of the machine.
#[derive(Debug, Clone, PartialEq)]
pub struct Sample {
    pub memory: Memory,
    pub pressure: PressureReading,
    pub cpu: Cpu,
    pub disk: Disk,
    pub power: Power,
    pub agent_footprints: Vec<AgentFootprint>,
}

/// The CJ-1 payload, plus the node's own early-pressure verdict.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapacityReport {
    pub sampled_at: String,
    pub memory: Memory,
    pub pressure: PressureReading,
    pub pressure_state: PressureState,
    pub cpu: Cpu,
    pub disk: Disk,
    pub power: Power,
    pub agent_footprints: Vec<AgentFootprint>,
    pub profile: Profile,
    pub max_concurrent_agents: u32,
}

impl CapacityReport {
    /// Agents are running here, so the short reporting interval applies.
    pub fn is_active(&self) -> bool {
        !self.agent_footprints.is_empty()
    }
}

/// Reads the machine. Implementations fill `swap_growth_bytes_per_min` with
/// zero; [`Monitor`] computes it from consecutive samples.
pub trait Sampler: Send {
    fn sample(&mut self) -> Result<Sample>;
}

/// The sampler for the machine this binary runs on. `home` is where free
/// disk is measured.
pub fn system_sampler(home: &Path) -> Box<dyn Sampler> {
    #[cfg(target_os = "macos")]
    {
        Box::new(macos::MacosSampler::new(home))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Box::new(linux::LinuxSampler::new(Path::new("/proc"), Path::new("/sys"), home))
    }
}

/// Samples on demand and keeps the short history that swap growth and
/// sustained-pressure rules need.
pub struct Monitor {
    sampler: Box<dyn Sampler>,
    arch: &'static str,
    swap_history: VecDeque<(u64, u64)>,
    tracker: PressureTracker,
    /// Told the power source at every sample; answers whether the machine
    /// is being held awake. See [`crate::power::KeepAwake`].
    keep_awake: Option<Box<dyn FnMut(bool) -> bool>>,
}

impl Monitor {
    pub fn new(sampler: Box<dyn Sampler>, arch: &'static str) -> Monitor {
        Monitor {
            sampler,
            arch,
            swap_history: VecDeque::new(),
            tracker: PressureTracker::new(),
            keep_awake: None,
        }
    }

    /// Lets the monitor hold the machine awake while it is plugged in, and
    /// report that it does.
    pub fn with_keep_awake(mut self, keep_awake: Box<dyn FnMut(bool) -> bool>) -> Monitor {
        self.keep_awake = Some(keep_awake);
        self
    }

    /// Takes one sample. `now_ms` is a monotonic clock; `wall` stamps the report.
    pub fn tick(&mut self, now_ms: u64, wall: SystemTime) -> Result<CapacityReport> {
        let mut sample = self.sampler.sample()?;
        if let Some(keep_awake) = &mut self.keep_awake {
            sample.power.lid_inhibit_active = keep_awake(sample.power.on_ac);
        }
        sample.memory.swap_growth_bytes_per_min = self.swap_growth(now_ms, sample.memory.swap_used_bytes);
        let pressure_state = self.tracker.observe(&sample, now_ms);
        let (profile, max_concurrent_agents) = profile_for(sample.memory.total_bytes, self.arch);
        Ok(CapacityReport {
            sampled_at: rfc3339_utc(wall),
            memory: sample.memory,
            pressure: sample.pressure,
            pressure_state,
            cpu: sample.cpu,
            disk: sample.disk,
            power: sample.power,
            agent_footprints: sample.agent_footprints,
            profile,
            max_concurrent_agents,
        })
    }

    /// Swap growth per minute against the oldest sample from the last
    /// minute. Shrinking swap, or too short a span to judge, counts as zero.
    fn swap_growth(&mut self, now_ms: u64, used: u64) -> u64 {
        while self.swap_history.front().is_some_and(|(at, _)| now_ms.saturating_sub(*at) > SWAP_WINDOW_MS) {
            self.swap_history.pop_front();
        }
        let growth = match self.swap_history.front() {
            Some((at, then)) if now_ms.saturating_sub(*at) >= SWAP_MIN_SPAN_MS => {
                let span = u128::from(now_ms - at);
                let rate = u128::from(used.saturating_sub(*then)) * 60_000 / span;
                u64::try_from(rate).unwrap_or(u64::MAX)
            }
            _ => 0,
        };
        if self.swap_history.len() == SWAP_HISTORY_CAP {
            self.swap_history.pop_front();
        }
        self.swap_history.push_back((now_ms, used));
        growth
    }
}

/// RAM tiers from spec 2798 §3.2. Thresholds sit 7% under the nominal
/// 2 GB / 4 GB so a "4 GB" machine, which reports a little less once
/// firmware takes its share, still counts as 4 GB. `armv7` is always at most
/// low-RAM. Standard machines get one agent slot per 2 GB (the CJ-2 default
/// estimate) of the 80% that placement may fill (CJ-3).
pub fn profile_for(total_bytes: u64, arch: &str) -> (Profile, u32) {
    const LOW_RAM_FLOOR: u64 = 1_860_000_000;
    const STANDARD_FLOOR: u64 = 3_720_000_000;
    const AGENT_ESTIMATE: u64 = 2_000_000_000;
    if total_bytes < LOW_RAM_FLOOR {
        (Profile::ShellOnly, 0)
    } else if total_bytes < STANDARD_FLOOR || arch == "armv7" {
        (Profile::LowRam, 1)
    } else {
        let slots = (total_bytes / 5 * 4) / AGENT_ESTIMATE;
        (Profile::Standard, u32::try_from(slots).unwrap_or(u32::MAX).clamp(1, 64))
    }
}

/// The mount point of the filesystem that holds `dir`: the highest ancestor
/// on the same device.
pub fn mount_point(dir: &Path) -> PathBuf {
    use std::os::unix::fs::MetadataExt;
    let Some(start) = dir.ancestors().find(|path| path.exists()) else {
        return PathBuf::from("/");
    };
    let Ok(device) = std::fs::metadata(start).map(|meta| meta.dev()) else {
        return PathBuf::from("/");
    };
    let mut mount = start;
    for ancestor in start.ancestors().skip(1) {
        match std::fs::metadata(ancestor) {
            Ok(meta) if meta.dev() == device => mount = ancestor,
            _ => break,
        }
    }
    mount.to_path_buf()
}

pub fn disk_for(home: &Path) -> Disk {
    Disk {
        free_bytes: crate::hostinfo::disk_free_bytes(home),
        mount: mount_point(home).to_string_lossy().into_owned(),
    }
}

/// An agent node id as it may appear in a process environment.
pub fn is_agent_node_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'))
}

/// Sums per-process readings into per-agent footprints: sorted by id, and
/// capped by keeping the largest so the payload stays bounded.
pub fn fold_footprints(readings: impl IntoIterator<Item = (String, u64)>) -> Vec<AgentFootprint> {
    let mut totals: std::collections::BTreeMap<String, u64> = std::collections::BTreeMap::new();
    for (node_id, rss_bytes) in readings {
        let total = totals.entry(node_id).or_insert(0);
        *total = total.saturating_add(rss_bytes);
    }
    let mut footprints: Vec<AgentFootprint> =
        totals.into_iter().map(|(node_id, rss_bytes)| AgentFootprint { node_id, rss_bytes }).collect();
    if footprints.len() > MAX_AGENT_FOOTPRINTS {
        footprints.sort_by(|a, b| b.rss_bytes.cmp(&a.rss_bytes).then_with(|| a.node_id.cmp(&b.node_id)));
        footprints.truncate(MAX_AGENT_FOOTPRINTS);
        footprints.sort_by(|a, b| a.node_id.cmp(&b.node_id));
    }
    footprints
}

#[cfg(test)]
pub mod testing {
    use super::*;

    /// A healthy 16 GiB machine.
    pub fn sample() -> Sample {
        const GIB: u64 = 1024 * 1024 * 1024;
        Sample {
            memory: Memory {
                total_bytes: 16 * GIB,
                available_bytes: 10 * GIB,
                swap_total_bytes: 4 * GIB,
                swap_used_bytes: 0,
                swap_growth_bytes_per_min: 0,
            },
            pressure: PressureReading::LinuxPsi { some_avg10: 0.0, full_avg10: 0.0 },
            cpu: Cpu { cores: 8, load_1m: 0.5 },
            disk: Disk { free_bytes: 100 * GIB, mount: "/".into() },
            power: Power { on_ac: true, battery_pct: None, lid_inhibit_active: false },
            agent_footprints: vec![],
        }
    }

    /// Replays a fixed list of samples, then repeats the last one.
    pub struct Scripted(pub Vec<Sample>);

    impl Sampler for Scripted {
        fn sample(&mut self) -> Result<Sample> {
            Ok(if self.0.len() > 1 { self.0.remove(0) } else { self.0[0].clone() })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::{sample, Scripted};
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    const MIB: u64 = 1024 * 1024;

    fn with_swap(used: u64) -> Sample {
        let mut s = sample();
        s.memory.swap_used_bytes = used;
        s
    }

    fn wall() -> SystemTime {
        UNIX_EPOCH + Duration::from_millis(1_796_752_805_123)
    }

    #[test]
    fn the_report_says_when_the_machine_is_being_held_awake() {
        let mut plugged = sample();
        plugged.power = Power { on_ac: true, battery_pct: Some(90), lid_inhibit_active: false };
        let mut battery = plugged.clone();
        battery.power.on_ac = false;
        let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let record = std::rc::Rc::clone(&seen);
        // Holds exactly while plugged in, as the real one does when it is on.
        let mut monitor = Monitor::new(Box::new(Scripted(vec![plugged, battery])), "x86_64").with_keep_awake(
            Box::new(move |on_ac| {
                record.borrow_mut().push(on_ac);
                on_ac
            }),
        );
        assert!(monitor.tick(0, wall()).unwrap().power.lid_inhibit_active);
        assert!(!monitor.tick(15_000, wall()).unwrap().power.lid_inhibit_active);
        assert_eq!(*seen.borrow(), vec![true, false]);
        // Without it, nothing is ever claimed.
        let mut plain = Monitor::new(Box::new(Scripted(vec![sample()])), "x86_64");
        assert!(!plain.tick(0, wall()).unwrap().power.lid_inhibit_active);
    }

    #[test]
    fn report_serializes_as_the_cj1_payload() {
        let mut s = sample();
        s.power = Power { on_ac: false, battery_pct: Some(81), lid_inhibit_active: false };
        s.agent_footprints = vec![AgentFootprint { node_id: "node-a".into(), rss_bytes: 5 }];
        let mut monitor = Monitor::new(Box::new(Scripted(vec![s])), "x86_64");
        let report = monitor.tick(0, wall()).unwrap();
        assert!(report.is_active());
        assert_eq!(
            serde_json::to_value(&report).unwrap(),
            serde_json::json!({
                "sampledAt": "2026-12-08T18:00:05.123Z",
                "memory": {
                    "totalBytes": 17179869184u64, "availableBytes": 10737418240u64,
                    "swapTotalBytes": 4294967296u64, "swapUsedBytes": 0, "swapGrowthBytesPerMin": 0
                },
                "pressure": { "kind": "linux_psi", "someAvg10": 0.0, "fullAvg10": 0.0 },
                "pressureState": { "level": "ok", "reasons": [] },
                "cpu": { "cores": 8, "load1m": 0.5 },
                "disk": { "freeBytes": 107374182400u64, "mount": "/" },
                "power": { "onAc": false, "batteryPct": 81, "lidInhibitActive": false },
                "agentFootprints": [{ "nodeId": "node-a", "rssBytes": 5 }],
                "profile": "standard",
                "maxConcurrentAgents": 6
            })
        );
    }

    #[test]
    fn pressure_variants_serialize_with_their_kind() {
        let macos = PressureReading::MacosLevel { macos_level: MacosLevel::Warn };
        assert_eq!(
            serde_json::to_value(macos).unwrap(),
            serde_json::json!({ "kind": "macos_level", "macosLevel": "warn" })
        );
        assert_eq!(
            serde_json::to_value(PressureReading::Unknown).unwrap(),
            serde_json::json!({ "kind": "unknown" })
        );
    }

    #[test]
    fn swap_growth_is_a_per_minute_rate_over_the_last_minute() {
        let script = vec![with_swap(0), with_swap(64 * MIB), with_swap(128 * MIB), with_swap(128 * MIB)];
        let mut monitor = Monitor::new(Box::new(Scripted(script)), "x86_64");
        assert_eq!(monitor.tick(0, wall()).unwrap().memory.swap_growth_bytes_per_min, 0);
        // 64 MiB in 15 s is 256 MiB per minute.
        assert_eq!(monitor.tick(15_000, wall()).unwrap().memory.swap_growth_bytes_per_min, 256 * MIB);
        assert_eq!(monitor.tick(30_000, wall()).unwrap().memory.swap_growth_bytes_per_min, 256 * MIB);
        // Flat since then: 128 MiB over the 60 s window.
        assert_eq!(monitor.tick(60_000, wall()).unwrap().memory.swap_growth_bytes_per_min, 128 * MIB);
    }

    #[test]
    fn swap_growth_ignores_shrinking_swap_and_too_short_spans() {
        let script = vec![with_swap(512 * MIB), with_swap(900 * MIB), with_swap(100 * MIB)];
        let mut monitor = Monitor::new(Box::new(Scripted(script)), "x86_64");
        monitor.tick(0, wall()).unwrap();
        assert_eq!(
            monitor.tick(2_000, wall()).unwrap().memory.swap_growth_bytes_per_min,
            0,
            "2 s is too short"
        );
        assert_eq!(monitor.tick(20_000, wall()).unwrap().memory.swap_growth_bytes_per_min, 0, "swap shrank");
    }

    #[test]
    fn sustained_swap_growth_marks_the_machine_pressured() {
        let script: Vec<Sample> = (0..=10).map(|i| with_swap(i * 80 * MIB)).collect();
        let mut monitor = Monitor::new(Box::new(Scripted(script)), "x86_64");
        let mut levels = Vec::new();
        for i in 0..=10u64 {
            levels.push(monitor.tick(i * 15_000, wall()).unwrap().pressure_state.level);
        }
        // 320 MiB/min from the second sample on; pressured two minutes later.
        assert_eq!(levels[8], pressure::PressureLevel::Ok);
        assert_eq!(levels[9], pressure::PressureLevel::Pressured);
    }

    #[test]
    fn history_stays_bounded() {
        let mut monitor = Monitor::new(Box::new(Scripted(vec![sample()])), "x86_64");
        for i in 0..1000u64 {
            monitor.tick(i * 100, wall()).unwrap();
        }
        assert!(monitor.swap_history.len() <= SWAP_HISTORY_CAP);
    }

    #[test]
    fn ram_tiers_follow_the_spec() {
        const GB: u64 = 1_000_000_000;
        assert_eq!(profile_for(GB, "x86_64"), (Profile::ShellOnly, 0));
        assert_eq!(profile_for(2 * GB, "arm64"), (Profile::LowRam, 1));
        assert_eq!(profile_for(1_900_000_000, "arm64"), (Profile::LowRam, 1), "a 2 GB Pi reports under 2 GB");
        assert_eq!(profile_for(3_500_000_000, "x86_64"), (Profile::LowRam, 1));
        assert_eq!(profile_for(3_900_000_000, "x86_64"), (Profile::Standard, 1), "a 4 GB laptop");
        assert_eq!(profile_for(8 * GB, "x86_64"), (Profile::Standard, 3));
        assert_eq!(profile_for(8 * GB, "armv7"), (Profile::LowRam, 1), "armv7 is never standard");
        assert_eq!(profile_for(64 * GB, "arm64"), (Profile::Standard, 25));
        assert_eq!(profile_for(u64::MAX, "x86_64").1, 64);
    }

    #[test]
    fn footprints_are_summed_sorted_and_capped_keeping_the_largest() {
        let folded = fold_footprints(vec![("b".to_string(), 5), ("a".to_string(), 1), ("b".to_string(), 7)]);
        assert_eq!(
            folded,
            vec![
                AgentFootprint { node_id: "a".into(), rss_bytes: 1 },
                AgentFootprint { node_id: "b".into(), rss_bytes: 12 }
            ]
        );
        let many = (0..MAX_AGENT_FOOTPRINTS as u64 + 10).map(|i| (format!("n{i:05}"), i));
        let capped = fold_footprints(many);
        assert_eq!(capped.len(), MAX_AGENT_FOOTPRINTS);
        assert_eq!(capped[0].node_id, "n00010", "the ten smallest were dropped");
    }

    #[test]
    fn agent_ids_are_validated() {
        assert!(is_agent_node_id("node_01HZX.a:b-c"));
        assert!(!is_agent_node_id(""));
        assert!(!is_agent_node_id("has space"));
        assert!(!is_agent_node_id("new\nline"));
        assert!(!is_agent_node_id(&"x".repeat(129)));
    }

    #[test]
    fn mount_point_of_root_is_root_and_missing_dirs_resolve_upward() {
        assert_eq!(mount_point(Path::new("/")), PathBuf::from("/"));
        let dir = tempfile::tempdir().unwrap();
        let mount = mount_point(&dir.path().join("not/there"));
        assert!(dir.path().starts_with(&mount), "{mount:?}");
    }

    #[test]
    fn the_real_machine_yields_a_plausible_report() {
        let mut monitor =
            Monitor::new(system_sampler(Path::new("/")), crate::hostinfo::arch_name(std::env::consts::ARCH));
        let report = monitor.tick(0, SystemTime::now()).unwrap();
        assert!(report.memory.total_bytes > 64 * MIB);
        assert!(report.memory.available_bytes <= report.memory.total_bytes);
        assert!(report.memory.swap_used_bytes <= report.memory.swap_total_bytes);
        assert!(report.cpu.cores >= 1);
        assert!(report.cpu.load_1m >= 0.0);
        assert!(report.disk.free_bytes > 0);
        assert!(report.disk.mount.starts_with('/'));
    }
}

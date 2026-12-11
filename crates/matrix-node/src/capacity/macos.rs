//! macOS readings. Memory totals, swap and the pressure level come from
//! `sysctl`; reclaimable memory and power come from the system's own
//! `vm_stat` and `pmset` tools (run with a deadline); per-agent memory comes
//! from `libproc`. Parsing lives in `macos_parse.rs` so it is tested on
//! every platform.

use std::ffi::CStr;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use super::macos_parse::{
    agent_node_id_from_procargs2, parse_pmset_batt, parse_vm_stat_available_bytes, pressure_level,
};
use super::{
    disk_for, fold_footprints, AgentFootprint, Cpu, Memory, Power, PressureReading, Sample, Sampler,
    MAX_PROCESSES_SCANNED,
};
use crate::error::{Error, Result};
use crate::exec::run_with_timeout;

const TOOL_TIMEOUT: Duration = Duration::from_secs(2);
/// Upper bound for one process's argument and environment block.
const MAX_PROCARGS_BYTES: usize = 1024 * 1024;

pub struct MacosSampler {
    home: PathBuf,
}

impl MacosSampler {
    pub fn new(home: &Path) -> MacosSampler {
        MacosSampler { home: home.to_path_buf() }
    }
}

impl Sampler for MacosSampler {
    fn sample(&mut self) -> Result<Sample> {
        let total_bytes: u64 = sysctl_value(c"hw.memsize")
            .ok_or_else(|| Error::local("macOS did not report this machine's memory size (hw.memsize)."))?;
        let available_bytes = tool_output("/usr/bin/vm_stat", &[])
            .and_then(|text| parse_vm_stat_available_bytes(&text))
            .unwrap_or(0)
            .min(total_bytes);
        let swap: Option<libc::xsw_usage> = sysctl_value(c"vm.swapusage");
        let pressure = sysctl_value::<i32>(c"kern.memorystatus_vm_pressure_level")
            .map_or(PressureReading::Unknown, |level| PressureReading::MacosLevel {
                macos_level: pressure_level(level),
            });
        let power = tool_output("/usr/bin/pmset", &["-g", "batt"])
            .map_or(Power { on_ac: true, battery_pct: None, lid_inhibit_active: false }, |text| {
                parse_pmset_batt(&text)
            });
        let cores =
            std::thread::available_parallelism().map_or(1, |n| u32::try_from(n.get()).unwrap_or(u32::MAX));
        Ok(Sample {
            memory: Memory {
                total_bytes,
                available_bytes,
                swap_total_bytes: swap.map_or(0, |usage| usage.xsu_total),
                swap_used_bytes: swap.map_or(0, |usage| usage.xsu_used),
                swap_growth_bytes_per_min: 0,
            },
            pressure,
            cpu: Cpu { cores, load_1m: load_1m() },
            disk: disk_for(&self.home),
            power,
            agent_footprints: agent_footprints(),
        })
    }
}

fn tool_output(program: &str, args: &[&str]) -> Option<String> {
    let output = run_with_timeout(Command::new(program).args(args), TOOL_TIMEOUT).ok()?;
    output.success.then_some(output.stdout)
}

/// Reads a fixed-size `sysctl` value. `None` if the name is unknown or the
/// kernel's value is not exactly `size_of::<T>()` bytes.
fn sysctl_value<T: Copy>(name: &CStr) -> Option<T> {
    let mut value = std::mem::MaybeUninit::<T>::uninit();
    let mut size = std::mem::size_of::<T>();
    // SAFETY: `name` is NUL-terminated, `value` is writable for `size`
    // bytes, and no new value is being set.
    let rc = unsafe {
        libc::sysctlbyname(name.as_ptr(), value.as_mut_ptr().cast(), &mut size, std::ptr::null_mut(), 0)
    };
    if rc != 0 || size != std::mem::size_of::<T>() {
        return None;
    }
    // SAFETY: the kernel wrote exactly `size_of::<T>()` bytes, and `T` is a
    // plain-data type for every caller in this file.
    Some(unsafe { value.assume_init() })
}

fn load_1m() -> f64 {
    let mut loads = [0f64; 1];
    // SAFETY: `loads` has room for the one element requested.
    let filled = unsafe { libc::getloadavg(loads.as_mut_ptr(), 1) };
    if filled == 1 && loads[0].is_finite() && loads[0] >= 0.0 {
        loads[0]
    } else {
        0.0
    }
}

fn agent_footprints() -> Vec<AgentFootprint> {
    let mut readings = Vec::new();
    for pid in all_pids().into_iter().take(MAX_PROCESSES_SCANNED) {
        // Other users' processes refuse both calls; exited ones too. Skip.
        let Some(node_id) = procargs2(pid).and_then(|buffer| agent_node_id_from_procargs2(&buffer)) else {
            continue;
        };
        if let Some(rss_bytes) = resident_bytes(pid) {
            readings.push((node_id, rss_bytes));
        }
    }
    fold_footprints(readings)
}

fn all_pids() -> Vec<libc::pid_t> {
    // SAFETY: a null buffer with size 0 only asks how many pids exist.
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    let Ok(count) = usize::try_from(count) else {
        return Vec::new();
    };
    // Leave room for processes that start between the two calls.
    let mut pids = vec![0 as libc::pid_t; count.saturating_add(64).min(MAX_PROCESSES_SCANNED)];
    let Ok(bytes) = libc::c_int::try_from(std::mem::size_of_val(pids.as_slice())) else {
        return Vec::new();
    };
    // SAFETY: `pids` is writable for `bytes` bytes.
    let filled = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
    let Ok(filled) = usize::try_from(filled) else {
        return Vec::new();
    };
    pids.truncate(filled.min(pids.len()));
    pids.retain(|pid| *pid > 0);
    pids
}

fn procargs2(pid: libc::pid_t) -> Option<Vec<u8>> {
    let mut name = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let mut size = 0usize;
    // SAFETY: a null output buffer only asks for the required size.
    let rc = unsafe {
        libc::sysctl(name.as_mut_ptr(), 3, std::ptr::null_mut(), &mut size, std::ptr::null_mut(), 0)
    };
    if rc != 0 || size == 0 || size > MAX_PROCARGS_BYTES {
        return None;
    }
    let mut buffer = vec![0u8; size];
    // SAFETY: `buffer` is writable for `size` bytes; the kernel updates
    // `size` to what it actually wrote.
    let rc = unsafe {
        libc::sysctl(name.as_mut_ptr(), 3, buffer.as_mut_ptr().cast(), &mut size, std::ptr::null_mut(), 0)
    };
    if rc != 0 || size > buffer.len() {
        return None;
    }
    buffer.truncate(size);
    Some(buffer)
}

fn resident_bytes(pid: libc::pid_t) -> Option<u64> {
    let mut info = std::mem::MaybeUninit::<libc::proc_taskinfo>::uninit();
    let size = libc::c_int::try_from(std::mem::size_of::<libc::proc_taskinfo>()).ok()?;
    // SAFETY: `info` is writable for `size` bytes.
    let written =
        unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTASKINFO, 0, info.as_mut_ptr().cast(), size) };
    if written != size {
        return None;
    }
    // SAFETY: proc_pidinfo reported that it filled the whole structure.
    Some(unsafe { info.assume_init() }.pti_resident_size)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_mac_reports_memory_pressure_and_power() {
        let mut sampler = MacosSampler::new(Path::new("/"));
        let sample = sampler.sample().unwrap();
        assert!(sample.memory.total_bytes > 1 << 30);
        assert!(sample.memory.available_bytes > 0, "vm_stat should be readable");
        assert!(matches!(sample.pressure, PressureReading::MacosLevel { .. }));
        assert!(sample.cpu.cores >= 1);
    }

    #[test]
    fn this_process_is_visible_to_libproc() {
        let me = libc::pid_t::try_from(std::process::id()).unwrap();
        assert!(all_pids().contains(&me));
        assert!(resident_bytes(me).unwrap() > 0);
        assert!(procargs2(me).unwrap().len() > 4);
    }

    #[test]
    fn unknown_sysctl_and_wrong_size_are_none() {
        assert_eq!(sysctl_value::<i32>(c"matrix.no.such.sysctl"), None);
        assert_eq!(sysctl_value::<u8>(c"hw.memsize"), None);
    }
}

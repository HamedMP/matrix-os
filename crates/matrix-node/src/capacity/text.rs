//! The plain-text view of a capacity report for `matrix-node capacity`.

use super::pressure::PressureLevel;
use super::{CapacityReport, PressureReading, Profile};

pub fn render(report: &CapacityReport) -> String {
    let memory = &report.memory;
    let mut lines = vec![format!(
        "Memory:   {} available of {}",
        human_bytes(memory.available_bytes),
        human_bytes(memory.total_bytes)
    )];
    lines.push(if memory.swap_total_bytes == 0 {
        "Swap:     none".to_string()
    } else {
        format!(
            "Swap:     {} used of {}",
            human_bytes(memory.swap_used_bytes),
            human_bytes(memory.swap_total_bytes)
        )
    });
    let level = match report.pressure_state.level {
        PressureLevel::Ok => "ok",
        PressureLevel::Pressured => "pressured (new work is held back)",
        PressureLevel::Critical => "critical (close to running out of memory)",
    };
    let source = match report.pressure {
        PressureReading::LinuxPsi { some_avg10, full_avg10 } => {
            format!("stalled {some_avg10:.1}% some, {full_avg10:.1}% all, over 10 s")
        }
        PressureReading::MacosLevel { macos_level } => format!("macOS level {macos_level:?}").to_lowercase(),
        PressureReading::Unknown => "this system reports no pressure signal".to_string(),
    };
    lines.push(format!("Pressure: {level}; {source}"));
    lines.push(format!("CPU:      {} cores, load {:.2}", report.cpu.cores, report.cpu.load_1m));
    lines.push(format!("Disk:     {} free on {}", human_bytes(report.disk.free_bytes), report.disk.mount));
    lines.push(match (report.power.on_ac, report.power.battery_pct) {
        (true, Some(pct)) => format!("Power:    plugged in, battery {pct}%"),
        (true, None) => "Power:    plugged in".to_string(),
        (false, Some(pct)) => format!("Power:    on battery, {pct}%"),
        (false, None) => "Power:    on battery".to_string(),
    });
    let agents_rss: u64 = report.agent_footprints.iter().map(|f| f.rss_bytes).sum();
    lines.push(match report.agent_footprints.len() {
        0 => "Agents:   none running".to_string(),
        count => format!("Agents:   {count} running, using {}", human_bytes(agents_rss)),
    });
    lines.push(match report.profile {
        Profile::Standard => {
            format!("Profile:  standard, up to {} agents at once", report.max_concurrent_agents)
        }
        Profile::LowRam => "Profile:  low RAM, one agent at a time".to_string(),
        Profile::ShellOnly => {
            "Profile:  shell only (under 2 GB RAM): terminals and light scripts".to_string()
        }
    });
    let mut text = lines.join("\n");
    text.push('\n');
    text
}

/// Decimal units, the way the spec and disk vendors count (`7.9 GB`).
pub fn human_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1000.0 && unit < UNITS.len() - 1 {
        value /= 1000.0;
        unit += 1;
    }
    if unit == 0 {
        format!("{bytes} B")
    } else {
        format!("{value:.1} {}", UNITS[unit])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capacity::testing::{sample, Scripted};
    use crate::capacity::{AgentFootprint, MacosLevel, Monitor, Power};

    fn report_of(sample: crate::capacity::Sample, arch: &'static str) -> CapacityReport {
        Monitor::new(Box::new(Scripted(vec![sample])), arch).tick(0, std::time::UNIX_EPOCH).unwrap()
    }

    #[test]
    fn human_bytes_uses_decimal_units() {
        assert_eq!(human_bytes(0), "0 B");
        assert_eq!(human_bytes(999), "999 B");
        assert_eq!(human_bytes(1_500), "1.5 KB");
        assert_eq!(human_bytes(7_900_000_000), "7.9 GB");
        assert_eq!(human_bytes(u64::MAX), "18446744.1 TB");
    }

    #[test]
    fn a_healthy_machine_reads_plainly() {
        let text = render(&report_of(sample(), "x86_64"));
        assert_eq!(
            text,
            "Memory:   10.7 GB available of 17.2 GB\n\
             Swap:     0 B used of 4.3 GB\n\
             Pressure: ok; stalled 0.0% some, 0.0% all, over 10 s\n\
             CPU:      8 cores, load 0.50\n\
             Disk:     107.4 GB free on /\n\
             Power:    plugged in\n\
             Agents:   none running\n\
             Profile:  standard, up to 6 agents at once\n"
        );
    }

    #[test]
    fn a_struggling_laptop_says_what_is_wrong() {
        let mut s = sample();
        s.memory.total_bytes = 3_000_000_000;
        s.memory.available_bytes = 100_000_000;
        s.memory.swap_total_bytes = 0;
        s.pressure = PressureReading::MacosLevel { macos_level: MacosLevel::Critical };
        s.power = Power { on_ac: false, battery_pct: Some(12), lid_inhibit_active: false };
        s.agent_footprints = vec![
            AgentFootprint { node_id: "a".into(), rss_bytes: 600_000_000 },
            AgentFootprint { node_id: "b".into(), rss_bytes: 400_000_000 },
        ];
        let text = render(&report_of(s, "arm64"));
        assert!(text.contains("Swap:     none"), "{text}");
        assert!(text.contains("Pressure: critical"), "{text}");
        assert!(text.contains("macos level critical"), "{text}");
        assert!(text.contains("Power:    on battery, 12%"), "{text}");
        assert!(text.contains("Agents:   2 running, using 1.0 GB"), "{text}");
        assert!(text.contains("Profile:  low RAM"), "{text}");
    }

    #[test]
    fn unknown_pressure_is_said_plainly() {
        let s = crate::capacity::Sample { pressure: PressureReading::Unknown, ..sample() };
        assert!(render(&report_of(s, "x86_64")).contains("reports no pressure signal"));
    }
}

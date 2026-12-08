//! Parsers for macOS readings. They are pure and built on every platform,
//! so the Linux test run covers them too; the system calls that feed them
//! live in `macos.rs`.

use super::{is_agent_node_id, MacosLevel, Power, AGENT_NODE_ENV};

/// `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warn, 4 critical.
pub fn pressure_level(value: i32) -> MacosLevel {
    match value {
        4 => MacosLevel::Critical,
        2 => MacosLevel::Warn,
        _ => MacosLevel::Normal,
    }
}

/// Memory that can be handed out without swapping, from `vm_stat` output:
/// free + inactive + speculative + purgeable pages. `None` if the page size
/// or the free count is missing.
pub fn parse_vm_stat_available_bytes(text: &str) -> Option<u64> {
    let page_size: u64 = text
        .lines()
        .next()?
        .split_once("page size of ")?
        .1
        .split_whitespace()
        .next()?
        .parse()
        .ok()
        .filter(|size| (512..=1 << 20).contains(size))?;
    let pages = |label: &str| -> Option<u64> {
        text.lines().find_map(|line| {
            let rest = line.strip_prefix(label)?.strip_prefix(':')?;
            rest.trim().trim_end_matches('.').parse().ok()
        })
    };
    let total = pages("Pages free")?
        .saturating_add(pages("Pages inactive").unwrap_or(0))
        .saturating_add(pages("Pages speculative").unwrap_or(0))
        .saturating_add(pages("Pages purgeable").unwrap_or(0));
    Some(total.saturating_mul(page_size))
}

/// Parses `pmset -g batt`. A Mac with no battery line (mini, Studio) is on
/// AC. Unreadable output also counts as AC, the state that changes nothing.
pub fn parse_pmset_batt(text: &str) -> Power {
    let on_battery = text.lines().next().is_some_and(|line| line.contains("'Battery Power'"));
    let battery_pct = text.lines().skip(1).find_map(|line| {
        let before = line.split_once('%')?.0;
        let digits: String = before.chars().rev().take_while(char::is_ascii_digit).collect();
        let digits: String = digits.chars().rev().collect();
        digits.parse::<u8>().ok().map(|pct| pct.min(100))
    });
    Power { on_ac: !on_battery, battery_pct, lid_inhibit_active: false }
}

/// Finds a valid agent node id in a `KERN_PROCARGS2` buffer:
/// `argc: i32`, the executable path, NUL padding, `argc` argument strings,
/// then the environment strings up to an empty one.
pub fn agent_node_id_from_procargs2(buffer: &[u8]) -> Option<String> {
    let argc = usize::try_from(i32::from_ne_bytes(buffer.get(..4)?.try_into().ok()?)).ok()?;
    let mut rest = buffer.get(4..)?;
    // Executable path, then the padding that follows it.
    rest = &rest[rest.iter().position(|b| *b == 0)?..];
    rest = &rest[rest.iter().position(|b| *b != 0)?..];
    for _ in 0..argc {
        let end = rest.iter().position(|b| *b == 0)?;
        rest = rest.get(end + 1..)?;
    }
    let prefix = AGENT_NODE_ENV.as_bytes();
    rest.split(|b| *b == 0).take_while(|entry| !entry.is_empty()).find_map(|entry| {
        let value = entry.strip_prefix(prefix)?.strip_prefix(b"=")?;
        let value = std::str::from_utf8(value).ok()?;
        is_agent_node_id(value).then(|| value.to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const VM_STAT: &str = "\
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               10000.
Pages active:                            400000.
Pages inactive:                          200000.
Pages speculative:                         5000.
Pages throttled:                              0.
Pages wired down:                        150000.
Pages purgeable:                           2500.
\"Translation faults\":                 123456789.
";

    #[test]
    fn vm_stat_available_sums_reclaimable_pages() {
        assert_eq!(parse_vm_stat_available_bytes(VM_STAT), Some((10_000 + 200_000 + 5_000 + 2_500) * 16_384));
        let intel = "Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages free: 7.\n";
        assert_eq!(parse_vm_stat_available_bytes(intel), Some(7 * 4096));
    }

    #[test]
    fn vm_stat_garbage_is_none() {
        for text in [
            "",
            "Pages free: 5.\n",
            "Stats: (page size of huge bytes)\nPages free: 5.\n",
            "S: (page size of 4096 bytes)\n",
        ] {
            assert_eq!(parse_vm_stat_available_bytes(text), None, "{text:?}");
        }
    }

    #[test]
    fn pmset_on_battery_on_ac_and_desktop() {
        let battery = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=4653155)\t81%; discharging; 5:12 remaining present: true\n";
        assert_eq!(
            parse_pmset_batt(battery),
            Power { on_ac: false, battery_pct: Some(81), lid_inhibit_active: false }
        );
        let ac = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=4653155)\t100%; charged; 0:00 remaining present: true\n";
        assert_eq!(
            parse_pmset_batt(ac),
            Power { on_ac: true, battery_pct: Some(100), lid_inhibit_active: false }
        );
        let desktop = "Now drawing from 'AC Power'\n";
        assert_eq!(
            parse_pmset_batt(desktop),
            Power { on_ac: true, battery_pct: None, lid_inhibit_active: false }
        );
        assert_eq!(parse_pmset_batt(""), Power { on_ac: true, battery_pct: None, lid_inhibit_active: false });
        assert_eq!(parse_pmset_batt("x\n -B\t999%; y\n").battery_pct, None, "999 does not fit a percentage");
    }

    #[test]
    fn pressure_levels() {
        assert_eq!(pressure_level(1), MacosLevel::Normal);
        assert_eq!(pressure_level(2), MacosLevel::Warn);
        assert_eq!(pressure_level(4), MacosLevel::Critical);
        assert_eq!(pressure_level(0), MacosLevel::Normal);
    }

    fn procargs2(argc: i32, exec: &str, args: &[&str], env: &[&str]) -> Vec<u8> {
        let mut buffer = argc.to_ne_bytes().to_vec();
        buffer.extend_from_slice(exec.as_bytes());
        buffer.extend_from_slice(&[0, 0, 0, 0]);
        for item in args.iter().chain(env) {
            buffer.extend_from_slice(item.as_bytes());
            buffer.push(0);
        }
        buffer.push(0);
        buffer
    }

    #[test]
    fn procargs2_env_is_found_after_the_arguments() {
        let buffer = procargs2(
            2,
            "/usr/bin/claude",
            &["claude", "--resume"],
            &["PATH=/bin", "MATRIX_AGENT_NODE_ID=node-7"],
        );
        assert_eq!(agent_node_id_from_procargs2(&buffer), Some("node-7".to_string()));
    }

    #[test]
    fn procargs2_does_not_trust_arguments_or_bad_values() {
        // An argument that looks like the variable is not the environment.
        let in_args = procargs2(2, "/bin/x", &["x", "MATRIX_AGENT_NODE_ID=spoof"], &["PATH=/bin"]);
        assert_eq!(agent_node_id_from_procargs2(&in_args), None);
        let bad = procargs2(1, "/bin/x", &["x"], &["MATRIX_AGENT_NODE_ID=bad id"]);
        assert_eq!(agent_node_id_from_procargs2(&bad), None);
        let none = procargs2(1, "/bin/x", &["x"], &["PATH=/bin"]);
        assert_eq!(agent_node_id_from_procargs2(&none), None);
    }

    #[test]
    fn procargs2_truncated_or_hostile_buffers_do_not_panic() {
        let good = procargs2(2, "/bin/x", &["x", "y"], &["MATRIX_AGENT_NODE_ID=node-7"]);
        for cut in 0..good.len() {
            let _ = agent_node_id_from_procargs2(&good[..cut]);
        }
        assert_eq!(agent_node_id_from_procargs2(&procargs2(i32::MAX, "/bin/x", &["x"], &[])), None);
        assert_eq!(agent_node_id_from_procargs2(&procargs2(-1, "/bin/x", &["x"], &[])), None);
        assert_eq!(agent_node_id_from_procargs2(&[]), None);
        assert_eq!(agent_node_id_from_procargs2(&[1, 0, 0, 0]), None);
    }
}

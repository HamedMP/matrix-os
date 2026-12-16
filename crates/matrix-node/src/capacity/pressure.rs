//! Early memory-pressure detection (2782 addendum, CJ-7). Turns a stream of
//! samples into `ok` / `pressured` / `critical` so placement can stop sending
//! work to a machine before it starts to thrash. It only reports: nothing is
//! ever killed or reclaimed from here.

use serde::Serialize;

use super::{MacosLevel, PressureReading, Sample};

/// PSI `some avg10` at or above this for [`SUSTAIN_MS`] means pressured.
const PSI_SOME_PRESSURED: f64 = 10.0;
/// PSI `full avg10` at or above this means pressured at once.
const PSI_FULL_PRESSURED: f64 = 2.0;
const PSI_FULL_CRITICAL: f64 = 10.0;
const SWAP_GROWTH_PRESSURED_BYTES_PER_MIN: u64 = 256 * 1024 * 1024;
/// Available memory below this percentage of total means pressured.
const AVAILABLE_PRESSURED_PERCENT: u128 = 10;
const SWAP_NEARLY_FULL_PERCENT: u128 = 80;
/// With swap nearly full, less available memory than this (or than
/// [`AVAILABLE_PRESSURED_PERCENT`] of total) makes the machine critical.
const SWAP_CRITICAL_AVAILABLE_BYTES: u64 = 1024 * 1024 * 1024;
const SUSTAIN_MS: u64 = 2 * 60 * 1000;
const RECOVER_MS: u64 = 3 * 60 * 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PressureLevel {
    Ok,
    Pressured,
    Critical,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PressureReason {
    PsiSome,
    PsiFull,
    SwapGrowth,
    LowAvailable,
    SwapNearlyFull,
    MacosWarn,
    MacosCritical,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PressureState {
    pub level: PressureLevel,
    /// Why the machine is at this level right now. Empty while `ok`, and
    /// while a machine is only waiting out the recovery window.
    pub reasons: Vec<PressureReason>,
}

/// Remembers how long each sustained condition has held.
#[derive(Debug, Default)]
pub struct PressureTracker {
    level: Option<PressureLevel>,
    psi_some_since: Option<u64>,
    swap_growth_since: Option<u64>,
    clear_since: Option<u64>,
}

impl PressureTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feeds one sample taken at `now_ms` (any monotonic clock).
    pub fn observe(&mut self, sample: &Sample, now_ms: u64) -> PressureState {
        let mut pressured: Vec<PressureReason> = Vec::new();
        let mut critical: Vec<PressureReason> = Vec::new();

        let (some, full, macos) = match sample.pressure {
            PressureReading::LinuxPsi { some_avg10, full_avg10 } => {
                (Some(some_avg10), Some(full_avg10), None)
            }
            PressureReading::MacosLevel { macos_level } => (None, None, Some(macos_level)),
            PressureReading::Unknown => (None, None, None),
        };

        if sustained(&mut self.psi_some_since, some.is_some_and(|v| v >= PSI_SOME_PRESSURED), now_ms) {
            pressured.push(PressureReason::PsiSome);
        }
        if full.is_some_and(|v| v >= PSI_FULL_CRITICAL) {
            critical.push(PressureReason::PsiFull);
        } else if full.is_some_and(|v| v >= PSI_FULL_PRESSURED) {
            pressured.push(PressureReason::PsiFull);
        }
        let growing = sample.memory.swap_growth_bytes_per_min >= SWAP_GROWTH_PRESSURED_BYTES_PER_MIN;
        if sustained(&mut self.swap_growth_since, growing, now_ms) {
            pressured.push(PressureReason::SwapGrowth);
        }
        let memory = &sample.memory;
        // Whole-number comparisons: byte counts do not survive a round trip
        // through f64 exactly at these sizes.
        if u128::from(memory.available_bytes) * 100
            < u128::from(memory.total_bytes) * AVAILABLE_PRESSURED_PERCENT
        {
            pressured.push(PressureReason::LowAvailable);
        }
        // A nearly full swap is critical only when memory is short as well.
        // On its own it is a warning: a small swap can fill up and stay
        // full on a machine with plenty of free memory.
        let swap_nearly_full = memory.swap_total_bytes > 0
            && u128::from(memory.swap_used_bytes) * 100
                >= u128::from(memory.swap_total_bytes) * SWAP_NEARLY_FULL_PERCENT;
        let memory_short = pressured.contains(&PressureReason::LowAvailable)
            || memory.available_bytes < SWAP_CRITICAL_AVAILABLE_BYTES;
        if swap_nearly_full && memory_short {
            critical.push(PressureReason::SwapNearlyFull);
        } else if swap_nearly_full {
            pressured.push(PressureReason::SwapNearlyFull);
        }
        match macos {
            Some(MacosLevel::Critical) => critical.push(PressureReason::MacosCritical),
            Some(MacosLevel::Warn) => pressured.push(PressureReason::MacosWarn),
            Some(MacosLevel::Normal) | None => {}
        }

        let was = self.level.unwrap_or(PressureLevel::Ok);
        let (level, reasons) = if !critical.is_empty() {
            self.clear_since = None;
            critical.extend(pressured);
            (PressureLevel::Critical, critical)
        } else if !pressured.is_empty() {
            self.clear_since = None;
            (PressureLevel::Pressured, pressured)
        } else if was == PressureLevel::Ok {
            (PressureLevel::Ok, Vec::new())
        } else if some.is_some_and(|v| v >= PSI_SOME_PRESSURED) || growing {
            // Recovering, but a sustained-rule threshold is crossed again.
            // It has not lasted two minutes yet, so it is no reason on its
            // own, but the machine is not clear either: restart recovery.
            self.clear_since = None;
            (PressureLevel::Pressured, Vec::new())
        } else {
            // Below every threshold: hold `pressured` until it has stayed
            // clear for the recovery window, so the level does not flap.
            let since = *self.clear_since.get_or_insert(now_ms);
            if now_ms.saturating_sub(since) >= RECOVER_MS {
                self.clear_since = None;
                (PressureLevel::Ok, Vec::new())
            } else {
                (PressureLevel::Pressured, Vec::new())
            }
        };
        self.level = Some(level);
        PressureState { level, reasons }
    }
}

/// True once `active` has held continuously for [`SUSTAIN_MS`].
fn sustained(since: &mut Option<u64>, active: bool, now_ms: u64) -> bool {
    if !active {
        *since = None;
        return false;
    }
    let start = *since.get_or_insert(now_ms);
    now_ms.saturating_sub(start) >= SUSTAIN_MS
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capacity::testing::sample;

    const GIB: u64 = 1024 * 1024 * 1024;
    const MIN: u64 = 60_000;

    fn psi(some: f64, full: f64) -> Sample {
        Sample { pressure: PressureReading::LinuxPsi { some_avg10: some, full_avg10: full }, ..sample() }
    }

    #[test]
    fn a_healthy_machine_is_ok() {
        let mut tracker = PressureTracker::new();
        let state = tracker.observe(&sample(), 0);
        assert_eq!(state, PressureState { level: PressureLevel::Ok, reasons: vec![] });
    }

    #[test]
    fn psi_some_must_hold_for_two_minutes() {
        let mut tracker = PressureTracker::new();
        assert_eq!(tracker.observe(&psi(12.0, 0.0), 0).level, PressureLevel::Ok);
        assert_eq!(tracker.observe(&psi(12.0, 0.0), MIN).level, PressureLevel::Ok);
        let state = tracker.observe(&psi(12.0, 0.0), 2 * MIN);
        assert_eq!(state.level, PressureLevel::Pressured);
        assert_eq!(state.reasons, vec![PressureReason::PsiSome]);
    }

    #[test]
    fn a_dip_restarts_the_two_minute_clock() {
        let mut tracker = PressureTracker::new();
        tracker.observe(&psi(12.0, 0.0), 0);
        tracker.observe(&psi(3.0, 0.0), MIN);
        assert_eq!(tracker.observe(&psi(12.0, 0.0), 2 * MIN).level, PressureLevel::Ok);
        assert_eq!(tracker.observe(&psi(12.0, 0.0), 4 * MIN).level, PressureLevel::Pressured);
    }

    #[test]
    fn psi_full_is_immediate_and_escalates_to_critical() {
        let mut tracker = PressureTracker::new();
        let pressured = tracker.observe(&psi(0.0, 2.0), 0);
        assert_eq!(
            (pressured.level, pressured.reasons),
            (PressureLevel::Pressured, vec![PressureReason::PsiFull])
        );
        let critical = tracker.observe(&psi(0.0, 10.0), 15_000);
        assert_eq!(
            (critical.level, critical.reasons),
            (PressureLevel::Critical, vec![PressureReason::PsiFull])
        );
    }

    #[test]
    fn swap_growth_must_hold_for_two_minutes() {
        let mut tracker = PressureTracker::new();
        let mut growing = sample();
        growing.memory.swap_growth_bytes_per_min = 256 * 1024 * 1024;
        assert_eq!(tracker.observe(&growing, 0).level, PressureLevel::Ok);
        let state = tracker.observe(&growing, 2 * MIN);
        assert_eq!(
            (state.level, state.reasons),
            (PressureLevel::Pressured, vec![PressureReason::SwapGrowth])
        );
    }

    #[test]
    fn low_available_memory_is_immediate() {
        let mut tracker = PressureTracker::new();
        let mut low = sample();
        low.memory.total_bytes = 10 * GIB;
        low.memory.available_bytes = GIB - 1;
        assert_eq!(tracker.observe(&low, 0).reasons, vec![PressureReason::LowAvailable]);
        low.memory.available_bytes = GIB;
        let mut fresh = PressureTracker::new();
        assert_eq!(fresh.observe(&low, 0).level, PressureLevel::Ok);
    }

    #[test]
    fn a_full_swap_is_a_warning_and_critical_only_when_memory_is_also_low() {
        let swap_full = |total: u64, available: u64| {
            let mut s = sample();
            s.memory.total_bytes = total;
            s.memory.available_bytes = available;
            s.memory.swap_total_bytes = 10 * GIB;
            s.memory.swap_used_bytes = 8 * GIB;
            PressureTracker::new().observe(&s, 0)
        };
        // A small swap that filled up long ago on a machine with plenty of
        // free memory (a big server) is worth a warning, nothing more.
        let roomy = swap_full(128 * GIB, 18 * GIB);
        assert_eq!(
            (roomy.level, roomy.reasons),
            (PressureLevel::Pressured, vec![PressureReason::SwapNearlyFull])
        );
        // Under 10% available as well: critical.
        let tight = swap_full(16 * GIB, GIB + GIB / 2);
        assert_eq!(
            (tight.level, tight.reasons),
            (PressureLevel::Critical, vec![PressureReason::SwapNearlyFull, PressureReason::LowAvailable])
        );
        // 20% available, but that is under 1 GiB on a small machine: critical.
        let small = swap_full(4 * GIB, 800 * 1024 * 1024);
        assert_eq!(
            (small.level, small.reasons),
            (PressureLevel::Critical, vec![PressureReason::SwapNearlyFull])
        );
        // Exactly 1 GiB and 25% available: still only a warning.
        assert_eq!(swap_full(4 * GIB, GIB).level, PressureLevel::Pressured);
    }

    #[test]
    fn swap_below_eighty_percent_or_no_swap_at_all_is_not_a_reason() {
        let mut most = sample();
        most.memory.swap_total_bytes = 10 * GIB;
        most.memory.swap_used_bytes = 8 * GIB - 1;
        assert_eq!(PressureTracker::new().observe(&most, 0).level, PressureLevel::Ok);
        let mut none = sample();
        none.memory.swap_total_bytes = 0;
        none.memory.swap_used_bytes = 0;
        assert_eq!(PressureTracker::new().observe(&none, 0).level, PressureLevel::Ok);
    }

    #[test]
    fn macos_levels_map_directly() {
        let at = |level| Sample { pressure: PressureReading::MacosLevel { macos_level: level }, ..sample() };
        assert_eq!(PressureTracker::new().observe(&at(MacosLevel::Normal), 0).level, PressureLevel::Ok);
        assert_eq!(
            PressureTracker::new().observe(&at(MacosLevel::Warn), 0).reasons,
            vec![PressureReason::MacosWarn]
        );
        assert_eq!(
            PressureTracker::new().observe(&at(MacosLevel::Critical), 0).level,
            PressureLevel::Critical
        );
    }

    #[test]
    fn recovery_needs_three_clear_minutes_and_a_relapse_restarts_it() {
        let mut tracker = PressureTracker::new();
        assert_eq!(tracker.observe(&psi(0.0, 5.0), 0).level, PressureLevel::Pressured);
        let waiting = tracker.observe(&psi(0.0, 0.0), MIN);
        assert_eq!((waiting.level, waiting.reasons.len()), (PressureLevel::Pressured, 0));
        assert_eq!(tracker.observe(&psi(0.0, 0.0), 3 * MIN).level, PressureLevel::Pressured);
        assert_eq!(tracker.observe(&psi(0.0, 5.0), 3 * MIN + 1).level, PressureLevel::Pressured);
        assert_eq!(tracker.observe(&psi(0.0, 0.0), 4 * MIN).level, PressureLevel::Pressured);
        assert_eq!(tracker.observe(&psi(0.0, 0.0), 6 * MIN + 59_000).level, PressureLevel::Pressured);
        assert_eq!(tracker.observe(&psi(0.0, 0.0), 7 * MIN).level, PressureLevel::Ok);
    }

    #[test]
    fn pressure_rising_again_during_recovery_restarts_the_three_minutes() {
        let mut tracker = PressureTracker::new();
        assert_eq!(tracker.observe(&psi(0.0, 5.0), 0).level, PressureLevel::Pressured);
        assert_eq!(tracker.observe(&psi(0.0, 0.0), MIN).level, PressureLevel::Pressured);
        // `some` crosses its threshold again at 2 min: not yet sustained,
        // but it must not count as a clear minute.
        assert_eq!(tracker.observe(&psi(12.0, 0.0), 2 * MIN).level, PressureLevel::Pressured);
        assert_eq!(tracker.observe(&psi(0.0, 0.0), 3 * MIN).level, PressureLevel::Pressured);
        assert_eq!(
            tracker.observe(&psi(0.0, 0.0), 4 * MIN + 1).level,
            PressureLevel::Pressured,
            "three minutes after the first clear sample is too early"
        );
        assert_eq!(tracker.observe(&psi(0.0, 0.0), 6 * MIN).level, PressureLevel::Ok);
    }

    #[test]
    fn critical_steps_down_through_pressured_not_straight_to_ok() {
        let mut tracker = PressureTracker::new();
        assert_eq!(tracker.observe(&psi(0.0, 12.0), 0).level, PressureLevel::Critical);
        assert_eq!(tracker.observe(&psi(0.0, 0.0), 1000).level, PressureLevel::Pressured);
        assert_eq!(tracker.observe(&psi(0.0, 0.0), 1000 + 3 * MIN).level, PressureLevel::Ok);
    }

    #[test]
    fn unknown_pressure_still_uses_memory_and_swap() {
        let mut tracker = PressureTracker::new();
        let mut blind = Sample { pressure: PressureReading::Unknown, ..sample() };
        assert_eq!(tracker.observe(&blind, 0).level, PressureLevel::Ok);
        blind.memory.available_bytes = 1;
        assert_eq!(tracker.observe(&blind, 1).level, PressureLevel::Pressured);
    }

    #[test]
    fn critical_keeps_the_pressured_reasons_too() {
        let mut tracker = PressureTracker::new();
        let mut bad = psi(0.0, 12.0);
        bad.memory.available_bytes = 1;
        let state = tracker.observe(&bad, 0);
        assert_eq!(state.reasons, vec![PressureReason::PsiFull, PressureReason::LowAvailable]);
    }
}

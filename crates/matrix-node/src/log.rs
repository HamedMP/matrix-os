//! Structured logs: one JSON object per line on stderr, so `journalctl`,
//! `launchd` log files and tests can all read them. Never log secrets.

use std::io::Write;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Level {
    Debug,
    Info,
    Warn,
    Error,
}

impl Level {
    pub fn as_str(self) -> &'static str {
        match self {
            Level::Debug => "debug",
            Level::Info => "info",
            Level::Warn => "warn",
            Level::Error => "error",
        }
    }

    /// Parses `MATRIX_NODE_LOG`. Unknown values fall back to `warn`, the
    /// quiet default for interactive commands.
    pub fn parse(value: Option<&str>) -> Level {
        match value.map(str::to_ascii_lowercase).as_deref() {
            Some("debug") => Level::Debug,
            Some("info") => Level::Info,
            Some("error") => Level::Error,
            _ => Level::Warn,
        }
    }
}

pub struct Logger<'a> {
    min: Level,
    sink: Mutex<&'a mut (dyn Write + Send)>,
    clock: fn() -> SystemTime,
}

impl<'a> Logger<'a> {
    pub fn new(min: Level, sink: &'a mut (dyn Write + Send)) -> Self {
        Logger { min, sink: Mutex::new(sink), clock: SystemTime::now }
    }

    #[cfg(test)]
    fn with_clock(mut self, clock: fn() -> SystemTime) -> Self {
        self.clock = clock;
        self
    }

    pub fn enabled(&self, level: Level) -> bool {
        level >= self.min
    }

    pub fn log(&self, level: Level, event: &str, fields: &[(&str, Value)]) {
        if !self.enabled(level) {
            return;
        }
        let mut entry = Map::new();
        for (key, value) in fields {
            entry.insert((*key).to_string(), value.clone());
        }
        // Set last so a field can never overwrite the envelope.
        entry.insert("ts".to_string(), Value::String(rfc3339_utc((self.clock)())));
        entry.insert("level".to_string(), Value::String(level.as_str().to_string()));
        entry.insert("event".to_string(), Value::String(event.to_string()));
        let mut line = Value::Object(entry).to_string();
        line.push('\n');
        // A poisoned lock only means another thread panicked mid-write; the
        // sink itself is still usable. A failed write to stderr has nowhere
        // else to be reported, so it is dropped.
        let mut sink = self.sink.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let _ = sink.write_all(line.as_bytes());
    }

    pub fn debug(&self, event: &str, fields: &[(&str, Value)]) {
        self.log(Level::Debug, event, fields);
    }

    pub fn info(&self, event: &str, fields: &[(&str, Value)]) {
        self.log(Level::Info, event, fields);
    }

    pub fn warn(&self, event: &str, fields: &[(&str, Value)]) {
        self.log(Level::Warn, event, fields);
    }

    pub fn error(&self, event: &str, fields: &[(&str, Value)]) {
        self.log(Level::Error, event, fields);
    }
}

/// Formats a time as `YYYY-MM-DDTHH:MM:SS.mmmZ` without a date library.
pub fn rfc3339_utc(time: SystemTime) -> String {
    let since_epoch = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = since_epoch.as_secs();
    let (year, month, day) = civil_from_days((secs / 86_400) as i64);
    let rem = secs % 86_400;
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60,
        since_epoch.subsec_millis()
    )
}

/// Days since 1970-01-01 to a proleptic Gregorian date (Howard Hinnant's
/// `civil_from_days`).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Duration;

    fn fixed_clock() -> SystemTime {
        UNIX_EPOCH + Duration::from_millis(1_796_752_805_123)
    }

    #[test]
    fn timestamps_match_known_dates() {
        assert_eq!(rfc3339_utc(UNIX_EPOCH), "1970-01-01T00:00:00.000Z");
        assert_eq!(rfc3339_utc(UNIX_EPOCH + Duration::from_secs(951_782_400)), "2000-02-29T00:00:00.000Z");
        assert_eq!(rfc3339_utc(UNIX_EPOCH + Duration::from_secs(1_709_251_199)), "2024-02-29T23:59:59.000Z");
        assert_eq!(rfc3339_utc(fixed_clock()), "2026-12-08T18:00:05.123Z");
    }

    #[test]
    fn writes_one_json_line_with_envelope_and_fields() {
        let mut out: Vec<u8> = Vec::new();
        {
            let logger = Logger::new(Level::Info, &mut out).with_clock(fixed_clock);
            logger.info("node_started", &[("version", json!("0.1.0")), ("pid", json!(42))]);
            logger.debug("hidden", &[]);
        }
        let text = String::from_utf8(out).unwrap();
        assert_eq!(text.lines().count(), 1);
        let entry: Value = serde_json::from_str(text.trim_end()).unwrap();
        assert_eq!(
            entry,
            json!({"ts": "2026-12-08T18:00:05.123Z", "level": "info", "event": "node_started", "version": "0.1.0", "pid": 42})
        );
    }

    #[test]
    fn a_field_cannot_spoof_the_envelope_and_newlines_stay_escaped() {
        let mut out: Vec<u8> = Vec::new();
        {
            let logger = Logger::new(Level::Debug, &mut out).with_clock(fixed_clock);
            logger.warn("real", &[("event", json!("fake")), ("note", json!("a\nb"))]);
        }
        let text = String::from_utf8(out).unwrap();
        assert_eq!(text.lines().count(), 1);
        let entry: Value = serde_json::from_str(text.trim_end()).unwrap();
        assert_eq!(entry["event"], "real");
        assert_eq!(entry["level"], "warn");
    }

    #[test]
    fn level_parsing_defaults_to_warn() {
        assert_eq!(Level::parse(Some("DEBUG")), Level::Debug);
        assert_eq!(Level::parse(Some("info")), Level::Info);
        assert_eq!(Level::parse(Some("error")), Level::Error);
        assert_eq!(Level::parse(Some("loud")), Level::Warn);
        assert_eq!(Level::parse(None), Level::Warn);
    }
}

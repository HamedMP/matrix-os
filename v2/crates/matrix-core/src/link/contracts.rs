use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub fn id(value: &str, prefix: &str) -> bool {
    value.strip_prefix(prefix).is_some_and(|s| {
        (1..=64).contains(&s.len())
            && s.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

pub fn size(cols: u16, rows: u16) -> bool {
    (1..=1000).contains(&cols) && (1..=500).contains(&rows)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Display {
    fg: String,
    bg: String,
    cursor: String,
    cell: [u16; 2],
}
impl Display {
    pub fn valid(&self) -> bool {
        [&self.fg, &self.bg, &self.cursor].iter().all(|v| {
            v.len() == 7 && v.starts_with('#') && v.bytes().skip(1).all(|b| b.is_ascii_hexdigit())
        }) && self.cell.iter().all(|n| (1..=512).contains(n))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Start {
    pub computer_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<super::agents::Launch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub editor: Option<super::editor::Location>,
    pub cwd: Option<String>,
    pub cols: u16,
    pub rows: u16,
    pub display: Display,
}
impl Start {
    pub fn parse(params: Value) -> Result<Self> {
        if params.get("cwd").is_none() {
            return Err(Error::Params);
        }
        let start: Self = serde_json::from_value(params).map_err(|_| Error::Params)?;
        if !id(&start.computer_id, "cmp_")
            || !size(start.cols, start.rows)
            || !start.display.valid()
            || start
                .cwd
                .as_ref()
                .is_some_and(|v| v.encode_utf16().count() > 4096 || v.contains('\0'))
        {
            return Err(Error::Params);
        }
        Ok(start)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Attach {
    pub session_id: String,
    pub cols: u16,
    pub rows: u16,
    pub history: u16,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub full_history: bool,
    pub display: Display,
}
impl Attach {
    pub fn parse(params: Value) -> Result<Self> {
        let a: Self = serde_json::from_value(params).map_err(|_| Error::Params)?;
        if !id(&a.session_id, "ses_")
            || !size(a.cols, a.rows)
            || a.history > 10000
            || !a.display.valid()
        {
            return Err(Error::Params);
        }
        Ok(a)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Reason {
    Exited,
    Ended,
    EngineRestarted,
    Lost,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct End {
    pub reason: Reason,
    pub exit_code: Option<i32>,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn contract_roundtrips() {
        macro_rules! roundtrip {
            ($name:literal,$ty:ty) => {
                let v: Value =
                    serde_json::from_str(include_str!(concat!("../../fixtures/", $name, ".json")))
                        .unwrap();
                let parsed: $ty = serde_json::from_value(v.clone()).unwrap();
                assert_eq!(serde_json::to_value(parsed).unwrap(), v);
            };
        }
        roundtrip!("DisplayFacts", Display);
        roundtrip!("TerminalEnd", End);
        roundtrip!("CoreStatus", crate::engine::Status);
        let mut start: Value =
            serde_json::from_str(include_str!("../../fixtures/StartTerminal.json")).unwrap();
        assert_eq!(
            serde_json::to_value(Start::parse(start.clone()).unwrap()).unwrap(),
            start
        );
        start["display"]["bg"] = Value::from("#zzzzzz");
        assert!(Start::parse(start).is_err());
        let mut attach: Value =
            serde_json::from_str(include_str!("../../fixtures/AttachTerminal.json")).unwrap();
        assert_eq!(
            serde_json::to_value(Attach::parse(attach.clone()).unwrap()).unwrap(),
            attach
        );
        attach["history"] = Value::from(10001);
        assert!(Attach::parse(attach).is_err());
    }
}

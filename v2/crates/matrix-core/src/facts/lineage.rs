use crate::{files, link::contracts};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

pub const PREFIX: &str = "ses_child-";

pub struct Route<'a> {
    pub address: &'a str,
    pub session: String,
    pub parent: Option<String>,
    pub created: &'a Value,
}

fn address(terminal: &Value) -> Option<&str> {
    terminal["address"].as_str().filter(|addr| {
        terminal["state"] == "live"
            && (2..=13).contains(&addr.len())
            && addr.starts_with('t')
            && addr
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    })
}

pub fn routes(reply: &Value) -> Vec<Route<'_>> {
    let Some(entries) = reply["terminals"].as_array() else {
        return vec![];
    };
    let mut ids = HashMap::new();
    let mut duplicate = HashSet::new();
    let mut seen = HashSet::new();
    for terminal in entries {
        let Some(addr) = address(terminal) else {
            continue;
        };
        if !seen.insert(addr) {
            duplicate.insert(addr);
        }
        if let Some(session) = terminal["labels"]["matrix.session"].as_str()
            && contracts::id(session, "ses_")
            && !session.starts_with(PREFIX)
            && !session.starts_with("ses_live-")
        {
            ids.insert(addr, session.to_owned());
        }
    }
    ids.retain(|addr, _| !duplicate.contains(addr));
    for _ in 0..32 {
        let before = ids.len();
        for t in entries {
            let Some(addr) = address(t) else { continue };
            if ids.contains_key(addr)
                || duplicate.contains(addr)
                || !t["labels"]["matrix.session"].is_null()
            {
                continue;
            }
            let Some(parent) = t["parent"].as_str().and_then(|p| ids.get(p)) else {
                continue;
            };
            let Some(created) = t["created_ms"].as_u64() else {
                continue;
            };
            let digest = Sha256::digest(format!("{parent}:{addr}:{created}"));
            ids.insert(addr, format!("{PREFIX}{}", files::hex(&digest[..16])));
        }
        if ids.len() == before {
            break;
        }
    }
    entries
        .iter()
        .filter_map(|t| {
            let address = address(t)?;
            let session = ids.get(address)?.clone();
            let parent = t["parent"].as_str().and_then(|p| ids.get(p)).cloned();
            Some(Route {
                address,
                session,
                parent,
                created: &t["created_ms"],
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_descendants_of_matrix_sessions_get_routes_and_reused_addresses_change_id() {
        let mut reply = json!({"terminals":[
            {"state":"live","address":"t3","created_ms":3,"parent":"t2"},
            {"state":"live","address":"t2","created_ms":2,"parent":"t1"},
            {"state":"live","address":"t1","labels":{"matrix.session":"ses_lead"}},
            {"state":"live","address":"t4","created_ms":4,"parent":"t5"},
            {"state":"live","address":"t5","created_ms":5,"parent":"t4"},
            {"state":"live","address":"t6","created_ms":6},
            {"state":"live","address":"peer/t7","created_ms":7,"parent":"t1"}
        ]});
        let first = routes(&reply);
        assert_eq!(first.len(), 3);
        assert_eq!(first[0].parent.as_ref(), Some(&first[1].session));
        assert_eq!(first[1].parent.as_deref(), Some("ses_lead"));
        let old = first[0].session.clone();
        assert_eq!(routes(&reply)[0].session, old);
        reply["terminals"][1]["created_ms"] = json!(20);
        assert_ne!(routes(&reply)[0].session, old);
    }
}

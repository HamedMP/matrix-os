use super::world::address;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub fn inherited(
    list: &Value,
    labels: &[(String, String)],
    placed: &BTreeSet<String>,
) -> Vec<(String, String)> {
    let mut locations: BTreeMap<&str, &str> = labels
        .iter()
        .map(|(a, l)| (a.as_str(), l.as_str()))
        .collect();
    let mut result = Vec::new();
    let mut children = BTreeMap::<&str, Vec<&str>>::new();
    for terminal in list["terminals"]
        .as_array()
        .into_iter()
        .flatten()
        .take(1000)
    {
        let Some(addr) = terminal["address"].as_str().filter(|a| address(a)) else {
            continue;
        };
        let Some(parent) = terminal["parent"].as_str().filter(|p| address(p)) else {
            continue;
        };
        if terminal["state"] == "live" && !placed.contains(addr) {
            children.entry(parent).or_default().push(addr);
        }
    }
    let mut queue: Vec<_> = locations.keys().copied().collect();
    while let Some(parent) = queue.pop() {
        let label = locations[parent];
        for &child in children.get(parent).into_iter().flatten() {
            if locations.contains_key(child) {
                continue;
            }
            locations.insert(child, label);
            result.push((child.to_owned(), label.to_owned()));
            queue.push(child);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn propagates_only_to_unplaced_live_descendants() {
        let list = json!({"terminals":[
            {"address":"t4","parent":"t2","state":"live"},
            {"address":"t2","parent":"t1","state":"live"},
            {"address":"t3","parent":"t1","state":"live"},
            {"address":"peer/t7","parent":"t1","state":"live"},
            {"address":"t5","parent":"t1","state":"finished"}
        ]});
        let results = inherited(
            &list,
            &[("t1".into(), "Example / Review".into())],
            &BTreeSet::from(["t1".into(), "t3".into()]),
        );
        assert_eq!(
            results,
            vec![
                ("t2".into(), "Example / Review".into()),
                ("t4".into(), "Example / Review".into())
            ]
        );
    }
}

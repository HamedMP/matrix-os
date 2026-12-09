//! The record of a completed pairing (`node.json`). Holds no secret: it says
//! which node this machine is and which platform it paired with.

use serde::{Deserialize, Serialize};

use crate::config::normalize_platform_url;
use crate::error::{Error, Result};
use crate::fsutil;
use crate::identity::SigningContext;
use crate::paths::NodePaths;
use crate::validate;

const MAX_NODE_FILE_BYTES: u64 = 16 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeRecord {
    pub node_id: String,
    pub owner_id: String,
    pub display_name: String,
    /// Bumped by the platform when the node's key or config changes; part of
    /// every signature so an old revision cannot be replayed.
    pub revision: u64,
    /// The platform this node paired with. Signed requests only go here.
    pub platform_url: String,
    pub paired_at: String,
    /// The private network this machine was offered when it was paired
    /// (Matrix's own Headscale). `matrix-node tailscale on` joins it unless
    /// told otherwise. Not a secret: the key to join comes separately.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tailscale_login_server: Option<String>,
}

impl NodeRecord {
    pub fn load(paths: &NodePaths) -> Result<Option<NodeRecord>> {
        let file = paths.node_file();
        let Some(bytes) = fsutil::read_private_file(&file, MAX_NODE_FILE_BYTES)? else {
            return Ok(None);
        };
        let unusable = || {
            Error::local(format!(
                "{} is damaged. Run `matrix-node disconnect --yes --local`, then pair again.",
                file.display()
            ))
        };
        let mut record: NodeRecord = serde_json::from_slice(&bytes).map_err(|_| unusable())?;
        record.platform_url = normalize_platform_url(&record.platform_url).map_err(|_| unusable())?;
        if !record.is_valid() {
            return Err(unusable());
        }
        Ok(Some(record))
    }

    pub fn save(&self, paths: &NodePaths) -> Result<()> {
        fsutil::ensure_private_dir(&paths.config_dir)?;
        let mut bytes = serde_json::to_vec_pretty(self)
            .map_err(|err| Error::local(format!("Could not encode the node record: {err}")))?;
        bytes.push(b'\n');
        fsutil::write_private_atomic(&paths.node_file(), &bytes)
    }

    pub fn remove(paths: &NodePaths) -> Result<()> {
        fsutil::remove_file_if_exists(&paths.node_file())
    }

    pub fn is_valid(&self) -> bool {
        validate::is_uuid(&self.node_id)
            && validate::is_owner_id(&self.owner_id)
            && validate::is_display_text(&self.display_name, 64)
            && validate::is_token(&self.paired_at, 40)
            && self.tailscale_login_server.as_deref().is_none_or(|server| {
                crate::tailscale::normalize_login_server(server).is_ok_and(|ok| ok == server)
            })
    }

    pub fn signing_context(&self) -> SigningContext<'_> {
        SigningContext { owner_id: &self.owner_id, node_id: &self.node_id, revision: self.revision }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(root: &std::path::Path) -> NodePaths {
        NodePaths {
            config_dir: root.join("config"),
            state_dir: root.join("state"),
            bin_dir: root.join("bin"),
        }
    }

    fn record() -> NodeRecord {
        NodeRecord {
            node_id: "0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77".into(),
            owner_id: "user_1".into(),
            display_name: "old-thinkpad".into(),
            revision: 1,
            platform_url: "https://app.matrix-os.com".into(),
            paired_at: "2026-12-08T18:00:05.123Z".into(),
            tailscale_login_server: None,
        }
    }

    #[test]
    fn save_load_remove_round_trip() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        assert_eq!(NodeRecord::load(&paths).unwrap(), None);
        record().save(&paths).unwrap();
        assert_eq!(NodeRecord::load(&paths).unwrap(), Some(record()));
        NodeRecord::remove(&paths).unwrap();
        NodeRecord::remove(&paths).unwrap();
        assert_eq!(NodeRecord::load(&paths).unwrap(), None);
    }

    #[test]
    fn a_tampered_record_is_refused_with_the_way_out() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        let cases = [
            NodeRecord { node_id: "nope".into(), ..record() },
            NodeRecord { owner_id: "a b".into(), ..record() },
            NodeRecord { display_name: "x\u{1b}[2J".into(), ..record() },
            NodeRecord { platform_url: "http://evil.example".into(), ..record() },
        ];
        for bad in cases {
            bad.save(&paths).unwrap();
            let message = NodeRecord::load(&paths).unwrap_err().to_string();
            assert!(message.contains("disconnect --yes --local"), "{message}");
        }
        std::fs::write(paths.node_file(), "{").unwrap();
        assert!(NodeRecord::load(&paths).is_err());
    }
}

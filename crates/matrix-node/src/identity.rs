//! The node's Ed25519 identity (spec 2798 §6.2). The private key is made on
//! this machine, stored `0600` under the owner's config directory, and never
//! sent anywhere. The platform only ever sees the public key and signatures.

use std::os::unix::fs::MetadataExt;

use base64::engine::general_purpose::{STANDARD_NO_PAD, URL_SAFE_NO_PAD};
use base64::Engine;
use ed25519_dalek::{Signer, SigningKey};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::error::{Error, Result};
use crate::fsutil;
use crate::paths::NodePaths;

/// Domain separation: a signature made for this purpose can never be
/// mistaken for one made for another Matrix protocol.
pub const SIGNING_DOMAIN: &str = "matrix-compute-node-v1";
const MAX_KEY_FILE_BYTES: u64 = 256;

pub struct Identity {
    key: SigningKey,
}

/// What the platform needs to rebuild and verify a signed request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignedHeaders {
    pub timestamp_ms: u64,
    pub nonce: String,
    pub signature: String,
}

/// The fields that bind a signature to one node of one owner.
pub struct SigningContext<'a> {
    pub owner_id: &'a str,
    pub node_id: &'a str,
    pub revision: u64,
}

impl Identity {
    /// Loads the saved key, or `None` if this machine has none yet.
    pub fn load(paths: &NodePaths) -> Result<Option<Identity>> {
        let file = paths.identity_file();
        let Some(bytes) = fsutil::read_private_file(&file, MAX_KEY_FILE_BYTES)? else {
            return Ok(None);
        };
        let bytes = Zeroizing::new(bytes);
        let meta = std::fs::symlink_metadata(&file).map_err(|err| Error::io("inspect", &file, err))?;
        if meta.mode() & 0o077 != 0 {
            return Err(Error::local(format!(
                "{} is readable by other users. Run `chmod 600 {}` and try again.",
                file.display(),
                file.display()
            )));
        }
        let unusable = || {
            Error::local(format!(
                "{} is not a matrix-node key. Run `matrix-node disconnect --yes --local`, then pair again.",
                file.display()
            ))
        };
        let text = std::str::from_utf8(&bytes).map_err(|_| unusable())?;
        let seed = Zeroizing::new(URL_SAFE_NO_PAD.decode(text.trim()).map_err(|_| unusable())?);
        let seed: &[u8; 32] = seed.as_slice().try_into().map_err(|_| unusable())?;
        Ok(Some(Identity { key: SigningKey::from_bytes(seed) }))
    }

    /// Loads the key, creating it first if needed. Creation is exclusive
    /// (`O_EXCL`), so two racing processes end up with the same key.
    pub fn load_or_create(paths: &NodePaths) -> Result<Identity> {
        if let Some(identity) = Identity::load(paths)? {
            return Ok(identity);
        }
        fsutil::ensure_private_dir(&paths.config_dir)?;
        let mut seed = Zeroizing::new([0u8; 32]);
        getrandom::fill(seed.as_mut_slice()).map_err(|err| {
            Error::local(format!("The system random source failed ({err}); no key was made."))
        })?;
        let mut encoded = Zeroizing::new(URL_SAFE_NO_PAD.encode(seed.as_slice()));
        encoded.push('\n');
        match fsutil::write_new_private(&paths.identity_file(), encoded.as_bytes()) {
            Ok(()) => Ok(Identity { key: SigningKey::from_bytes(&seed) }),
            Err(Error::Io { source, .. }) if source.kind() == std::io::ErrorKind::AlreadyExists => {
                Identity::load(paths)?.ok_or_else(|| {
                    Error::local(format!(
                        "{} appeared and vanished; try again.",
                        paths.identity_file().display()
                    ))
                })
            }
            Err(err) => Err(err),
        }
    }

    /// Deletes the key file. A revoked key must never be reused.
    pub fn remove(paths: &NodePaths) -> Result<()> {
        fsutil::remove_file_if_exists(&paths.identity_file())
    }

    /// The public key as 43 URL-safe base64 characters.
    pub fn public_key(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.key.verifying_key().as_bytes())
    }

    /// `SHA256:<base64>` of the public key, the form people compare on the
    /// approval screen (same shape as an SSH key fingerprint).
    pub fn fingerprint(&self) -> String {
        format!("SHA256:{}", STANDARD_NO_PAD.encode(Sha256::digest(self.key.verifying_key().as_bytes())))
    }

    /// Signs one request with a fresh nonce.
    pub fn sign_request(
        &self,
        context: &SigningContext<'_>,
        method: &str,
        path: &str,
        body: &[u8],
        timestamp_ms: u64,
    ) -> Result<SignedHeaders> {
        let mut nonce = [0u8; 16];
        getrandom::fill(&mut nonce)
            .map_err(|err| Error::local(format!("The system random source failed ({err}).")))?;
        Ok(self.sign_request_with_nonce(
            context,
            method,
            path,
            body,
            timestamp_ms,
            &URL_SAFE_NO_PAD.encode(nonce),
        ))
    }

    fn sign_request_with_nonce(
        &self,
        context: &SigningContext<'_>,
        method: &str,
        path: &str,
        body: &[u8],
        timestamp_ms: u64,
        nonce: &str,
    ) -> SignedHeaders {
        let message = signing_message(context, nonce, timestamp_ms, method, path, body);
        let signature = self.key.sign(message.as_bytes());
        SignedHeaders {
            timestamp_ms,
            nonce: nonce.to_string(),
            signature: URL_SAFE_NO_PAD.encode(signature.to_bytes()),
        }
    }
}

/// The exact bytes that are signed: a compact JSON array
/// `[domain, ownerId, nodeId, revision, nonce, timestampMs, method, path, sha256(body) hex]`.
/// JSON keeps the fields unambiguous and is trivial to rebuild on the platform
/// with `JSON.stringify`.
pub fn signing_message(
    context: &SigningContext<'_>,
    nonce: &str,
    timestamp_ms: u64,
    method: &str,
    path: &str,
    body: &[u8],
) -> String {
    let body_hash: String = Sha256::digest(body).iter().map(|byte| format!("{byte:02x}")).collect();
    serde_json::json!([
        SIGNING_DOMAIN,
        context.owner_id,
        context.node_id,
        context.revision,
        nonce,
        timestamp_ms,
        method,
        path,
        body_hash
    ])
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signature, VerifyingKey};

    fn paths(root: &std::path::Path) -> NodePaths {
        NodePaths {
            config_dir: root.join("config"),
            state_dir: root.join("state"),
            bin_dir: root.join("bin"),
        }
    }

    const CONTEXT: SigningContext<'static> =
        SigningContext { owner_id: "user_1", node_id: "0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77", revision: 3 };

    #[test]
    fn create_then_load_gives_the_same_key_in_a_private_file() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        assert!(Identity::load(&paths).unwrap().is_none());
        let created = Identity::load_or_create(&paths).unwrap();
        let loaded = Identity::load_or_create(&paths).unwrap();
        assert_eq!(created.public_key(), loaded.public_key());
        assert_eq!(created.public_key().len(), 43);
        assert!(created.fingerprint().starts_with("SHA256:"));
        assert_eq!(std::fs::metadata(paths.identity_file()).unwrap().mode() & 0o777, 0o600);
    }

    #[test]
    fn two_machines_get_different_keys() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let one = Identity::load_or_create(&paths(a.path())).unwrap();
        let two = Identity::load_or_create(&paths(b.path())).unwrap();
        assert_ne!(one.public_key(), two.public_key());
    }

    #[test]
    fn a_key_file_others_can_read_or_that_is_garbage_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        Identity::load_or_create(&paths).unwrap();
        std::fs::set_permissions(paths.identity_file(), std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(Identity::load(&paths).err().unwrap().to_string().contains("chmod 600"));
        std::fs::set_permissions(paths.identity_file(), std::fs::Permissions::from_mode(0o600)).unwrap();
        std::fs::write(paths.identity_file(), "not-a-key").unwrap();
        assert!(Identity::load(&paths).err().unwrap().to_string().contains("not a matrix-node key"));
    }

    #[test]
    fn remove_deletes_the_key_and_is_idempotent() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        Identity::load_or_create(&paths).unwrap();
        Identity::remove(&paths).unwrap();
        Identity::remove(&paths).unwrap();
        assert!(Identity::load(&paths).unwrap().is_none());
    }

    #[test]
    fn the_signed_message_is_the_documented_json_array() {
        let message = signing_message(
            &CONTEXT,
            "bm9uY2U",
            1_796_752_805_123,
            "POST",
            "/api/compute-nodes/heartbeat",
            b"{}",
        );
        assert_eq!(
            message,
            "[\"matrix-compute-node-v1\",\"user_1\",\"0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77\",3,\"bm9uY2U\",\
             1796752805123,\"POST\",\"/api/compute-nodes/heartbeat\",\
             \"44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a\"]"
        );
    }

    #[test]
    fn signatures_verify_and_bind_every_field() {
        let root = tempfile::tempdir().unwrap();
        let identity = Identity::load_or_create(&paths(root.path())).unwrap();
        let signed = identity.sign_request(&CONTEXT, "DELETE", "/api/compute-nodes/self", b"", 42).unwrap();
        let key_bytes: [u8; 32] = URL_SAFE_NO_PAD.decode(identity.public_key()).unwrap().try_into().unwrap();
        let key = VerifyingKey::from_bytes(&key_bytes).unwrap();
        let signature_bytes: [u8; 64] =
            URL_SAFE_NO_PAD.decode(&signed.signature).unwrap().try_into().unwrap();
        let signature = Signature::from_bytes(&signature_bytes);
        let verify =
            |context: &SigningContext<'_>, nonce: &str, ts: u64, method: &str, path: &str, body: &[u8]| {
                key.verify_strict(
                    signing_message(context, nonce, ts, method, path, body).as_bytes(),
                    &signature,
                )
                .is_ok()
            };
        assert!(verify(&CONTEXT, &signed.nonce, 42, "DELETE", "/api/compute-nodes/self", b""));
        let other_owner = SigningContext { owner_id: "user_2", ..CONTEXT };
        let other_node = SigningContext { node_id: "1b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77", ..CONTEXT };
        let other_revision = SigningContext { revision: 4, ..CONTEXT };
        assert!(!verify(&other_owner, &signed.nonce, 42, "DELETE", "/api/compute-nodes/self", b""));
        assert!(!verify(&other_node, &signed.nonce, 42, "DELETE", "/api/compute-nodes/self", b""));
        assert!(!verify(&other_revision, &signed.nonce, 42, "DELETE", "/api/compute-nodes/self", b""));
        assert!(!verify(&CONTEXT, "b3RoZXI", 42, "DELETE", "/api/compute-nodes/self", b""));
        assert!(!verify(&CONTEXT, &signed.nonce, 43, "DELETE", "/api/compute-nodes/self", b""));
        assert!(!verify(&CONTEXT, &signed.nonce, 42, "POST", "/api/compute-nodes/self", b""));
        assert!(!verify(&CONTEXT, &signed.nonce, 42, "DELETE", "/api/compute-nodes/heartbeat", b""));
        assert!(!verify(&CONTEXT, &signed.nonce, 42, "DELETE", "/api/compute-nodes/self", b"x"));
    }

    /// A fixed key, nonce and time, so the platform's verifier can be tested
    /// against a signature this code really made.
    #[test]
    fn a_signed_request_matches_the_shared_fixture() {
        let identity = Identity { key: SigningKey::from_bytes(&[7u8; 32]) };
        let body = br#"{"agentVersion":"0.1.0"}"#;
        let (nonce, timestamp_ms, method, path) =
            ("AAECAwQFBgcICQoLDA0ODw", 1_796_752_805_123u64, "POST", "/api/compute-nodes/heartbeat");
        let signed = identity.sign_request_with_nonce(&CONTEXT, method, path, body, timestamp_ms, nonce);
        crate::fixtures::check(
            "signed-request.json",
            &serde_json::json!({
                "publicKey": identity.public_key(),
                "ownerId": CONTEXT.owner_id,
                "nodeId": CONTEXT.node_id,
                "revision": CONTEXT.revision,
                "nonce": nonce,
                "timestampMs": timestamp_ms,
                "method": method,
                "path": path,
                "body": std::str::from_utf8(body).unwrap(),
                "message": signing_message(&CONTEXT, nonce, timestamp_ms, method, path, body),
                "signature": signed.signature,
            }),
        );
    }

    #[test]
    fn every_request_gets_a_fresh_nonce() {
        let root = tempfile::tempdir().unwrap();
        let identity = Identity::load_or_create(&paths(root.path())).unwrap();
        let a = identity.sign_request(&CONTEXT, "POST", "/p", b"", 1).unwrap();
        let b = identity.sign_request(&CONTEXT, "POST", "/p", b"", 1).unwrap();
        assert_ne!(a.nonce, b.nonce);
        assert_ne!(a.signature, b.signature);
    }
}

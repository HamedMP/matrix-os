//! The one outbound HTTP client. Every call has a hard timeout, a bounded
//! response size and never follows a redirect (a redirect could carry a
//! pairing secret to another host).

use std::sync::Arc;
use std::time::Duration;

use serde::de::DeserializeOwned;
use ureq::tls::{TlsConfig, TlsProvider};

use crate::error::{Error, Result};

pub const CALL_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_RESPONSE_BYTES: u64 = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Delete,
}

impl Method {
    pub fn as_str(self) -> &'static str {
        match self {
            Method::Get => "GET",
            Method::Post => "POST",
            Method::Delete => "DELETE",
        }
    }
}

#[derive(Debug)]
pub struct Reply {
    pub status: u16,
    pub body: Vec<u8>,
}

impl Reply {
    pub fn is_success(&self) -> bool {
        (200..300).contains(&self.status)
    }

    /// Parses a JSON body. The platform is not trusted to send well-formed
    /// data, so a mismatch is an error, never a panic.
    pub fn json<T: DeserializeOwned>(&self) -> Result<T> {
        serde_json::from_slice(&self.body).map_err(|_| {
            Error::remote("Matrix sent a reply this version of matrix-node does not understand.")
        })
    }
}

pub struct PlatformClient {
    agent: ureq::Agent,
    base: String,
}

impl PlatformClient {
    /// `base` must already be a normalized origin (see `config`).
    pub fn new(base: &str) -> PlatformClient {
        PlatformClient::with_timeout(base, CALL_TIMEOUT)
    }

    /// A client whose every call ends by `timeout`.
    pub fn with_timeout(base: &str, timeout: Duration) -> PlatformClient {
        // rustls marks the ring provider deprecated because it has no
        // post-quantum key exchange. It is still the provider that
        // cross-compiles cleanly to all five static targets (aws-lc-rs needs
        // cmake and generated bindings for armv7 musl). Revisit when a
        // PQ-capable provider builds for every target.
        #[allow(deprecated)]
        let provider = rustls::crypto::ring::default_provider();
        let tls = TlsConfig::builder()
            .provider(TlsProvider::Rustls)
            .unversioned_rustls_crypto_provider(Arc::new(provider))
            .build();
        let config = ureq::Agent::config_builder()
            .timeout_global(Some(timeout))
            .max_redirects(0)
            .http_status_as_error(false)
            .user_agent(format!("matrix-node/{} ({})", crate::VERSION, crate::TARGET))
            .tls_config(tls)
            .build();
        PlatformClient { agent: ureq::Agent::new_with_config(config), base: base.to_string() }
    }

    pub fn base(&self) -> &str {
        &self.base
    }

    /// Sends one request. `Err` means the platform could not be reached at
    /// all; any HTTP status comes back as a `Reply`.
    pub fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<&[u8]>,
        headers: &[(&str, String)],
    ) -> Result<Reply> {
        let mut request = ureq::http::Request::builder()
            .method(method.as_str())
            .uri(format!("{}{path}", self.base))
            .header("accept", "application/json");
        if body.is_some() {
            request = request.header("content-type", "application/json");
        }
        for (name, value) in headers {
            request = request.header(*name, value);
        }
        let outcome = match body {
            Some(bytes) => request.body(bytes).map(|built| self.agent.run(built)),
            None => request.body(&[][..]).map(|built| self.agent.run(built)),
        };
        let mut response = outcome
            .map_err(|err| Error::local(format!("Could not build the request to Matrix: {err}")))?
            .map_err(|err| self.unreachable(&err))?;
        let status = response.status().as_u16();
        let body = response
            .body_mut()
            .with_config()
            .limit(MAX_RESPONSE_BYTES)
            .read_to_vec()
            .map_err(|err| self.unreachable(&err))?;
        Ok(Reply { status, body })
    }

    /// True when the server sends back an HTTP response to `GET path`,
    /// whatever its status and without reading its body: a huge or stalled
    /// body is still an answer. False only when no response arrives.
    pub fn answers(&self, path: &str) -> bool {
        ureq::http::Request::builder()
            .method("GET")
            .uri(format!("{}{path}", self.base))
            .body(&[][..])
            .is_ok_and(|request| self.agent.run(request).is_ok())
    }

    pub fn post_json(
        &self,
        path: &str,
        body: &impl serde::Serialize,
        headers: &[(&str, String)],
    ) -> Result<Reply> {
        let bytes = serde_json::to_vec(body)
            .map_err(|err| Error::local(format!("Could not encode the request to Matrix: {err}")))?;
        self.send(Method::Post, path, Some(&bytes), headers)
    }

    fn unreachable(&self, err: &ureq::Error) -> Error {
        let why = match err {
            ureq::Error::Timeout(_) => "the request timed out".to_string(),
            ureq::Error::HostNotFound => "the host name did not resolve".to_string(),
            ureq::Error::ConnectionFailed => "the connection was refused".to_string(),
            ureq::Error::BodyExceedsLimit(_) => "the reply was too large".to_string(),
            ureq::Error::Io(io) => io.kind().to_string(),
            ureq::Error::Tls(_) | ureq::Error::Rustls(_) => {
                "the secure connection could not be verified".to_string()
            }
            _ => "the connection failed".to_string(),
        };
        Error::Network(format!(
            "Could not reach Matrix at {} ({why}). Check the network and try again.",
            self.base
        ))
    }
}

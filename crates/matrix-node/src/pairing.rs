//! `matrix-node pair` and `matrix-node disconnect`: the owner-facing flows
//! around enrollment (spec 2798 §3.3 steps 3 and 6).

use std::io::Write;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::json;

use crate::cli::Context;
use crate::enroll::{self, PollOutcome, StartRequest, Transport};
use crate::error::{Error, Result};
use crate::hostinfo::HostReport;
use crate::http::{Method, PlatformClient};
use crate::identity::Identity;
use crate::log::rfc3339_utc;
use crate::node::NodeRecord;

pub const SELF_PATH: &str = "/api/compute-nodes/self";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairOptions {
    pub pair_code: Option<String>,
    pub qr: bool,
    pub json: bool,
    pub transport: Transport,
    /// Ask to join Matrix's own private network (`--matrix-network`).
    pub matrix_network: bool,
}

pub fn pair(
    ctx: &Context<'_, '_>,
    options: &PairOptions,
    out: &mut dyn Write,
    sleep: &mut dyn FnMut(Duration),
) -> Result<()> {
    if let Some(node) = NodeRecord::load(&ctx.paths)? {
        return Err(Error::local(format!(
            "This machine is already paired as \"{}\". Run `matrix-node disconnect --yes` first to pair it again.",
            node.display_name
        )));
    }
    // Before a key is made or the platform hears of this machine.
    crate::policy::load(ctx.env).check(crate::policy::Action::Pair)?;
    let identity = Identity::load_or_create(&ctx.paths)?;
    let host = HostReport::collect(&ctx.paths.config_dir);
    let client = PlatformClient::new(&ctx.config.platform_url);
    let request = StartRequest {
        public_key: identity.public_key(),
        host: &host,
        footprint: "lightweight",
        transport: options.transport,
        pair_code: options.pair_code.clone(),
        network_mode: options.matrix_network.then_some(enroll::MATRIX_NETWORK_MODE),
    };
    let started = enroll::start(&client, &request)?;
    ctx.logger.info(
        "enroll_started",
        &[("platformUrl", json!(client.base())), ("expiresIn", json!(started.expires_in))],
    );

    let fingerprint = identity.fingerprint();
    if options.json {
        emit(
            out,
            &json!({
                "event": "code",
                "userCode": started.user_code,
                "verificationUri": started.verification_uri,
                "qrUri": started.qr_uri,
                "expiresIn": started.expires_in,
                "fingerprint": fingerprint,
                "hostname": host.hostname,
            }),
        )?;
    } else {
        let minutes = started.expires_in.div_ceil(60);
        let mut text = format!(
            "To add this machine to your Matrix, open:\n\n  {}\n\nand enter the code:\n\n  {}\n\n",
            started.verification_uri, started.user_code
        );
        if options.qr {
            text.push_str("Or scan this with your phone:\n\n");
            text.push_str(&enroll::render_qr(&started.qr_uri)?);
            text.push_str("\n\n");
        }
        text.push_str(&format!(
            "Check that the approval screen shows this machine:\n  Name:        {}\n  Fingerprint: {fingerprint}\n\n\
             The code expires in {minutes} minute{}. Waiting for approval...\n",
            host.hostname,
            if minutes == 1 { "" } else { "s" }
        ));
        write(out, &text)?;
    }

    match enroll::poll_until_done(&client, &started, sleep)? {
        PollOutcome::Ready(ready) => {
            let record = NodeRecord {
                node_id: ready.node_id,
                owner_id: ready.owner_id,
                display_name: ready.display_name,
                revision: ready.revision,
                platform_url: client.base().to_string(),
                paired_at: rfc3339_utc(SystemTime::now()),
                tailscale_login_server: ready.tailscale_login_server,
            };
            record.save(&ctx.paths)?;
            ctx.logger.info("paired", &[("nodeId", json!(record.node_id))]);
            if options.json {
                emit(out, &json!({ "event": "paired", "nodeId": record.node_id, "displayName": record.display_name }))
            } else {
                write(
                    out,
                    &format!(
                        "Paired. This machine is now \"{}\" in your Matrix.\nRun `matrix-node status` to check it any time.\n",
                        record.display_name
                    ),
                )
            }
        }
        PollOutcome::Denied => Err(Error::remote(
            "Pairing was denied on the approval screen. Nothing was paired. Run `matrix-node pair` again if that was a mistake.",
        )),
        PollOutcome::Expired => {
            Err(Error::remote("The pairing code expired. Run `matrix-node pair` again for a fresh code."))
        }
    }
}

/// Revokes this node on the platform, then forgets the pairing here. With
/// `local`, only forgets it here (for a machine that cannot reach Matrix).
/// Never touches anything except the node's own pairing files (the record,
/// the key, and a full-host grant issued to that pairing).
pub fn disconnect(ctx: &Context<'_, '_>, local: bool, out: &mut dyn Write) -> Result<()> {
    let Some(node) = NodeRecord::load(&ctx.paths).or_else(|err| if local { Ok(None) } else { Err(err) })?
    else {
        if local {
            // `--local` is also the way out of a damaged pairing: clear both files.
            NodeRecord::remove(&ctx.paths)?;
            Identity::remove(&ctx.paths)?;
            crate::host::HostRecord::remove(&ctx.paths)?;
            return write(out, "Cleared the pairing files on this machine.\n");
        }
        return Err(Error::local("This machine is not paired, so there is nothing to disconnect."));
    };

    let message = if local {
        format!(
            "Forgot the pairing on this machine only. Remove \"{}\" in Matrix under Settings > Computers to revoke its key.\n",
            node.display_name
        )
    } else {
        revoke(ctx, &node)?
    };
    // Node record first: if removing the key then fails, the machine already
    // reads as unpaired and the next `pair` reuses the leftover key safely.
    NodeRecord::remove(&ctx.paths)?;
    Identity::remove(&ctx.paths)?;
    // What the platform issued to that pairing goes with it.
    crate::host::HostRecord::remove(&ctx.paths)?;
    ctx.logger.info("disconnected", &[("nodeId", json!(node.node_id)), ("local", json!(local))]);
    write(out, &format!("{message}Your files on this machine were not touched.\n"))
}

fn revoke(ctx: &Context<'_, '_>, node: &NodeRecord) -> Result<String> {
    let offline_hint = "To forget the pairing on this machine without reaching Matrix, run \
                        `matrix-node disconnect --yes --local`, then remove it under Settings > Computers.";
    let identity = Identity::load(&ctx.paths)?.ok_or_else(|| {
        Error::local(format!(
            "This machine's key is missing, so Matrix cannot be asked to revoke it. {offline_hint}"
        ))
    })?;
    let client = PlatformClient::new(&node.platform_url);
    let send = |timestamp_ms: u64| -> Result<crate::http::Reply> {
        let signed = identity.sign_request(
            &node.signing_context(),
            Method::Delete.as_str(),
            SELF_PATH,
            b"",
            timestamp_ms,
        )?;
        let headers = [
            ("x-matrix-node-id", node.node_id.clone()),
            ("x-matrix-node-timestamp", signed.timestamp_ms.to_string()),
            ("x-matrix-node-nonce", signed.nonce),
            ("x-matrix-node-signature", signed.signature),
        ];
        client.send(Method::Delete, SELF_PATH, None, &headers).map_err(|err| {
            if err.is_network() {
                Error::Network(format!("{err} {offline_hint}"))
            } else {
                err
            }
        })
    };
    let mut reply = send(now_ms())?;
    // A machine with a wrong clock is told the platform's time; sign once
    // more with it rather than fail (or, worse, forget an unrevoked key).
    if let Some(server_time_ms) =
        auth_error(&reply).filter(|(code, _)| code == "clock_skew").and_then(|(_, at)| at)
    {
        reply = send(server_time_ms)?;
    }
    match reply.status {
        // The platform's own confirmation, not just any 2xx: a proxy page
        // answering 200 must not make the node delete an unrevoked key.
        200..=299 if confirms_revocation(&reply) => {
            Ok(format!("Disconnected \"{}\" from your Matrix and revoked its key.\n", node.display_name))
        }
        // Only the platform saying so in words proves the key is already
        // revoked. The key is the only thing that can revoke itself, so any
        // other rejection keeps it.
        401 | 403 | 404 | 410 if auth_error(&reply).is_some_and(|(code, _)| code == "revoked") => {
            Ok(format!("\"{}\" was already removed from your Matrix.\n", node.display_name))
        }
        status => Err(Error::remote(format!(
            "Matrix could not disconnect this machine right now (HTTP {status}), so its pairing was kept. \
             Try again in a moment. {offline_hint}"
        ))),
    }
}

/// True for the platform's `{"status":"revoked"}` success body.
fn confirms_revocation(reply: &crate::http::Reply) -> bool {
    reply
        .json::<serde_json::Value>()
        .is_ok_and(|body| body.get("status").and_then(serde_json::Value::as_str) == Some("revoked"))
}

/// The `error` code and optional `serverTimeMs` of a rejection body.
pub(crate) fn auth_error(reply: &crate::http::Reply) -> Option<(String, Option<u64>)> {
    let body: serde_json::Value = reply.json().ok()?;
    Some((
        body.get("error")?.as_str()?.to_string(),
        body.get("serverTimeMs").and_then(serde_json::Value::as_u64),
    ))
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|elapsed| elapsed.as_millis() as u64).unwrap_or(0)
}

fn emit(out: &mut dyn Write, event: &serde_json::Value) -> Result<()> {
    write(out, &format!("{event}\n"))
}

fn write(out: &mut dyn Write, text: &str) -> Result<()> {
    out.write_all(text.as_bytes())
        .and_then(|()| out.flush())
        .map_err(|err| Error::local(format!("Could not write output: {err}")))
}

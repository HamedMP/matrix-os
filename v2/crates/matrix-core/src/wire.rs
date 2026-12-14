use crate::{Error, Result};
use serde_json::{Value, json};
use std::{io::IoSlice, path::Path, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::UnixStream,
    time::timeout,
};

pub const GENERATION: u32 = 1;
pub const DEADLINE: Duration = Duration::from_secs(5);

pub fn check_peer(stream: &UnixStream, uid: u32) -> Result<()> {
    if stream.peer_cred()?.uid() != uid {
        return Err(Error::Invalid("unexpected peer"));
    }
    Ok(())
}
pub fn uid() -> u32 {
    nix::unistd::Uid::effective().as_raw()
}

pub async fn read_line(stream: &mut UnixStream) -> Result<Value> {
    let mut buf = Vec::new();
    while buf.len() < 65536 {
        let b = stream.read_u8().await?;
        if b == b'\n' {
            return Ok(serde_json::from_slice(&buf)?);
        }
        buf.push(b);
    }
    Err(Error::Invalid("oversized handshake"))
}

pub async fn line(stream: &mut UnixStream, value: Value) -> Result<()> {
    let mut buf = serde_json::to_vec(&value)?;
    buf.push(b'\n');
    stream.write_all(&buf).await?;
    Ok(())
}

pub async fn read(r: &mut (impl AsyncRead + Unpin), buf: &mut Vec<u8>) -> Result<(u32, u8)> {
    let first = r.read_u8().await?;
    rest(r, first, buf).await
}
pub async fn rest(
    r: &mut (impl AsyncRead + Unpin),
    first: u8,
    buf: &mut Vec<u8>,
) -> Result<(u32, u8)> {
    let mut header = [0; 8];
    r.read_exact(&mut header).await?;
    let [a, b, c, kind, d, e, f, g] = header;
    let channel = u32::from_le_bytes([first, a, b, c]);
    let len = u32::from_le_bytes([d, e, f, g]) as usize;
    let limit = if channel == 0 {
        1024 * 1024
    } else {
        256 * 1024
    };
    if len > limit {
        return Err(Error::Invalid("oversized frame"));
    }
    buf.resize(len, 0);
    r.read_exact(buf).await?;
    Ok((channel, kind))
}

pub async fn send(
    w: &mut (impl AsyncWrite + Unpin),
    channel: u32,
    kind: u8,
    payload: &[u8],
) -> Result<()> {
    let mut header = [0; 9];
    header[..4].copy_from_slice(&channel.to_le_bytes());
    header[4] = kind;
    header[5..].copy_from_slice(&(payload.len() as u32).to_le_bytes());
    let written = w
        .write_vectored(&[IoSlice::new(&header), IoSlice::new(payload)])
        .await?;
    if written < header.len() {
        w.write_all(&header[written..]).await?;
    }
    w.write_all(&payload[written.saturating_sub(header.len())..])
        .await?;
    Ok(())
}

pub async fn control(w: &mut (impl AsyncWrite + Unpin), message: Value) -> Result<()> {
    send(w, 0, 0, &serde_json::to_vec(&message)?).await
}

pub fn request(id: u64, method: &str, params: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
}

pub async fn connect(path: &Path) -> Result<(UnixStream, Value)> {
    timeout(DEADLINE, async {
        let mut s = UnixStream::connect(path).await?;
        check_peer(&s, uid())?;
        line(
            &mut s,
            request(1, "hello", json!({"framed":true,"generation":GENERATION})),
        )
        .await?;
        let mut reply = read_line(&mut s).await?;
        if reply["id"] != 1
            || reply["result"]["generation"] != GENERATION
            || reply["result"]["framed"] != true
        {
            return Err(Error::Incompatible);
        }
        Ok((s, reply["result"].take()))
    })
    .await?
}

pub async fn call(s: &mut UnixStream, method: &str, params: Value) -> Result<Value> {
    timeout(DEADLINE, async {
        control(s, request(2, method, params)).await?;
        let mut buf = Vec::new();
        loop {
            if read(s, &mut buf).await? != (0, 0) {
                return Err(Error::Invalid("unexpected channel"));
            }
            let mut reply: Value = serde_json::from_slice(&buf)?;
            if reply["id"] == 2 {
                return reply
                    .get_mut("result")
                    .map(Value::take)
                    .ok_or(Error::Invalid("request rejected"));
            }
        }
    })
    .await?
}

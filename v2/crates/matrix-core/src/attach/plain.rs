use crate::{Error, Result, wire};
use serde_json::{Value, json};
use std::path::Path;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixStream, unix::OwnedReadHalf, unix::OwnedWriteHalf},
    time::timeout,
};

const MAX_LINE: u64 = 8 * 1024 * 1024;

pub struct Plain {
    reader: BufReader<OwnedReadHalf>,
    writer: OwnedWriteHalf,
    next: u64,
}

pub async fn read_line(reader: &mut (impl AsyncRead + AsyncBufReadExt + Unpin)) -> Result<Value> {
    let mut buf = Vec::new();
    let read = reader.take(MAX_LINE).read_until(b'\n', &mut buf).await?;
    if read == 0 {
        return Err(Error::Io(std::io::ErrorKind::UnexpectedEof.into()));
    }
    if buf.last() != Some(&b'\n') {
        return Err(Error::Invalid("oversized line"));
    }
    Ok(serde_json::from_slice(&buf)?)
}

impl Plain {
    pub async fn open(path: &Path) -> Result<Self> {
        let stream = timeout(wire::DEADLINE, UnixStream::connect(path)).await??;
        wire::check_peer(&stream, wire::uid())?;
        let (read, writer) = stream.into_split();
        let mut plain = Self {
            reader: BufReader::new(read),
            writer,
            next: 1,
        };
        let hello = plain
            .call("hello", json!({"generation": wire::GENERATION}))
            .await?;
        if hello["generation"] != wire::GENERATION {
            return Err(Error::Incompatible);
        }
        Ok(plain)
    }

    pub async fn send(&mut self, method: &str, params: Value) -> Result<u64> {
        let id = self.next;
        self.next += 1;
        let mut line = serde_json::to_vec(&wire::request(id, method, params))?;
        line.push(b'\n');
        timeout(wire::DEADLINE, self.writer.write_all(&line)).await??;
        Ok(id)
    }

    pub async fn next(&mut self) -> Result<Value> {
        read_line(&mut self.reader).await
    }

    pub async fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        let id = self.send(method, params).await?;
        timeout(wire::DEADLINE, async {
            loop {
                let mut reply = self.next().await?;
                if reply["id"] != id {
                    continue;
                }
                if reply["error"]["data"]["kind"] == "conflict" {
                    return Err(Error::Conflict);
                }
                if reply.get("error").is_some() {
                    return Err(Error::Missing);
                }
                return Ok(reply["result"].take());
            }
        })
        .await?
    }
}

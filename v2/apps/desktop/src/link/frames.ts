export type Frame = { readonly channel: number; readonly kind: number; readonly payload: Buffer };

const headerBytes = 9;
const controlLimit = 1024 * 1024;
const dataLimit = 256 * 1024;

export const encodeFrame = (channel: number, kind: number, payload: Uint8Array): Buffer => {
  const header = Buffer.allocUnsafe(headerBytes);
  header.writeUInt32LE(channel, 0);
  header.writeUInt8(kind, 4);
  header.writeUInt32LE(payload.byteLength, 5);
  return Buffer.concat([header, payload]);
};

export class FrameError extends Error {}

export class FrameReader {
  private chunks: Buffer[] = [];
  private buffered = 0;

  push(chunk: Buffer): Frame[] {
    this.chunks.push(chunk);
    this.buffered += chunk.byteLength;
    const frames: Frame[] = [];
    let buffer = this.chunks.length === 1 ? chunk : Buffer.concat(this.chunks, this.buffered);
    while (buffer.byteLength >= headerBytes) {
      const channel = buffer.readUInt32LE(0);
      const kind = buffer.readUInt8(4);
      const length = buffer.readUInt32LE(5);
      if (length > (channel === 0 ? controlLimit : dataLimit)) throw new FrameError("oversized frame");
      if (buffer.byteLength < headerBytes + length) break;
      frames.push({ channel, kind, payload: Buffer.from(buffer.subarray(headerBytes, headerBytes + length)) });
      buffer = buffer.subarray(headerBytes + length);
    }
    this.chunks = buffer.byteLength > 0 ? [buffer] : [];
    this.buffered = buffer.byteLength;
    return frames;
  }
}

export class LineReader {
  private pending = Buffer.alloc(0);

  push(chunk: Buffer): { line: string; rest: Buffer } | null {
    this.pending = Buffer.concat([this.pending, chunk]);
    const end = this.pending.indexOf(10);
    if (end === -1) {
      if (this.pending.byteLength > 65_536) throw new FrameError("oversized handshake");
      return null;
    }
    return { line: this.pending.subarray(0, end).toString("utf8"), rest: this.pending.subarray(end + 1) };
  }
}

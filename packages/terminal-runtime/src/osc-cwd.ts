import { fileURLToPath } from "node:url";

const PREFIX = Buffer.from("\x1b]7;");
const ESC = 0x1b;
const BEL = 0x07;
const ST_END = 0x5c;
const MAX_URI_BYTES = 8192;

function localPath(bytes: number[], machineName: string): string | undefined {
  const value = Buffer.from(bytes).toString("utf8");
  if (!value.startsWith("file://") || /[\u0000-\u0020\u007f-\u009f\ufffd\\]/u.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port || url.search || url.hash) return undefined;
    if (url.hostname && url.hostname !== "localhost" && url.hostname !== machineName) return undefined;
    url.hostname = "";
    return fileURLToPath(url);
  } catch (error: unknown) {
    if (error instanceof TypeError || error instanceof URIError) return undefined;
    throw error;
  }
}

/** Observe OSC 7 without changing the bytes sent to the viewer. Retain at most one bounded frame. */
export function createOscCwdReader(machineName: string, report: (path: string) => void) {
  let prefix = 0;
  let bytes: number[] | undefined;
  let escaped = false;
  const host = machineName.toLowerCase();
  return (chunk: Buffer): void => {
    let index = 0;
    while (index < chunk.length) {
      // Printable terminal output takes the native search path.
      if (prefix === 0 && bytes === undefined) {
        index = chunk.indexOf(ESC, index);
        if (index === -1) return;
      }
      const byte = chunk[index++]!;
      if (bytes !== undefined) {
        if (byte === BEL || (escaped && byte === ST_END)) {
          const path = localPath(bytes, host);
          bytes = undefined;
          escaped = false;
          if (path !== undefined) report(path);
          continue;
        }
        if (!escaped && byte === ESC) {
          escaped = true;
          continue;
        }
        if (!escaped && byte >= 0x20 && bytes.length < MAX_URI_BYTES) {
          bytes.push(byte);
          continue;
        }
        bytes = undefined;
        prefix = escaped && byte === PREFIX[1] ? 2 : byte === ESC ? 1 : 0;
        escaped = false;
        continue;
      }
      prefix = byte === PREFIX[prefix] ? prefix + 1 : byte === ESC ? 1 : 0;
      if (prefix === PREFIX.length) {
        prefix = 0;
        bytes = [];
      }
    }
  };
}

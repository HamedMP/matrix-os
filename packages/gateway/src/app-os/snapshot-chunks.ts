import {
  APP_OS_SNAPSHOT_MAX_CHUNKS,
  MAX_APP_OS_SNAPSHOT_CHUNK_BYTES,
  type AppOsChunk,
} from "@matrix-os/contracts/app-os";

/** Cut the JSON text of one event into ordered chunks of at most `maxBytes` UTF-8 bytes each. */
export function splitSnapshot(
  event: { id: string; seq: number; json: string },
  maxBytes = MAX_APP_OS_SNAPSHOT_CHUNK_BYTES,
): AppOsChunk[] {
  const { id, seq, json } = event;
  if (maxBytes < 4) throw new RangeError("A chunk must fit one character");
  const parts: string[] = [];
  let start = 0;
  let bytes = 0;
  for (let index = 0; index < json.length;) {
    const point = json.codePointAt(index)!;
    const size = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (bytes + size > maxBytes) {
      parts.push(json.slice(start, index));
      start = index;
      bytes = 0;
    }
    bytes += size;
    index += point < 0x10000 ? 1 : 2;
  }
  parts.push(json.slice(start));
  if (parts.length > APP_OS_SNAPSHOT_MAX_CHUNKS) throw new RangeError("Snapshot needs too many chunks");
  return parts.map((data, index) => ({ type: "chunk", id, seq, index, total: parts.length, data }));
}

import { describe, expect, it } from "vitest";
import {
  APP_OS_SNAPSHOT_MAX_CHUNKS, MAX_APP_OS_SNAPSHOT_CHUNK_BYTES, createAppOsChunkAssembler,
} from "@matrix-os/contracts/app-os";
import { splitSnapshot } from "../../../packages/gateway/src/app-os/snapshot-chunks.js";

function reassemble(event: unknown, maxBytes?: number) {
  const chunks = splitSnapshot({ id: "s1", seq: 7, json: JSON.stringify(event) }, maxBytes);
  const assembler = createAppOsChunkAssembler("s1");
  let result: unknown;
  for (const [index, chunk] of chunks.entries()) {
    const pushed = assembler.push(chunk);
    expect(pushed.done).toBe(index === chunks.length - 1);
    if (pushed.done) result = pushed.event;
  }
  return { chunks, result };
}

describe("splitSnapshot", () => {
  it.each([
    ["ASCII", "a".repeat(5 * 1024 * 1024)],
    ["escape sequences", "\u001b[31mred\u001b[0m".repeat(40_000)],
    ["three-byte text", "界".repeat(100_000)],
    ["emoji at an odd offset", `x${"😀".repeat(60_000)}`],
    ["an unpaired surrogate", `${"😀".repeat(20_000)}\ud83d`],
  ])("round-trips %s through the host assembler", (_name, ansi) => {
    const event = { type: "snapshot", ansi };
    const { chunks, result } = reassemble(event);
    expect(result).toEqual(event);
    expect(chunks.length).toBeGreaterThan(1);
  });

  it("never cuts a surrogate pair or exceeds the byte limit, wherever the cut falls", () => {
    for (let maxBytes = 4; maxBytes <= 9; maxBytes++) {
      const event = "aé界😀b😀😀";
      const { chunks, result } = reassemble(event, maxBytes);
      expect(result).toBe(event);
      for (const { data } of chunks) {
        expect(Buffer.byteLength(data)).toBeLessThanOrEqual(maxBytes);
        expect(data.isWellFormed()).toBe(true);
      }
    }
  });

  it("refuses an event that needs more chunks than the host accepts", () => {
    const json = JSON.stringify("a".repeat(APP_OS_SNAPSHOT_MAX_CHUNKS * MAX_APP_OS_SNAPSHOT_CHUNK_BYTES));
    expect(() => splitSnapshot({ id: "s1", seq: 0, json })).toThrow(RangeError);
  });
});

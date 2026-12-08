import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { strToU8, zipSync } from "fflate";

// Records how much compressed input reaches the inflater in one call: one call inflates all of
// its input into memory before any limit can run, so the input per call is what bounds memory.
const pushed = { max: 0, calls: 0 };
vi.mock("fflate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fflate")>();
  class RecordingUnzip extends actual.Unzip {
    push(chunk: Uint8Array, final?: boolean) {
      pushed.max = Math.max(pushed.max, chunk.byteLength);
      pushed.calls += 1;
      return super.push(chunk, final);
    }
  }
  return { ...actual, Unzip: RecordingUnzip };
});

const { extractArchive, EXTRACT_INPUT_CHUNK_BYTES } = await import("../../packages/gateway/src/file-jobs/archive.js");

/** A zip whose central directory claims each entry is `claimed` bytes, whatever it really inflates to. */
function lyingZip(files: Record<string, Uint8Array>, claimed: number): Uint8Array {
  const data = zipSync(files, { level: 9 });
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let offset = 0; offset + 46 <= data.byteLength; offset += 1) {
    if (view.getUint32(offset, true) === 0x02014b50) view.setUint32(offset + 24, claimed, true);
  }
  return data;
}

// Detects: Extract inflating a whole archive in one synchronous call, so a small zip that expands
// enormously allocates its output and blocks the gateway before the size limit is looked at.
describe("WS-9 B3 extract inflates in bounded steps", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ws9-extract-"));
    pushed.max = 0;
    pushed.calls = 0;
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const leftovers = () => readdirSync(home).filter((name) => name.startsWith(".extract-"));

  it("stops a zip that lies about its size after a bounded amount of input, and leaves no staging folder", async () => {
    // 48 MiB of zeros in ~47 KiB of zip; the central directory says 1000 bytes, so the declared-size check passes.
    writeFileSync(join(home, "bomb.zip"), lyingZip({ "zeros.bin": new Uint8Array(48 * 1024 * 1024) }, 1_000));
    expect(readFileSync(join(home, "bomb.zip")).byteLength).toBeGreaterThan(EXTRACT_INPUT_CHUNK_BYTES * 2);
    await expect(extractArchive(home, "bomb.zip")).rejects.toMatchObject({ code: "too_large" });
    expect(pushed.max).toBeLessThanOrEqual(EXTRACT_INPUT_CHUNK_BYTES);
    expect(leftovers()).toEqual([]);
    expect(readdirSync(home)).toEqual(["bomb.zip"]);
  });

  it("extracts files larger than one step byte for byte", async () => {
    const big = new Uint8Array(randomBytes(300_000));
    writeFileSync(join(home, "pack.zip"), zipSync({ "big.bin": big, "notes/a.md": strToU8("# A\n"), "stored.bin": [big.subarray(0, 70_000), { level: 0 }], "empty/": new Uint8Array(0) }));
    expect(await extractArchive(home, "pack.zip")).toBe("pack");
    expect(pushed.calls).toBeGreaterThan(1);
    expect(pushed.max).toBeLessThanOrEqual(EXTRACT_INPUT_CHUNK_BYTES);
    expect(Buffer.compare(readFileSync(join(home, "pack/big.bin")), Buffer.from(big))).toBe(0);
    expect(readFileSync(join(home, "pack/stored.bin")).byteLength).toBe(70_000);
    expect(readFileSync(join(home, "pack/notes/a.md"), "utf8")).toBe("# A\n");
    expect(readdirSync(join(home, "pack")).sort()).toEqual(["big.bin", "empty", "notes", "stored.bin"]);
    expect(leftovers()).toEqual([]);
  });

  it("gives up at its deadline, after its pending writes, and removes the staging folder", async () => {
    const big = new Uint8Array(randomBytes(300_000));
    writeFileSync(join(home, "slow.zip"), zipSync({ "one.bin": big, "two.bin": big }));
    await expect(extractArchive(home, "slow.zip", { deadlineMs: 0 })).rejects.toMatchObject({ code: "too_large" });
    // Nothing is still writing into a folder that was removed: no staging folder comes back.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(readdirSync(home)).toEqual(["slow.zip"]);
  });
});

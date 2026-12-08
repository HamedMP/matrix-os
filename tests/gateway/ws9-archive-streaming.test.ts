import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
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

// Another process takes a name right after Extract looked it up and found it free.
const afterCheck: { target: string | null; created: number | null } = { target: null, created: null };
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      try {
        return await actual.lstat(...args);
      } catch (error: unknown) {
        if (args[0] === afterCheck.target && afterCheck.created === null && (error as NodeJS.ErrnoException).code === "ENOENT") {
          mkdirSync(afterCheck.target as string);
          afterCheck.created = statSync(afterCheck.target as string).ino;
        }
        throw error;
      }
    },
  };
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

// Detects: Extract publishing a folder that is missing entries the archive lists, or whose bytes
// are not the ones the archive declares, and publishing over a folder made in the meantime.
describe("WS-9 B3 extract publishes only a complete, verified result, without replacing", () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), "ws9-extract-verify-")); });
  afterEach(() => {
    afterCheck.created = null;
    afterCheck.target = null;
    rmSync(home, { recursive: true, force: true });
  });

  const good = () => zipSync({ "a.txt": strToU8("alpha"), "sub/b.txt": strToU8("bravo bravo") });
  /** Offsets of every record with this signature. */
  const records = (data: Uint8Array, signature: number) => {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const found: number[] = [];
    for (let offset = 0; offset + 4 <= data.byteLength; offset += 1) if (view.getUint32(offset, true) === signature) found.push(offset);
    return found;
  };
  const refused = async (data: Uint8Array) => {
    writeFileSync(join(home, "pack.zip"), data);
    await expect(extractArchive(home, "pack.zip")).rejects.toMatchObject({ code: "unsafe_archive" });
    expect(readdirSync(home)).toEqual(["pack.zip"]);
  };

  it("extracts an intact archive", async () => {
    writeFileSync(join(home, "pack.zip"), good());
    expect(await extractArchive(home, "pack.zip")).toBe("pack");
    expect(readFileSync(join(home, "pack/sub/b.txt"), "utf8")).toBe("bravo bravo");
  });

  it("refuses an archive whose listed entry never arrives", async () => {
    const data = good();
    // The second entry's local header is destroyed: the directory still lists it, the stream never yields it.
    new DataView(data.buffer, data.byteOffset).setUint32(records(data, 0x04034b50)[1]!, 0, true);
    await refused(data);
  });

  it("refuses an entry whose bytes do not match the checksum the archive declares", async () => {
    const data = good();
    const view = new DataView(data.buffer, data.byteOffset);
    const entry = records(data, 0x02014b50)[0]!;
    view.setUint32(entry + 16, view.getUint32(entry + 16, true) ^ 0xffff, true);
    await refused(data);
  });

  it("refuses an entry whose length is not the one the archive declares", async () => {
    const data = good();
    const view = new DataView(data.buffer, data.byteOffset);
    const entry = records(data, 0x02014b50)[1]!;
    view.setUint32(entry + 24, view.getUint32(entry + 24, true) + 3, true);
    await refused(data);
  });

  it("never publishes over a folder created after the free name was chosen", async () => {
    writeFileSync(join(home, "pack.zip"), good());
    afterCheck.target = join(home, "pack");
    const published = await extractArchive(home, "pack.zip");
    // Someone made `pack` (empty) right after Extract saw the name was free: it is still theirs.
    expect(afterCheck.created).not.toBeNull();
    expect(statSync(join(home, "pack")).ino).toBe(afterCheck.created);
    expect(readdirSync(join(home, "pack"))).toEqual([]);
    expect(published).toBe("pack 2");
    expect(readFileSync(join(home, "pack 2/a.txt"), "utf8")).toBe("alpha");
  });
});

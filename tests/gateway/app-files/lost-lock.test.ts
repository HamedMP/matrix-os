import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appFileVersion, encodeAppFileBase64 } from "../../../packages/contracts/src/app-files";
import { ownerFileLockLocation } from "../../../packages/contracts/src/owner-file-lock";
import { createHarness, errorCode, type AppFileHarness } from "./helpers";

// A save holding the owner file lock must not publish once another writer has
// taken that lock over: the other writer may already have published, and
// this save's version check is no longer protected.
const steal = vi.hoisted(() => ({ enabled: false }));
vi.mock("../../../packages/gateway/src/owner-file-mutations", async importOriginal => {
  const original = await importOriginal<typeof import("../../../packages/gateway/src/owner-file-mutations")>();
  return {
    ...original,
    withOwnerFilePublishLock: ((homePath, absolutePath, operation, options) =>
      original.withOwnerFilePublishLock(homePath, absolutePath, async lock => {
        if (steal.enabled) {
          const { lockPath } = await ownerFileLockLocation(homePath, absolutePath);
          await writeFile(lockPath, JSON.stringify({ pid: process.ppid, token: "another-writer", at: Date.now() }));
        }
        return operation(lock);
      }, options)) as typeof original.withOwnerFilePublishLock,
  };
});

let harness: AppFileHarness | null = null;
afterEach(async () => {
  steal.enabled = false;
  await harness?.cleanup();
  harness = null;
});

const b64 = (text: string) => encodeAppFileBase64(new TextEncoder().encode(text));

describe("app file saves that lose the owner file lock", () => {
  it("does not replace the file and answers a retryable unavailable error", async () => {
    harness = await createHarness();
    const target = join(harness.home, "report.docx");
    await writeFile(target, "base");
    const info = await stat(target, { bigint: true });
    steal.enabled = true;

    const response = await harness.post({ kind: "files.write", path: "report.docx", contentBase64: b64("from app"), ifVersion: appFileVersion(info.size, info.mtimeNs) });

    expect(response.status).toBe(503);
    expect(await errorCode(response)).toBe("unavailable");
    expect(await readFile(target, "utf8")).toBe("base");
    expect((await readdir(harness.home)).filter(name => name.endsWith(".tmp"))).toEqual([]);
  });

  it("does not create a new file", async () => {
    harness = await createHarness();
    steal.enabled = true;

    const response = await harness.post({ kind: "files.write", path: "new.txt", contentBase64: b64("from app"), ifVersion: null });

    expect(response.status).toBe(503);
    expect((await readdir(harness.home)).filter(name => name === "new.txt" || name.endsWith(".tmp"))).toEqual([]);
  });
});

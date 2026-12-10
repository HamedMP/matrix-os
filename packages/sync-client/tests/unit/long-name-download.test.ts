import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runInitialPull, type InitialPullLogger } from "../../src/daemon/index.js";
import type { SyncState } from "../../src/daemon/types.js";

// A sync download stages the remote copy beside the target before moving it
// into place. The staging name must stay short: a long but valid filename
// (up to 255 bytes) must still download, and nothing may be left behind.

const LONG_NAME = `${"r".repeat(195)}.docx`;

function sha256(content: string): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

function logger(): InitialPullLogger {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

let root: string;

/** Names in the sync root, leaving out `.cache` where the owner file locks live. */
async function names(): Promise<string[]> {
  return (await readdir(root)).filter((name) => name !== ".cache");
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "sync-long-name-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

/** Serves `content` and records every name in the sync root while the body is being written. */
function serve(content: string, seen: string[][]): void {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    const bytes = Buffer.from(content);
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent) {
          // Let the first chunk reach the staging file before looking.
          await new Promise((resolve) => setTimeout(resolve, 20));
          seen.push(await names());
          controller.close();
          return;
        }
        sent = true;
        controller.enqueue(bytes);
      },
    });
    return new Response(body, { status: 200, headers: { "content-length": String(bytes.length) } });
  });
}

function pull(state: SyncState, remote: string) {
  return runInitialPull({
    gatewayClient: { gatewayUrl: "https://app.matrix-os.com", token: "token" },
    syncRoot: root,
    syncState: state,
    remoteFiles: {
      [LONG_NAME]: { hash: sha256(remote), size: Buffer.byteLength(remote), mtime: 1, peerId: "laptop", version: 2 },
    },
    toLocal: (path) => path,
    toRemote: (path) => path,
    logger: logger(),
    requestPresignedUrls: async (_client, files) =>
      files.map(({ path }) => ({ path, url: "https://r2.example.test/file", expiresIn: 900 })),
    saveSyncState: async () => {},
    refreshConflictCopyPathIndex: () => {},
  });
}

describe("downloading a file with a long name", () => {
  it("downloads a new 200-character file through one short staging file", async () => {
    const seen: string[][] = [];
    serve("from laptop", seen);

    const result = await pull({ manifestVersion: 1, lastSyncAt: 0, files: {} }, "from laptop");

    expect(result).toMatchObject({ pulled: 1, failed: 0 });
    expect(await readFile(join(root, LONG_NAME), "utf8")).toBe("from laptop");
    expect(await names()).toEqual([LONG_NAME]);
    expect(seen).toHaveLength(1);
    const staging = seen[0]!;
    expect(staging).toHaveLength(1);
    expect(staging[0]!.length).toBeLessThanOrEqual(32);
  });

  it("replaces an unchanged synced 200-character file", async () => {
    await writeFile(join(root, LONG_NAME), "base");
    const state: SyncState = {
      manifestVersion: 1,
      lastSyncAt: 0,
      files: { [LONG_NAME]: { hash: sha256("base"), mtime: 0, size: 4, lastSyncedHash: sha256("base") } },
    };
    const seen: string[][] = [];
    serve("from laptop", seen);

    const result = await pull(state, "from laptop");

    expect(result).toMatchObject({ pulled: 1, failed: 0 });
    expect(await readFile(join(root, LONG_NAME), "utf8")).toBe("from laptop");
    expect(await names()).toEqual([LONG_NAME]);
    expect(seen[0]!.filter((name) => name !== LONG_NAME)).toHaveLength(1);
  });

  it("leaves no staging file behind when the download fails its hash check", async () => {
    await writeFile(join(root, LONG_NAME), "base");
    const state: SyncState = {
      manifestVersion: 1,
      lastSyncAt: 0,
      files: { [LONG_NAME]: { hash: sha256("base"), mtime: 0, size: 4, lastSyncedHash: sha256("base") } },
    };
    serve("tampered!!!", []);

    const result = await pull(state, "from laptop");

    expect(result).toMatchObject({ pulled: 0, failed: 1 });
    expect(await readFile(join(root, LONG_NAME), "utf8")).toBe("base");
    expect(await names()).toEqual([LONG_NAME]);
  });
});

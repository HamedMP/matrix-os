import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import {
    AuthRejectedError,
    commitFiles,
    downloadFile,
    requestPresignedUrls,
    SyncUpgradeRequiredError,
    uploadFile,
  } from "../../src/daemon/r2-client.js";

const HASH_A = `sha256:${"a".repeat(64)}`;

describe("daemon/r2-client", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "sync-r2-client-"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("reads a fresh credential for each commit and never falls back after logout", async () => {
    const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ manifestVersion: 2, committed: 1 }));
    const getToken = vi.fn().mockResolvedValueOnce("one").mockResolvedValueOnce("two")
      .mockRejectedValueOnce(new Error("signed out"));
    const client = { gatewayUrl: "https://gateway.test", token: "old", getToken };
    await commitFiles(client, [], 1);
    await commitFiles(client, [], 2);
    await expect(commitFiles(client, [], 3)).rejects.toThrow("signed out");
    expect(send.mock.calls.map(([, opt]) => new Headers(opt?.headers).get("authorization")))
      .toEqual(["Bearer one", "Bearer two"]);
  });

  it("allows bounded server publication time rather than the ordinary 10s API deadline", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ manifestVersion: 2, committed: 1 }));
    await commitFiles({ gatewayUrl: "https://gateway.test", token: "token" }, [], 1);
    expect(timeout).toHaveBeenCalledWith(360_000);
  });

  it("logs malformed upgrade responses while preserving the actionable upgrade error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("not JSON", { status: 426 }));
    await expect(requestPresignedUrls({ gatewayUrl: "https://gateway.test", token: "token" }, [])).rejects.toBeInstanceOf(SyncUpgradeRequiredError);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("includes size in PUT presign requests", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          urls: [{ path: "notes/today.md", url: "https://example.test", expiresIn: 900 }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    await requestPresignedUrls(
      { gatewayUrl: "https://app.matrix-os.com", token: "token" },
      [{ path: "notes/today.md", action: "put", hash: `sha256:${"a".repeat(64)}`, size: 42 }],
    );

    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toEqual({
      protocolVersion: 3,
      files: [
        {
          path: "notes/today.md",
          action: "put",
          hash: `sha256:${"a".repeat(64)}`,
          size: 42,
        },
      ],
    });
  });

  it("throws AuthRejectedError for 401/403 presign responses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("nope", { status: 401 }),
    );

    await expect(
      requestPresignedUrls(
        { gatewayUrl: "https://app.matrix-os.com", token: "token" },
        [{ path: "notes/today.md", action: "get" }],
      ),
    ).rejects.toBeInstanceOf(AuthRejectedError);
  });

  it("reports an actionable error when the gateway requires a newer sync protocol", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        error: "sync_upgrade_required",
        requiredProtocolVersion: 4,
      }), {
        status: 426,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(
      requestPresignedUrls(
        { gatewayUrl: "https://app.matrix-os.com", token: "token" },
        [{ path: "notes/today.md", action: "get" }],
      ),
    ).rejects.toMatchObject<Partial<SyncUpgradeRequiredError>>({
      name: "SyncUpgradeRequiredError",
      requiredProtocolVersion: 4,
    });
  });

  it("uploads multipart presigned files and completes them through the gateway", async () => {
    const localPath = join(tempDir, "large.bin");
    await writeFile(localPath, "hello world");
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const href = String(url);
      if (href === "https://r2.example.test/part-1") {
        expect(init?.method).toBe("PUT");
        expect((init?.headers as Record<string, string>)["Content-Length"]).toBe("5");
        expect(await text(init?.body as unknown as Readable)).toBe("hello");
        return new Response(null, { status: 200, headers: { ETag: '"etag-1"' } });
      }
      if (href === "https://r2.example.test/part-2") {
        expect(init?.method).toBe("PUT");
        expect((init?.headers as Record<string, string>)["Content-Length"]).toBe("5");
        expect(await text(init?.body as unknown as Readable)).toBe(" worl");
        return new Response(null, { status: 200, headers: { ETag: '"etag-2"' } });
      }
      if (href === "https://r2.example.test/part-3") {
        expect(init?.method).toBe("PUT");
        expect((init?.headers as Record<string, string>)["Content-Length"]).toBe("1");
        expect(await text(init?.body as unknown as Readable)).toBe("d");
        return new Response(null, { status: 200, headers: { ETag: '"etag-3"' } });
      }
      if (href === "https://app.matrix-os.com/api/sync/multipart/complete") {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({
          protocolVersion: 3,
          path: "large.bin",
          stagingId: "11111111-1111-4111-8111-111111111111",
          uploadId: "upload-123",
          parts: [
            { partNumber: 1, etag: '"etag-1"' },
            { partNumber: 2, etag: '"etag-2"' },
            { partNumber: 3, etag: '"etag-3"' },
          ],
        });
        return new Response(JSON.stringify({ etag: '"complete-etag"' }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch ${href}`);
    });

    await uploadFile(
      {
        path: "large.bin",
        url: "",
        expiresIn: 900,
        stagingId: "11111111-1111-4111-8111-111111111111",
        multipart: {
          uploadId: "upload-123",
          partSize: 5,
          partUrls: [
            "https://r2.example.test/part-1",
            "https://r2.example.test/part-2",
            "https://r2.example.test/part-3",
          ],
        },
      },
      localPath,
      { gatewayUrl: "https://app.matrix-os.com", token: "token" },
    );

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(timeoutSpy).toHaveBeenCalledWith(60_000);
  });

  it("aborts multipart uploads when a part upload fails", async () => {
    const localPath = join(tempDir, "large.bin");
    await writeFile(localPath, "helloworld");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const href = String(url);
      if (href === "https://r2.example.test/part-1") {
        expect(await text(init?.body as unknown as Readable)).toBe("hello");
        return new Response(null, { status: 200, headers: { ETag: '"etag-1"' } });
      }
      if (href === "https://r2.example.test/part-2") {
        expect(await text(init?.body as unknown as Readable)).toBe("world");
        return new Response("failed", { status: 503 });
      }
      if (href === "https://app.matrix-os.com/api/sync/multipart/abort") {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch ${href}`);
    });

    await expect(
      uploadFile(
        {
          path: "large.bin",
          url: "",
          expiresIn: 900,
          stagingId: "11111111-1111-4111-8111-111111111111",
          multipart: {
            uploadId: "upload-123",
            partSize: 5,
            partUrls: [
              "https://r2.example.test/part-1",
              "https://r2.example.test/part-2",
            ],
          },
        },
        localPath,
        { gatewayUrl: "https://app.matrix-os.com", token: "token" },
      ),
    ).rejects.toThrow(/upload failed/i);

    expect(fetchMock).toHaveBeenCalledWith(
      "https://app.matrix-os.com/api/sync/multipart/abort",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          protocolVersion: 3,
          path: "large.bin",
          stagingId: "11111111-1111-4111-8111-111111111111",
          uploadId: "upload-123",
        }),
      }),
    );
  });

  it("verifies download hashes before replacing the destination file", async () => {
    const finalPath = join(tempDir, "notes", "today.md");
    const body = Buffer.from("tampered");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(body, { status: 200 }),
    );

    await expect(
      downloadFile(
        "https://example.test/get",
        finalPath,
        `sha256:${createHash("sha256").update("expected").digest("hex")}`,
      ),
    ).rejects.toThrow(/hash/i);

    await expect(stat(finalPath)).rejects.toThrow(/ENOENT/);
    expect(await readdir(join(tempDir, "notes")).catch(() => [])).toEqual([]);
  });

  it("writes downloads atomically through a temp file + rename", async () => {
    const finalPath = join(tempDir, "notes", "today.md");
    const body = Buffer.from("hello world");
    const hash = `sha256:${createHash("sha256").update(body).digest("hex")}`;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(body, { status: 200 }),
    );

    await downloadFile("https://example.test/get", finalPath, hash);

    expect(await readFile(finalPath, "utf8")).toBe("hello world");
    expect(
      (await readdir(join(tempDir, "notes"))).filter((name) => name.endsWith(".tmp")),
    ).toEqual([]);
  });

  it("downloads a file whose name is 200 characters long", async () => {
    const name = `${"n".repeat(196)}.txt`;
    const body = Buffer.from("long name");
    const hash = `sha256:${createHash("sha256").update(body).digest("hex")}`;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { status: 200 }));

    await downloadFile("https://example.test/get", join(tempDir, name), hash);

    expect(await readFile(join(tempDir, name), "utf8")).toBe("long name");
    expect(await readdir(tempDir)).toEqual([name]);
  });

  it("writes a fresh staging target directly and removes it when the hash is wrong", async () => {
    const staged = join(tempDir, ".mx-0123456789abcdef.tmp");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(Buffer.from("tampered"), { status: 200 }));

    await expect(downloadFile("https://example.test/get", staged, HASH_A, { freshTarget: true }))
      .rejects.toThrow(/hash/i);

    expect(await readdir(tempDir)).toEqual([]);
  });

  it("streams downloads without requiring arrayBuffer", async () => {
    const finalPath = join(tempDir, "notes", "streamed.md");
    const body = Buffer.from("hello streamed world");
    const hash = `sha256:${createHash("sha256").update(body).digest("hex")}`;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(body.subarray(0, 5));
        controller.enqueue(body.subarray(5));
        controller.close();
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "content-length": String(body.length) }),
      body: stream,
      arrayBuffer: vi.fn(async () => {
        throw new Error("arrayBuffer should not be used");
      }),
    } as unknown as Response);

    await downloadFile("https://example.test/get", finalPath, hash, {
      expectedSize: body.length,
      maxBytes: body.length,
    });

    expect(await readFile(finalPath, "utf8")).toBe("hello streamed world");
  });

  it("rejects oversized streamed downloads before final rename", async () => {
    const finalPath = join(tempDir, "notes", "too-large.md");
    const body = Buffer.from("too large");
    const hash = `sha256:${createHash("sha256").update(body).digest("hex")}`;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(body, { status: 200 }),
    );

    await expect(
      downloadFile("https://example.test/get", finalPath, hash, {
        maxBytes: body.length - 1,
      }),
    ).rejects.toThrow(/exceeded/i);

    await expect(stat(finalPath)).rejects.toThrow(/ENOENT/);
    expect(await readdir(join(tempDir, "notes")).catch(() => [])).toEqual([]);
  });

  it("cancels the response body before rejecting oversized content-length", async () => {
    const finalPath = join(tempDir, "notes", "declared-too-large.md");
    const cancel = vi.fn(async () => {});
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "content-length": "100" }),
      body: { cancel } as unknown as ReadableStream<Uint8Array>,
    } as unknown as Response);

    await expect(
      downloadFile("https://example.test/get", finalPath, HASH_A, {
        maxBytes: 10,
      }),
    ).rejects.toThrow(/exceeded 10 bytes/);

    expect(cancel).toHaveBeenCalledTimes(1);
    await expect(stat(finalPath)).rejects.toThrow(/ENOENT/);
  });

  it("cancels an unfinished response stream when it exceeds maxBytes mid-read", async () => {
    const finalPath = join(tempDir, "notes", "stream-too-large.md");
    const body = Buffer.from("too large");
    const hash = `sha256:${createHash("sha256").update(body).digest("hex")}`;
    const cancel = vi.fn(async () => {});
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(body.subarray(0, 3));
        controller.enqueue(body.subarray(3));
      },
      cancel,
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, { status: 200 }),
    );

    await expect(
      downloadFile("https://example.test/get", finalPath, hash, {
        maxBytes: body.length - 1,
      }),
    ).rejects.toThrow(/exceeded/i);

    expect(cancel).toHaveBeenCalledTimes(1);
    await expect(stat(finalPath)).rejects.toThrow(/ENOENT/);
    expect(await readdir(join(tempDir, "notes")).catch(() => [])).toEqual([]);
  });

  it("does not clobber stale PID-based temp files from an earlier crash", async () => {
    const finalPath = join(tempDir, "notes", "today.md");
    const legacyTmpPath = `${finalPath}.${process.pid}.tmp`;
    const body = Buffer.from("hello world");
    const hash = `sha256:${createHash("sha256").update(body).digest("hex")}`;
    await (await import("node:fs/promises")).mkdir(join(tempDir, "notes"), { recursive: true });
    await writeFile(legacyTmpPath, "stale temp");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(body, { status: 200 }),
    );

    await downloadFile("https://example.test/get", finalPath, hash);

    expect(await readFile(finalPath, "utf8")).toBe("hello world");
    expect(await readFile(legacyTmpPath, "utf8")).toBe("stale temp");
  });

  it("refuses to overwrite an existing symlink target", async () => {
    const finalPath = join(tempDir, "notes", "today.md");
    const realTarget = join(tempDir, "outside.txt");
    const body = Buffer.from("hello world");
    const hash = `sha256:${createHash("sha256").update(body).digest("hex")}`;

    await writeFile(realTarget, "outside");
    await (await import("node:fs/promises")).mkdir(join(tempDir, "notes"), { recursive: true });
    await (await import("node:fs/promises")).symlink(realTarget, finalPath);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(body, { status: 200 }),
    );

    await expect(downloadFile("https://example.test/get", finalPath, hash)).rejects.toThrow(
      /symlink/i,
    );
    expect(await readFile(realTarget, "utf8")).toBe("outside");
    expect((await (await import("node:fs/promises")).lstat(finalPath)).isSymbolicLink()).toBe(true);
  });
});

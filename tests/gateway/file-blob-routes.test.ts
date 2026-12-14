import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readdir, readFile, rename, rm, stat, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createFileBlobRoutes } from "../../packages/gateway/src/file-blob-routes.js";
import { withOwnerFileLock } from "@matrix-os/contracts/owner-file-lock";

describe("file blob routes", () => {
  let homePath: string;
  let app: ReturnType<typeof createFileBlobRoutes>;

  beforeEach(async () => {
    homePath = resolve(await mkdtemp(join(tmpdir(), "matrix-file-blob-")));
    app = createFileBlobRoutes({ homePath });
  });

  afterEach(async () => {
    await rm(homePath, { recursive: true, force: true });
  });

  it("uploads and downloads a single file through the Matrix home", async () => {
    const put = await app.request("/blob?path=projects/demo/readme.md", {
      method: "PUT",
      body: "hello matrix",
    });

    expect(put.status).toBe(200);
    await expect(put.json()).resolves.toEqual({
      ok: true,
      path: "projects/demo/readme.md",
      size: 12,
    });
    expect(await readFile(join(homePath, "projects/demo/readme.md"), "utf8")).toBe("hello matrix");

    const get = await app.request("/blob?path=projects/demo/readme.md");

    expect(get.status).toBe(200);
    expect(await get.text()).toBe("hello matrix");
    expect(get.headers.get("content-type")).toContain("text/markdown");
  });

  it("keeps the local filename when the Matrix destination is a directory", async () => {
    await mkdir(join(homePath, "dev/matrix-os"), { recursive: true });

    const put = await app.request(
      "/blob?path=dev%2Fmatrix-os&filename=codex-security-findings.csv",
      { method: "PUT", body: "finding\n" },
    );

    expect(put.status).toBe(200);
    await expect(put.json()).resolves.toEqual({
      ok: true,
      path: "dev/matrix-os/codex-security-findings.csv",
      size: 8,
    });
    expect(await readFile(join(homePath, "dev/matrix-os/codex-security-findings.csv"), "utf8"))
      .toBe("finding\n");
  });

  it("writes secret uploads with owner-only file permissions", async () => {
    const res = await app.request("/blob?path=.codex/auth.json&secret=true", {
      method: "PUT",
      body: JSON.stringify({ token: "secret" }),
    });

    expect(res.status).toBe(200);
    const mode = (await stat(join(homePath, ".codex/auth.json"))).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("keeps a private project config private when saving from the editor", async () => {
    const path = "projects/demo/.mcp.json";
    const localPath = join(homePath, path);
    await mkdir(join(homePath, "projects/demo"), { recursive: true });
    await writeFile(localPath, '{"mcpServers":{}}', { mode: 0o600 });

    const body = '{"mcpServers":{"docs":{"url":"https://example.invalid/mcp"}}}';
    const blob = `/blob?path=${encodeURIComponent(path)}`;
    const saved = await app.request(`${blob}&force=true`, { method: "PUT", body });
    expect(saved.status).toBe(200);
    expect((await stat(localPath)).mode & 0o777).toBe(0o600);

    const opened = await app.request(blob);
    expect(opened.headers.get("cache-control")).toBe("private, no-store, no-transform");
    expect(await opened.text()).toBe(body);
  });

  it("rejects overwrites unless force is set", async () => {
    await mkdir(join(homePath, "notes"), { recursive: true });
    await writeFile(join(homePath, "notes/today.md"), "old");

    const blocked = await app.request("/blob?path=notes/today.md", {
      method: "PUT",
      body: "new",
    });
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({ error: "file_exists" });
    expect(await readFile(join(homePath, "notes/today.md"), "utf8")).toBe("old");

    const replaced = await app.request("/blob?path=notes/today.md&force=true", {
      method: "PUT",
      body: "new",
    });
    expect(replaced.status).toBe(200);
    expect(await readFile(join(homePath, "notes/today.md"), "utf8")).toBe("new");
  });

  it("uses the same publish lock as the sync writer and rechecks after waiting", async () => {
    const target = join(homePath, "notes.txt");
    const url = "/blob?path=notes.txt";
    await writeFile(target, "before");
    const loaded = await app.request(url);
    const revision = loaded.headers.get("etag") ?? "";
    expect(revision).toMatch(/^"[0-9a-f]{64}"$/);

    let update: Promise<Response> | undefined;
    await withOwnerFileLock(homePath, target, async lock => {
      update = Promise.resolve(app.request(url, { method: "PUT", headers: { "If-Match": revision }, body: "editor" }));
      await vi.waitFor(async () => {
        expect((await readdir(homePath)).some(name => name.startsWith("notes.txt.matrix-upload-"))).toBe(true);
      });
      const copy = join(homePath, "sync-tmp");
      await writeFile(copy, "synced");
      await lock.assertHeld();
      await rename(copy, target);
    });

    const rejected = await update;
    expect(rejected?.status).toBe(412);
    expect(await readFile(target, "utf8")).toBe("synced");
    expect((await readdir(homePath)).filter(name => name.endsWith(".tmp"))).toEqual([]);
  });

  it("returns the saved revision and never recreates a deleted file from a stale revision", async () => {
    const target = join(homePath, "notes.txt");
    const url = "/blob?path=notes.txt";
    await writeFile(target, "before", { mode: 0o600 });
    const load = await app.request(url);
    const first = load.headers.get("etag") ?? "";
    const saved = await app.request(url, { method: "PUT", headers: { "If-Match": first }, body: "after" });
    expect(saved.status).toBe(200);
    const revision = saved.headers.get("etag") ?? "";
    expect(revision).not.toBe(first);
    expect(revision).toBe((await app.request(url)).headers.get("etag"));
    expect((await stat(target)).mode & 0o777).toBe(0o600);
    await rm(target);

    const rejected = await app.request(url, { method: "PUT", headers: { "If-Match": revision }, body: "draft" });
    expect(rejected.status).toBe(412);
    await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects traversal, directories, oversized bodies, and symlink parents without leaking paths", async () => {
    await mkdir(join(homePath, "safe"), { recursive: true });
    await symlink("/tmp", join(homePath, "safe/link"));

    const traversal = await app.request("/blob?path=../outside.txt", {
      method: "PUT",
      body: "x",
    });
    expect(traversal.status).toBe(400);
    expect(await traversal.json()).toEqual({ error: "invalid_path" });

    const filenameTraversal = await app.request(
      "/blob?path=safe&filename=..%2Foutside.txt",
      { method: "PUT", body: "x" },
    );
    expect(filenameTraversal.status).toBe(400);
    expect(await filenameTraversal.json()).toEqual({ error: "invalid_path" });
    await expect(readFile(join(homePath, "outside.txt"))).rejects.toMatchObject({ code: "ENOENT" });

    const symlinkParent = await app.request("/blob?path=safe/link/secret.txt", {
      method: "PUT",
      body: "x",
    });
    expect(symlinkParent.status).toBe(400);
    expect(await symlinkParent.text()).not.toContain(homePath);

    const directory = await app.request("/blob?path=safe");
    expect(directory.status).toBe(400);
    expect(await directory.json()).toEqual({ error: "not_file" });

    const tooLarge = await app.request("/blob?path=huge.bin", {
      method: "PUT",
      body: "x".repeat(10 * 1024 * 1024 + 1),
    });
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toEqual({ error: "payload_too_large" });
  });

  it("streams large media with byte-range support without the blob body limit", async () => {
    await mkdir(join(homePath, "media"), { recursive: true });
    const mediaPath = join(homePath, "media/demo.mp4");
    await writeFile(mediaPath, Buffer.from("matrix-media"));
    await truncate(mediaPath, 10 * 1024 * 1024 + 1);

    const blob = await app.request("/blob?path=media/demo.mp4");
    expect(blob.status).toBe(413);

    const range = await app.request("/media?path=media/demo.mp4", {
      headers: { Range: "bytes=0-11" },
    });

    expect(range.status).toBe(206);
    expect(range.headers.get("accept-ranges")).toBe("bytes");
    expect(range.headers.get("content-range")).toBe(`bytes 0-11/${10 * 1024 * 1024 + 1}`);
    expect(range.headers.get("content-length")).toBe("12");
    expect(range.headers.get("content-type")).toContain("video/mp4");
    expect(await range.text()).toBe("matrix-media");
  });

  it("rejects invalid or multi-part media ranges without leaking paths", async () => {
    await writeFile(join(homePath, "clip.mp3"), "0123456789");

    const invalid = await app.request("/media?path=clip.mp3", {
      headers: { Range: "bytes=20-30" },
    });
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get("content-range")).toBe("bytes */10");

    const multipart = await app.request("/media?path=clip.mp3", {
      headers: { Range: "bytes=0-1,4-5" },
    });
    expect(multipart.status).toBe(416);
    expect(await multipart.text()).not.toContain(homePath);
  });

  it("deletes only direct temporary Chat attachments without moving them to Trash", async () => {
    const attachmentPath = join(homePath, "temporary/desktop-chat/upload-notes.txt");
    await mkdir(join(homePath, "temporary/desktop-chat"), { recursive: true });
    await writeFile(attachmentPath, "notes");

    const deleted = await app.request(
      "/blob?path=temporary%2Fdesktop-chat%2Fupload-notes.txt",
      { method: "DELETE" },
    );

    expect(deleted.status).toBe(200);
    await expect(deleted.json()).resolves.toEqual({
      ok: true,
      path: "temporary/desktop-chat/upload-notes.txt",
      deleted: true,
    });
    await expect(readFile(attachmentPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(homePath, ".trash"))).rejects.toMatchObject({ code: "ENOENT" });

    const retry = await app.request(
      "/blob?path=temporary%2Fdesktop-chat%2Fupload-notes.txt",
      { method: "DELETE" },
    );
    expect(retry.status).toBe(200);
    await expect(retry.json()).resolves.toEqual({
      ok: true,
      path: "temporary/desktop-chat/upload-notes.txt",
      deleted: false,
    });
  });

  it("rejects broad, nested, symlinked, and oversized temporary deletion requests", async () => {
    await mkdir(join(homePath, "temporary/desktop-chat/nested"), { recursive: true });
    await writeFile(join(homePath, "notes.txt"), "keep");
    await writeFile(join(homePath, "temporary/desktop-chat/nested/keep.txt"), "keep");
    await symlink(join(homePath, "notes.txt"), join(homePath, "temporary/desktop-chat/link.txt"));

    for (const path of ["notes.txt", "temporary/desktop-chat/nested/keep.txt"]) {
      const response = await app.request(`/blob?path=${encodeURIComponent(path)}`, { method: "DELETE" });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: "invalid_path" });
    }
    const symlinked = await app.request(
      "/blob?path=temporary%2Fdesktop-chat%2Flink.txt",
      { method: "DELETE" },
    );
    expect(symlinked.status).toBe(400);
    expect(await readFile(join(homePath, "notes.txt"), "utf8")).toBe("keep");

    const oversized = await app.request(
      "/blob?path=temporary%2Fdesktop-chat%2Fmissing.txt",
      { method: "DELETE", body: "x".repeat(2_000) },
    );
    expect(oversized.status).toBe(413);
  });

  it("rejects a temporary attachment path whose directory is a symlink into owner state", async () => {
    await mkdir(join(homePath, "temporary"), { recursive: true });
    await mkdir(join(homePath, "system"), { recursive: true });
    const protectedPath = join(homePath, "system/provider-settings.json");
    await writeFile(protectedPath, "keep");
    await symlink(join(homePath, "system"), join(homePath, "temporary/desktop-chat"));

    const response = await app.request(
      "/blob?path=temporary%2Fdesktop-chat%2Fprovider-settings.json",
      { method: "DELETE" },
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "invalid_path" });
    expect(await readFile(protectedPath, "utf8")).toBe("keep");
  });
});

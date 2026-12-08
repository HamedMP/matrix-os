import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { FilesListPageSchema, encodeFilesListCursor } from "@matrix-os/contracts";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { FilesListingChangedError, createGatewayFilesProvider, listWholeFolder } from "../../packages/ui/src/files/files-provider.js";

describe("WS-9 B1 file routes: validation, bounded bodies, paging", () => {
  let homePath: string;
  let app: Hono;

  beforeEach(() => {
    homePath = mkdtempSync(join(tmpdir(), "ws9-files-"));
    mkdirSync(join(homePath, "docs"), { recursive: true });
    writeFileSync(join(homePath, "docs", "a.txt"), "a");
    app = new Hono();
    registerFileRoutes(app, { homePath });
  });

  afterEach(() => {
    rmSync(homePath, { recursive: true, force: true });
  });

  function post(path: string, body: unknown) {
    return app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  it("rejects a rename whose fields are not strings, and changes nothing on disk", async () => {
    const response = await post("/api/files/rename", { from: 1, to: "docs/b.txt" });
    expect(response.status).toBe(400);
    expect(readdirSync(join(homePath, "docs"))).toEqual(["a.txt"]);
  });

  it("rejects unknown keys and wrong types on every JSON mutation", async () => {
    expect((await post("/api/files/mkdir", { path: ["docs/x"] })).status).toBe(400);
    expect((await post("/api/files/copy", { from: "docs/a.txt" })).status).toBe(400);
    expect((await post("/api/files/duplicate", { path: "docs/a.txt", extra: true })).status).toBe(400);
    expect((await post("/api/files/touch", { path: 7 })).status).toBe(400);
    expect(readdirSync(join(homePath, "docs"))).toEqual(["a.txt"]);
  });

  it("answers 413 for a 100 KiB JSON body to mkdir", async () => {
    const response = await post("/api/files/mkdir", JSON.stringify({ path: "x".repeat(100 * 1024) }));
    expect(response.status).toBe(413);
  });

  it("still renames with a valid body", async () => {
    const response = await post("/api/files/rename", { from: "docs/a.txt", to: "docs/b.txt" });
    expect(response.status).toBe(200);
    expect(readdirSync(join(homePath, "docs"))).toEqual(["b.txt"]);
  });

  it("pages a large folder 500 at a time with a cursor", async () => {
    mkdirSync(join(homePath, "many"));
    for (let index = 0; index < 1_203; index += 1) writeFileSync(join(homePath, "many", `f${String(index).padStart(5, "0")}.txt`), "");
    const names: string[] = [];
    let cursor: string | null | undefined;
    let pages = 0;
    do {
      const query = new URLSearchParams({ path: "many", limit: "500", ...(cursor ? { cursor } : {}) });
      const response = await app.request(`/api/files/list?${query}`);
      expect(response.status).toBe(200);
      const page = FilesListPageSchema.parse(await response.json());
      expect(page.entries.length).toBeLessThanOrEqual(500);
      names.push(...page.entries.map((entry) => entry.name));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(3);
    expect(names).toHaveLength(1_203);
    expect(new Set(names).size).toBe(1_203);
    expect(names[0]).toBe("f00000.txt");
  });

  it("refuses a tampered cursor and a cursor minted for another folder", async () => {
    expect((await app.request("/api/files/list?path=docs&cursor=%%%")).status).toBe(400);
    expect((await app.request(`/api/files/list?path=docs&cursor=${encodeFilesListCursor("many", 0, "0123456789abcdef")}`)).status).toBe(400);
    expect((await app.request("/api/files/list?path=docs&limit=501")).status).toBe(400);
  });

  const manyFiles = (count: number) => {
    mkdirSync(join(homePath, "many"));
    for (let index = 0; index < count; index += 1) writeFileSync(join(homePath, "many", `f${String(index).padStart(5, "0")}.txt`), "");
  };
  const listPage = async (cursor?: string | null) => {
    const response = await app.request(`/api/files/list?${new URLSearchParams({ path: "many", limit: "500", ...(cursor ? { cursor } : {}) })}`);
    return { status: response.status, body: await response.json() as { entries?: Array<{ name: string }>; nextCursor?: string | null; error?: string } };
  };

  it("keeps a paging client on its own snapshot while another client refreshes page one", async () => {
    manyFiles(1_203);
    const first = await listPage();
    const names = first.body.entries!.map((entry) => entry.name);
    // The folder changes and a second window loads its first page before the first window asks for page two.
    writeFileSync(join(homePath, "many", "a-new-first.txt"), "");
    const other = await listPage();
    expect(other.body.entries![0]!.name).toBe("a-new-first.txt");
    let cursor = first.body.nextCursor;
    while (cursor) {
      const page = await listPage(cursor);
      expect(page.status).toBe(200);
      names.push(...page.body.entries!.map((entry) => entry.name));
      cursor = page.body.nextCursor;
    }
    // Nothing repeated, nothing left out: exactly the folder as the first window first saw it.
    expect(names).toHaveLength(1_203);
    expect(new Set(names).size).toBe(1_203);
    expect(names).not.toContain("a-new-first.txt");
  });

  it("answers 409 for a cursor whose snapshot expired, and for one pushed out by newer listings", async () => {
    manyFiles(600);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const first = await listPage();
      vi.setSystemTime(Date.now() + 16_000);
      const late = await listPage(first.body.nextCursor);
      expect(late.status).toBe(409);
      expect(late.body).toEqual({ error: "Listing changed" });

      const oldest = await listPage();
      for (let client = 0; client < 16; client += 1) expect((await listPage()).status).toBe(200);
      expect((await listPage(oldest.body.nextCursor)).status).toBe(409);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets the client pager restart once from page one after a 409, and fail on a second", async () => {
    manyFiles(1_203);
    let expire = 1;
    const provider = createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      // The snapshot behind the first cursor is gone by the time page two is asked for.
      if (url.searchParams.has("cursor") && expire > 0) {
        expire -= 1;
        return app.request(`${url.pathname}?${new URLSearchParams({ path: "many", limit: "500", cursor: encodeFilesListCursor("many", 500, "0123456789abcdef") })}`);
      }
      return app.request(`${url.pathname}${url.search}`);
    }) as typeof fetch);
    const partials: number[] = [];
    const listing = await listWholeFolder(provider, "many", { max: 10_000, onPartial: (entries) => partials.push(entries.length) });
    expect(listing.entries).toHaveLength(1_203);
    expect(new Set(listing.entries.map((entry) => entry.name)).size).toBe(1_203);
    expect(listing.truncated).toBe(false);
    expect(partials).toEqual([500, 500, 1_000]);

    expire = 2;
    await expect(listWholeFolder(provider, "many", { max: 10_000 })).rejects.toBeInstanceOf(FilesListingChangedError);
  });

  it("keeps the unpaged list shape for existing clients", async () => {
    const body = await (await app.request("/api/files/list?path=docs")).json() as { path: string; entries: unknown[]; nextCursor?: unknown };
    expect(body.entries).toHaveLength(1);
    expect(body).not.toHaveProperty("nextCursor");
  });

  it("serves /files/* through async reads while a stat answers", async () => {
    writeFileSync(join(homePath, "big.txt"), "x".repeat(4 * 1024 * 1024));
    const [big, stat] = await Promise.all([
      app.request("/files/big.txt"),
      app.request("/api/files/stat?path=docs/a.txt"),
    ]);
    expect(big.status).toBe(200);
    expect((await big.text()).length).toBe(4 * 1024 * 1024);
    expect(stat.status).toBe(200);
    expect((await app.request("/files/docs")).status).toBe(400);
    expect((await app.request("/files/missing.txt")).status).toBe(404);
    expect((await app.request("/files/docs/a.txt", { method: "HEAD" })).status).toBe(200);
  });
});

// Detects: a relay move trashing a source revision other than the one it copied.
describe("WS-9 B5 conditional trash (delete-if-unchanged)", () => {
  let homePath: string;
  let app: Hono;
  const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
  const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  beforeEach(() => {
    homePath = mkdtempSync(join(tmpdir(), "ws9-cond-trash-"));
    writeFileSync(join(homePath, "a.txt"), "aaaa");
    app = new Hono();
    registerFileRoutes(app, { homePath });
  });
  afterEach(() => rmSync(homePath, { recursive: true, force: true }));

  it("trashes the file when its bytes are the expected revision, and the receipt restores it", async () => {
    const response = await post("/api/files/delete-if-unchanged", { path: "a.txt", expect: { size: 4, sha256: sha256("aaaa") } });
    expect(response.status).toBe(200);
    const receipt = await response.json() as { trashPath: string; entryId: string };
    expect(readdirSync(homePath)).not.toContain("a.txt");
    expect((await post("/api/files/trash/restore", { trashPath: receipt.trashPath, entryId: receipt.entryId })).status).toBe(200);
    expect(readFileSync(join(homePath, "a.txt"), "utf8")).toBe("aaaa");
  });

  it("answers 409 and keeps a file whose bytes changed, even with the same size and modified time", async () => {
    const before = statSync(join(homePath, "a.txt"));
    writeFileSync(join(homePath, "a.txt"), "zzzz");
    utimesSync(join(homePath, "a.txt"), before.atime, before.mtime);
    const response = await post("/api/files/delete-if-unchanged", { path: "a.txt", expect: { size: 4, sha256: sha256("aaaa") } });
    expect(response.status).toBe(409);
    expect(readFileSync(join(homePath, "a.txt"), "utf8")).toBe("zzzz");
    expect((await (await app.request("/api/files/trash")).json() as { entries: unknown[] }).entries).toHaveLength(0);
  });

  it("refuses folders, missing files and malformed expectations", async () => {
    mkdirSync(join(homePath, "dir"));
    expect((await post("/api/files/delete-if-unchanged", { path: "dir", expect: { size: 0, sha256: sha256("") } })).status).toBe(409);
    expect((await post("/api/files/delete-if-unchanged", { path: "gone.txt", expect: { size: 0, sha256: sha256("") } })).status).toBe(404);
    expect((await post("/api/files/delete-if-unchanged", { path: "a.txt", expect: { size: 4, sha256: "nope" } })).status).toBe(400);
    expect((await post("/api/files/delete-if-unchanged", { path: "a.txt" })).status).toBe(400);
    expect(readdirSync(homePath).sort()).toEqual(["a.txt", "dir"]);
  });

  // Detects: a conditional trash that committed but whose answer was lost, leaving a trashed file with no receipt to undo it.
  it("answers a repeat with the same key with the committed receipt, without trashing anything again", async () => {
    const key = "0b0e6f0e-6a55-4c1c-9d57-0c9f4a8f1a11";
    const body = { path: "a.txt", expect: { size: 4, sha256: sha256("aaaa") }, key };
    const first = await post("/api/files/delete-if-unchanged", body);
    expect(first.status).toBe(200);
    const receipt = await first.json() as { trashPath: string; entryId: string };
    // The file is gone now; without the key this would be a 404.
    const again = await post("/api/files/delete-if-unchanged", body);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ trashPath: receipt.trashPath, entryId: receipt.entryId });
    expect(await (await post("/api/files/delete-if-unchanged", { ...body, recoverOnly: true })).json()).toMatchObject({ trashPath: receipt.trashPath });
    expect((await (await app.request("/api/files/trash")).json() as { entries: unknown[] }).entries).toHaveLength(1);
    // The key belongs to that request: another path with it is refused, and a new file at the path is not trashed by a repeat.
    writeFileSync(join(homePath, "b.txt"), "aaaa");
    expect((await post("/api/files/delete-if-unchanged", { ...body, path: "b.txt" })).status).toBe(409);
    writeFileSync(join(homePath, "a.txt"), "aaaa");
    expect((await post("/api/files/delete-if-unchanged", body)).status).toBe(200);
    expect(readdirSync(homePath).filter((name) => !name.startsWith(".")).sort()).toEqual(["a.txt", "b.txt"]);
  });

  it("a recover-only repeat trashes nothing when the first request never committed", async () => {
    const body = { path: "a.txt", expect: { size: 4, sha256: sha256("aaaa") }, key: "7a1f1c56-1d0b-4d0e-8a43-3d7f5d0f2b22", recoverOnly: true };
    expect((await post("/api/files/delete-if-unchanged", body)).status).toBe(404);
    expect(readFileSync(join(homePath, "a.txt"), "utf8")).toBe("aaaa");
    expect((await post("/api/files/delete-if-unchanged", { ...body, key: "not-a-key" })).status).toBe(400);
  });

  // Detects: the transfer kill switch stopping the UI while a move's removal step still runs.
  it("answers 503 and trashes nothing while relay transfers are switched off", async () => {
    let enabled = false;
    const gated = new Hono();
    registerFileRoutes(gated, { homePath, transfersEnabled: async () => enabled });
    const request = () => gated.request("/api/files/delete-if-unchanged", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "a.txt", expect: { size: 4, sha256: sha256("aaaa") } }) });
    expect((await request()).status).toBe(503);
    expect(readFileSync(join(homePath, "a.txt"), "utf8")).toBe("aaaa");
    enabled = true;
    expect((await request()).status).toBe(200);
  });
});

// Detects: the transfer kill switch stopping the source trash while a relay still writes to the destination.
describe("WS-9 B5 relay writes behind the transfer kill switch", () => {
  let homePath: string;
  let app: Hono;
  let enabled: boolean;
  const marked = { "x-matrix-file-transfer": "1" };
  const put = (path: string, headers: Record<string, string> = {}) => app.request(`/api/files/blob?${new URLSearchParams({ path })}`, { method: "PUT", headers: { "content-type": "application/octet-stream", ...headers }, body: "bytes" });
  const mkdir = (path: string, headers: Record<string, string> = {}) => app.request("/api/files/mkdir", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ path }) });

  beforeEach(() => {
    homePath = mkdtempSync(join(tmpdir(), "ws9-relay-switch-"));
    enabled = false;
    app = new Hono();
    registerFileRoutes(app, { homePath, transfersEnabled: async () => enabled });
  });
  afterEach(() => rmSync(homePath, { recursive: true, force: true }));

  /** The home's own entries, without the owner-file publish lock directory (`.cache`). */
  const homeEntries = () => readdirSync(homePath).filter((name) => name !== ".cache").sort();

  it("refuses a relay's file and folder with 503 while transfers are off, and leaves nothing behind", async () => {
    expect((await put("in.txt", marked)).status).toBe(503);
    expect((await mkdir("dir", marked)).status).toBe(503);
    expect(homeEntries()).toEqual([]);
    enabled = true;
    expect((await put("in.txt", marked)).status).toBe(200);
    expect((await mkdir("dir", marked)).status).toBe(200);
    expect(homeEntries()).toEqual(["dir", "in.txt"]);
  });

  it("checks again right before the file is published", async () => {
    // On: the request is admitted. Off by the time the bytes are staged: nothing is published.
    let checks = 0;
    const flipping = new Hono();
    registerFileRoutes(flipping, { homePath, transfersEnabled: async () => { checks += 1; return checks === 1; } });
    const response = await flipping.request(`/api/files/blob?${new URLSearchParams({ path: "late.txt" })}`, { method: "PUT", headers: { "content-type": "application/octet-stream", ...marked }, body: "bytes" });
    expect(response.status).toBe(503);
    expect(checks).toBe(2);
    expect(homeEntries()).toEqual([]);
  });

  it("leaves ordinary saves and new folders alone", async () => {
    expect((await put("mine.txt")).status).toBe(200);
    expect((await mkdir("mine")).status).toBe(200);
  });
});

// Detects: New folder adopting an existing folder, and its cancel removing a folder that is not the one it made or holds anything.
describe("WS-9 D-20 new folder: exclusive create and identity-checked removal", () => {
  let homePath: string;
  let app: Hono;
  const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const create = async (path: string) => {
    const response = await post("/api/files/mkdir-exclusive", { path });
    return { status: response.status, body: await response.json() as { identity?: string } };
  };
  const remove = async (path: string, identity: string) => {
    const response = await post("/api/files/rmdir-if-new", { path, identity });
    return { status: response.status, body: await response.json() as { removed?: boolean } };
  };

  beforeEach(() => {
    homePath = mkdtempSync(join(tmpdir(), "ws9-newfolder-"));
    app = new Hono();
    registerFileRoutes(app, { homePath });
  });
  afterEach(() => rmSync(homePath, { recursive: true, force: true }));

  it("creates a folder once, answers 409 for a name that exists, and never creates parents", async () => {
    const made = await create("untitled folder");
    expect(made.status).toBe(200);
    expect(made.body.identity).toMatch(/^\d+:\d+:\d+$/);
    expect((await create("untitled folder")).status).toBe(409);
    writeFileSync(join(homePath, "a.txt"), "a");
    expect((await create("a.txt")).status).toBe(409);
    expect((await create("missing/child")).status).toBe(404);
    expect((await create("../outside")).status).toBe(400);
    expect(readdirSync(homePath).sort()).toEqual(["a.txt", "untitled folder"]);
  });

  it("removes the folder it made while it is empty", async () => {
    const made = await create("untitled folder");
    expect(await remove("untitled folder", made.body.identity!)).toEqual({ status: 200, body: { ok: true, removed: true } });
    expect(readdirSync(homePath)).toEqual([]);
  });

  it("keeps a folder that holds anything, hidden files and symlinks included, without an error", async () => {
    const made = await create("untitled folder");
    writeFileSync(join(homePath, "untitled folder", ".env"), "SECRET=1");
    expect(await remove("untitled folder", made.body.identity!)).toEqual({ status: 200, body: { ok: true, removed: false } });
    expect(readFileSync(join(homePath, "untitled folder", ".env"), "utf8")).toBe("SECRET=1");
  });

  it("keeps a different folder at the same name, a file, and answers for one that is gone", async () => {
    const made = await create("untitled folder");
    rmSync(join(homePath, "untitled folder"), { recursive: true });
    expect((await remove("untitled folder", made.body.identity!)).body.removed).toBe(false);
    // Kept alive so the new folder cannot reuse the old one's inode number.
    mkdirSync(join(homePath, "spacer"));
    mkdirSync(join(homePath, "untitled folder"));
    expect((await remove("untitled folder", "1:1:1")).body.removed).toBe(false);
    expect(readdirSync(homePath).sort()).toEqual(["spacer", "untitled folder"]);
    expect((await post("/api/files/rmdir-if-new", { path: "untitled folder", identity: "nope" })).status).toBe(400);
    expect((await post("/api/files/rmdir-if-new", { path: "untitled folder" })).status).toBe(400);
  });
});

describe("WS-9 F-17 files.trash.list({ ext })", () => {
  it("lists only entries with that extension, and refuses a bad extension", async () => {
    const homePath = mkdtempSync(join(tmpdir(), "ws9-trash-"));
    const app = new Hono();
    registerFileRoutes(app, { homePath });
    writeFileSync(join(homePath, "report.docx"), "d");
    writeFileSync(join(homePath, "notes.md"), "m");
    for (const path of ["report.docx", "notes.md"]) {
      const response = await app.request("/api/files/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }) });
      expect(response.status).toBe(200);
    }
    const docx = await (await app.request("/api/files/trash?ext=docx")).json() as { entries: Array<{ name: string }> };
    expect(docx.entries.map((entry) => entry.name)).toEqual(["report.docx"]);
    const all = await (await app.request("/api/files/trash")).json() as { entries: unknown[] };
    expect(all.entries).toHaveLength(2);
    expect((await app.request("/api/files/trash?ext=../x")).status).toBe(400);
    rmSync(homePath, { recursive: true, force: true });
  });
});

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { FilesListPageSchema, encodeFilesListCursor } from "@matrix-os/contracts";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";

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
    expect((await app.request(`/api/files/list?path=docs&cursor=${encodeFilesListCursor("many", 0)}`)).status).toBe(400);
    expect((await app.request("/api/files/list?path=docs&limit=501")).status).toBe(400);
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

import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { BUILTIN_TERMINAL_THEMES, BUILTIN_TERMINAL_THEME_IDS } from "@matrix-os/terminal-themes";
import { MAX_USER_THEMES, TerminalThemeFiles, ThemeLimitError, type TerminalThemeInput } from "../../packages/gateway/src/terminal-appearance/theme-files.js";
import { createTerminalThemeRoutes } from "../../packages/gateway/src/terminal-appearance/theme-routes.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function store() {
  const homePath = await mkdtemp(join(tmpdir(), "mtf-"));
  roots.push(homePath);
  return { homePath, files: new TerminalThemeFiles({ homePath, reservedIds: BUILTIN_TERMINAL_THEME_IDS }) };
}

const base = BUILTIN_TERMINAL_THEMES.find((theme) => theme.id === "matrix-night")!;
const input = (name: string, source: "user" | "imported" = "user"): TerminalThemeInput => {
  const { id: _id, source: _source, ...rest } = base;
  return { ...rest, name, source };
};

describe("terminal theme files", () => {
  it("creates data-only files and lists them", async () => {
    const { homePath, files } = await store();
    const created = await files.create(input("Night Owl"));
    expect(created.id).toBe("night-owl");
    expect(await readdir(join(homePath, "system", "terminal-themes"))).toEqual(["night-owl.json"]);
    expect((await files.list()).map((theme) => theme.name)).toEqual(["Night Owl"]);
  });

  it("a user theme id equal to a built-in id gets a -2 suffix; a name clash gets (2)", async () => {
    const { files } = await store();
    expect((await files.create(input("Matrix Night"))).id).toBe("matrix-night-2");
    const again = await files.create(input("Matrix Night"));
    expect(again).toMatchObject({ id: "matrix-night-3", name: "Matrix Night (2)" });
  });

  it("rejects non-#rrggbb colors and unknown keys", async () => {
    const { files } = await store();
    await expect(files.create({ ...input("Bad"), background: "red" })).rejects.toThrow();
    await expect(files.create({ ...input("Bad"), extra: true } as never)).rejects.toThrow();
  });

  it(`the ${MAX_USER_THEMES + 1}st theme → theme_limit_reached; two concurrent creates at ${MAX_USER_THEMES - 1} produce exactly ${MAX_USER_THEMES}`, async () => {
    const { homePath, files } = await store();
    const dir = join(homePath, "system", "terminal-themes");
    await mkdir(dir, { recursive: true });
    await Promise.all(Array.from({ length: MAX_USER_THEMES - 1 }, (_, i) =>
      writeFile(join(dir, `t${i}.json`), JSON.stringify({ ...base, id: `t${i}`, name: `T ${i}`, source: "user" }))));
    const results = await Promise.allSettled([files.create(input("Last A")), files.create(input("Last B"))]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect((results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(ThemeLimitError);
    expect((await files.list())).toHaveLength(MAX_USER_THEMES);
  });

  it("a batch import keeps earlier themes when the store fills, and lists the rest as skipped", async () => {
    const { homePath, files } = await store();
    const dir = join(homePath, "system", "terminal-themes");
    await mkdir(dir, { recursive: true });
    await Promise.all(Array.from({ length: MAX_USER_THEMES - 1 }, (_, i) =>
      writeFile(join(dir, `t${i}.json`), JSON.stringify({ ...base, id: `t${i}`, name: `T ${i}`, source: "user" }))));
    const result = await files.importBatch([input("Fits", "imported"), input("Too many", "imported")]);
    expect(result.imported.map((theme) => theme.name)).toEqual(["Fits"]);
    expect(result.skipped).toEqual([{ name: "Too many", reason: "theme_limit_reached" }]);
  });

  it("skips symlinked and oversized theme files; leaves no staging files behind", async () => {
    const { homePath, files } = await store();
    await files.create(input("Real"));
    const dir = join(homePath, "system", "terminal-themes");
    await symlink("/etc/hostname", join(dir, "evil.json"));
    await writeFile(join(dir, "huge.json"), "x".repeat(20 * 1024));
    expect((await files.list()).map((theme) => theme.id)).toEqual(["real"]);
    expect((await readdir(dir)).filter((name) => name.startsWith("."))).toEqual([]);
  });

  // Fault detected (review of #4092): one theme file with a syntax error made list(), and so every create and import, fail.
  it("a malformed theme file is skipped; listing, create and import still work", async () => {
    const { homePath, files } = await store();
    await files.create(input("Real"));
    const dir = join(homePath, "system", "terminal-themes");
    await writeFile(join(dir, "half-edited.json"), `{ "id": "half-edited", "name": `);
    expect((await files.list()).map((theme) => theme.id)).toEqual(["real"]);
    expect((await files.create(input("Second"))).id).toBe("second");
    expect((await files.importBatch([input("Third", "imported")])).imported.map((theme) => theme.id)).toEqual(["third"]);
  });

  it("update and remove refuse built-ins and missing themes", async () => {
    const { files } = await store();
    const created = await files.create(input("Mine"));
    await expect(files.update("matrix-night", input("x"))).rejects.toThrow("not found");
    expect((await files.update(created.id, { ...input("Mine"), background: "#101010" })).background).toBe("#101010");
    await files.remove(created.id);
    await expect(files.remove(created.id)).rejects.toThrow("not found");
  });
});

// Fault detected (review of #4092): a failed write or a crash left staging files behind for good.
describe("terminal theme staging files", () => {
  it("a create removes stale staging files, skips symlinks and fresh ones, and leaves none of its own", async () => {
    const { homePath, files } = await store();
    const dir = join(homePath, "system", "terminal-themes");
    await mkdir(dir, { recursive: true });
    const stale = join(dir, ".deadbeef.tmp");
    await writeFile(stale, "{");
    const old = new Date(Date.now() - 5 * 60_000);
    await utimes(stale, old, old);
    await writeFile(join(dir, ".fresh0000.tmp"), "{");
    await writeFile(join(homePath, "outside.txt"), "keep");
    await symlink(join(homePath, "outside.txt"), join(dir, ".link0000.tmp"));
    await files.create(input("Night Owl"));
    expect((await readdir(dir)).sort()).toEqual([".fresh0000.tmp", ".link0000.tmp", "night-owl.json"]);
  });

  it("a failed link removes its staging file", async () => {
    const { homePath, files } = await store();
    const dir = join(homePath, "system", "terminal-themes");
    await mkdir(dir, { recursive: true });
    // A directory where the theme file should go makes link() fail.
    await mkdir(join(dir, "night-owl.json"));
    await expect(files.create(input("Night Owl"))).rejects.toThrow();
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

describe("theme routes", () => {
  function app(files: TerminalThemeFiles, userId = "owner") {
    return new Hono().route("/api/terminal/themes", createTerminalThemeRoutes({
      files, getPrincipal: () => ({ userId, source: "jwt" }), terminalOwnerIds: ["owner"], enabled: () => true,
    }));
  }

  it("server re-validates imported themes and rejects a tampered batch", async () => {
    const { files } = await store();
    const res = await app(files).request("/api/terminal/themes", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ themes: [{ ...input("Ok", "imported"), palette: { ...base.palette, red: "javascript:alert(1)" } }] }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_request" });
    expect(await files.list()).toEqual([]);
  });

  it("delete has bodyLimit, collaborators get 403", async () => {
    const { files } = await store();
    await files.create(input("Gone"));
    const big = await app(files).request("/api/terminal/themes/gone", { method: "DELETE", headers: { "content-length": "2048" }, body: "x".repeat(2048) });
    expect(big.status).toBe(413);
    expect((await app(files).request("/api/terminal/themes/gone", { method: "DELETE" })).status).toBe(200);
    expect((await app(files, "guest").request("/api/terminal/themes")).status).toBe(403);
  });
});

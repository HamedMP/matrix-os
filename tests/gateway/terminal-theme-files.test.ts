import { link, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

// Real fs throughout; `link` is wrappable so a test can put an outside writer in its race window.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, link: vi.fn(actual.link), realpath: vi.fn(actual.realpath) };
});
import { BUILTIN_TERMINAL_THEMES, BUILTIN_TERMINAL_THEME_IDS } from "@matrix-os/terminal-themes";
import { MAX_USER_THEMES, TerminalThemeFiles, ThemeLimitError, ThemeStoreUnsafeError, type TerminalThemeInput } from "../../packages/gateway/src/terminal-appearance/theme-files.js";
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
    expect(result.skipped).toEqual([{ index: 1, name: "Too many", reason: "theme_limit_reached" }]);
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

  // Fault detected (review of #4092): an unusable file still held its name, so a theme with the same name chose that id and link() failed with EEXIST.
  it("a broken or unreadable file never blocks creating or importing a theme of the same name, and stays untouched", async () => {
    const { homePath, files } = await store();
    const dir = join(homePath, "system", "terminal-themes");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "night-owl.json"), `{ "id": "night-owl", "name": `);
    await symlink("/etc/hostname", join(dir, "dracula.json"));
    await writeFile(join(dir, "solarized.json"), JSON.stringify({ ...base, id: "other-id", name: "Solarized", source: "user" }));
    expect((await files.create(input("Night Owl"))).id).toBe("night-owl-2");
    expect((await files.importBatch([input("Dracula", "imported"), input("Solarized", "imported")])).imported.map((theme) => theme.id))
      .toEqual(["dracula-2", "solarized-2"]);
    expect(await readFile(join(dir, "night-owl.json"), "utf8")).toBe(`{ "id": "night-owl", "name": `);
    expect((await files.list()).map((theme) => theme.id).sort()).toEqual(["dracula-2", "night-owl-2", "solarized-2"]);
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
    // Another writer creates the theme file after the id was chosen, so link() fails with EEXIST.
    const { link: realLink } = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(link).mockImplementationOnce(async (staging, target) => {
      await writeFile(target, "outside writer");
      return realLink(staging, target);
    });
    await expect(files.create(input("Night Owl"))).rejects.toMatchObject({ code: "EEXIST" });
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(await readFile(join(dir, "night-owl.json"), "utf8"), "the other writer's file is not replaced").toBe("outside writer");
  });
});

// Fault detected (Codex review of stack #4094, P0-2): only the final entry was checked for symlinks, so a
// symlinked `system` or `system/terminal-themes` let every theme operation read and change files outside the home.
describe.each([
  { link: "system", at: "the system directory" },
  { link: "system/terminal-themes", at: "the theme directory" },
])("terminal theme files when $at is a symlink out of the home", ({ link }) => {
  async function redirected() {
    const { homePath, files } = await store();
    const outside = await mkdtemp(join(tmpdir(), "mtf-outside-"));
    roots.push(outside);
    const dir = join(outside, "terminal-themes");
    await mkdir(dir);
    const theme = JSON.stringify({ ...base, id: "mine", name: "Mine", source: "user" });
    await writeFile(join(dir, "mine.json"), theme);
    await writeFile(join(dir, ".deadbeef.tmp"), "{");
    const old = new Date(Date.now() - 5 * 60_000);
    await utimes(join(dir, ".deadbeef.tmp"), old, old);
    if (link === "system") {
      await symlink(outside, join(homePath, "system"));
    } else {
      await mkdir(join(homePath, "system"));
      await symlink(dir, join(homePath, "system", "terminal-themes"));
    }
    const untouched = async () => {
      expect((await readdir(dir)).sort()).toEqual([".deadbeef.tmp", "mine.json"]);
      expect(await readFile(join(dir, "mine.json"), "utf8")).toBe(theme);
    };
    return { files, untouched };
  }

  it("list fails closed instead of reading the outside themes", async () => {
    const { files, untouched } = await redirected();
    await expect(files.list()).rejects.toBeInstanceOf(ThemeStoreUnsafeError);
    await untouched();
  });

  it("create and import write nothing outside, and the staging sweep removes nothing there", async () => {
    const { files, untouched } = await redirected();
    await expect(files.create(input("Night Owl"))).rejects.toBeInstanceOf(ThemeStoreUnsafeError);
    await expect(files.importBatch([input("Imported", "imported")])).rejects.toBeInstanceOf(ThemeStoreUnsafeError);
    await untouched();
  });

  it("update leaves the outside file unchanged", async () => {
    const { files, untouched } = await redirected();
    await expect(files.update("mine", { ...input("Mine"), background: "#101010" })).rejects.toBeInstanceOf(ThemeStoreUnsafeError);
    await untouched();
  });

  it("delete leaves the outside file in place", async () => {
    const { files, untouched } = await redirected();
    await expect(files.remove("mine")).rejects.toBeInstanceOf(ThemeStoreUnsafeError);
    await untouched();
  });

  it("the routes answer with a generic error that names no path", async () => {
    const { files, untouched } = await redirected();
    const notifyOwner = vi.fn();
    const routes = new Hono().route("/api/terminal/themes", createTerminalThemeRoutes({
      files, getPrincipal: () => ({ userId: "owner", source: "jwt" }), terminalOwnerIds: ["owner"], enabled: () => true, notifyOwner,
    }));
    const json = { "content-type": "application/json" };
    const responses = await Promise.all([
      routes.request("/api/terminal/themes"),
      routes.request("/api/terminal/themes", { method: "POST", headers: json, body: JSON.stringify({ themes: [input("Night Owl")] }) }),
      routes.request("/api/terminal/themes/mine", { method: "PUT", headers: json, body: JSON.stringify(input("Mine")) }),
      routes.request("/api/terminal/themes/mine", { method: "DELETE" }),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "runtime_unavailable" });
    }
    expect(notifyOwner, "a failed write announces nothing").not.toHaveBeenCalled();
    await untouched();
  });
});

describe("terminal theme directory checks", () => {
  it.each(["moved", "unavailable"])("refuses a write when the descriptor anchor is %s", async (fault) => {
    const { homePath, files } = await store();
    await files.create(input("Original"));
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(realpath).mockImplementation(async (path) => {
      if (String(path).startsWith("/proc/self/fd/")) {
        if (fault === "moved") return join(homePath, "moved");
        throw Object.assign(new Error("descriptor unavailable"), { code: "ENOENT" });
      }
      return fs.realpath(path);
    });
    try {
      await expect(files.create(input("New"))).rejects.toBeInstanceOf(ThemeStoreUnsafeError);
      expect(await readdir(join(homePath, "system", "terminal-themes"))).toEqual(["original.json"]);
    } finally {
      vi.mocked(realpath).mockImplementation(fs.realpath);
    }
  });

  it("a regular file where the theme directory should be fails closed", async () => {
    const { homePath, files } = await store();
    await mkdir(join(homePath, "system"));
    await writeFile(join(homePath, "system", "terminal-themes"), "not a directory");
    await expect(files.list()).rejects.toBeInstanceOf(ThemeStoreUnsafeError);
    await expect(files.create(input("Night Owl"))).rejects.toBeInstanceOf(ThemeStoreUnsafeError);
  });

  it("a home reached through a symlink still works: only entries below the home are checked", async () => {
    const { homePath } = await store();
    const alias = `${homePath}-alias`;
    await symlink(homePath, alias);
    roots.push(alias);
    const files = new TerminalThemeFiles({ homePath: alias, reservedIds: BUILTIN_TERMINAL_THEME_IDS });
    const created = await files.create(input("Night Owl"));
    expect((await files.update(created.id, { ...input("Night Owl"), background: "#101010" })).background).toBe("#101010");
    expect((await files.list()).map((theme) => theme.id)).toEqual(["night-owl"]);
    await files.remove(created.id);
    expect(await readdir(join(homePath, "system", "terminal-themes"))).toEqual([]);
  });

  it("update and delete skip a symlinked theme file and leave its target alone", async () => {
    const { homePath, files } = await store();
    await files.create(input("Real"));
    const target = join(homePath, "outside.json");
    const theme = JSON.stringify({ ...base, id: "evil", name: "Evil", source: "user" });
    await writeFile(target, theme);
    await symlink(target, join(homePath, "system", "terminal-themes", "evil.json"));
    await expect(files.update("evil", input("Evil"))).rejects.toThrow("not found");
    await expect(files.remove("evil")).rejects.toThrow("not found");
    expect(await readFile(target, "utf8")).toBe(theme);
  });
});

describe("theme routes", () => {
  function app(files: TerminalThemeFiles, userId = "owner", notifyOwner = vi.fn()) {
    return new Hono().route("/api/terminal/themes", createTerminalThemeRoutes({
      files, getPrincipal: () => ({ userId, source: "jwt" }), terminalOwnerIds: ["owner"], enabled: () => true, notifyOwner,
    }));
  }

  // Fault detected (Codex review r2 P1-7): theme writes had no production notification, so
  // editing the selected palette left the owner's other windows on the old colors.
  it("each successful create, update and delete announces a generic terminal-themes:changed to the owner", async () => {
    const { files } = await store();
    const notifyOwner = vi.fn();
    const routes = app(files, "owner", notifyOwner);
    const json = { "content-type": "application/json" };
    const announced = () => notifyOwner.mock.calls.at(-1);

    expect((await routes.request("/api/terminal/themes", { method: "POST", headers: json, body: JSON.stringify({ themes: [input("Night Owl")] }) })).status).toBe(201);
    expect(notifyOwner).toHaveBeenCalledTimes(1);
    expect(announced()).toEqual(["owner", { type: "terminal-themes:changed", updatedAt: expect.any(String) }]);
    expect(Number.isNaN(Date.parse(announced()![1].updatedAt))).toBe(false);

    expect((await routes.request("/api/terminal/themes/night-owl", { method: "PUT", headers: json, body: JSON.stringify({ ...input("Night Owl"), background: "#101010" }) })).status).toBe(200);
    expect(notifyOwner).toHaveBeenCalledTimes(2);
    expect((await routes.request("/api/terminal/themes/night-owl", { method: "DELETE" })).status).toBe(200);
    expect(notifyOwner).toHaveBeenCalledTimes(3);
    expect(announced()).toEqual(["owner", { type: "terminal-themes:changed", updatedAt: expect.any(String) }]);

    // Nothing changed: no announcement.
    expect((await routes.request("/api/terminal/themes/night-owl", { method: "DELETE" })).status).toBe(404);
    expect((await routes.request("/api/terminal/themes", { method: "POST", headers: json, body: JSON.stringify({ themes: [] }) })).status).toBe(400);
    expect(notifyOwner).toHaveBeenCalledTimes(3);
  });

  // Detects a flag check that is not awaited: a pending Promise is truthy and would leave the routes on.
  it("every theme route answers 503 when the async feature gate says off", async () => {
    const { files } = await store();
    const off = new Hono().route("/api/terminal/themes", createTerminalThemeRoutes({
      files, getPrincipal: () => ({ userId: "owner", source: "jwt" }), terminalOwnerIds: ["owner"], enabled: async () => false, notifyOwner: vi.fn(),
    }));
    expect((await off.request("/api/terminal/themes")).status).toBe(503);
    const created = await off.request("/api/terminal/themes", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ themes: [input("Off")] }),
    });
    expect(created.status).toBe(503);
    expect(await files.list()).toEqual([]);
  });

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

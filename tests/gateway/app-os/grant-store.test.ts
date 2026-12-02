import { lstat, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GrantsFullError, GrantsUnavailableError, createAppOsGrantStore } from "../../../packages/gateway/src/app-os/grant-store";
import { invalidateAppIndexCache } from "../../../packages/gateway/src/app-runtime/app-index";
import { resolveEligibleApp, type AppOsApp } from "../../../packages/gateway/src/app-os/trust";
import { bindingOf, createHome, installApp, removeHome } from "./helpers";

let home: string;
let file: string;
beforeEach(async () => { home = await createHome(); file = join(home, "system/app-os-grants.json"); });
afterEach(() => removeHome(home));

async function app(slug: string, dir?: string): Promise<AppOsApp> {
  const resolved = await resolveEligibleApp(home, dir ?? slug);
  if (!resolved) throw new Error("fixture app did not resolve");
  return resolved;
}
const fake = (index: number, name = `app-${index}`): AppOsApp => ({ identity: name, name, declared: [], binding: `1:${index + 1}` });

describe("app OS grant store", () => {
  it("has no grants and writes nothing while the file is missing", async () => {
    await installApp(home, "term");
    const store = createAppOsGrantStore({ homePath: home });
    expect(await store.scopes(await app("term"))).toEqual([]);
    expect(await store.list()).toEqual([]);
    await store.revoke("term", "terminal.control");
    await expect(lstat(file)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps a grant across restarts and edits of the same app", async () => {
    await installApp(home, "term");
    await createAppOsGrantStore({ homePath: home }).grant(async () => await app("term"), "terminal.control");
    await installApp(home, "term", { name: "Renamed", permissions: ["terminal.control"] });
    const restarted = createAppOsGrantStore({ homePath: home });
    expect(await restarted.scopes(await app("term"))).toEqual(["terminal.control"]);
    expect(await restarted.list()).toMatchObject([{ identity: "term", scopes: ["terminal.control"] }]);
  });

  it("shares one grant between the directory path and the slug", async () => {
    await installApp(home, "lite", { dir: "tools/terminal-lite" });
    const store = createAppOsGrantStore({ homePath: home });
    await store.grant(async () => await app("lite"), "terminal.control");
    expect(await store.scopes(await app("lite", "tools/terminal-lite"))).toEqual(["terminal.control"]);
  });

  it("gives nothing to another app that reuses the slug, even after a new grant", async () => {
    const dir = await installApp(home, "term");
    const store = createAppOsGrantStore({ homePath: home });
    await store.grant(async () => await app("term"), "terminal.control");
    await rm(dir, { recursive: true });
    await installApp(home, "term");
    expect(await store.scopes(await app("term"))).toEqual([]);
    await store.grant(async () => await app("term"), "agents.run");
    expect(await store.scopes(await app("term"))).toEqual(["agents.run"]);
  });

  it("gives nothing to another directory moved to the granted path", async () => {
    const dir = await installApp(home, "term");
    const store = createAppOsGrantStore({ homePath: home });
    await store.grant(async () => await app("term"), "terminal.control");
    await rename(dir, join(home, "old"));
    const other = await installApp(home, "term", { dir: "other" });
    await rename(other, dir);
    await installApp(home, "term");
    expect(await store.scopes(await app("term"))).toEqual([]);
  });

  it("keeps all 20 concurrent grants and a concurrent revoke", async () => {
    const store = createAppOsGrantStore({ homePath: home });
    await store.grant(async () => fake(99), "agents.run");
    await Promise.all([
      ...Array.from({ length: 20 }, (_, index) => store.grant(async () => fake(index), "terminal.control")),
      store.revoke("app-99", "agents.run"),
    ]);
    const list = await store.list();
    expect(list.map((entry) => entry.identity).sort()).toEqual(Array.from({ length: 20 }, (_, index) => `app-${index}`).sort());
  });

  it.each([
    ["not JSON", "{"],
    ["a wrong shape", JSON.stringify({ apps: {} })],
    ["an unknown scope", JSON.stringify({ version: 1, apps: [{ app: "term", binding: "1:1", scopes: ["root"] }] })],
    ["two entries for one app", JSON.stringify({ version: 1, apps: [1, 2].map((n) => ({ app: "term", binding: `1:${n}`, scopes: ["agents.run"] })) })],
    ["too large", `${JSON.stringify({ version: 1, apps: [] })}${" ".repeat(64 * 1024)}`],
  ])("refuses to read or replace a file that is %s", async (_case, content) => {
    await writeFile(file, content);
    const store = createAppOsGrantStore({ homePath: home });
    await expect(store.scopes(fake(1))).rejects.toBeInstanceOf(GrantsUnavailableError);
    await expect(store.list()).rejects.toBeInstanceOf(GrantsUnavailableError);
    await expect(store.grant(async () => fake(1), "agents.run")).rejects.toBeInstanceOf(GrantsUnavailableError);
    await expect(store.revoke("term", "agents.run")).rejects.toBeInstanceOf(GrantsUnavailableError);
    expect(await readFile(file, "utf8")).toBe(content);
    // A refused write must not block the ones after it.
    await rm(file);
    await store.grant(async () => fake(1), "agents.run");
    expect(await store.scopes(fake(1))).toEqual(["agents.run"]);
  });

  it("refuses a symlinked grants file", async () => {
    await writeFile(join(home, "elsewhere.json"), JSON.stringify({ version: 1, apps: [{ app: "app-1", binding: "1:2", scopes: ["agents.run"] }] }));
    await symlink(join(home, "elsewhere.json"), file);
    await expect(createAppOsGrantStore({ homePath: home }).scopes(fake(1))).rejects.toBeInstanceOf(GrantsUnavailableError);
  });

  /** Real installed apps that all hold a grant, written as one file. */
  async function fill(count: number, name = (index: number) => `app-${index}`): Promise<void> {
    const apps = await Promise.all(Array.from({ length: count }, async (_, index) => {
      await installApp(home, `app-${index}`, { dir: name(index) });
      return { app: name(index), binding: await bindingOf(home, name(index)), scopes: ["agents.run"] };
    }));
    await writeFile(file, JSON.stringify({ version: 1, apps }));
  }

  it("refuses the 257th installed app but still updates the first 256", async () => {
    await fill(256);
    await installApp(home, "late");
    const store = createAppOsGrantStore({ homePath: home });
    await expect(store.grant(() => app("late"), "agents.run")).rejects.toBeInstanceOf(GrantsFullError);
    await store.grant(() => app("app-255"), "terminal.control");
    expect(await store.scopes(await app("app-255"))).toEqual(["agents.run", "terminal.control"]);
    expect(await store.list()).toHaveLength(256);
  });

  it("makes room at the limit by dropping only apps that are no longer installed", async () => {
    await fill(256);
    await installApp(home, "late");
    // Hidden apps are refused today, and still installed.
    await installApp(home, "app-3", { manifest: { hidden: true } });
    for (const gone of ["app-1", "app-200"]) await rm(join(home, "apps", gone), { recursive: true });
    invalidateAppIndexCache();
    const store = createAppOsGrantStore({ homePath: home });
    await store.revoke("app-0", "agents.run");
    // One slot is free, so nothing is dropped yet.
    await store.grant(() => app("app-0"), "agents.run");
    expect(await store.list()).toHaveLength(256);
    await store.grant(() => app("late"), "terminal.control");
    const expected = [...Array.from({ length: 256 }, (_, index) => `app-${index}`).filter((name) => name !== "app-1" && name !== "app-200"), "late"];
    expect((await store.list()).map((entry) => entry.identity).sort()).toEqual(expected.sort());
  });

  it("keeps the approval of an app on disk that cannot be resolved right now, at the limit", async () => {
    await fill(256);
    const index = JSON.parse(await readFile(file, "utf8")) as { apps: { app: string; binding: string }[] };
    // Its directory is no valid identity, so its slug names it and no path does.
    const spaced = "App Five";
    await rename(join(home, "apps/app-5"), join(home, "apps", spaced));
    for (const [slug, content] of [["app-1", "{ half written"], ["app-2", null]] as const) {
      const manifest = join(home, "apps", slug, "matrix.json");
      if (content === null) await rm(manifest); else await writeFile(manifest, content);
    }
    await installApp(home, "app-3", { dir: "copy-of-three" });
    const replaced = join(home, "apps/app-4");
    await rename(replaced, join(home, "old"));
    await installApp(home, "app-4");
    await installApp(home, "late");
    const store = createAppOsGrantStore({ homePath: home });
    await store.grant(() => app("late"), "agents.run");
    const kept = (await store.list()).map((entry) => entry.identity);
    expect(kept).toHaveLength(256);
    expect(kept).toEqual([...index.apps.map((entry) => entry.app).filter((name) => name !== "app-4"), "late"]);
    expect(await store.scopes(await app("app-5"))).toEqual(["agents.run"]);
    // Repaired, it still has what the owner approved.
    await installApp(home, "app-1");
    expect(await store.scopes(await app("app-1"))).toEqual(["agents.run"]);
  });

  it("drops nothing while the apps directory cannot be read", async () => {
    await fill(256);
    await installApp(home, "late");
    const late = await app("late");
    await rename(join(home, "apps"), join(home, "moved"));
    invalidateAppIndexCache();
    await expect(createAppOsGrantStore({ homePath: home }).grant(async () => late, "agents.run")).rejects.toThrow();
    expect(await createAppOsGrantStore({ homePath: home }).list()).toHaveLength(256);
  });

  it("never writes a file it could not read back", async () => {
    const long = (index: number) => `${"a".repeat(250)}-${index}`;
    await fill(230, long);
    const full = JSON.parse(await readFile(file, "utf8")) as { version: number; apps: unknown[] };
    await writeFile(file, JSON.stringify({ ...full, apps: full.apps.slice(0, 150) }));
    const store = createAppOsGrantStore({ homePath: home });
    let refused = false;
    for (let index = 150; index < 230; index++) {
      try { await store.grant(() => app(long(index)), "agents.run"); }
      catch (error: unknown) { expect(error).toBeInstanceOf(GrantsFullError); refused = true; break; }
    }
    expect(refused).toBe(true);
    expect((await store.list()).length).toBeGreaterThanOrEqual(150);
  });

  it("tells listeners about real changes only, and survives one that throws", async () => {
    const store = createAppOsGrantStore({ homePath: home });
    const seen: string[] = [];
    store.onChanged(() => { throw new Error("listener failed"); });
    const stop = store.onChanged((identity) => { seen.push(identity); });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await store.grant(async () => fake(1), "agents.run");
    await store.grant(async () => fake(1), "agents.run");
    await store.revoke("app-1", "agents.run");
    await store.revoke("app-1", "agents.run");
    stop();
    await store.grant(async () => fake(1), "agents.run");
    warn.mockRestore();
    expect(seen).toEqual(["app-1", "app-1"]);
  });

  it("finishes pending writes on close and refuses later ones", async () => {
    const store = createAppOsGrantStore({ homePath: home });
    const pending = store.grant(async () => fake(1), "agents.run");
    await store.close();
    await pending;
    await expect(store.grant(async () => fake(2), "agents.run")).rejects.toBeInstanceOf(GrantsUnavailableError);
    expect(await store.list()).toMatchObject([{ identity: "app-1", scopes: ["agents.run"] }]);
  });
});

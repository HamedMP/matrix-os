import { lstat, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GrantsFullError, GrantsUnavailableError, createAppOsGrantStore } from "../../../packages/gateway/src/app-os/grant-store";
import { resolveEligibleApp, type AppOsApp } from "../../../packages/gateway/src/app-os/trust";
import { createHome, installApp, removeHome } from "./helpers";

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
    await createAppOsGrantStore({ homePath: home }).grant(await app("term"), "terminal.control");
    await installApp(home, "term", { name: "Renamed", permissions: ["terminal.control"] });
    const restarted = createAppOsGrantStore({ homePath: home });
    expect(await restarted.scopes(await app("term"))).toEqual(["terminal.control"]);
    expect(await restarted.list()).toEqual([{ identity: "term", scopes: ["terminal.control"] }]);
  });

  it("shares one grant between the directory path and the slug", async () => {
    await installApp(home, "lite", { dir: "tools/terminal-lite" });
    const store = createAppOsGrantStore({ homePath: home });
    await store.grant(await app("lite"), "terminal.control");
    expect(await store.scopes(await app("lite", "tools/terminal-lite"))).toEqual(["terminal.control"]);
  });

  it("gives nothing to another app that reuses the slug, even after a new grant", async () => {
    const dir = await installApp(home, "term");
    const store = createAppOsGrantStore({ homePath: home });
    await store.grant(await app("term"), "terminal.control");
    await rm(dir, { recursive: true });
    await installApp(home, "term");
    expect(await store.scopes(await app("term"))).toEqual([]);
    await store.grant(await app("term"), "agents.run");
    expect(await store.scopes(await app("term"))).toEqual(["agents.run"]);
  });

  it("gives nothing to another directory moved to the granted path", async () => {
    const dir = await installApp(home, "term");
    const store = createAppOsGrantStore({ homePath: home });
    await store.grant(await app("term"), "terminal.control");
    await rename(dir, join(home, "old"));
    const other = await installApp(home, "term", { dir: "other" });
    await rename(other, dir);
    await installApp(home, "term");
    expect(await store.scopes(await app("term"))).toEqual([]);
  });

  it("keeps all 20 concurrent grants and a concurrent revoke", async () => {
    const store = createAppOsGrantStore({ homePath: home });
    await store.grant(fake(99), "agents.run");
    await Promise.all([
      ...Array.from({ length: 20 }, (_, index) => store.grant(fake(index), "terminal.control")),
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
    await expect(store.grant(fake(1), "agents.run")).rejects.toBeInstanceOf(GrantsUnavailableError);
    await expect(store.revoke("term", "agents.run")).rejects.toBeInstanceOf(GrantsUnavailableError);
    expect(await readFile(file, "utf8")).toBe(content);
    // A refused write must not block the ones after it.
    await rm(file);
    await store.grant(fake(1), "agents.run");
    expect(await store.scopes(fake(1))).toEqual(["agents.run"]);
  });

  it("refuses a symlinked grants file", async () => {
    await writeFile(join(home, "elsewhere.json"), JSON.stringify({ version: 1, apps: [{ app: "app-1", binding: "1:2", scopes: ["agents.run"] }] }));
    await symlink(join(home, "elsewhere.json"), file);
    await expect(createAppOsGrantStore({ homePath: home }).scopes(fake(1))).rejects.toBeInstanceOf(GrantsUnavailableError);
  });

  it("refuses the 257th app but still updates the first 256", async () => {
    const store = createAppOsGrantStore({ homePath: home });
    await writeFile(file, JSON.stringify({ version: 1, apps: Array.from({ length: 256 }, (_, index) => ({ app: `app-${index}`, binding: `1:${index + 1}`, scopes: ["agents.run"] })) }));
    await expect(store.grant(fake(256), "agents.run")).rejects.toBeInstanceOf(GrantsFullError);
    await store.grant(fake(255), "terminal.control");
    expect(await store.scopes(fake(255))).toEqual(["agents.run", "terminal.control"]);
    expect(await store.list()).toHaveLength(256);
  });

  it("never writes a file it could not read back", async () => {
    const store = createAppOsGrantStore({ homePath: home });
    const long = (index: number) => fake(index, `${"a".repeat(250)}-${index}`);
    const apps = Array.from({ length: 230 }, (_, index) => ({ app: long(index).identity, binding: `1:${index + 1}`, scopes: ["agents.run"] }));
    await writeFile(file, JSON.stringify({ version: 1, apps: apps.slice(0, 200) }));
    let refused = false;
    for (let index = 200; index < 230; index++) {
      try { await store.grant(long(index), "agents.run"); }
      catch (error: unknown) { expect(error).toBeInstanceOf(GrantsFullError); refused = true; break; }
    }
    expect(refused).toBe(true);
    expect((await store.list()).length).toBeGreaterThanOrEqual(200);
  });

  it("tells listeners about real changes only, and survives one that throws", async () => {
    const store = createAppOsGrantStore({ homePath: home });
    const seen: string[] = [];
    store.onChanged(() => { throw new Error("listener failed"); });
    const stop = store.onChanged((identity) => { seen.push(identity); });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await store.grant(fake(1), "agents.run");
    await store.grant(fake(1), "agents.run");
    await store.revoke("app-1", "agents.run");
    await store.revoke("app-1", "agents.run");
    stop();
    await store.grant(fake(1), "agents.run");
    warn.mockRestore();
    expect(seen).toEqual(["app-1", "app-1"]);
  });

  it("finishes pending writes on close and refuses later ones", async () => {
    const store = createAppOsGrantStore({ homePath: home });
    const pending = store.grant(fake(1), "agents.run");
    await store.close();
    await pending;
    await expect(store.grant(fake(2), "agents.run")).rejects.toBeInstanceOf(GrantsUnavailableError);
    expect(await store.list()).toEqual([{ identity: "app-1", scopes: ["agents.run"] }]);
  });
});

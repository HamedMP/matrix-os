// Detects (Herdr import phase 2): attaching to Matrix's own or a made-up session (which
// could make `herdr-core connect` start a core), a transport per viewer instead of per
// session, unbounded sessions, idle transports left running, and other HC_* identity
// leaking into the child.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHerdrImportAdapters } from "../../packages/gateway/src/herdr/import-adapters.js";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

async function runtimeDir(sessions: string[]) {
  const dir = await mkdtemp(join(tmpdir(), "matrix-herdr-import-adapters-"));
  dirs.push(dir);
  await mkdir(join(dir, "herdr-core"));
  for (const session of sessions) await writeFile(join(dir, "herdr-core", `${session}.sock`), "");
  return dir;
}

function harness(dir: string, extra: { maxSessions?: number } = {}) {
  let now = 0;
  const created: Array<{ session: string; env: Record<string, string | undefined>; close: ReturnType<typeof vi.fn> }> = [];
  const adapters = createHerdrImportAdapters({
    runtimeDir: dir,
    env: { PATH: "/usr/bin", HC_TERMINAL_ID: "t9", HC_SCOPE: "x", HC_SESSION: "outer" },
    idleMs: 60_000,
    now: () => now,
    ...extra,
    createAdapter: (session, env) => {
      const close = vi.fn();
      created.push({ session, env, close });
      return { close } as never;
    },
  });
  return { adapters, created, advance: (ms: number) => { now += ms; } };
}

describe("createHerdrImportAdapters", () => {
  it("opens one adapter per existing owner session, selected by HC_SESSION alone", async () => {
    const h = harness(await runtimeDir(["default", "work", "matrix-dev"]));
    const first = await h.adapters.get("default");
    expect(first).not.toBeNull();
    expect(await h.adapters.get("default")).toBe(first);
    expect(h.created).toHaveLength(1);
    expect(h.created[0]!.env).toEqual({ PATH: "/usr/bin", HC_SESSION: "default" });
  });

  it("refuses Matrix's own sessions, names that are not sessions, and sessions without a socket", async () => {
    const h = harness(await runtimeDir(["default", "matrix-dev", "matrix"]));
    for (const session of ["matrix-dev", "matrix", "missing", "../default", "Bad", ""]) {
      expect(await h.adapters.get(session)).toBeNull();
    }
    expect(h.created).toHaveLength(0);
  });

  it("caps sessions and closes idle adapters", async () => {
    const h = harness(await runtimeDir(["a", "b", "c"]), { maxSessions: 2 });
    await h.adapters.get("a");
    await h.adapters.get("b");
    expect(await h.adapters.get("c")).toBeNull();
    h.advance(30_000);
    await h.adapters.get("b");
    h.advance(40_000);
    h.adapters.sweep();
    expect(h.created.find((entry) => entry.session === "a")!.close).toHaveBeenCalledTimes(1);
    expect(h.created.find((entry) => entry.session === "b")!.close).not.toHaveBeenCalled();
    expect(await h.adapters.get("c")).not.toBeNull();
    h.adapters.close();
    expect(h.created.every((entry) => entry.session === "a" || entry.close.mock.calls.length === 1)).toBe(true);
  });
});

describe("import adapters allow-list", () => {
  it("opens only sessions on MATRIX_HERDR_IMPORT_SESSIONS", async () => {
    const dir = await runtimeDir(["default", "qa-import"]);
    const created: string[] = [];
    const adapters = createHerdrImportAdapters({ runtimeDir: dir, env: {}, allow: new Set(["qa-import"]), createAdapter: (session) => { created.push(session); return { close: () => undefined } as never; } });
    expect(await adapters.get("default")).toBeNull();
    expect(await adapters.get("qa-import")).not.toBeNull();
    expect(created).toEqual(["qa-import"]);
  });
});

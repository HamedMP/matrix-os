import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { TerminalAppearanceConflictError, TerminalAppearanceRepository } from "../../packages/gateway/src/terminal-appearance/repository.js";
import { createTerminalAppearanceRoutes, legacyTerminalAppearance } from "../../packages/gateway/src/terminal-appearance/routes.js";

let pglite: InstanceType<typeof KyselyPGlite>;
let repository: TerminalAppearanceRepository;
const roots: string[] = [];
const mutation = (n: number) => `mut_${String(n).padStart(8, "0")}`;

beforeEach(async () => {
  pglite = await KyselyPGlite.create();
  repository = new TerminalAppearanceRepository(pglite.dialect);
});
afterEach(async () => {
  await repository.destroy();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("terminal appearance repository", () => {
  it("creates the default document on first read and isolates owners", async () => {
    const alice = await repository.get("alice");
    expect(alice).toMatchObject({ revision: 1, appearance: DEFAULT_TERMINAL_APPEARANCE });
    await repository.patch("alice", { baseRevision: 1, mutationId: mutation(1), patch: { padding: 20 } });
    expect((await repository.get("bob")).appearance.padding).toBe(10);
    expect((await repository.get("alice")).appearance.padding).toBe(20);
  });

  it("PATCH with stale baseRevision → conflict with latestRevision, user value not overwritten", async () => {
    await repository.get("alice");
    await repository.patch("alice", { baseRevision: 1, mutationId: mutation(1), patch: { padding: 20 } });
    await expect(repository.patch("alice", { baseRevision: 1, mutationId: mutation(2), patch: { padding: 4 } }))
      .rejects.toMatchObject({ latestRevision: 2 });
    expect((await repository.get("alice")).appearance.padding).toBe(20);
  });

  it("two independent connections PATCH the same baseRevision: exactly one wins", async () => {
    await repository.get("alice");
    const second = new TerminalAppearanceRepository(new Kysely({ dialect: pglite.dialect }) as Kysely<unknown>);
    const results = await Promise.allSettled([
      repository.patch("alice", { baseRevision: 1, mutationId: mutation(1), patch: { padding: 1 } }),
      second.patch("alice", { baseRevision: 1, mutationId: mutation(2), patch: { padding: 2 } }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(TerminalAppearanceConflictError);
    expect((await repository.get("alice")).revision).toBe(2);
  });

  // Fault detected (review of #4090): two requests with one mutationId both read the
  // old row; the one whose UPDATE missed answered a conflict for a save that landed.
  it("two connections retrying the same mutationId concurrently both succeed (no false conflict)", async () => {
    await repository.get("alice");
    const second = new TerminalAppearanceRepository(new Kysely({ dialect: pglite.dialect }) as Kysely<unknown>);
    // Both requests read the old row before either writes.
    let arrived = 0;
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => { openGate = resolve; });
    for (const repo of [repository, second]) {
      const target = repo as unknown as { read(ownerId: string): Promise<unknown> };
      const read = target.read.bind(repo);
      let first = true;
      target.read = async (ownerId) => {
        const row = await read(ownerId);
        if (first) {
          first = false;
          arrived += 1;
          if (arrived === 2) openGate();
          await gate;
        }
        return row;
      };
    }
    const request = { baseRevision: 1, mutationId: mutation(9), patch: { padding: 6 } };
    const results = await Promise.allSettled([repository.patch("alice", request), second.patch("alice", request)]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    const revisions = results.map((result) => (result as PromiseFulfilledResult<{ revision: number }>).value.revision);
    expect(revisions).toEqual([2, 2]);
    expect((await repository.get("alice")).appearance.padding).toBe(6);
  });

  it("a replayed mutationId is a no-op", async () => {
    await repository.get("alice");
    const first = await repository.patch("alice", { baseRevision: 1, mutationId: mutation(7), patch: { padding: 3 } });
    const replay = await repository.patch("alice", { baseRevision: 1, mutationId: mutation(7), patch: { padding: 3 } });
    expect(replay.revision).toBe(first.revision);
  });

  it("two concurrent first GETs import terminal-global.json exactly once", async () => {
    const load = vi.fn(async () => ({ fontFamily: "Fira Code", ligatures: false, cursorStyle: "underline" as const, shellThemeId: "powerlevel10k-classic" }));
    const home = await mkdtemp(join(tmpdir(), "mta-"));
    roots.push(home);
    await mkdir(join(home, "system", "shell-preferences"), { recursive: true });
    await writeFile(join(home, "system", "shell-preferences", "terminal-global.json"), "{}");
    const legacy = legacyTerminalAppearance(home, load);
    const [a, b] = await Promise.all([repository.get("alice", legacy), repository.get("alice", legacy)]);
    expect(a.revision).toBe(1);
    expect(b.revision).toBe(1);
    expect(a.appearance).toMatchObject({
      themeSource: "pinned", pinnedThemeId: "powerlevel10k-classic",
      font: { family: "Fira Code", ligatures: false, size: 13 }, cursor: { style: "underline", blink: true },
    });
    await repository.patch("alice", { baseRevision: 1, mutationId: mutation(1), patch: { padding: 5 } });
    await repository.get("alice", legacy);
    expect((await repository.get("alice", legacy)).appearance.font.family).toBe("Fira Code");
  });

  it("without a legacy file the Figma defaults stand", async () => {
    const home = await mkdtemp(join(tmpdir(), "mta-"));
    roots.push(home);
    const load = vi.fn(async () => ({ fontFamily: "MesloLGS NF" }));
    const doc = await repository.get("alice", legacyTerminalAppearance(home, load));
    expect(doc.appearance.font.family).toBe("Geist Mono");
    expect(load).not.toHaveBeenCalled();
  });

  it("repository destroyed on shutdown only when it owns the pool", async () => {
    const shared = new Kysely({ dialect: pglite.dialect }) as Kysely<unknown>;
    const destroy = vi.spyOn(shared, "destroy");
    await new TerminalAppearanceRepository(shared).destroy();
    expect(destroy).not.toHaveBeenCalled();
  });
});

function app(options: { userId?: string; repo?: TerminalAppearanceRepository | null } = {}) {
  const hono = new Hono();
  const notifyOwner = vi.fn();
  hono.route("/api/terminal/appearance", createTerminalAppearanceRoutes({
    repository: options.repo === undefined ? repository : options.repo,
    getPrincipal: () => ({ userId: options.userId ?? "owner", source: "jwt" }),
    terminalOwnerIds: ["owner"],
    enabled: () => true,
    notifyOwner,
  }));
  return { hono, notifyOwner };
}
const patch = (hono: Hono, body: unknown) => hono.request("/api/terminal/appearance", {
  method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

describe("terminal appearance routes", () => {
  // Detects a flag check that is not awaited: a pending Promise is truthy and would leave the routes on.
  it("GET and PATCH answer 503 when the async feature gate says off", async () => {
    const hono = new Hono();
    hono.route("/api/terminal/appearance", createTerminalAppearanceRoutes({
      repository, getPrincipal: () => ({ userId: "owner", source: "jwt" }), terminalOwnerIds: ["owner"],
      enabled: async () => false, notifyOwner: vi.fn(),
    }));
    expect((await hono.request("/api/terminal/appearance")).status).toBe(503);
    expect((await patch(hono, { baseRevision: 1, mutationId: mutation(9), patch: { padding: 1 } })).status).toBe(503);
  });

  it("GET then PATCH; a stale write → 409 with latestRevision", async () => {
    const { hono, notifyOwner } = app();
    expect((await (await hono.request("/api/terminal/appearance")).json() as { revision: number }).revision).toBe(1);
    const ok = await patch(hono, { baseRevision: 1, mutationId: mutation(1), patch: { themeSource: "pinned", pinnedThemeId: "paper" } });
    expect(ok.status).toBe(200);
    expect(notifyOwner).toHaveBeenCalledTimes(1);
    expect(notifyOwner).toHaveBeenCalledWith("owner", { type: "terminal-appearance:changed", revision: 2, updatedAt: expect.any(String) });
    const stale = await patch(hono, { baseRevision: 1, mutationId: mutation(2), patch: { padding: 1 } });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "terminal_appearance_conflict", latestRevision: 2 });
    expect(notifyOwner).toHaveBeenCalledTimes(1);
  });

  it("a failing owner notification does not turn a saved write into an error", async () => {
    const hono = new Hono();
    const notifyOwner = vi.fn(() => { throw new Error("socket gone"); });
    hono.route("/api/terminal/appearance", createTerminalAppearanceRoutes({
      repository, getPrincipal: () => ({ userId: "owner", source: "jwt" }), terminalOwnerIds: ["owner"],
      enabled: () => true, notifyOwner,
    }));
    const ok = await patch(hono, { baseRevision: 1, mutationId: mutation(1), patch: { padding: 2 } });
    expect(ok.status).toBe(200);
    expect(notifyOwner).toHaveBeenCalledTimes(1);
  });

  it("bodyLimit 16KB and generic validation errors", async () => {
    const { hono } = app();
    const big = await patch(hono, { baseRevision: 1, mutationId: mutation(1), patch: {}, pad: "x".repeat(17 * 1024) });
    expect(big.status).toBe(413);
    const bad = await patch(hono, { baseRevision: 1, mutationId: mutation(1), patch: { font: { family: "x;}" } } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid_request" });
  });

  it("403 collaborator", async () => {
    expect((await app({ userId: "guest" }).hono.request("/api/terminal/appearance")).status).toBe(403);
  });

  it("503 misconfigured without Postgres", async () => {
    const res = await app({ repo: null }).hono.request("/api/terminal/appearance");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "misconfigured" });
  });
});

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreError } from "../../../packages/contracts/src/store/index.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { STORE_SWITCH_TTL_MS, createStoreSwitches } from "../../../packages/gateway/src/store/feature-gate.js";
import { createStorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { registerStoreRoutes, type StoreRuntime } from "../../../packages/gateway/src/store/routes.js";

type Answer = { install: boolean; publish: boolean };
const ON = { MATRIX_FLAGS: "all" } as NodeJS.ProcessEnv;

// Codex round 6, P1-7. Fault: `MATRIX_FLAGS` alone decided the install and publish mutations, so
// the PostHog rollout could not pause either. The env list is now only the installed capability;
// the switch is the platform's PostHog answer for this computer's owner.
describe("createStoreSwitches: env capability AND the platform's PostHog answer", () => {
  function platform(first: Answer | Error) {
    let answer: Answer | Error = first;
    const storeSwitches = vi.fn(async () => { if (answer instanceof Error) throw answer; return answer; });
    return { client: { storeSwitches }, storeSwitches, set(next: Answer | Error) { answer = next; } };
  }
  beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => { vi.restoreAllMocks(); });

  it("is off on cold start while the platform has not answered, whatever MATRIX_FLAGS says", async () => {
    const { client, set } = platform(new StoreError("unavailable"));
    let now = 0;
    const switches = createStoreSwitches({ env: ON, platform: client, now: () => now });
    expect(await switches.enabled("install")).toBe(false);
    expect(await switches.enabled("publish")).toBe(false);
    // The first answer opens what it says is open, and only that.
    set({ install: true, publish: false });
    now += 1;
    expect(await switches.enabled("install")).toBe(true);
    expect(await switches.enabled("publish")).toBe(false);
  });

  it("follows the platform within one refresh, and keeps the last answer through an outage", async () => {
    const { client, storeSwitches, set } = platform({ install: true, publish: true });
    let now = 0;
    const switches = createStoreSwitches({ env: ON, platform: client, now: () => now });
    expect(await switches.enabled("install")).toBe(true);
    expect(await switches.enabled("publish")).toBe(true);
    expect(storeSwitches).toHaveBeenCalledTimes(1);
    // The operator pauses installs in PostHog: the cached answer is used until it is due.
    set({ install: false, publish: true });
    now += STORE_SWITCH_TTL_MS - 1;
    expect(await switches.enabled("install")).toBe(true);
    now += 1;
    expect(await switches.enabled("install")).toBe(false);
    expect(await switches.enabled("publish")).toBe(true);
    expect(storeSwitches).toHaveBeenCalledTimes(2);
    // The platform stops answering: the last known answer stays, in both directions.
    set(new StoreError("unavailable"));
    now += STORE_SWITCH_TTL_MS;
    expect(await switches.enabled("install")).toBe(false);
    expect(await switches.enabled("publish")).toBe(true);
  });

  it("asks the platform once for requests that arrive together", async () => {
    const { client, storeSwitches } = platform({ install: true, publish: true });
    const switches = createStoreSwitches({ env: ON, platform: client });
    expect(await Promise.all([switches.enabled("install"), switches.enabled("publish"), switches.enabled("install")])).toEqual([true, true, true]);
    expect(storeSwitches).toHaveBeenCalledTimes(1);
  });

  it("needs the env capability first, and never asks the platform without it", async () => {
    const { client, storeSwitches } = platform({ install: true, publish: true });
    const switches = createStoreSwitches({ env: { MATRIX_FLAGS: "all,-matrix_store_install" } as NodeJS.ProcessEnv, platform: client });
    expect(await switches.enabled("install")).toBe(false);
    expect(storeSwitches).not.toHaveBeenCalled();
    expect(await switches.enabled("publish")).toBe(true);
    expect(await createStoreSwitches({ env: {} as NodeJS.ProcessEnv, platform: client }).enabled("publish")).toBe(false);
  });

  it("uses the owner Store gate for a separately installed capability", async () => {
    const { client, storeSwitches } = platform({ install: true, publish: true });
    const storeState = vi.fn(async (): Promise<"off" | "on" | "unknown"> => "unknown");
    const switches = createStoreSwitches({
      env: { MATRIX_FLAGS: "matrix_store_install" } as NodeJS.ProcessEnv,
      platform: client,
      storeState,
    });
    expect(await switches.enabled("install")).toBe(false);
    expect(storeSwitches).not.toHaveBeenCalled();
    expect(await switches.state("install")).toBe("unknown");
    storeState.mockResolvedValue("on");
    expect(await switches.current("install")).toBe("on");
    expect(await switches.enabled("publish")).toBe(false);
    expect(storeSwitches).toHaveBeenCalledTimes(1);
  });

  it("with no platform at all the env capability decides; a platform that cannot answer is off", async () => {
    // Local development and self-hosting without a platform: there is no PostHog to ask.
    expect(await createStoreSwitches({ env: ON, platform: null }).enabled("install")).toBe(true);
    expect(await createStoreSwitches({ env: {} as NodeJS.ProcessEnv, platform: null }).enabled("install")).toBe(false);
    // Configured, but it has no switches call: misconfigured, not unconfigured.
    expect(await createStoreSwitches({ env: ON, platform: {} }).enabled("install")).toBe(false);
  });

  it("a fault that is not a Store answer is not read as a switch", async () => {
    const { client } = platform(new TypeError("bug"));
    await expect(createStoreSwitches({ env: ON, platform: client }).enabled("install")).rejects.toBeInstanceOf(TypeError);
  });
});

describe.skipIf(process.platform !== "linux")("Store routes follow the platform's install and publish switches", () => {
  let root: string;
  let runtime: StoreRuntime | undefined;
  beforeEach(async () => { root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-switches-")); vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(async () => { vi.restoreAllMocks(); await runtime?.close(); runtime = undefined; await rm(root, { recursive: true, force: true }); });

  /** The real routes and platform client with `MATRIX_FLAGS=all`; the platform's answers are scripted. */
  function build(switches: Answer | null) {
    const platform = createStorePlatformClient({
      url: "http://platform.test", machine: { token: "t", handle: "maya" },
      fetchImpl: async url => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith("/store/switches")) return switches ? Response.json(switches) : Response.json({ error: "unavailable" }, { status: 503 });
        if (path.endsWith("/store/orgs")) return Response.json({ items: [] });
        return new Response(null, { status: 404 });
      },
    });
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
    runtime = registerStoreRoutes(app, { homePath: root, ownerIds: ["owner"], env: ON, platform, gallery: { list: async () => [], install: async () => { throw new Error("unused"); } } });
    const send = (method: string, path: string, body: unknown) => app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return {
      install: () => send("POST", "/api/store/installs/plan", { listingId: "abc123:garden" }),
      update: () => send("POST", "/api/store/installed/garden/update", { type: "update", allowNewAccess: false }),
      uninstall: () => send("DELETE", "/api/store/installed/garden", { type: "uninstall", data: "keep" }),
      publish: () => send("POST", "/api/store/drafts", { type: "create", appSlug: "garden" }),
      browse: () => app.request("/api/store/installed"),
    };
  }
  const paused = async (response: Response) => response.status === 503 && (await response.json() as { error: string }).error === "paused";

  it("installs paused in PostHog: install, update and uninstall answer paused; publishing and browsing go on", async () => {
    const store = build({ install: false, publish: true });
    expect(await paused(await store.install())).toBe(true);
    expect(await paused(await store.update())).toBe(true);
    expect(await paused(await store.uninstall())).toBe(true);
    expect(await paused(await store.publish())).toBe(false);
    expect((await store.browse()).status).toBe(200);
  });

  it("publishing paused in PostHog: drafts answer paused; installs go on", async () => {
    const store = build({ install: true, publish: false });
    expect(await paused(await store.publish())).toBe(true);
    expect(await paused(await store.install())).toBe(false);
    expect(await paused(await store.update())).toBe(false);
  });

  it("a platform that has never answered pauses both, and browsing still works", async () => {
    const store = build(null);
    expect(await paused(await store.install())).toBe(true);
    expect(await paused(await store.publish())).toBe(true);
    expect((await store.browse()).status).toBe(200);
  });

  /**
   * Outcome: an owner whose update the platform refused because installs were paused a moment ago
   * is told "paused", and the computer stops offering installs right away. Fault (ENG-764 Codex
   * r7, r6 P1-7 partial): the gateway still held its cached allow, and read the platform's
   * `503 paused` as an outage (`unavailable`).
   */
  it("a pause the platform enforces while the gateway holds a cached allow answers paused, and the cached allow is dropped", async () => {
    // A community app installed from the Store, with one file.
    const manifest = JSON.stringify({ name: "Garden", slug: "garden" });
    await mkdir(join(root, "apps/garden"), { recursive: true });
    await writeFile(join(root, "apps/garden/matrix.json"), manifest);
    await mkdir(join(root, "data/store-installs"), { recursive: true });
    await writeFile(join(root, "data/store-installs/garden.json"), JSON.stringify({
      listingId: "abc123:garden", versionId: "11111111-2222-4333-8444-555555555555", version: "1.0.0", capabilities: [],
      files: { "matrix.json": createHash("sha256").update(manifest).digest("hex") },
    }));
    const answers = { install: true, publish: true };
    let switchReads = 0;
    const platform = createStorePlatformClient({
      url: "http://platform.test", machine: { token: "t", handle: "maya" },
      fetchImpl: async url => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith("/store/switches")) { switchReads += 1; return Response.json(answers); }
        if (path.endsWith("/store/orgs")) return Response.json({ items: [] });
        // PostHog paused installs for this owner after the gateway's last switch read.
        if (path.endsWith("/artifact")) return Response.json({ error: "paused" }, { status: 503 });
        return new Response(null, { status: 404 });
      },
    });
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, "owner"); await next(); });
    runtime = registerStoreRoutes(app, { homePath: root, ownerIds: ["owner"], env: ON, platform, gallery: { list: async () => [], install: async () => { throw new Error("unused"); } } });
    const send = (method: string, path: string, body: unknown) => app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const update = () => send("POST", "/api/store/installed/garden/update", { type: "update", allowNewAccess: false });

    const refused = await update();
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: "paused" });
    expect(switchReads).toBe(1);
    // The refusal showed the cached allow is out of date: the next mutation asks the platform
    // again instead of using it for the rest of the minute, and answers paused without a download.
    answers.install = false;
    expect(await paused(await update())).toBe(true);
    expect(switchReads).toBe(2);
    // While the answer is a known "off", it is cached like any other answer.
    expect(await paused(await update())).toBe(true);
    expect(switchReads).toBe(2);
  });

  it("only the platform's exact paused answer is a pause: any other 503 stays an outage", async () => {
    for (const [body, code] of [
      [JSON.stringify({ error: "paused" }), "paused"],
      [JSON.stringify({ error: "unavailable" }), "unavailable"],
      [JSON.stringify({ error: "paused", detail: "x" }), "unavailable"],
      ["<html>paused</html>", "unavailable"],
      [JSON.stringify({ error: "paused", pad: "x".repeat(2048) }), "unavailable"],
    ] as const) {
      const client = createStorePlatformClient({ url: "http://platform.test", machine: { token: "t", handle: "maya" }, fetchImpl: async () => new Response(body, { status: 503 }) });
      await expect(client.artifact!("abc123:garden"), body.slice(0, 40)).rejects.toMatchObject({ code });
      await expect(client.catalog({ kind: "app", sort: "top" } as never), body.slice(0, 40)).rejects.toMatchObject({ code });
    }
    // The same body under another status is not a pause.
    const client = createStorePlatformClient({ url: "http://platform.test", machine: { token: "t", handle: "maya" }, fetchImpl: async () => Response.json({ error: "paused" }, { status: 500 }) });
    await expect(client.artifact!("abc123:garden")).rejects.toMatchObject({ code: "unavailable" });
  });
});

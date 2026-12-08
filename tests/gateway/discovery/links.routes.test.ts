import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInterviewDraft } from "../../../packages/contracts/src/discovery/index.js";
import { createPlatformPublicLinks, type DiscoveryPublicLinksPort } from "../../../packages/gateway/src/discovery/public-links.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, req, staticGate } from "./helpers.js";

const draft = (publicLink: boolean) => ({ ...defaultInterviewDraft(["Ops"]), title: "T", goals: ["g"], audience: { teams: ["Ops"], publicLink }, topics: [{ id: "a", title: "A", required: true, questions: [] }] });

describe("public link management from the host (A3)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let created: Array<{ interviewId: string; expiresInDays: number }>;
  let pid: string;

  async function boot(links: DiscoveryPublicLinksPort | null) {
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0, links });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await runtime.programmes!.create("owner_1", { title: "P", teams: ["Ops"], weeks: 2 })).programme.id;
  }
  const fake: DiscoveryPublicLinksPort = {
    create: async (input) => { created.push(input); return { slug: "abcdefghijklmnopqrstuvwxyz", expiresAt: "2026-12-22T09:00:00.000Z" }; },
    list: async () => [{ slug: "abcdefghijklmnopqrstuvwxyz", status: "active", expiresAt: "2026-12-22T09:00:00.000Z" }],
    setStatus: async () => undefined,
  };
  async function interview(publicLink: boolean) {
    return (await runtime.interviews!.publish(pid, (await runtime.interviews!.create(pid, "owner_1", draft(publicLink))).id, 1)).id;
  }

  beforeEach(async () => { handle = await createTestDb(); created = []; });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });

  it("creates a link only for a published interview that allows one, with 1–30 days expiry", async () => {
    await boot(fake);
    const closed = await interview(false);
    expect((await app.request(req(`/api/discovery/programmes/${pid}/interviews/${closed}/links`, { method: "POST", body: {} }))).status).toBe(400);
    const open = await interview(true);
    expect((await app.request(req(`/api/discovery/programmes/${pid}/interviews/${open}/links`, { method: "POST", body: { expiresInDays: 31 } }))).status).toBe(400);
    const res = await app.request(req(`/api/discovery/programmes/${pid}/interviews/${open}/links`, { method: "POST", body: {} }));
    expect(res.status).toBe(201);
    expect(created).toEqual([{ programmeId: pid, interviewId: open, expiresInDays: 14, verification: "email_code" }]);
    expect((await app.request(req(`/api/discovery/programmes/${pid}/interviews/${open}/links`, { method: "POST", actor: "member", body: {} }))).status).toBe(403);
  });

  it("reports links as unavailable (not an error) when the platform index is not configured", async () => {
    await boot(null);
    const open = await interview(true);
    expect(await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${open}/links`))).json()).toEqual({ available: false, items: [] });
    expect((await app.request(req(`/api/discovery/programmes/${pid}/interviews/${open}/links`, { method: "POST", body: {} }))).status).toBe(503);
  });

  it("calls the platform with the runtime token, a timeout and no redirects", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const port = createPlatformPublicLinks({ platformUrl: "https://platform.test", token: "tok", handle: "acme", runtimeSlot: "primary", fetch: (async (url: URL, init: RequestInit) => { seen = { url: String(url), init }; return new Response(JSON.stringify({ slug: "abcdefghijklmnopqrstuvwxyz", expiresAt: "2026-12-22T09:00:00.000Z" }), { status: 201 }); }) as never });
    await port.create({ programmeId: "dpg_aaaaaaaaaaaaaaaaaaaaaaaaaa", interviewId: "div_aaaaaaaaaaaaaaaaaaaaaaaaaa", expiresInDays: 14, verification: "email_code" });
    expect(seen!.url).toBe("https://platform.test/internal/containers/acme/discovery/links?runtimeSlot=primary");
    expect((seen!.init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(seen!.init.redirect).toBe("error");
    expect(seen!.init.signal).toBeInstanceOf(AbortSignal);
    await runtime?.close?.();
    runtime = { close: async () => undefined } as never;
  });
});

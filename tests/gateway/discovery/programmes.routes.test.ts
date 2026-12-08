import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { PROGRAMME_LIMITS, ProgrammeDetailSchema, ProgrammeOverviewSchema, DiscoveryStatusSchema, DiscoveryEventPageSchema } from "../../../packages/contracts/src/discovery/index.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { pruneDiscoveryEvents } from "../../../packages/gateway/src/discovery/events.js";
import { createOwnerPrincipalResolver } from "../../../packages/gateway/src/discovery/principal.js";
import { createTestDb, headerActor, programmeBody, req, staticGate } from "./helpers.js";

describe("/api/discovery programmes", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let gate: ReturnType<typeof staticGate>;

  beforeEach(async () => {
    handle = await createTestDb();
    gate = staticGate("all");
    const resolveActor = createOwnerPrincipalResolver({
      ownerIds: ["owner_1"],
      getPrincipal: (c) => c.req.header("x-test-actor") === "none" ? null : { userId: headerActor(c).actorId, source: "platform-verified" },
    });
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "Hamed's computer", gate, resolveActor });
    app = new Hono().route("/api/discovery", runtime.routes);
  });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });

  async function create(actor: "admin" | "member" | "none" = "admin") {
    return app.request(req("/api/discovery/programmes", { method: "POST", body: programmeBody, actor }));
  }

  it("lets an admin create a programme with Tully, Ledger and Quill on built-in personas when WS-6 is off", async () => {
    const res = await create();
    expect(res.status).toBe(201);
    const detail = ProgrammeDetailSchema.parse(await res.json());
    expect(detail.programme.host).toEqual({ kind: "creator_computer", label: "Hamed's computer" });
    expect(detail.rabbits.map((r) => [r.name, r.role, r.hatch])).toEqual([["Tully", "interviewer", "builtin"], ["Ledger", "analyst", "builtin"], ["Quill", "writer", "builtin"]]);
  });

  it("caps programmes per owner", async () => {
    const limits = PROGRAMME_LIMITS as { programmesPerOwnerMax: number };
    const saved = limits.programmesPerOwnerMax;
    limits.programmesPerOwnerMax = 2;
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 3; i++) statuses.push((await app.request(req("/api/discovery/programmes", { method: "POST", body: programmeBody }))).status);
      expect(statuses).toEqual([201, 201, 429]);
    } finally {
      limits.programmesPerOwnerMax = saved;
    }
  });

  it("answers 401 without a principal and 403 for a member on admin routes", async () => {
    expect((await create("none")).status).toBe(401);
    expect((await create("member")).status).toBe(403);
    const pid = (await (await create()).json()).programme.id;
    expect((await app.request(req(`/api/discovery/programmes/${pid}`, { method: "PATCH", actor: "member", body: { baseRevision: 1, title: "x" } }))).status).toBe(403);
  });

  it.each(["list", "detail", "overview", "events", "latest cursor"])("denies planning reads of %s through the owner-role stub", async (kind) => {
    const pid = (await (await create()).json()).programme.id;
    const path = "/api/discovery/programmes" + ({
      list: "",
      detail: `/${pid}`,
      overview: `/${pid}/overview`,
      events: `/${pid}/events`,
      "latest cursor": `/${pid}/events?after=latest`,
    } as Record<string, string>)[kind];
    const member = await app.request(req(path, { actor: "member" }));
    expect(member.status).toBe(403);
    expect(await member.json()).toEqual({ error: "forbidden" });
    expect((await app.request(req(path))).status).toBe(200);
  });

  it("reports the member role without programme counts", async () => {
    await create();
    const member = DiscoveryStatusSchema.parse(await (await app.request(req("/api/discovery/status", { actor: "member" }))).json());
    expect(member.role).toBe("member");
    expect(Object.values(member.counts).every((count) => count === 0)).toBe(true);
  });

  it("rejects bodies over 64 KiB with 413 and invalid bodies with a generic 400", async () => {
    const big = await app.request(req("/api/discovery/programmes", { method: "POST", raw: JSON.stringify({ ...programmeBody, purpose: "x".repeat(70 * 1024) }) }));
    expect(big.status).toBe(413);
    const bad = await app.request(req("/api/discovery/programmes", { method: "POST", body: { ...programmeBody, weeks: 40 } }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid_request" });
    const broken = await app.request(req("/api/discovery/programmes", { method: "POST", raw: "{" }));
    expect(broken.status).toBe(400);
  });

  it("revision-checks updates: the stale writer gets 409 with the current programme", async () => {
    const pid = (await (await create()).json()).programme.id;
    const first = await app.request(req(`/api/discovery/programmes/${pid}`, { method: "PATCH", body: { baseRevision: 1, title: "Mine" } }));
    expect(first.status).toBe(200);
    expect((await first.json()).programme.revision).toBe(2);
    const stale = await app.request(req(`/api/discovery/programmes/${pid}`, { method: "PATCH", body: { baseRevision: 1, title: "Theirs" } }));
    expect(stale.status).toBe(409);
    const body = await stale.json();
    expect(body.error).toBe("revision_conflict");
    expect(body.current.programme.title).toBe("Mine");
  });

  it("lets exactly one of two concurrent updates on the same base win", async () => {
    const pid = (await (await create()).json()).programme.id;
    const results = await Promise.all(["A", "B"].map((title) => app.request(req(`/api/discovery/programmes/${pid}`, { method: "PATCH", body: { baseRevision: 1, title } }))));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("validates path ids and returns 404 for an unknown programme", async () => {
    expect((await app.request(req("/api/discovery/programmes/..%2Fetc"))).status).toBe(400);
    expect((await app.request(req("/api/discovery/programmes/dpg_aaaaaaaaaaaaaaaaaaaaaaaaaa"))).status).toBe(404);
  });

  it("pages the programme list with an opaque cursor", async () => {
    for (let i = 0; i < 3; i++) await create();
    const first = await (await app.request(req("/api/discovery/programmes?limit=2"))).json();
    expect(first.items).toHaveLength(2);
    const second = await (await app.request(req(`/api/discovery/programmes?limit=2&cursor=${first.nextCursor}`))).json();
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.items, ...second.items].map((p: { id: string }) => p.id)).size).toBe(3);
    expect((await app.request(req("/api/discovery/programmes?cursor=garbage"))).status).toBe(400);
  });

  it("streams ordered programme events from a cursor, with no names or text in them", async () => {
    const pid = (await (await create()).json()).programme.id;
    await app.request(req(`/api/discovery/programmes/${pid}`, { method: "PATCH", body: { baseRevision: 1, title: "Renamed" } }));
    const page = DiscoveryEventPageSchema.parse(await (await app.request(req(`/api/discovery/programmes/${pid}/events?after=0`))).json());
    expect(page.items.map((e) => e.payload.revision)).toEqual([1, 2]);
    expect(JSON.stringify(page)).not.toContain("Renamed");
    const next = DiscoveryEventPageSchema.parse(await (await app.request(req(`/api/discovery/programmes/${pid}/events?after=${page.cursor}`))).json());
    expect(next.items).toEqual([]);
    expect(next.gap).toBe(false);
  });

  it("reports an empty retention gap once, then continues from the prune watermark", async () => {
    const pid = (await (await create()).json()).programme.id;
    await app.request(req(`/api/discovery/programmes/${pid}`, { method: "PATCH", body: { baseRevision: 1, title: "Renamed" } }));
    const events = async (after: number) => DiscoveryEventPageSchema.parse(await (await app.request(req(`/api/discovery/programmes/${pid}/events?after=${after}`))).json());
    expect((await events(0)).cursor).toBe(2);
    // Retention removes every remaining event while a window still holds cursor 1.
    expect(await pruneDiscoveryEvents(handle.db as never, new Date(Date.now() + 31 * 86_400_000))).toBe(2);
    const gap = await events(1);
    expect(gap).toEqual({ items: [], cursor: 2, gap: true });
    // The window reloads once and its next poll is quiet.
    expect(await events(gap.cursor)).toEqual({ items: [], cursor: 2, gap: false });
  });

  it("opens at the latest cursor without returning history and polls the next change", async () => {
    const pid = (await (await create()).json()).programme.id;
    const base = `/api/discovery/programmes/${pid}`;
    const head = DiscoveryEventPageSchema.parse(await (await app.request(req(`${base}/events?after=latest`))).json());
    expect(head).toEqual({ cursor: 1, items: [], gap: false });
    await app.request(req(base, { method: "PATCH", body: { baseRevision: 1, title: "Changed after opening" } }));
    const next = DiscoveryEventPageSchema.parse(await (await app.request(req(`${base}/events?after=${head.cursor}`))).json());
    expect(next.items.map((event) => event.payload.revision)).toEqual([2]);
  });

  it("reports status with live counts and degraded kill switches", async () => {
    await create();
    gate.set(["studio_v2", "studio_v2_discover"]);
    const status = DiscoveryStatusSchema.parse(await (await app.request(req("/api/discovery/status"))).json());
    expect(status.counts.programmes).toBe(1);
    expect(status.degraded).toEqual(["rabbits_off", "voice_off", "capture_off", "public_links_off"]);
  });

  it("answers 503 unavailable for every route when the flags are off", async () => {
    for (const flags of [[], ["studio_v2"], ["studio_v2_discover"]] as const) {
      gate.set(flags);
      for (const path of ["/api/discovery/status", "/api/discovery/programmes"]) {
        const res = await app.request(req(path));
        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({ error: "unavailable" });
      }
      expect((await create()).status).toBe(503);
    }
  });

  it("returns an overview that validates against the contract", async () => {
    const pid = (await (await create()).json()).programme.id;
    const overview = ProgrammeOverviewSchema.parse(await (await app.request(req(`/api/discovery/programmes/${pid}/overview`))).json());
    expect(overview.week).toEqual({ current: 1, total: 6 });
  });
});

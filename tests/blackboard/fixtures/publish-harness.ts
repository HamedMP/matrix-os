// Shared setup for the publishing suites (spec 2797 → Sharing and publishing):
// the real repository on PGlite, the real publication store, gallery store,
// trust broker, hub and publish routes, with an in-memory matrix.page host and
// a source resolver that records which sources it was asked for.
import { vi } from "vitest";
import { Hono } from "hono";
import { KyselyPGlite } from "kysely-pglite";
import { BlackboardRepository } from "../../../packages/gateway/src/blackboard/repository.js";
import { BlackboardService } from "../../../packages/gateway/src/blackboard/service.js";
import { BlackboardSubscriptionHub } from "../../../packages/gateway/src/blackboard/subscriptions.js";
import { createBlockCatalog, viewValidator } from "../../../packages/gateway/src/blackboard/validate.js";
import { TrustBroker } from "../../../packages/gateway/src/blackboard/trust.js";
import { PublishService, type OwnerBlockAccess } from "../../../packages/gateway/src/blackboard/publish.js";
import { createPublishRoutes } from "../../../packages/gateway/src/blackboard/publish-routes.js";
import { createPublishTables, PostgresGalleryStore, PublicationStore } from "../../../packages/gateway/src/blackboard/publish-store.js";
import type { SourceRequest } from "../../../packages/gateway/src/blackboard/sources.js";
import { moneyView } from "./money-view.js";

export const OWNER = "user_a";
export const OTHER = "user_b";

/** The owner's data. Only `byCategory` is marked public in `publicMoney`. */
export const DATA: Record<string, unknown> = {
  spend: [{ date: "2026-12-01", merchant: "Private Clinic", amount: 120, category: "Health" }],
  byCategory: [{ category: "Health", amount: 120 }],
};

/** Money with its aggregate marked public and its raw rows private. */
export function publicMoney() {
  const view = moneyView();
  view.sources.byCategory = { ...view.sources.byCategory!, public: true } as typeof view.sources.byCategory;
  return view;
}

export async function createPublishHarness(options: { blocks?: OwnerBlockAccess; homePath?: string; pages?: boolean } = {}) {
  const pglite = await KyselyPGlite.create();
  const catalog = createBlockCatalog();
  const repository = new BlackboardRepository(pglite.dialect, { validate: viewValidator(catalog) });
  await repository.bootstrap();
  await createPublishTables(repository.kysely);
  const hub = new BlackboardSubscriptionHub();
  const frames: Record<string, Array<Record<string, any>>> = { [OWNER]: [], [OTHER]: [] };
  for (const ownerId of [OWNER, OTHER]) hub.connect({ connectionId: `shell_${ownerId}`, ownerId, send: (message) => frames[ownerId]!.push(JSON.parse(message)) });
  const log = { warn: vi.fn() };
  const service = new BlackboardService({ repository, catalog, hub, log });
  const trust = new TrustBroker({ permissions: { grant: async () => false }, broadcast: (ownerId, frame) => hub.broadcastOwner(ownerId, frame), log });
  const hosted = new Map<string, string>();
  const pages = {
    url: (id: string) => `https://matrix.page/b/${id}`,
    publish: vi.fn(async (page: { id: string; html: string }) => {
      hosted.set(page.id, page.html);
      return { url: `https://matrix.page/b/${page.id}` };
    }),
    remove: vi.fn(async (id: string) => {
      hosted.delete(id);
    }),
  };
  const resolver = {
    resolve: vi.fn(async (request: SourceRequest) => Object.fromEntries(request.names.map((name) => [name, { ok: true as const, data: DATA[name] }]))),
  };
  const store = new PublicationStore(repository.kysely);
  const gallery = new PostgresGalleryStore(repository.kysely);
  const publish = new PublishService({
    repository, service, catalog, store, gallery, resolver, trust, log, homePath: options.homePath ?? "/nonexistent",
    pages: options.pages === false ? null : pages, blocks: options.blocks ?? null,
    notify: (ownerId, frame) => hub.broadcastOwner(ownerId, frame),
  });
  const app = new Hono();
  app.route("/api/blackboard", createPublishRoutes({
    publish, gate: { isEnabled: async () => true },
    getUserId: (c) => c.req.header("x-user") ?? "",
    getPrincipal: (c) => ({ userId: c.req.header("x-user") ?? "", source: "jwt" }),
  }));

  async function createView(ownerId: string, view = publicMoney()) {
    const { id: _id, ...spec } = view;
    return (await repository.createView(ownerId, { kind: view.kind, name: view.name, spec, createdBy: "owner" })).id;
  }

  function request(ownerId: string, method: string, path: string, body: unknown = {}) {
    return app.request(`/api/blackboard${path}`, {
      method, headers: { "content-type": "application/json", "x-user": ownerId },
      ...(method === "GET" ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
  }

  /** The owner presses the primary button in their latest prompt; returns the resolution frame. */
  async function approve(ownerId: string, trustId: string, kind: "publish" | "import") {
    const before = frames[ownerId]!.length;
    await trust.answer(ownerId, trustId, { kind, decision: "approve" });
    return frames[ownerId]!.slice(before).find((frame) => frame.type === "trust.resolved" && frame.id === trustId)!;
  }

  /** The full two-step publish through the routes: prompt, press, publish. */
  async function publishThrough(ownerId: string, path: string, body: Record<string, unknown>) {
    const asked = await request(ownerId, "POST", path, body);
    if (asked.status !== 202) return asked;
    const { trustId } = await asked.json() as { trustId: string };
    const { token } = await approve(ownerId, trustId, "publish");
    return request(ownerId, "POST", path, { ...body, confirmToken: token });
  }

  return {
    repository, service, hub, frames, trust, publish, store, gallery, pages, hosted, resolver, app, log,
    createView, request, approve, publishThrough,
    prompts: (ownerId: string) => frames[ownerId]!.filter((frame) => frame.type === "trust.request").map((frame) => frame.request),
    close: () => repository.destroy(),
  };
}
export type PublishHarness = Awaited<ReturnType<typeof createPublishHarness>>;

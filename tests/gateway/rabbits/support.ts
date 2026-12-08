import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { ChatAgentStore } from "../../../packages/gateway/src/chat/agent-store.js";
import { MissingRequestPrincipalError } from "../../../packages/gateway/src/request-principal.js";
import { startRabbits } from "../../../packages/gateway/src/startup/rabbits.js";
import type { RabbitFeatureGate } from "../../../packages/gateway/src/rabbits/feature-gate.js";
import type { RabbitHatcher } from "../../../packages/gateway/src/rabbits/hatch-service.js";
import { createBotStateDatabase } from "../bots/bot-state-support.js";

export const OWNER = "user_owner_1";
export const OTHER = "user_owner_2";
export const FLAGS_ON = { MATRIX_FLAGS: "studio_v2,studio_v2_rabbits" };

export async function createRabbitHarness(options: {
  env?: Record<string, string | undefined>;
  featureGate?: RabbitFeatureGate;
  /** Wraps the hatcher, e.g. to inject a crash after the bot is created. */
  wrapHatcher?: (hatcher: RabbitHatcher) => RabbitHatcher;
  migrate?: (db: import("kysely").Kysely<unknown>) => Promise<unknown>;
} = {}) {
  const database = await createBotStateDatabase();
  const home = await mkdtemp(join(tmpdir(), "matrix-rabbits-"));
  const agents = new ChatAgentStore({ homePath: home, db: database.db as never });
  await agents.bootstrap();
  // The real file-backed agent store stands in for bot instantiation (idempotent on clientRequestId).
  const storeHatcher: RabbitHatcher = {
    async create(ownerId, input) {
      const owner = { type: "personal" as const, ownerId };
      const request = { clientRequestId: input.clientRequestId, name: input.name, description: input.description,
        instructions: input.instructions, selection: { instanceId: "hermes_default", model: "openai:gpt-5.6-sol" } };
      const existing = await agents.findCreated(owner, request);
      if (existing) return { agentId: existing.id, operation: "replayed" };
      return { agentId: (await agents.create(owner, request)).id, operation: "created" };
    },
  };
  const rabbits = await startRabbits({
    ownerDb: database.db as never,
    agents,
    hatcher: options.wrapHatcher ? options.wrapHatcher(storeHatcher) : storeHatcher,
    env: options.env ?? FLAGS_ON,
    ...(options.featureGate ? { featureGate: options.featureGate } : {}),
    ...(options.migrate ? { migrate: options.migrate } : {}),
    // Session principal from a test header; `x-test-scopes` simulates a WS-2 scoped token.
    getPrincipal: (context) => {
      const userId = context.req.header("x-test-user");
      if (!userId) throw new MissingRequestPrincipalError();
      const scopes = context.req.header("x-test-scopes");
      return { userId, source: context.req.header("x-test-source") ?? "jwt", ...(scopes !== undefined ? { scopes: scopes.split(",").filter(Boolean) } : {}) } as never;
    },
  });
  const app = new Hono();
  app.route("/", rabbits.routes);
  const createAgent = (ownerId: string, name: string, index: number) => agents.create({ type: "personal", ownerId }, {
    clientRequestId: `req_rabbit_${index}`, name, description: "", instructions: `Help as ${name}.`,
    selection: { instanceId: "hermes_default", model: "openai:gpt-5.6-sol" },
  });
  const request = (path: string, init: RequestInit & { user?: string | null; scopes?: string } = {}) => {
    const headers = new Headers(init.headers);
    if (init.user !== null) headers.set("x-test-user", init.user ?? OWNER);
    if (init.scopes !== undefined) headers.set("x-test-scopes", init.scopes);
    return app.request(path, { ...init, headers });
  };
  return {
    db: database.db, agents, rabbits, app, request, createAgent,
    async close() {
      await rabbits.close();
      await agents.close();
      await database.destroy();
      await rm(home, { recursive: true, force: true });
    },
  };
}

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createBotInstantiation, ensureBotWorkspace } from "../../../packages/gateway/src/bots/instantiation.js";
import { createBotRecipeCatalog } from "../../../packages/gateway/src/bots/recipe-catalog.js";
import { ChatAgentStore } from "../../../packages/gateway/src/chat/agent-store.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { MissingRequestPrincipalError } from "../../../packages/gateway/src/request-principal.js";
import { createRabbitHatcher, startRabbits } from "../../../packages/gateway/src/startup/rabbits.js";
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
  beforeBotWorkspace?: (botId: string) => Promise<void>;
  migrate?: (db: import("kysely").Kysely<unknown>) => Promise<unknown>;
  templateStoreFetch?: typeof fetch;
  getPrincipal?: typeof import("../../../packages/gateway/src/request-principal.js").requireRequestPrincipal;
} = {}) {
  const database = await createBotStateDatabase();
  const home = await mkdtemp(join(tmpdir(), "matrix-rabbits-"));
  const agents = new ChatAgentStore({ homePath: home, db: database.db as never });
  await agents.bootstrap();
  const instantiation = createBotInstantiation({
    db: database.db, chats: new ChatRepository(database.db as never), agents, recipes: createBotRecipeCatalog(),
    validateSelection: async () => undefined,
    ensureWorkspace: async (botId) => {
      await options.beforeBotWorkspace?.(botId);
      await ensureBotWorkspace(home, botId);
    },
  });
  const hatcher = createRabbitHatcher(instantiation);
  const rabbits = await startRabbits({
    ownerDb: database.db as never,
    homePath: home,
    agents,
    hatcher: options.wrapHatcher ? options.wrapHatcher(hatcher) : hatcher,
    env: options.env ?? FLAGS_ON,
    ...(options.featureGate ? { featureGate: options.featureGate } : {}),
    ...(options.migrate ? { migrate: options.migrate } : {}),
    ...(options.templateStoreFetch ? { templateStoreFetch: options.templateStoreFetch } : {}),
    // Session principal from a test header; `x-test-scopes` simulates a WS-2 scoped token.
    getPrincipal: options.getPrincipal ?? ((context) => {
      const userId = context.req.header("x-test-user");
      if (!userId) throw new MissingRequestPrincipalError();
      const scopes = context.req.header("x-test-scopes");
      return { userId, source: context.req.header("x-test-source") ?? "jwt", ...(scopes !== undefined ? { scopes: scopes.split(",").filter(Boolean) } : {}) } as never;
    }),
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

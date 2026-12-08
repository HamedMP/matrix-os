import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { ClientRequestIdSchema, CreateRaceRequestSchema, MergeRaceRequestSchema, PickRaceRequestSchema, UnpickRaceRequestSchema } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import type { AgentsRouteContext } from "./context.js";

const RaceIdSchema = z.string().uuid();
const CancelSchema = z.object({ baseRevision: z.number().int().min(1) }).strict();

/** `agents.races.{create,list,get,cancel}` (RAC-1..3). */
export function createAgentsRaceRoutes(context: AgentsRouteContext): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  async function body(c: Context): Promise<unknown> {
    try {
      return await c.req.json();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) throw new AgentsError("invalid_request");
      throw error;
    }
  }
  function raceId(c: Context): string {
    const parsed = RaceIdSchema.safeParse(c.req.param("raceId"));
    if (!parsed.success) throw new AgentsError("invalid_request");
    return parsed.data;
  }

  app.post("/races", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const input = CreateRaceRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json(await services.races.create(services.ownerId, input.data));
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "race create");
    }
  });
  app.get("/races", async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json({ races: await services.races.list(services.ownerId) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "race list");
    }
  });
  app.get("/races/:raceId", async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json({ race: await services.races.get(services.ownerId, raceId(c)) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "race get");
    }
  });
  app.post("/races/:raceId/cancel", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const id = raceId(c);
      const input = CancelSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json({ race: await services.races.cancel(services.ownerId, id, input.data.baseRevision) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "race cancel");
    }
  });
  app.post("/races/:raceId/pick", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const id = raceId(c);
      const input = PickRaceRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json({ race: await services.races.pick(services.ownerId, id, input.data) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "race pick");
    }
  });
  app.post("/races/:raceId/unpick", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const id = raceId(c);
      const input = UnpickRaceRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json({ race: await services.races.unpick(services.ownerId, id, input.data.baseRevision) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "race unpick");
    }
  });
  app.get("/races/:raceId/diff", async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json({ diff: await services.races.diff(services.ownerId, raceId(c)) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "race diff");
    }
  });
  app.post("/races/:raceId/merge", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const id = raceId(c);
      const input = MergeRaceRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json({ result: await services.races.merge(services.ownerId, id, input.data) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "race merge");
    }
  });
  app.post("/races/:raceId/benchmark", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json({ benchmark: await services.races.saveBenchmark(services.ownerId, raceId(c)) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "race benchmark");
    }
  });
  app.post("/benchmarks/:benchmarkId/rerun", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const benchmarkId = RaceIdSchema.safeParse(c.req.param("benchmarkId"));
      const input = z.object({ clientRequestId: ClientRequestIdSchema }).strict().safeParse(await body(c));
      if (!benchmarkId.success || !input.success) throw new AgentsError("invalid_request");
      return c.json({ race: await services.races.rerunBenchmark(services.ownerId, benchmarkId.data, input.data.clientRequestId) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "benchmark rerun");
    }
  });
  return app;
}

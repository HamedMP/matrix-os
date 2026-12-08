import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ProjectPathSchema, RunProjectTestsRequestSchema } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError, agentsErrorResponse } from "../errors.js";
import type { AgentsRouteContext } from "./context.js";

/** Tests & CI right-panel tab (Figma 83.8): the active project's tests and its PR's checks. */
export function createAgentsProjectTestsRoutes(context: AgentsRouteContext): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: 8 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  function projectPath(c: Context): string {
    const parsed = ProjectPathSchema.safeParse(c.req.query("projectPath"));
    if (!parsed.success) throw new AgentsError("invalid_request");
    return parsed.data;
  }

  app.get("/project-tests", async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json(await services.projectTests.state(projectPath(c)));
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "project tests state");
    }
  });
  app.post("/project-tests/run", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch (error: unknown) {
        if (error instanceof SyntaxError) throw new AgentsError("invalid_request");
        throw error;
      }
      const input = RunProjectTestsRequestSchema.safeParse(raw);
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json({ run: await services.projectTests.run(input.data) });
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "project tests run");
    }
  });
  app.get("/project-tests/ci", async (c) => {
    try {
      const services = await context.authorize(c);
      return c.json(await services.projectTests.ci(projectPath(c)));
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "project ci");
    }
  });
  return app;
}

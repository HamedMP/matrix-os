import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ProjectPathSchema, RerunFailedCiRequestSchema, RunProjectTestsRequestSchema } from "@matrix-os/contracts/agents-orchestration";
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
  async function body(c: Context): Promise<unknown> {
    try {
      return await c.req.json();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) throw new AgentsError("invalid_request");
      throw error;
    }
  }

  app.post("/project-tests/run", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const raw = await body(c);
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
  // 3h.3 "Rerun failed": reruns the failed GitHub Actions runs of the project's PR (owner's gh login).
  app.post("/project-tests/ci/rerun-failed", limit, async (c) => {
    try {
      const services = await context.authorize(c);
      const input = RerunFailedCiRequestSchema.safeParse(await body(c));
      if (!input.success) throw new AgentsError("invalid_request");
      return c.json(await services.projectTests.rerunFailedCi(input.data.projectPath));
    } catch (error: unknown) {
      return agentsErrorResponse(c, error, "project ci rerun");
    }
  });
  return app;
}

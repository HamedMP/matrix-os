import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { BrainSourceConsentRequestSchema, BrainSourceKindSchema, BrainSourceRefSchema, BrainSourceRevisionSchema } from "@matrix-os/contracts/brain";
import { BrainError, brainErrorResponse } from "../errors.js";
import type { BrainFeatureGate } from "../flags.js";
import type { BrainSourcesService } from "./service.js";

export function createBrainSourceRoutes(service: () => BrainSourcesService, owner: (c: Context) => string, flags: BrainFeatureGate): Hono {
  const app = new Hono();
  const gate = async (_c: Context, next: () => Promise<void>) => {
    if (!(await flags.isEnabled("brain_personal_apps"))) throw new BrainError("unavailable");
    await next();
  };
  const limit = bodyLimit({ maxSize: 2048, onError: (c) => c.json(brainErrorResponse("too_large").body, 413) });
  const ref = (c: Context) => BrainSourceRefSchema.parse(c.req.param("source"));
  app.use("/sources", gate);
  app.use("/sources/*", gate);
  app.get("/sources", async (c) => c.json(await service().progress(owner(c))));
  app.get("/sources/:source/status", async (c) => c.json(await service().status(owner(c), ref(c))));
  app.post("/sources/:source/connect", limit, async (c) => {
    await c.req.arrayBuffer();
    return c.json(await service().connect(owner(c), BrainSourceKindSchema.parse(c.req.param("source")), c.req.raw.signal));
  });
  app.put("/sources/:source/consent", limit, async (c) => {
    const { baseRevision, scopes } = BrainSourceConsentRequestSchema.parse(await c.req.json());
    return c.json(await service().updateConsent(owner(c), ref(c), baseRevision, scopes, c.req.raw.signal));
  });
  app.get("/sources/:source/forget-preview", async (c) => c.json(await service().forgetPreview(owner(c), ref(c))));
  app.post("/sources/:source/forget", limit, async (c) => {
    const { baseRevision } = BrainSourceRevisionSchema.parse(await c.req.json());
    return c.json(await service().beginForget(owner(c), ref(c), baseRevision));
  });
  app.post("/sources/:source/forget/undo", limit, async (c) => {
    const { baseRevision } = BrainSourceRevisionSchema.parse(await c.req.json());
    return c.json(await service().undoForget(owner(c), ref(c), baseRevision));
  });
  return app;
}

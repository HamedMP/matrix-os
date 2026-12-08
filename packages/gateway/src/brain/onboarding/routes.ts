import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { BrainOnboardingAdvanceSchema, BrainOnboardingAnswerSchema, BrainOnboardingNotedUpdateSchema, BrainPauseRequestSchema } from "@matrix-os/contracts/brain";
import { BrainError, brainErrorResponse } from "../errors.js";
import type { BrainFeatureGate } from "../flags.js";
import type { BrainOnboardingService } from "./session-repository.js";

const LIMIT = 16 * 1024;
const tooLarge = (c: Context) => c.json(brainErrorResponse("too_large").body, 413);

/** Her onboarding (C1–C8), behind `brain_her`. Mounted inside the personal Brain router. */
export function createBrainOnboardingRoutes(service: () => BrainOnboardingService, owner: (c: Context) => string, flags: BrainFeatureGate): Hono {
  const app = new Hono();
  app.use("/onboarding/*", async (_c, next) => {
    if (!(await flags.isEnabled("brain_her"))) throw new BrainError("unavailable");
    await next();
  });
  app.use("/onboarding", async (_c, next) => {
    if (!(await flags.isEnabled("brain_her"))) throw new BrainError("unavailable");
    await next();
  });
  app.get("/onboarding", async (c) => c.json({ session: await service().get(owner(c)) }));
  app.post("/onboarding/start", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    await c.req.arrayBuffer();
    return c.json({ session: await service().start(owner(c)) });
  });
  app.post("/onboarding/answers", bodyLimit({ maxSize: LIMIT, onError: tooLarge }), async (c) => {
    const input = BrainOnboardingAnswerSchema.parse(await c.req.json());
    return c.json({ session: await service().answerTurn(owner(c), input.baseRevision, input.text) });
  });
  app.post("/onboarding/noted", bodyLimit({ maxSize: 32 * 1024, onError: tooLarge }), async (c) => {
    const input = BrainOnboardingNotedUpdateSchema.parse(await c.req.json());
    return c.json({ session: await service().updateNoted(owner(c), input.baseRevision, input.noted) });
  });
  app.post("/onboarding/stage", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    const input = BrainOnboardingAdvanceSchema.parse(await c.req.json());
    return c.json({ session: await service().advance(owner(c), input.baseRevision, input.stage) });
  });
  app.post("/onboarding/complete", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    const input = BrainPauseRequestSchema.parse(await c.req.json());
    return c.json({ session: await service().complete(owner(c), input.baseRevision) });
  });
  return app;
}

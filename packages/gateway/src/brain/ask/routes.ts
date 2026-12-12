import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { BrainAskRequestSchema } from "@matrix-os/contracts/brain";
import { brainErrorResponse } from "../errors.js";
import type { BrainAskService } from "./service.js";

const ASK_LIMIT = 8 * 1024;
const tooLarge = (c: Context) => c.json(brainErrorResponse("too_large").body, 413);

/** Ask and its retrieval-only twin. Mounted inside the personal Brain router. */
export function createBrainAskRoutes(service: () => BrainAskService, owner: (c: Context) => string): Hono {
  const app = new Hono();
  app.post("/ask/sources", bodyLimit({ maxSize: ASK_LIMIT, onError: tooLarge }), async (c) => {
    const input = BrainAskRequestSchema.parse(await c.req.json());
    const { sources, searched } = await service().retrieve(input);
    return c.json({ sources, searched: { note: searched } });
  });
  app.post("/ask", bodyLimit({ maxSize: ASK_LIMIT, onError: tooLarge }), async (c) => {
    const input = BrainAskRequestSchema.parse(await c.req.json());
    return c.json(await service().ask(owner(c), input));
  });
  return app;
}

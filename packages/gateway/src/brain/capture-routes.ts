import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { BRAIN_CAPTURE_TEXT_MAX_BYTES, BrainCaptureInputSchema, BrainDateSchema, BrainDetectRequestSchema } from "@matrix-os/contracts/brain";
import { brainErrorResponse } from "./errors.js";
import type { BrainCaptureService } from "./capture-service.js";
import type { BrainDailyService } from "./daily-service.js";
import type { VaultService } from "./vault-service.js";

export interface BrainCaptureRuntime {
  captures: BrainCaptureService;
  daily: BrainDailyService;
  vault: VaultService;
}

const DETECT_LIMIT = 16 * 1024;
/** Six wire bytes per decoded byte for JSON escapes, plus the target and request envelope. */
const CAPTURE_POST_LIMIT = 6 * BRAIN_CAPTURE_TEXT_MAX_BYTES + 8 * 1024;
const tooLarge = (c: Context) => c.json(brainErrorResponse("too_large").body, 413);
const IdSchema = z.string().uuid();

/** Daily notes and capture. Mounted inside the personal Brain router (gate, owner check, error mapper). */
export function createBrainCaptureRoutes(runtime: () => BrainCaptureRuntime, owner: (c: Context) => string): Hono {
  const app = new Hono();
  app.get("/daily/:date", async (c) => c.json(await runtime().daily.get(owner(c), BrainDateSchema.parse(c.req.param("date")))));
  app.post("/daily/:date", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    await c.req.arrayBuffer();
    return c.json(await runtime().daily.open(owner(c), BrainDateSchema.parse(c.req.param("date"))));
  });
  app.post("/captures", bodyLimit({ maxSize: CAPTURE_POST_LIMIT, onError: tooLarge }), async (c) => {
    const input = BrainCaptureInputSchema.parse(await c.req.json());
    return c.json(await runtime().captures.capture(owner(c), input));
  });
  app.post("/captures/detect", bodyLimit({ maxSize: DETECT_LIMIT, onError: tooLarge }), async (c) => {
    const input = BrainDetectRequestSchema.parse(await c.req.json());
    const people = await runtime().vault.tree("People", undefined, 500);
    const names = people.entries.filter((entry) => entry.kind === "note").map((entry) => entry.name.replace(/\.md$/i, ""));
    return c.json(runtime().captures.detect(input.text, input.localDate, names));
  });
  app.post("/captures/:id/undo", bodyLimit({ maxSize: 1024, onError: tooLarge }), async (c) => {
    await c.req.arrayBuffer();
    return c.json(await runtime().captures.undo(owner(c), IdSchema.parse(c.req.param("id"))));
  });
  return app;
}

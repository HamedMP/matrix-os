import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  BrainGraphQuerySchema, BrainLinkMentionsRequestSchema, BrainMoveNoteRequestSchema, BrainNotePathSchema, BrainSearchQuerySchema,
} from "@matrix-os/contracts/brain";
import { brainErrorResponse } from "../errors.js";
import type { BrainLinksService } from "../links-service.js";
import type { BrainSearchService } from "./service.js";
import type { BrainAskService } from "../ask/service.js";
import type { BrainGraphService } from "../graph-service.js";

export interface BrainIndexRuntime {
  search: BrainSearchService;
  links: BrainLinksService;
  ask: BrainAskService;
  graph: BrainGraphService;
}

const SMALL_LIMIT = 16 * 1024;
const tooLarge = (c: Context) => c.json(brainErrorResponse("too_large").body, 413);

/**
 * Search, backlinks, link-all and move. Mounted inside the personal Brain router, so the flag gate,
 * owner check and error mapper there apply to every route here.
 */
export function createBrainIndexRoutes(runtime: () => BrainIndexRuntime): Hono {
  const app = new Hono();
  app.get("/search", async (c) => {
    const query = BrainSearchQuerySchema.parse({ q: c.req.query("q"), limit: c.req.query("limit") });
    return c.json(await runtime().search.search(query.q, query.limit));
  });
  app.get("/graph", async (c) => {
    const query = BrainGraphQuerySchema.parse({
      focus: c.req.query("focus"), depth: c.req.query("depth"), types: c.req.query("types"), orphans: c.req.query("orphans"),
    });
    return c.json(await runtime().graph.graph(query));
  });
  app.get("/notes/backlinks", async (c) => {
    const path = BrainNotePathSchema.parse(c.req.query("path"));
    return c.json(await runtime().links.backlinks(path));
  });
  app.post("/notes/link-mentions", bodyLimit({ maxSize: SMALL_LIMIT, onError: tooLarge }), async (c) => {
    const input = BrainLinkMentionsRequestSchema.parse(await c.req.json());
    return c.json(await runtime().links.linkMentions(input.sourcePath, input.targetPath, input.baseEtag));
  });
  app.post("/notes/move", bodyLimit({ maxSize: SMALL_LIMIT, onError: tooLarge }), async (c) => {
    const input = BrainMoveNoteRequestSchema.parse(await c.req.json());
    return c.json(await runtime().links.move(input.from, input.to, input.baseEtag));
  });
  return app;
}

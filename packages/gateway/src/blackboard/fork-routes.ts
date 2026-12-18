/**
 * Fork routes (spec 2797 → rung 4). The host's block menu forks a built-in,
 * switches every use to the fork or back to the Matrix default, undoes a
 * switch, and answers a merge offer. Owner only; every path and body is
 * validated here, every mutating route has a body limit, and a refused fork
 * or merge answers its fixed message, never a build log.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  ForkCreateRequestSchema,
  ForkKeepRequestSchema,
  ForkSwitchRequestSchema,
  ForkUndoRequestSchema,
  OWNER_BLOCK_TYPE,
} from "@matrix-os/contracts/blackboard";
import type { BlackboardToolResult } from "@matrix-os/kernel";
import { BadRequestError, body, fail, requireOwner, tooLarge, UnavailableError, type BlackboardRouteDeps } from "./routes.js";
import type { BlockForks } from "./forks.js";

const SMALL_BODY = 1024;
const SWITCH_BODY = 16 * 1024;
const UNDO_BODY = 32 * 1024;

export interface ForkRouteDeps extends Pick<BlackboardRouteDeps, "gate" | "getUserId"> {
  forks: BlockForks | null;
}

function forkType(c: Context): string {
  const type = `owner.${c.req.param("slug") ?? ""}`;
  if (!OWNER_BLOCK_TYPE.test(type)) throw new BadRequestError();
  return type;
}

function answer(c: Context, result: BlackboardToolResult) {
  if (result.ok === true) return c.json(result);
  const code = typeof result.code === "string" ? result.code : "refused";
  const message = typeof result.message === "string" ? result.message : "Matrix could not do that.";
  return c.json({ error: message, code }, 409);
}

export function createForkRoutes(deps: ForkRouteDeps): Hono {
  const app = new Hono();
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: tooLarge });
  const forks = (): BlockForks => {
    if (!deps.forks) throw new UnavailableError();
    return deps.forks;
  };

  app.get("/forks", async (c) => {
    try {
      const ownerId = await requireOwner(deps, c);
      return c.json({ forks: await forks().list(ownerId) });
    } catch (error) {
      return fail(c, error);
    }
  });

  app.post("/forks", limit(SMALL_BODY), async (c) => {
    try {
      const ownerId = await requireOwner(deps, c);
      const input = await body(c, ForkCreateRequestSchema);
      return answer(c, await forks().fork(ownerId, input.type));
    } catch (error) {
      return fail(c, error);
    }
  });

  app.post("/forks/undo", limit(UNDO_BODY), async (c) => {
    try {
      const ownerId = await requireOwner(deps, c);
      const input = await body(c, ForkUndoRequestSchema);
      return c.json(await forks().undo(ownerId, input));
    } catch (error) {
      return fail(c, error);
    }
  });

  for (const action of ["use", "reset"] as const) {
    app.post(`/forks/:slug/${action}`, limit(SWITCH_BODY), async (c) => {
      try {
        const ownerId = await requireOwner(deps, c);
        const type = forkType(c);
        const input = await body(c, ForkSwitchRequestSchema);
        return c.json(await forks()[action](ownerId, type, input));
      } catch (error) {
        return fail(c, error);
      }
    });
  }

  app.post("/forks/:slug/merge", limit(SMALL_BODY), async (c) => {
    try {
      const ownerId = await requireOwner(deps, c);
      const type = forkType(c);
      return answer(c, await forks().merge(ownerId, type));
    } catch (error) {
      return fail(c, error);
    }
  });

  app.post("/forks/:slug/keep", limit(SMALL_BODY), async (c) => {
    try {
      const ownerId = await requireOwner(deps, c);
      const type = forkType(c);
      const input = await body(c, ForkKeepRequestSchema);
      return c.json({ ok: await forks().keep(ownerId, type, input.version) });
    } catch (error) {
      return fail(c, error);
    }
  });

  return app;
}

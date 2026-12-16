/**
 * Owner-made block routes (spec 2797 → Owner-made blocks). The host reads the
 * owner's blocks to draw them, marks one as drawn (for the unused sweep) and
 * asks for a grant prompt when a block's manifest wants bridge powers the
 * owner has not approved. The prompt itself is host-drawn and answered on the
 * owner's own socket (`trust.ts`); a block's sandboxed frame cannot reach
 * these routes (CSP `connect-src 'self'` on a null origin).
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { OWNER_BLOCK_TYPE } from "@matrix-os/contracts/blackboard";
import { BadRequestError, body, fail, requireOwner, tooLarge, UnavailableError, type BlackboardRouteDeps } from "./routes.js";
import type { OwnerBlocks } from "./owner-blocks.js";
import type { TrustBroker } from "./trust.js";

const SMALL_BODY = 1024;
const GrantRequestSchema = z.strictObject({ revision: z.int().min(1) });

export interface OwnerBlockRouteDeps extends Pick<BlackboardRouteDeps, "gate" | "getUserId"> {
  blocks: OwnerBlocks | null;
  trust: Pick<TrustBroker, "askGrant"> | null;
}

function blockType(c: Context): string {
  const type = `owner.${c.req.param("slug") ?? ""}`;
  if (!OWNER_BLOCK_TYPE.test(type)) throw new BadRequestError();
  return type;
}

export function createOwnerBlockRoutes(deps: OwnerBlockRouteDeps): Hono {
  const app = new Hono();

  app.get("/owner-blocks", async (c) => {
    try {
      const ownerId = await requireOwner(deps, c);
      if (!deps.blocks) throw new UnavailableError();
      return c.json({ blocks: await deps.blocks.list(ownerId) });
    } catch (error) {
      return fail(c, error);
    }
  });

  app.post("/owner-blocks/:slug/drawn", bodyLimit({ maxSize: SMALL_BODY, onError: tooLarge }), async (c) => {
    try {
      const ownerId = await requireOwner(deps, c);
      const type = blockType(c);
      if (!deps.blocks) throw new UnavailableError();
      await deps.blocks.touch(ownerId, type);
      return c.json({ ok: true });
    } catch (error) {
      return fail(c, error);
    }
  });

  app.post("/owner-blocks/:slug/grants", bodyLimit({ maxSize: SMALL_BODY, onError: tooLarge }), async (c) => {
    try {
      const ownerId = await requireOwner(deps, c);
      const type = blockType(c);
      const input = await body(c, GrantRequestSchema);
      if (!deps.blocks || !deps.trust) throw new UnavailableError();
      const block = (await deps.blocks.list(ownerId)).find((entry) => entry.type === type && entry.revision === input.revision);
      if (!block) throw new BadRequestError();
      const missing = block.manifest.capabilities.filter((capability) => !block.grants.includes(capability));
      if (missing.length === 0) return c.json({ ok: true });
      const blocks = deps.blocks;
      const trustId = deps.trust.askGrant({
        ownerId, block: type, blockName: block.manifest.a11y.label, capabilities: missing,
        apply: () => blocks.grant(ownerId, type, block.revision, missing),
      });
      return c.json({ ok: false, code: "approval_required", trustId }, 202);
    } catch (error) {
      return fail(c, error);
    }
  });

  return app;
}

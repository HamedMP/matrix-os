/**
 * `POST /api/blackboard/views/:id/actions` (spec 2797 → Actions; Security →
 * Scopes). Runs one action stored on a node of the owner's view, never an
 * ad-hoc operation: the body names the node and the event, and may fill the
 * action's `{{ row.x }}`, `{{ state.x }}` and `{{ params.x }}` templates.
 * Host ops (`view.open`, `state.set`, ...) never leave the browser and are
 * refused here.
 *
 * When the action needs a risky scope the owner has not approved for this
 * view, it does not run: the trust broker sends a `trust.request` to the
 * owner's shells and the route answers 202 with the prompt's id. Approving
 * there runs the action (`trust.ts`).
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { isAppOsRiskyScope } from "@matrix-os/contracts/app-os";
import { HOST_ACTION_OPS, NodeIdSchema, ViewIdSchema, type ViewNode } from "@matrix-os/contracts/blackboard";
import type { RequestPrincipal } from "../request-principal.js";
import type { BlackboardOps } from "./ops/index.js";
import { BadRequestError, body, fail, requireOwner, tooLarge, UnavailableError, type BlackboardRouteDeps } from "./routes.js";
import type { BlackboardService } from "./service.js";
import { fillTemplates } from "./sources.js";
import type { TrustBroker } from "./trust.js";

const ACTION_BODY_LIMIT = 8 * 1024;
const Key = z.string().max(40);
const ActionRequestSchema = z.strictObject({
  nodeId: NodeIdSchema,
  event: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/),
  row: z.record(Key, z.unknown()).optional(),
  state: z.record(Key, z.unknown()).optional(),
  params: z.record(Key, z.unknown()).optional(),
});

export interface ActionRouteDeps extends Pick<BlackboardRouteDeps, "gate" | "getUserId" | "getPrincipal"> {
  service: Pick<BlackboardService, "getView">;
  ops?: Pick<BlackboardOps, "call">;
  trust?: Pick<TrustBroker, "ask">;
}

function findNode(root: ViewNode, id: string): ViewNode | null {
  const stack: ViewNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.id === id) return node;
    stack.push(...(node.children ?? []));
  }
  return null;
}

export function createActionRoutes(deps: ActionRouteDeps): Hono {
  const app = new Hono();
  app.post("/views/:id/actions", bodyLimit({ maxSize: ACTION_BODY_LIMIT, onError: tooLarge }), async (c: Context) => {
    try {
      const ownerId = await requireOwner(deps, c);
      const id = ViewIdSchema.safeParse(c.req.param("id"));
      if (!id.success) throw new BadRequestError();
      const input = await body(c, ActionRequestSchema);
      if (!deps.ops || !deps.trust || !deps.getPrincipal) throw new UnavailableError();
      const principal: RequestPrincipal = deps.getPrincipal(c);
      const { view } = await deps.service.getView(ownerId, id.data);
      const action = findNode(view.root, input.nodeId)?.actions?.[input.event];
      if (!action || (HOST_ACTION_OPS as readonly string[]).includes(action.op)) throw new BadRequestError();
      const filled = fillTemplates(action.input ?? {}, {
        state: { ...view.state, ...input.state }, params: input.params ?? {}, row: input.row ?? {},
      });
      const ops = deps.ops;
      const run = () => ops.call(action.op, filled, { principal, viewId: id.data });
      const reply = await run();
      if (reply.ok) return c.json({ ok: true, result: reply.result });
      const { code, scope, installation } = reply.error;
      if (code === "approval_required" && scope && installation && isAppOsRiskyScope(scope)) {
        const trustId = deps.trust.ask({ ownerId, viewId: id.data, viewName: view.name, scope, installation, retry: run });
        return c.json({ ok: false, code, trustId }, 202);
      }
      return c.json({ ok: false, code });
    } catch (error) {
      return fail(c, error);
    }
  });
  return app;
}

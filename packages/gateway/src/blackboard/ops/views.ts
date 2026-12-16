/**
 * `blackboard.views.get` and `blackboard.views.patch` (spec 2797 → Operations
 * to add), backed by the blackboard service, so a patch made from a view is
 * validated, versioned, mirrored and broadcast like any owner edit. Only the
 * owner's own live views are reachable; another owner's view is `not_found`.
 */
import type { AppOsInput } from "@matrix-os/contracts/app-os";
import type { BlackboardView, JsonPatchOp } from "@matrix-os/contracts/blackboard";
import { BlackboardConflictError, BlackboardNotFoundError, BlackboardValidationError } from "../repository.js";
import { OpError, type CallHandler } from "./types.js";

export interface ViewsPort {
  getView(ownerId: string, viewId: string): Promise<{ view: BlackboardView; revision: number }>;
  patchView(ownerId: string, viewId: string, input: {
    baseRevision: number; mutationId: string; ops: JsonPatchOp[]; summary: string; author: "owner" | "kernel";
  }): Promise<{ revision: number }>;
}

function mapped(error: unknown): never {
  if (error instanceof BlackboardNotFoundError) throw new OpError("not_found");
  if (error instanceof BlackboardConflictError) throw new OpError("conflict");
  if (error instanceof BlackboardValidationError) throw new OpError("invalid_request");
  throw error;
}

export function viewsOperations(port: ViewsPort | undefined): Record<string, CallHandler> {
  const views = (): ViewsPort => {
    if (!port) throw new OpError("unavailable");
    return port;
  };
  return {
    "blackboard.views.get": {
      kind: "call",
      run: async (input: AppOsInput<"blackboard.views.get">, ctx) => {
        try {
          const { view, revision } = await views().getView(ctx.principal.userId, input.viewId);
          return { view, revision };
        } catch (error) {
          return mapped(error);
        }
      },
    },
    "blackboard.views.patch": {
      kind: "call",
      run: async (input: AppOsInput<"blackboard.views.patch">, ctx) => {
        try {
          const { viewId, ...patch } = input;
          return await views().patchView(ctx.principal.userId, viewId, { ...patch, author: "owner" });
        } catch (error) {
          return mapped(error);
        }
      },
    },
  };
}

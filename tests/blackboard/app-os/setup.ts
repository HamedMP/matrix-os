// Shared fixtures for the App OS operation tests (spec 2797 → Data layer).
import { KyselyPGlite } from "kysely-pglite";
import { BlackboardRepository } from "../../../packages/gateway/src/blackboard/repository.js";
import { ViewGrantStore } from "../../../packages/gateway/src/blackboard/ops/grants.js";
import { ViewPermissions } from "../../../packages/gateway/src/blackboard/ops/permissions.js";
import type { OpContext } from "../../../packages/gateway/src/blackboard/ops/types.js";

export const OWNER = "user_a";
export const OTHER = "user_b";

export interface Harness {
  repository: BlackboardRepository;
  grants: ViewGrantStore;
  permissions: ViewPermissions;
  destroy(): Promise<void>;
}

export async function harness(): Promise<Harness> {
  const pglite = await KyselyPGlite.create();
  const repository = new BlackboardRepository(pglite.dialect);
  await repository.bootstrap();
  const grants = new ViewGrantStore(repository.kysely);
  return {
    repository,
    grants,
    permissions: new ViewPermissions({ views: repository, grants }),
    destroy: () => repository.destroy(),
  };
}

/** A view whose sources and root actions name the given operations. */
export async function viewUsing(
  repository: BlackboardRepository,
  input: { sources?: Record<string, { op: string; input?: Record<string, unknown> }>; actions?: Record<string, { op: string; input?: Record<string, unknown> }> },
  owner = OWNER,
): Promise<string> {
  const { id } = await repository.createView(owner, {
    kind: "app",
    name: "Ops",
    createdBy: "owner",
    spec: {
      apps: [],
      sources: input.sources ?? {},
      root: { id: "n_root", type: "layout.stack", props: { gap: "md" }, children: [], ...(input.actions ? { actions: input.actions } : {}) },
    },
  });
  return id;
}

export function ctx(viewId: string, owner = OWNER): OpContext {
  return { principal: { userId: owner, source: "jwt" } as OpContext["principal"], viewId };
}

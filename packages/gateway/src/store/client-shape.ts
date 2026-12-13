import type { Context } from "hono";
import { STORE_CLIENT_SHAPE_CURRENT, STORE_CLIENT_SHAPE_HEADER, type StoreInstallPlan, type StoreInstalledPage, type StoreUpdatesPage } from "@matrix-os/contracts/store";

/**
 * The answer shape the Store client reads (contracts `shape.ts`): 2 only when it says exactly
 * that, otherwise 1. A client from before the header reads with strict schemas, so everything
 * added to a gateway Store answer since the first shape is left out for it. Every such field must
 * be dropped here for shape 1.
 */
export type StoreClientShape = 1 | 2;

export function storeClientShape(c: Context): StoreClientShape {
  return c.req.header(STORE_CLIENT_SHAPE_HEADER) === STORE_CLIENT_SHAPE_CURRENT ? 2 : 1;
}

/** Shape 1 has no `org.versionId`: a request made from such a plan asks for the live release. */
export function installPlanForClient(plan: StoreInstallPlan, shape: StoreClientShape): StoreInstallPlan {
  if (shape === 2 || !plan.org) return plan;
  const { versionId: _versionId, ...org } = plan.org;
  return { ...plan, org };
}

/** Shape 1 has no `pendingPublication`: the app is listed, as it was before the mark existed. */
export function installedPageForClient(page: StoreInstalledPage, shape: StoreClientShape): StoreInstalledPage {
  if (shape === 2) return page;
  return { ...page, items: page.items.map(({ pendingPublication: _pendingPublication, ...app }) => app) };
}

/**
 * Shape 1 has no `pending` on an update row. Such a client gets the row as it read rows before
 * the mark, except one kept only for the mark (same version on both sides): it shows no update.
 */
export function updatesPageForClient(page: StoreUpdatesPage, shape: StoreClientShape): StoreUpdatesPage {
  if (shape === 2) return page;
  const items = page.items
    .filter(row => !(row.pending && row.fromVersion === row.toVersion))
    .map(({ pending: _pending, ...row }) => row);
  return { ...page, items };
}

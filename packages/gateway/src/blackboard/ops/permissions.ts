/**
 * Who may run an operation for a view (spec 2797 → Security → Scopes).
 *
 * - The view must be the caller's own, live view: otherwise `not_found`.
 * - The scope must be one the view's sources or actions need (computed by
 *   `requiredViewScopes`): otherwise `undeclared`. Ordinary scopes are then
 *   granted with the view.
 * - A risky scope also needs the owner's approval for that view: otherwise
 *   `approval_required`, naming the scope and the view's installation. The
 *   host shows the prompt with the warning from `scopes.ts` and, once the
 *   owner approves, records it with `grant()`. It is never asked again.
 */
import { createHash } from "node:crypto";
import {
  APP_OS_SCOPES,
  appOsFailure,
  appOsScopeSatisfied,
  isAppOsRiskyScope,
  type AppOsFailure,
  type AppOsScope,
} from "@matrix-os/contracts/app-os";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import { BlackboardNotFoundError } from "../repository.js";
import type { ViewGrantStore } from "./grants.js";
import { requiredViewScopes } from "./scopes.js";

export interface ViewSource {
  getView(ownerId: string, viewId: string): Promise<{ view: BlackboardView }>;
}

/** The scopes each of an owner's owner-made blocks declares, by type. */
export type BlockScopeSource = (ownerId: string) => Promise<ReadonlyMap<string, readonly AppOsScope[]>>;

export class ViewPermissions {
  private readonly views: ViewSource;
  private readonly grants: Pick<ViewGrantStore, "list" | "add">;
  private readonly blockScopes: BlockScopeSource | null;

  constructor(options: { views: ViewSource; grants: Pick<ViewGrantStore, "list" | "add">; blockScopes?: BlockScopeSource }) {
    this.views = options.views;
    this.grants = options.grants;
    this.blockScopes = options.blockScopes ?? null;
  }

  /**
   * Opaque name of one owner's view, sent with `approval_required` and required
   * back with the grant, so an approval only reaches the view it was asked for.
   */
  installation(ownerId: string, viewId: string): string {
    return createHash("sha256").update(`blackboard-view\0${ownerId}\0${viewId}`).digest("hex");
  }

  /** Null when the call may run; otherwise the failure to answer with. */
  async check(ownerId: string, viewId: string, scope: AppOsScope | null): Promise<AppOsFailure | null> {
    const declared = await this.declared(ownerId, viewId);
    if (!declared) return appOsFailure("not_found");
    if (scope === null) return null;
    if (!appOsScopeSatisfied([...declared], scope)) return appOsFailure("undeclared", scope);
    if (!isAppOsRiskyScope(scope)) return null;
    const granted = await this.grants.list(ownerId, viewId);
    if (appOsScopeSatisfied(granted.filter(isGrantableScope), scope)) return null;
    return appOsFailure("approval_required", scope, this.installation(ownerId, viewId));
  }

  /** Records the owner's approval. False when the view, scope or installation does not match. */
  async grant(ownerId: string, viewId: string, scope: AppOsScope, installation: string): Promise<boolean> {
    if (!isAppOsRiskyScope(scope) || installation !== this.installation(ownerId, viewId)) return false;
    const declared = await this.declared(ownerId, viewId);
    if (!declared || !declared.has(scope)) return false;
    await this.grants.add(ownerId, viewId, scope);
    return true;
  }

  private async declared(ownerId: string, viewId: string): Promise<Set<AppOsScope> | null> {
    try {
      const { view } = await this.views.getView(ownerId, viewId);
      const blocks = this.blockScopes ? await this.blockScopes(ownerId) : null;
      return requiredViewScopes(view, blocks ? (type) => blocks.get(type) : undefined);
    } catch (error) {
      if (error instanceof BlackboardNotFoundError) return null;
      throw error;
    }
  }
}

function isGrantableScope(scope: string): scope is AppOsScope {
  return Object.hasOwn(APP_OS_SCOPES, scope);
}

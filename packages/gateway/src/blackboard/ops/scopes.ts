/**
 * The App OS scopes a view needs (spec 2797 → Security → Scopes), computed
 * from its sources and actions, never typed by the kernel. Host ops
 * (`view.open`, `state.set`, ...) and operations this build does not know add
 * nothing; an unknown operation is refused when it runs.
 */
import { isAppOsOperationName, requiredAppOsScope, type AppOsScope } from "@matrix-os/contracts/app-os";
import type { BlackboardView, ViewNode } from "@matrix-os/contracts/blackboard";

function scopeOf(op: string, input: unknown): AppOsScope | null {
  // `permissions.request` names its scope in its input and grants nothing by itself.
  if (!isAppOsOperationName(op) || op === "permissions.request") return null;
  return requiredAppOsScope(op, input ?? {});
}

export function requiredViewScopes(view: Pick<BlackboardView, "sources" | "root">): Set<AppOsScope> {
  const scopes = new Set<AppOsScope>();
  for (const source of Object.values(view.sources ?? {})) {
    if ("op" in source) {
      const scope = scopeOf(source.op, source.input);
      if (scope) scopes.add(scope);
    }
  }
  const stack: ViewNode[] = [view.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const action of Object.values(node.actions ?? {})) {
      const scope = scopeOf(action.op, action.input);
      if (scope) scopes.add(scope);
    }
    stack.push(...(node.children ?? []));
  }
  return scopes;
}

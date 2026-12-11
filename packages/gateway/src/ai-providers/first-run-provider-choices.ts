import { KEYLESS_OPENCODE_PROVIDER_ID, type CanonicalProviderInstanceDescriptor, type NativeLoginAdoptionRow } from "@matrix-os/contracts";
import { MANAGED_PI_INSTANCE_ID } from "../bots/route-resolver.js";
import type { ChatProviderCatalogService } from "../chat/provider-catalog.js";
import type { RequestPrincipal } from "../request-principal.js";

export async function readFirstRunProviderChoices(getCatalog: ChatProviderCatalogService["getCatalog"], principal: RequestPrincipal, signal: AbortSignal) {
  const [matrix, opencode] = await Promise.all([
    readInstance(getCatalog, principal, signal, MANAGED_PI_INSTANCE_ID, "default"),
    readInstance(getCatalog, principal, signal, "opencode_default", "opencode:big-pickle"),
  ]);
  const matrixAi = matrix?.driverKind === "matrix_pi" && matrix.availability === "available"
    && matrix.connectionState === "ready" && matrix.supports.rootChat
    && matrix.models.some(model => model.availability === "available") ? "ready" as const
    : matrix?.connectionState === "credit_required" ? "credit_required" as const : "unavailable" as const;
  const free = freeStarter(opencode);
  return { matrixAi, ...(free ? { freeStarter: free } : {}) };
}

function freeStarter(instance: CanonicalProviderInstanceDescriptor | undefined) {
  if (instance?.driverKind !== "opencode" || instance.availability !== "available" || !instance.supports.rootChat
    || instance.workspaceRequirement === "project_required" || instance.localObservation?.state !== "not_required") return undefined;
  const selection = instance.defaultSelection;
  if (selection?.instanceId !== instance.id || !selection.model.startsWith(KEYLESS_OPENCODE_PROVIDER_ID + ":")) return undefined;
  const model = instance.models.find(model => model.id === selection.model && model.availability === "available");
  return model && { modelId: model.id, modelLabel: model.displayName };
}


async function readInstance(getCatalog: ChatProviderCatalogService["getCatalog"], principal: RequestPrincipal,
  signal: AbortSignal, instanceId: string, model: string) {
  try {
    const catalog = await getCatalog(principal, { instanceId, model }, { firstRunReadOnly: true, signal });
    if (signal.aborted) return undefined;
    return catalog.instances.find(row => row.id === instanceId);
  } catch (error: unknown) {
    console.warn("[first-run-providers] Catalog unavailable:", error instanceof Error ? error.name : "UnknownError");
    return undefined;
  }
}

export function readFirstRunNativeModels(getCatalog: ChatProviderCatalogService["getCatalog"], principal: RequestPrincipal,
  rows: NativeLoginAdoptionRow[], signal: AbortSignal): Promise<NativeLoginAdoptionRow[]> {
  return Promise.all(rows.map(async row => {
    if (row.state !== "signed_in") return row;
    const driver = row.harness === "claude" ? "claude_code" : "codex";
    const instance = await readInstance(getCatalog, principal, signal, `${driver}_default`, "default");
    if (instance?.driverKind !== driver || instance.availability !== "available" || !instance.supports.rootChat
      || instance.workspaceRequirement === "project_required") return row;
    const selection = instance.defaultSelection;
    if (selection?.instanceId !== instance.id) return row;
    const model = instance.models.find(model => model.id === selection.model && model.availability === "available");
    return model ? { ...row, state: "ready", modelLabel: model.displayName } : row;
  }));
}

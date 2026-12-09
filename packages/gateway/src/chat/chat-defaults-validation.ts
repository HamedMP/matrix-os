import type { CanonicalProviderCatalog, ChatDefaultSelection } from "@matrix-os/contracts";

/**
 * D61: a Chat default must name a route the owner's Provider V3 catalog offers: an instance it lists, one of that
 * instance's models, option ids and values it declares, and interaction and permission modes it supports. Current
 * availability is not required, so a default can point at a runtime that is stopped right now; every host's resolver
 * skips a default that cannot run at the moment.
 */
export function chatDefaultRouteOffered(catalog: CanonicalProviderCatalog, selection: ChatDefaultSelection): boolean {
  const instance = catalog.instances.find((candidate) => candidate.id === selection.instanceId);
  // A bot-only recipe route (no root Chat) is listed but can never start a Chat, so it is never a default.
  if (!instance || !instance.supports.rootChat || !instance.models.some((model) => model.id === selection.model)) return false;
  for (const option of selection.options ?? []) {
    const descriptor = instance.options.find((candidate) => candidate.id === option.id);
    if (!descriptor) return false;
    // Same representation the composers run (canonicalComposerSelectionIsRunnable): native booleans for boolean
    // options, declared string values for enums.
    const allowed = descriptor.kind === "boolean"
      ? typeof option.value === "boolean"
      : typeof option.value === "string" && (descriptor.values ?? []).some((value) => value.value === option.value);
    if (!allowed) return false;
  }
  if (selection.interactionMode !== undefined && !instance.supports.interactionModes.includes(selection.interactionMode)) return false;
  if (selection.permissionMode !== undefined && !instance.supports.permissionModes.includes(selection.permissionMode)) return false;
  return true;
}

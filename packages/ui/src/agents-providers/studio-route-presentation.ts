import type { ProviderAccessSource, ProviderHarnessCatalogEntry, ProviderHarnessInstance, ProviderModelProvider } from "@matrix-os/contracts";
import { capabilityRowStatus } from "./workflow-row-status.js";
import { gatewayChatAvailableMicrousd } from "./utils.js";

/** V3 projects the effective source separately from the owner's saved choice. */
export function studioRoutePresentation(harness: ProviderHarnessInstance, sources: ProviderAccessSource[], providers: ProviderModelProvider[], connection: string, now: number) {
  const effective = sources.find(item => item.id === harness.accessSourceId);
  const saved = sources.find(item => item.id === harness.configuredAccessSourceId);
  const provider = providers.find(item => item.id === harness.route.providerId);
  const invalidNative = harness.harness === "claude" && effective?.kind === "matrix_gateway";
  const unavailable = harness.routeAvailability === "catalog_unavailable" || invalidNative || (!effective && Boolean(harness.configuredAccessSourceId || harness.accessSourceId));
  const activeOperation = ["Installing", "Uninstalling", "Connecting"].includes(connection);
  let status = connection;
  if (!activeOperation && harness.installState === "installed") {
    if (unavailable) status = "Route unavailable";
    else if (harness.configuredEnabled === false) status = "Disabled";
    else if (!effective) status = "Not connected";
    else if (effective.readiness.state === "stale" || (effective.readiness.staleAfter && Date.parse(effective.readiness.staleAfter) <= now)) status = "Status out of date";
    else if (effective.readiness.safeReason === "credit_required") status = "Credit needed";
    else if (effective.readiness.state === "expired" || effective.readiness.state === "auth_required") status = "Needs sign-in";
    else if (harness.enabled && effective.readiness.state === "ready") {
      if (effective.kind !== "matrix_gateway") status = "Ready";
      else {
        const available = gatewayChatAvailableMicrousd(effective, now);
        status = available === null ? "Credit unavailable" : available > 0 ? "Ready" : "No available credit";
      }
    }
  }
  return {
    status,
    paidThrough: effective && !invalidNative ? effective.displayName : saved ? `${saved.displayName} · saved` : undefined,
    model: provider?.models.find(item => item.id === harness.route.modelId)?.displayName ?? harness.route.modelId,
    modelProvider: provider?.displayName ?? harness.route.providerId,
    unavailable: unavailable && status !== "Route unavailable",
  };
}

export function studioCatalogStatus(entry: ProviderHarnessCatalogEntry, operation?: string) {
  if (operation === "Installing" || operation === "Uninstalling") return operation;
  if (!entry.available) return "Unsupported";
  if (entry.runnable) return "Available to add";
  if (entry.safeReason === "runtime_unavailable") return "Runtime unavailable";
  if (entry.safeReason === "setup_required") return "Setup required";
  return capabilityRowStatus(entry.installState, operation);
}

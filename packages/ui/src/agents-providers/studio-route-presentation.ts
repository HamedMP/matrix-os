import { isKeylessNativeHarnessRoute, isSupportedGenericHarnessCredentialRoute, KEYLESS_OPENCODE_PROVIDER_ID, type ProviderAccessSource, type ProviderHarnessCatalogEntry, type ProviderHarnessInstance, type ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { capabilityRowStatus } from "./workflow-row-status.js";
import { gatewayChatAvailableMicrousd, gatewayPolicyAllowsModel } from "./utils.js";

/** V3 projects the effective source separately from the owner's saved choice. */
/**
 * An owner-disabled OpenCode on OpenCode's own free provider whose source isn't listed: its discovery is skipped while
 * it's off (ENG-787), so the saved free route points at nothing until Turn on enables it and the gateway discovers.
 * One rule for the row (Disabled · Free) and the panel (Turn on).
 */
export function isUndiscoveredFreeOpenCode(
  harness: Pick<ProviderHarnessInstance, "harness" | "installState"> & Partial<Pick<ProviderHarnessInstance, "configuredEnabled" | "route">>,
  source: ProviderAccessSource | null | undefined,
): boolean {
  return harness.harness === "opencode" && harness.installState === "installed" && harness.configuredEnabled === false
    && harness.route?.providerId === KEYLESS_OPENCODE_PROVIDER_ID && !source;
}

export function studioRoutePresentation(harness: ProviderHarnessInstance, sources: ProviderAccessSource[], snapshot: ProviderSettingsSnapshot, connection: string, now: number) {
  const effective = sources.find(item => item.id === harness.accessSourceId);
  const saved = sources.find(item => item.id === harness.configuredAccessSourceId);
  const provider = snapshot.modelProviders.find(item => item.id === harness.route.providerId);
  const invalidEffective = effective?.kind === "matrix_gateway" && (harness.harness === "claude"
    || !isSupportedGenericHarnessCredentialRoute(harness, effective, snapshot));
  const model = provider?.models.find(item => item.id === harness.route.modelId);
  const disallowed = effective?.kind === "matrix_gateway" && (!model?.enabled
    || !effective.eligibleModelIds.includes(harness.route.modelId)
    || !gatewayPolicyAllowsModel(snapshot.gatewayPolicy, harness.route.modelId));
  const unavailable = disallowed || harness.routeAvailability === "catalog_unavailable" || invalidEffective || (!effective && Boolean(harness.configuredAccessSourceId || harness.accessSourceId));
  const activeOperation = ["Installing", "Uninstalling", "Connecting"].includes(connection);
  // Owner-disabled: its catalog and sources aren't discovered by design (ENG-787), so the saved route is presented
  // from what it says (lead #14d): OpenCode's own free provider is free, the model gets a readable label, and the row
  // reads Disabled alone. Readiness is never claimed from this; Turn on runs discovery.
  // Only where discovery is skipped while off (OpenCode, ENG-787): another harness's unavailable route is a real failure.
  const off = harness.installState === "installed" && harness.configuredEnabled === false && harness.harness === "opencode";
  // OpenCode's free models need no sign-in and carry no funding claim (fid-harness fb89990cf3).
  const keyless = isKeylessNativeHarnessRoute(harness, effective)
    || isUndiscoveredFreeOpenCode(harness, effective);
  let status = connection;
  if (!activeOperation && harness.installState === "installed") {
    if (keyless && !unavailable && harness.configuredEnabled !== false) status = "Ready";
    // Off reads Disabled whatever the route: while OpenCode is off its discovery is skipped (ENG-787), so its saved
    // source can be missing, and Turn on (which runs discovery) is the next step either way.
    else if (harness.configuredEnabled === false) status = "Disabled";
    else if (unavailable) {
      status = "Route unavailable";
      if (!effective && harness.harness !== "claude" && harness.routeAvailability !== "catalog_unavailable"
        && saved?.kind === "matrix_gateway" && saved.providerId === harness.route.providerId
        && isSupportedGenericHarnessCredentialRoute({...harness, accessSourceId: saved.id}, saved, snapshot)
        && saved.eligibleModelIds.includes(harness.route.modelId) && saved.readiness.checkedAt
        && Date.parse(saved.readiness.checkedAt) <= now && Date.parse(saved.readiness.staleAfter ?? "") > now) {
        switch (saved.readiness.safeReason) {
          case "credit_required": status = "Credit needed"; break;
          case "credit_reserved": status = "Credit reserved"; break;
          case "budget_exceeded": status = "Monthly budget reached"; break;
        }
      }
    }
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
  const paidThrough = effective && !invalidEffective ? effective.displayName : saved ? `${saved.displayName} · saved` : undefined;
  return {
    status,
    paidThrough,
    loginHere: harness.installState !== "installed" ? undefined
      : keyless ? "Free · no sign-in needed"
      : loginHere(harness, effective && !invalidEffective ? effective : undefined, paidThrough),
    signIn: harness.installState === "installed" && (status === "Not connected" || status === "Needs sign-in"),
    model: model?.displayName ?? (off ? savedModelLabel(harness.route.modelId) : harness.route.modelId),
    modelProvider: provider?.displayName ?? (off && harness.route.providerId === KEYLESS_OPENCODE_PROVIDER_ID ? "OpenCode" : harness.route.providerId),
    unavailable: unavailable && !off && status !== "Route unavailable",
  };
}

/** A saved model id's readable label when its catalog isn't loaded (owner-disabled): 'opencode:big-pickle' -> 'Big Pickle'. */
function savedModelLabel(modelId: string): string {
  const bare = modelId.slice(Math.max(modelId.lastIndexOf(":"), modelId.lastIndexOf("/")) + 1);
  const words = bare.split(/[-_]+/).filter(Boolean);
  return words.length ? words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ") : modelId;
}

export function studioCatalogStatus(entry: ProviderHarnessCatalogEntry, operation?: string) {
  if (operation === "Installing" || operation === "Uninstalling" || operation === "Connecting") return operation;
  if (!entry.available) return "Unsupported";
  if (entry.runnable) return "Available to add";
  if (entry.safeReason === "runtime_unavailable") return "Runtime unavailable";
  if (entry.safeReason === "setup_required") return "Setup required";
  return capabilityRowStatus(entry.installState, operation);
}

/**
 * Figma 93.6 "Login here": what this computer is signed in with. Matrix-funded routes name Matrix AI; an owner login
 * reads "Signed in here · <account>". Token sharing waits on WS-15 provenance and is never inferred.
 */
function loginHere(harness: ProviderHarnessInstance, effective: ProviderAccessSource | undefined, paidThrough: string | undefined): string {
  if (!effective) return paidThrough ?? "Not signed in";
  if (effective.kind === "matrix_gateway") return effective.displayName;
  if (effective.readiness.state === "expired" || effective.readiness.state === "auth_required") return "Sign-in expired";
  // Only a ready source on a harness that reports its own sign-in is "signed in here"; anything else says so plainly.
  const signedIn = effective.readiness.state === "ready" && (effective.kind === "harness_profile" || harness.authState === "authenticated");
  return signedIn ? `Signed in here · ${effective.displayName}` : "Not signed in";
}

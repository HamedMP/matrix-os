import { isLocallyObservedNativeHarnessRoute, isLocallyObservedPiOwnerKeyRoute, isSupportedGenericHarnessCredentialRoute,
  type ProviderAccessSource, type ProviderHarnessInstance, type ProviderSettingsSnapshot } from "@matrix-os/contracts";

type Target = { source: ProviderAccessSource; model: ProviderSettingsSnapshot["modelProviders"][number]["models"][number] };

/** Selection binding is independent of the short-lived observation permitting an attempt. */
export function ownAccountTargets(snapshot: ProviderSettingsSnapshot, harness: ProviderHarnessInstance, fresh = true): Target[] {
  return snapshot.accessSources.flatMap((source) => {
    if (source.kind === "matrix_gateway") return [];
    const provider = snapshot.modelProviders.find((candidate) => candidate.id === source.providerId);
    return provider?.models.filter((model) => {
      const selected = { ...harness, accessSourceId: source.id,
        route: { kind: "configurable" as const, providerId: source.providerId, modelId: model.id } };
      return model.enabled && source.eligibleModelIds.includes(model.id)
        && isSupportedGenericHarnessCredentialRoute(selected, source)
        && (!fresh || source.readiness.state === "ready" || isLocallyObservedNativeHarnessRoute(selected, source)
          // WS-15 562623de74: Pi on the owner's key saved on this computer (fresh observation = permission to try).
          || isLocallyObservedPiOwnerKeyRoute({ ...selected, selectedAccountId: source.accountId }, source));
    }).map((model) => ({ source, model })) ?? [];
  });
}

/** A target offered only on a fresh local observation of the owner's saved key: not checked, never 'Ready'. */
export function isUncheckedSavedKeyTarget(target: Target | undefined, harness: ProviderHarnessInstance): boolean {
  if (!target || target.source.readiness.state === "ready") return false;
  return isLocallyObservedPiOwnerKeyRoute({ ...harness, accessSourceId: target.source.id, selectedAccountId: target.source.accountId,
    route: { kind: "configurable", providerId: target.source.providerId, modelId: target.model.id } }, target.source);
}

export function preferredOwnAccountTarget(targets: Target[], harness: ProviderHarnessInstance): Target | undefined {
  return targets.find(({ source, model }) => source.id === harness.accessSourceId && model.id === harness.route.modelId)
    ?? targets.find(({ model }) => model.id === harness.route.modelId) ?? targets[0];
}

import type { AiProviderSnapshotV3, ProviderSettingsSnapshot } from "@matrix-os/contracts";

/**
 * Older Electron, shell, and mobile clients parse harness enums strictly, so
 * Antigravity records reach only clients that send `includeAntigravity=true`.
 */
export function withoutAntigravitySettings(snapshot: ProviderSettingsSnapshot): ProviderSettingsSnapshot {
  return {
    ...snapshot,
    ...(snapshot.configurationHarnessKinds
      ? { configurationHarnessKinds: snapshot.configurationHarnessKinds.filter((kind) => kind !== "antigravity") } : {}),
    harnesses: snapshot.harnesses.filter((harness) => harness.harness !== "antigravity"),
    accessSources: snapshot.accessSources.filter((source) => source.harness !== "antigravity"),
    modelProviders: snapshot.modelProviders.filter((provider) => provider.id !== "antigravity"),
  };
}

export function withoutAntigravityNativeCatalog(
  catalog: NonNullable<AiProviderSnapshotV3["nativeHarnessCatalog"]>,
): NonNullable<AiProviderSnapshotV3["nativeHarnessCatalog"]> {
  return {
    profiles: catalog.profiles.filter((profile) => profile.harness !== "antigravity"),
    failures: catalog.failures.filter((failure) => failure !== "antigravity"),
  };
}

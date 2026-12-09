import type {
  CommandDefinition, FeatureRegistration, NewTabAction, RightPanelDefinition, SessionSource, StatusItemDefinition, SurfaceDefinition,
} from "./feature";

export interface RailItem { featureId: string; label: string; icon: NonNullable<FeatureRegistration["rail"]>["icon"]; order: number; position: "top" | "bottom"; pinnedByDefault?: boolean; useBadge?: () => boolean }

export interface Registry {
  features: readonly FeatureRegistration[];
  rail: readonly RailItem[];
  surfaces: ReadonlyMap<string, SurfaceDefinition & { featureId: string }>;
  commands: readonly (CommandDefinition & { featureId: string })[];
  sessionSources: readonly SessionSource[];
  statusItems: readonly StatusItemDefinition[];
  rightPanels: readonly RightPanelDefinition[];
  newTab: readonly NewTabAction[];
  overlays: readonly NonNullable<FeatureRegistration["overlays"]>[number][];
  /** Registration mistakes; the later duplicate is skipped and the shell logs these. */
  problems: readonly string[];
}

const FEATURE_PATH = /\/features\/([a-z0-9-]+)\/index\.tsx?$/;

/** Builds the shell registry from `import.meta.glob('../features/*\/index.ts', { eager: true })`. Pure, so it is unit-tested. */
export function buildRegistry(modules: Record<string, unknown>): Registry {
  const problems: string[] = [];
  const features: FeatureRegistration[] = [];
  for (const path of Object.keys(modules).sort()) {
    const folder = FEATURE_PATH.exec(path)?.[1];
    const feature = (modules[path] as { default?: FeatureRegistration } | undefined)?.default;
    if (!folder) { problems.push(`${path}: not a features/<id>/index.ts module`); continue; }
    if (!feature || typeof feature !== "object") { problems.push(`${folder}: index.ts has no default defineFeature(...) export`); continue; }
    if (feature.id !== folder) { problems.push(`${folder}: id "${feature.id}" must equal the folder name`); continue; }
    features.push(feature);
  }

  const rail: RailItem[] = [];
  const surfaces = new Map<string, SurfaceDefinition & { featureId: string }>();
  const commands: (CommandDefinition & { featureId: string })[] = [];
  const commandIds = new Set<string>();
  const keyOwners = new Map<string, string>();
  const sessionSources: SessionSource[] = [];
  const statusItems: StatusItemDefinition[] = [];
  const rightPanels: RightPanelDefinition[] = [];
  const newTab: NewTabAction[] = [];
  const overlays: NonNullable<FeatureRegistration["overlays"]>[number][] = [];

  for (const feature of features) {
    if (feature.rail) {
      rail.push({ featureId: feature.id, label: feature.rail.label, icon: feature.rail.icon, order: feature.rail.order, position: feature.rail.position ?? "top", ...(feature.rail.pinnedByDefault === false ? { pinnedByDefault: false } : {}), ...(feature.rail.useBadge ? { useBadge: feature.rail.useBadge } : {}) });
    }
    for (const [kind, surface] of Object.entries(feature.surfaces ?? {})) {
      const owner = surfaces.get(kind);
      if (owner) { problems.push(`${feature.id}: surface kind "${kind}" is already registered by ${owner.featureId}`); continue; }
      surfaces.set(kind, { ...surface, featureId: feature.id });
    }
    for (const command of feature.commands ?? []) {
      if (commandIds.has(command.id)) { problems.push(`${feature.id}: command "${command.id}" is already registered`); continue; }
      const keys = command.keys?.toLowerCase();
      if (keys && keyOwners.has(keys)) { problems.push(`${feature.id}: keys "${keys}" of ${command.id} already bound to ${keyOwners.get(keys)}`); continue; }
      commandIds.add(command.id);
      if (keys) keyOwners.set(keys, command.id);
      commands.push({ ...command, featureId: feature.id });
    }
    if (feature.sessions) sessionSources.push(feature.sessions);
    statusItems.push(...(feature.statusItems ?? []));
    rightPanels.push(...(feature.rightPanels ?? []));
    newTab.push(...(feature.newTab ?? []));
    overlays.push(...(feature.overlays ?? []));
  }

  rail.sort((a, b) => a.order - b.order || a.featureId.localeCompare(b.featureId));
  statusItems.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  newTab.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  return { features, rail, surfaces, commands, sessionSources, statusItems, rightPanels, newTab, overlays, problems };
}

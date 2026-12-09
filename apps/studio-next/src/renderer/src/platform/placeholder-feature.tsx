import { FeaturePlaceholder, PlaceholderSidebar } from "@/ui/placeholder";
import { defineFeature, type FeatureRegistration, type Glyph } from "./feature";

/**
 * SCAFFOLD: a rail destination that exists in Figma but is not built yet. Journey agents
 * replace their folder's index.ts with a real `defineFeature({...})` and stop using this.
 */
export function placeholderDestination(input: {
  id: string;
  label: string;
  icon: Glyph;
  order: number;
  frames: string;
  position?: "top" | "bottom";
  useBadge?: () => boolean;
}): FeatureRegistration {
  return defineFeature({
    id: input.id,
    rail: { label: input.label, icon: input.icon, order: input.order, ...(input.position ? { position: input.position } : {}), ...(input.useBadge ? { useBadge: input.useBadge } : {}) },
    sidebar: () => <PlaceholderSidebar title={input.label} />,
    home: () => <FeaturePlaceholder title={input.label} icon={input.icon} frames={input.frames} />,
  });
}

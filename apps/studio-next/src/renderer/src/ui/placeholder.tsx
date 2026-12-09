import type { Glyph } from "@/platform/feature";
import { GlyphIcon } from "./icons";
import { InfoTip } from "./controls";

/**
 * SCAFFOLD PLACEHOLDER: a destination or surface whose journey agent has not built it yet.
 * Clearly marked so nobody mistakes it for the design. Replace it, don't style it.
 */
export function FeaturePlaceholder({ title, icon, frames }: { title: string; icon: Glyph; frames: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-surface-base">
      <div className="flex size-10 items-center justify-center rounded-[20px] bg-surface-hover text-text-primary">
        <GlyphIcon glyph={icon} size={18} />
      </div>
      <div className="flex items-center gap-1">
        <span className="type-body-strong text-text-primary">{title}</span>
        <InfoTip>{`Not built yet. Figma: ${frames}.`}</InfoTip>
      </div>
      <span className="type-caption rounded-[4px] bg-tint-needs-you px-1.5 py-0.5 text-tint-text-needs-you">Placeholder</span>
    </div>
  );
}

/** Sidebar for a placeholder destination: its title and nothing else. */
export function PlaceholderSidebar({ title }: { title: string }) {
  return (
    <div className="flex h-7 items-center px-4 pt-0.5">
      <span className="type-small-medium text-text-muted">{title}</span>
    </div>
  );
}

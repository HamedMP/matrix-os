import type { MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";
import { regionOptionModels } from "./plan-presentation.js";

export interface RegionPickerProps {
  selected: MatrixHostedBillingRegionSlug;
  onSelect(region: MatrixHostedBillingRegionSlug): void;
  /** Finished probe results only (at most 3 probes, 2 s each); a missing region shows no number. */
  latencies?: Partial<Record<MatrixHostedBillingRegionSlug, number>>;
  /** Regions the owner may not pick here. */
  allowed?: readonly MatrixHostedBillingRegionSlug[];
}

/** L4.1 region choice (Figma 3183:123715). */
export function RegionPicker({ selected, onSelect, latencies, allowed }: RegionPickerProps) {
  const allowedSet = allowed ? new Set(allowed) : null;
  const options = regionOptionModels(latencies).filter((option) => !allowedSet || allowedSet.has(option.slug));
  const tabStop = Math.max(0, options.findIndex((option) => option.slug === selected));
  return (
    <div className="mx-region-picker" role="radiogroup" aria-label="Region">
      {options.map((option, index) => (
        <button
          key={option.slug}
          type="button"
          role="radio"
          aria-checked={option.slug === selected}
          tabIndex={index === tabStop ? 0 : -1}
          className="mx-region-option"
          data-selected={option.slug === selected ? "true" : undefined}
          onClick={() => onSelect(option.slug)}
          onKeyDown={(event) => {
            const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
            const backward = event.key === "ArrowLeft" || event.key === "ArrowUp";
            if (!forward && !backward) return;
            event.preventDefault();
            const next = (index + (forward ? 1 : -1) + options.length) % options.length;
            const radio = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next];
            radio?.focus();
            radio?.click();
          }}
        >
          <span className="mx-region-option__title">{option.title}</span>
          <span className="mx-region-option__detail">{option.detail}</span>
        </button>
      ))}
    </div>
  );
}

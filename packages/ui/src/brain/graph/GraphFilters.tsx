import type { BrainGraphNodeType } from "@matrix-os/contracts/brain";
import { GRAPH_TYPE_LABELS, GRAPH_TYPE_VARS, GRAPH_TYPES } from "./graph-model.js";

export interface GraphFilterState {
  types: readonly BrainGraphNodeType[];
  depth: number;
  orphans: boolean;
}

interface GraphFiltersProps {
  value: GraphFilterState;
  counts: Partial<Record<BrainGraphNodeType, number>>;
  /** Depth applies to the local graph only. */
  local: boolean;
  onChange(next: GraphFilterState): void;
}

/** The "Show" panel (Figma A2): type toggles with true counts, depth 1–3, orphans. */
export function GraphFilters({ value, counts, local, onChange }: GraphFiltersProps) {
  const toggleType = (type: BrainGraphNodeType) => {
    const on = value.types.includes(type);
    const types = on ? value.types.filter((entry) => entry !== type) : [...value.types, type];
    if (types.length > 0) onChange({ ...value, types });
  };
  return (
    <div className="mxb-graph-filters" role="group" aria-label="Graph filters">
      <div className="mxb-graph-filters__label">Show</div>
      {GRAPH_TYPES.map((type) => (
        <label key={type} className="mxb-graph-filters__row">
          <input type="checkbox" checked={value.types.includes(type)} onChange={() => toggleType(type)} />
          <span className="mxb-graph-filters__dot" style={{ background: `var(${GRAPH_TYPE_VARS[type]})` }} aria-hidden="true" />
          <span className="mxb-graph-filters__name">{GRAPH_TYPE_LABELS[type]}</span>
          <span className="mxb-graph-filters__count">{counts[type] ?? 0}</span>
        </label>
      ))}
      <div className="mxb-graph-filters__row mxb-graph-filters__row--static">
        <span className="mxb-graph-filters__name">Depth</span>
        <span className="mxb-graph-filters__stepper">
          <button type="button" aria-label="Less depth" disabled={!local || value.depth <= 1} onClick={() => onChange({ ...value, depth: value.depth - 1 })}>−</button>
          <span aria-live="polite">{value.depth}</span>
          <button type="button" aria-label="More depth" disabled={!local || value.depth >= 3} onClick={() => onChange({ ...value, depth: value.depth + 1 })}>+</button>
        </span>
      </div>
      <label className="mxb-graph-filters__row">
        <span className="mxb-graph-filters__name">Show orphans</span>
        <input type="checkbox" role="switch" checked={value.orphans} onChange={() => onChange({ ...value, orphans: !value.orphans })} />
      </label>
    </div>
  );
}

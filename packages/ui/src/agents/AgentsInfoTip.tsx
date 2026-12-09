import { Info } from "lucide-react";
import { Tooltip } from "../Tooltip.js";
import { muted } from "./agent-styles.js";

export function AgentsInfoTip({ text }: { text: string }) {
  return <Tooltip tone="studio" content={text}>
    <button type="button" aria-label={text} className="inline-flex items-center rounded p-1" style={muted}>
      <Info aria-hidden="true" size={14} />
    </button>
  </Tooltip>;
}

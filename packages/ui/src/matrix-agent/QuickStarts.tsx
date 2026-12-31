"use client";

import { MATRIX_AGENT_QUICK_STARTS } from "./quick-starts.js";


export function QuickStarts({ onPick }: { onPick: (prompt: string) => void }) {
  return <div className="matrix-agent-quickstarts" role="group" aria-label="Quick starts">
    {MATRIX_AGENT_QUICK_STARTS.map(({ id, label, prompt, icon: Icon, tone }) => (
      <button key={id} type="button" className="matrix-agent-quickstart" onClick={() => onPick(prompt)}>
        <span aria-hidden="true" className="matrix-agent-quickstart-icon" style={{ background: tone }}><Icon size={14} /></span>
        {label}
      </button>
    ))}
  </div>;
}

import type { ReadinessCheck } from "@matrix-os/contracts/compute-nodes";
import { Pill } from "../studio/primitives/Pill";
import { READINESS_TITLES, readinessPill } from "./compute-model.js";

/** The five readiness checks (Figma 87.2), shared by pairing and a paired computer's detail. */
export function ReadinessChecklist({ checks }: { checks: readonly ReadinessCheck[] }) {
  return (
    <ol className="cx-checklist" aria-label="Readiness checks">
      {checks.map((check, index) => {
        const pill = readinessPill(check.state);
        return (
          <li key={check.id} className="cx-row-card">
            <div><span className="cx-card-title">{index + 1}. {READINESS_TITLES[check.id]}</span>{check.detail ? <span className="cx-meta">{check.detail}</span> : null}</div>
            <Pill tone={pill.tone}>{pill.label}</Pill>
          </li>
        );
      })}
    </ol>
  );
}

import { Download, ListChecks, Mic, Monitor } from "lucide-react";
import type { DiscoveryView } from "@matrix-os/contracts/discovery";

export type FirstDiscoveryPath = "interviews" | "questionnaire" | "capture" | "import";

/** Where each first-run path lands once its program exists. */
export const FIRST_DISCOVERY_DESTINATION: Record<FirstDiscoveryPath, DiscoveryView> = {
  interviews: "interviews",
  questionnaire: "questionnaires",
  capture: "captures",
  import: "sops",
};

/**
 * 78.34 First discovery: three paths plus import. A path is offered only where it has a
 * destination: capture needs Matrix Desktop, and import waits for the event-log import layer.
 */
export function FirstDiscovery({ onChoose, captureAvailable, importAvailable = false }: { onChoose: (path: FirstDiscoveryPath) => void; captureAvailable: boolean; importAvailable?: boolean }) {
  return (
    <div className="mdisc-first">
      <span className="mdisc-avatar mdisc-avatar-hero" aria-hidden="true">T</span>
      <h2>Find the work worth automating</h2>
      <p className="mdisc-lede">Rabbits ask your team how things are done, watch a task once, and read your logs. You get a map, ranked ideas and the evidence behind them.</p>
      <div className="mdisc-paths">
        <article className="mdisc-path">
          <Mic size={16} aria-hidden="true" />
          <h3>Interview the team</h3>
          <p>Tully talks to each person for 15 minutes.</p>
          <button type="button" className="mdisc-button" onClick={() => onChoose("interviews")}>Plan interviews</button>
        </article>
        <article className="mdisc-path">
          <ListChecks size={16} aria-hidden="true" />
          <h3>Send a questionnaire</h3>
          <p>Quick numbers from many people.</p>
          <button type="button" className="mdisc-button" onClick={() => onChoose("questionnaire")}>Start from a template</button>
        </article>
        <article className="mdisc-path">
          <Monitor size={16} aria-hidden="true" />
          <h3>Watch a task</h3>
          <p>{captureAvailable ? "Record one real task, get the steps." : "Open Matrix Desktop to do this."}</p>
          {captureAvailable ? <button type="button" className="mdisc-button" onClick={() => onChoose("capture")}>Request a capture</button> : null}
        </article>
      </div>
      {importAvailable ? (
        <p className="mdisc-import">
          <span className="mdisc-muted">Already have SOPs or an ERP?</span>
          <button type="button" className="mdisc-link" onClick={() => onChoose("import")}><Download size={14} aria-hidden="true" /> Import them</button>
        </p>
      ) : null}
    </div>
  );
}

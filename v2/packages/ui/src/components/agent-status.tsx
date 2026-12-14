import { X } from "lucide-react";

import type { Status } from "./status";

const spinner = new URL("../assets/harnesses/marks/spinner.svg", import.meta.url).href;

const labels: Record<Status, string> = {
  working: "Working",
  "needs-you": "Needs you",
  done: "Done",
  failed: "Failed",
  idle: "Idle",
};

const glyphs = {
  working: (
    <span
      aria-hidden="true"
      data-agent-working-mark=""
      className="size-3 bg-current text-status-needs-you mask-contain mask-center mask-no-repeat motion-safe:animate-spin"
      style={{ maskImage: `url("${spinner}")`, animationDuration: "900ms" }}
    />
  ),
  "needs-you": (
    <span className="grid size-3.5 place-items-center rounded-sm bg-status-needs-you-tint text-caption font-bold text-status-needs-you-text">
      !
    </span>
  ),
  done: <span className="size-1.75 rounded-full bg-status-done" />,
  failed: <X className="size-3.5 text-status-failed-text" strokeWidth={2.5} />,
  idle: <span className="size-1.75 rounded-full border border-status-idle" />,
};

export const AgentStatus = ({ status }: { readonly status: Status }) => (
  <span
    role="img"
    aria-label={labels[status]}
    title={labels[status]}
    data-slot="agent-status"
    className="inline-grid size-3.5 shrink-0 place-items-center"
  >
    {glyphs[status]}
  </span>
);

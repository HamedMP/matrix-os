import type { CSSProperties } from "react";
import type { RabbitStatus } from "@matrix-os/contracts/rabbits";
import { RABBIT_STATE_LABEL, rabbitStatusDetail } from "./rabbit-format.js";
import { rabbitStatusTone } from "./rabbit-presentation.js";

export function RabbitStatePill({ status, now }: { status: RabbitStatus; now: Date }) {
  const tone = rabbitStatusTone(status.state);
  const detail = rabbitStatusDetail(status, now);
  return (
    <span className="matrix-rabbit-pill" data-state={status.state} title={detail ?? undefined}
      style={tone ? ({ "--rabbit-tone": tone } as CSSProperties) : undefined}>
      {RABBIT_STATE_LABEL[status.state]}
    </span>
  );
}

export function RabbitStatusDot({ status }: { status: RabbitStatus }) {
  const tone = rabbitStatusTone(status.state);
  if (!tone) return null;
  return <span className="matrix-rabbit-dot" aria-hidden="true" style={{ "--rabbit-tone": tone } as CSSProperties} />;
}

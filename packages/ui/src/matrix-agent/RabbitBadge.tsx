"use client";

import { useMatrixAgent } from "./matrix-agent-store.js";

const MAX_BADGE = 9;

/** The needs-you count on the minimized rabbit (18.5 badge 3084:32614). Absent, never "0", when nothing needs you. */
export function RabbitBadge() {
  const count = useMatrixAgent((snapshot) => snapshot.attention.needsCount);
  if (count <= 0) return null;
  return <span aria-hidden="true" data-testid="rabbit-badge" className="matrix-agent-badge">{count > MAX_BADGE ? `${MAX_BADGE}+` : count}</span>;
}

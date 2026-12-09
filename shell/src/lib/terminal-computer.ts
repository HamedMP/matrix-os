import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";

/** A computer's canonical session route: `/vm/<handle>` (primary) or `/vm/<handle>?runtime=<slot>`. */
function parseComputerGateway(gateway: string): { handle: string; slot: string } | null {
  const match = gateway.match(/^\/vm\/([^/?#]+)(?:\?runtime=([^&#]+))?$/);
  if (!match) return null;
  const handle = MatrixComputerHandleSchema.safeParse(match[1]);
  const slot = match[2] ?? "primary";
  if (!handle.success || !MatrixComputerRuntimeSlotSchema.safeParse(slot).success) return null;
  // The primary computer has no runtime query; `?runtime=primary` is not its canonical route.
  if (match[2] === "primary") return null;
  return { handle: handle.data, slot };
}

/** This document's computer from its explicit `/vm/<handle>` route and `runtime` query; null at the root. */
function documentComputer(): { handle: string; slot: string } | null {
  const match = window.location.pathname.match(/^\/vm\/([^/?#]+)(?:\/|$)/);
  if (!match) return null;
  return { handle: match[1]!, slot: new URLSearchParams(window.location.search).get("runtime") ?? "primary" };
}

/**
 * True when `gateway` names the computer this document talks to. A root document (no `/vm/` route) cannot
 * prove which computer the cookie routes to, so it never matches an explicit gateway.
 */
export function gatewayIsThisComputer(gateway: string): boolean {
  const target = parseComputerGateway(gateway);
  const current = documentComputer();
  return target !== null && current !== null && target.handle === current.handle && target.slot === current.slot;
}

import type { Context } from "hono";
import { hasVerifiedRuntimeBearer } from "../../request-principal.js";
import { isDirectLoopbackCaller } from "../../terminal-agent/local-token.js";

/**
 * A call from one of this machine's own terminals (the local terminal token over loopback).
 * Such a caller is an agent in a pane, never the person: it must name its pane (`caller`),
 * so it can only act as itself and under its own parent.
 */
export function isTerminalTokenRequest(c: Context): boolean {
  const remoteAddress = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  return isDirectLoopbackCaller(remoteAddress, (name) => c.req.header(name)) && hasVerifiedRuntimeBearer(c);
}

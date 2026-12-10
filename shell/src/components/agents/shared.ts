import type { AgentsTransport } from "@matrix-os/ui/agents";
import type { Computer } from "@matrix-os/client";
import { createAgentsClient, createSharedAgentsInbox, type AgentsInboxComputer } from "@matrix-os/ui/agents";
import { createInventoryAgentsSource, listInventory } from "@matrix-os/ui/studio";
import { readShellChatNavigation } from "@/lib/canonical-chat-client";
import { currentDocumentSlot } from "@/lib/agent-terminal-open";
import { getGatewayUrl } from "@/lib/gateway";
import { getShellMatrixClient, webAgentsSocketFor } from "@/lib/matrix-client";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import { capturePostHogEvent } from "@/lib/posthog-client";

function withChatNavigation(transport: AgentsTransport, lifetime?: AbortSignal): AgentsTransport {
  return { ...transport, chatNavigation: signal =>
    readShellChatNavigation(transport.request, lifetime ? AbortSignal.any([signal, lifetime]) : signal) };
}

/** This document's computer: served until the inventory arrives, and kept if it cannot be read. */
function currentComputer(): AgentsInboxComputer[] {
  return [{
    computerId: typeof window === "undefined" ? "primary" : currentDocumentSlot(),
    name: "This computer",
    client: createAgentsClient(withChatNavigation({
      request: (path, init) => fetch(`${getGatewayUrl()}${path}`, { ...init, credentials: "include", signal: init.signal ?? AbortSignal.timeout(10_000) }),
      socketUrl: (path) => buildAuthenticatedWebSocketUrl(path),
    })),
  }];
}

/** A gateway path on the row's own session route (`/vm/<handle>[?runtime=<slot>]`), keeping both queries. */
export function rowGatewayUrl(gatewayPath: string, path: string): string {
  const url = new URL(gatewayPath, window.location.origin);
  const target = new URL(path, window.location.origin);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${target.pathname}`;
  for (const [key, value] of target.searchParams) url.searchParams.set(key, value);
  return url.href;
}

/** The Web surfaces' one Agents inbox: rail dot, Agents window and toasts read it. */
export const webAgentsInbox = createSharedAgentsInbox(currentComputer, {
  analytics: { surface: "web", capture: (event, properties) => capturePostHogEvent(event, properties) },
});

/**
 * D63: one inbox computer per authorized inventory row. Each row reads, retries and launches through
 * `client.computer(slot)` and streams through WS-2's row-bound socket, which authenticates on that gateway.
 */
export const webAgentsSource = createInventoryAgentsSource<Computer>(webAgentsInbox, {
  fallback: currentComputer,
  list: (signal) => listInventory((input, options) => getShellMatrixClient().computers.list(input, options), signal),
  bind: (row, signal) => ({
    computerId: row.runtimeSlot,
    name: row.label,
    client: createAgentsClient(
      withChatNavigation({
        request: (path, init) => fetch(rowGatewayUrl(row.gatewayPath, path), { ...init, credentials: "include", signal: init.signal ?? AbortSignal.timeout(10_000) }),
        socketUrl: webAgentsSocketFor(row, signal),
      }, signal),
      getShellMatrixClient().computer(row.runtimeSlot),
    ),
  }),
});

// One owner per document: a sign-out reloads the page, so the inventory is listed once.
if (typeof window !== "undefined") webAgentsSource.refresh();

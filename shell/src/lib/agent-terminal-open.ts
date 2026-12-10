import { CanonicalChatIdSchema, MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { isCanonicalShellSessionId } from "@/components/terminal/terminal-session-id";
import { openTerminalSession } from "./terminal-session-open";

const HANDOFF_PARAM = "openTerminal";
const HANDOFF_SLOT_PARAM = "openTerminalSlot";
// The current-computer placeholders some adapters still send.
const CURRENT = new Set(["this", "current"]);

export interface WebAgentTerminalDeps {
  computers: { get(slot: string): Promise<{ gatewayPath: string; runtimeSlot?: string; handle?: string }> };
  navigate: (url: string) => void;
  /** This document's runtime slot. */
  currentSlot: string;
  onError?: () => void;
}

/** The platform's canonical session route for a computer (the contract's MatrixComputer rule). */
function canonicalGatewayPath(handle: string, slot: string): string {
  return slot === "primary" ? `/vm/${handle}` : `/vm/${handle}?runtime=${slot}`;
}

/** This document's runtime slot: the `runtime` query, else the primary computer. */
export function currentDocumentSlot(): string {
  return new URLSearchParams(window.location.search).get("runtime") ?? "primary";
}

/**
 * Opens an Agents row's terminal on the row's computer (D63, Web). This computer: the existing open event.
 * Another computer: its inventory record must be for the requested slot with that slot's canonical gateway
 * path; then navigate there with a terminal handoff that names the slot it is for. A lookup that settles after
 * the person moved to another page is dropped. It never dispatches another computer's ids on this document.
 */
export async function openWebAgentTerminal(target: { workspaceId: string; tabId: string }, computerId: string | undefined, deps: WebAgentTerminalDeps): Promise<void> {
  const sessionId = `${target.workspaceId}:${target.tabId}`;
  if (!computerId || CURRENT.has(computerId) || computerId === deps.currentSlot) {
    openTerminalSession(sessionId);
    return;
  }
  if (!MatrixComputerRuntimeSlotSchema.safeParse(computerId).success || !isCanonicalShellSessionId(sessionId)) {
    deps.onError?.();
    return;
  }
  await navigateToAgentComputer(computerId, deps, HANDOFF_PARAM, HANDOFF_SLOT_PARAM, sessionId);
}

const CHAT_PARAM = "openAgentChat";
const CHAT_SLOT = "openAgentChatSlot";

export async function openWebAgentChat(chatId: string, computerId: string, deps: WebAgentTerminalDeps, open: (id: string) => void): Promise<void> {
  if (!CanonicalChatIdSchema.safeParse(chatId).success || !MatrixComputerRuntimeSlotSchema.safeParse(computerId).success) {
    deps.onError?.();
    return;
  }
  if (computerId === deps.currentSlot) open(chatId);
  else await navigateToAgentComputer(computerId, deps, CHAT_PARAM, CHAT_SLOT, chatId);
}

async function navigateToAgentComputer(computerId: string, deps: WebAgentTerminalDeps, param: string, slotParam: string, id: string): Promise<void> {
  const source = window.location.href;
  let record: Awaited<ReturnType<WebAgentTerminalDeps["computers"]["get"]>>;
  try {
    record = await deps.computers.get(computerId);
  } catch (error: unknown) {
    console.warn("[agents] computer lookup failed:", error instanceof Error ? error.name : "UnknownError");
    if (window.location.href === source) deps.onError?.();
    return;
  }
  if (window.location.href !== source) return;
  const handle = MatrixComputerHandleSchema.safeParse(record.handle ?? record.gatewayPath.match(/^\/vm\/([^/?#]+)/)?.[1]);
  if (record.runtimeSlot !== computerId || !handle.success || record.gatewayPath !== canonicalGatewayPath(handle.data, computerId)) {
    deps.onError?.();
    return;
  }
  const url = new URL(record.gatewayPath, window.location.origin);
  url.searchParams.set(param, id);
  url.searchParams.set(slotParam, computerId);
  deps.navigate(`${url.pathname}${url.search}`);
}

/**
 * On arrival: open a valid terminal handoff once, only on the computer it names, and remove it from the URL
 * (an invalid or misdirected one is only removed).
 */
export function consumeAgentTerminalHandoff(): void {
  const id = consumeHandoff(HANDOFF_PARAM, HANDOFF_SLOT_PARAM);
  if (id && isCanonicalShellSessionId(id)) openTerminalSession(id);
}

export function consumeAgentChatHandoff(open: (id: string) => void): void {
  const id = CanonicalChatIdSchema.safeParse(consumeHandoff(CHAT_PARAM, CHAT_SLOT));
  if (id.success) open(id.data);
}

function consumeHandoff(param: string, slotParam: string): string | null {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  const ids = url.searchParams.getAll(param);
  const slots = url.searchParams.getAll(slotParam);
  if (!ids.length && !slots.length) return null;
  url.searchParams.delete(param);
  url.searchParams.delete(slotParam);
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  return ids.length === 1 && slots.length === 1 && slots[0] === currentDocumentSlot() ? ids[0]! : null;
}

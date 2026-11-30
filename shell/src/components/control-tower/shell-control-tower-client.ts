import {
  createHttpControlTowerClient, createPlatformProvisioner,
  type ControlTowerClient, type ControlTowerProvisioner,
} from "@matrix-os/ui/control-tower";
import type { FactoryRun } from "@matrix-os/contracts/factory/client";
import { MatrixComputerHandleSchema, MatrixComputerListSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { getGatewayUrl } from "@/lib/gateway";

/** Web surfaces provision factory computers with the Clerk session cookie on the platform origin. */
export function createClerkSessionProvisioner(options: { origin: string; fetch?: typeof globalThis.fetch }): ControlTowerProvisioner {
  return createPlatformProvisioner({
    origin: options.origin,
    fetch: options.fetch ?? globalThis.fetch.bind(globalThis),
    credentials: "include",
  });
}

/**
 * The coordinator runs only on the main computer. On an explicit computer route
 * (`/vm/<handle>`, possibly showing an employee's computer) coordinator calls are
 * pinned to `/vm/<handle>/~runtime/primary`; the root route already reaches the
 * default computer.
 */
export function controlTowerGatewayUrl(location?: Pick<Location, "origin" | "pathname">): string {
  const current = location ?? (typeof window === "undefined" ? undefined : window.location);
  if (!current) return getGatewayUrl();
  const handle = MatrixComputerHandleSchema.safeParse(current.pathname.match(/^\/vm\/([^/]+)(?:\/|$)/)?.[1]);
  return handle.success ? `${current.origin}/vm/${handle.data}/~runtime/primary` : current.origin;
}

/**
 * True while the shell shows an employee's computer (`/vm/<handle>?runtime=<slot>`
 * with a slot other than the main one): its Chat talks to that computer, so it
 * cannot load card chats, which live on the main computer. Only explicit vm
 * routes carry the slot into later calls, so the root route is the main computer.
 */
export function isEmployeeComputerRoute(location?: Pick<Location, "pathname" | "search">): boolean {
  const current = location ?? (typeof window === "undefined" ? undefined : window.location);
  if (!current || !/^\/vm\/[^/]+(?:\/|$)/.test(current.pathname)) return false;
  const slot = new URLSearchParams(current.search).get("runtime");
  return Boolean(slot) && slot !== "primary";
}

/** The Web Desktop and Web Canvas Control Tower client: the coordinator on the main computer, hires through the platform. */
export function createShellControlTowerClient(): ControlTowerClient {
  return createHttpControlTowerClient({
    gatewayUrl: controlTowerGatewayUrl(),
    provisioner: createClerkSessionProvisioner({ origin: window.location.origin }),
  });
}

const COMPUTER_INVENTORY_TIMEOUT_MS = 10_000;

/**
 * The employee computer's explicit `/vm/<handle>?runtime=<slot>` route from the
 * account inventory. Only explicit vm routes carry the slot into later API,
 * file and terminal calls; a bare `/?runtime=` reaches the slot for one load.
 * The inventory lists at most 20 computers (main first, newest next); when it is
 * truncated, an unlisted employee shares the main computer's handle.
 */
export async function resolveEmployeeComputerPath(
  runtimeSlot: string,
  options: { fetch?: typeof globalThis.fetch } = {},
): Promise<string | null> {
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  try {
    const response = await fetchFn("/api/auth/computers", {
      headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(COMPUTER_INVENTORY_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const inventory = MatrixComputerListSchema.safeParse(await response.json());
    if (!inventory.success) return null;
    const listed = inventory.data.items.find((item) => item.runtimeSlot === runtimeSlot);
    if (listed) return listed.gatewayPath;
    const main = inventory.data.items.find((item) => item.runtimeSlot === "primary");
    const slot = MatrixComputerRuntimeSlotSchema.safeParse(runtimeSlot);
    if (!inventory.data.hasMore || !main || !slot.success || slot.data === "primary") return null;
    return `/vm/${main.handle}?runtime=${slot.data}`;
  } catch (error: unknown) {
    console.warn("[control-tower] computer inventory unavailable:", error instanceof Error ? error.name : typeof error);
    return null;
  }
}

/**
 * Opens an employee's computer in a new tab. The tab opens within the click so
 * popup blockers allow it, then navigates once the explicit route resolves.
 */
export async function openEmployeeComputer(
  runtimeSlot: string,
  options: { fetch?: typeof globalThis.fetch; open?: (url: string, target: string) => Window | null } = {},
): Promise<void> {
  const tab = (options.open ?? ((url, target) => window.open(url, target)))("", "_blank");
  if (!tab) return;
  tab.opener = null;
  const path = await resolveEmployeeComputerPath(runtimeSlot, options);
  if (path) tab.location.href = path;
  else tab.close();
}

/**
 * Open card: resolves the run's card chat from its thread and hands it to the
 * surface, which selects it before showing Chat. A run without a card chat
 * opens nothing rather than whichever chat happens to be selected.
 */
export async function openRunCardChat(
  client: Pick<ControlTowerClient, "getRun">,
  run: Pick<FactoryRun, "id">,
  openChat: (chatId: string) => void,
): Promise<void> {
  try {
    const chatId = (await client.getRun(run.id)).thread?.chatId;
    if (chatId) openChat(chatId);
  } catch (error: unknown) {
    console.warn("[control-tower] card chat unavailable:", error instanceof Error ? error.name : typeof error);
  }
}

/**
 * Open Chat and Edit in Chat: starts a fresh chat before placing Control Tower's
 * starting request in the composer, so the selected conversation's unfinished
 * draft stays intact. Nothing is sent until the owner sends it.
 */
export async function startControlTowerChat(
  chat: { newChat: () => Promise<void>; requestComposerDraft: (text: string, options?: { merge?: boolean }) => void } | null | undefined,
  prompt: string,
  openChatWindow: () => void,
): Promise<void> {
  openChatWindow();
  if (!chat) return;
  try {
    await chat.newChat();
  } catch (error: unknown) {
    console.warn("[control-tower] unable to start a chat:", error instanceof Error ? error.name : typeof error);
    return;
  }
  // merge: the owner's own unsent new-chat text stays, with the request below it.
  chat.requestComposerDraft(prompt, { merge: true });
}

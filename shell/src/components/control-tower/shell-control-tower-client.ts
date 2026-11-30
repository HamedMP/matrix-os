import {
  createHttpControlTowerClient, createPlatformProvisioner,
  type ControlTowerClient, type ControlTowerProvisioner,
} from "@matrix-os/ui/control-tower";
import type { FactoryRun } from "@matrix-os/contracts/factory/client";
import { MatrixComputerListSchema } from "@matrix-os/contracts";
import { getGatewayUrl } from "@/lib/gateway";

/** Web surfaces provision factory computers with the Clerk session cookie on the platform origin. */
export function createClerkSessionProvisioner(options: { origin: string; fetch?: typeof globalThis.fetch }): ControlTowerProvisioner {
  return createPlatformProvisioner({
    origin: options.origin,
    fetch: options.fetch ?? globalThis.fetch.bind(globalThis),
    credentials: "include",
  });
}

/** The Web Desktop and Web Canvas Control Tower client: the coordinator through this gateway, hires through the platform. */
export function createShellControlTowerClient(): ControlTowerClient {
  return createHttpControlTowerClient({
    gatewayUrl: getGatewayUrl(),
    provisioner: createClerkSessionProvisioner({ origin: window.location.origin }),
  });
}

const COMPUTER_INVENTORY_TIMEOUT_MS = 10_000;

/**
 * The employee computer's explicit `/vm/<handle>?runtime=<slot>` route from the
 * account inventory. Only explicit vm routes carry the slot into later API,
 * file and terminal calls; a bare `/?runtime=` reaches the slot for one load.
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
    return inventory.data.items.find((item) => item.runtimeSlot === runtimeSlot)?.gatewayPath ?? null;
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

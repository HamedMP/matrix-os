import { currentAiCreditRuntimeSlot } from "@/lib/ai-credit-checkout";
import { getGatewayUrl } from "@/lib/gateway";
import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";

export type OpenSettingsTerminal = (sessionId: string, target?: { gateway: string }) => void;

/** Convert the mounted API gateway into the computer route used by Studio's terminal handoff. */
export function providerTerminalTarget(gatewayUrl: string): { gateway: string } | undefined {
  const url = new URL(gatewayUrl, window.location.origin);
  if (url.origin !== window.location.origin) throw new Error("Settings computer unavailable");
  if (url.pathname === "/") return undefined;
  const route = /^\/vm\/([^/]+)(?:\/~runtime\/([^/]+))?$/.exec(url.pathname);
  const handle = MatrixComputerHandleSchema.parse(route?.[1]);
  const slot = MatrixComputerRuntimeSlotSchema.parse(route?.[2] ?? "primary");
  return { gateway: slot === "primary" ? `/vm/${handle}` : `/vm/${handle}?runtime=${slot}` };
}

/**
 * One provider identity per gateway and selected computer, shared by Web
 * Settings and Web Chat so they share one snapshot read and its last result.
 */
export function webProviderSettingsIdentityKey(): string {
  return `${getGatewayUrl()}:${currentAiCreditRuntimeSlot()}`;
}

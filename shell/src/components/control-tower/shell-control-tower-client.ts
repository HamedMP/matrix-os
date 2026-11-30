import {
  createHttpControlTowerClient, createPlatformProvisioner,
  type ControlTowerClient, type ControlTowerProvisioner,
} from "@matrix-os/ui/control-tower";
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

import type { AppOsOutput } from "@matrix-os/contracts/app-os";
import { callOperation } from "./namespaces.js";
import type { CallOptions, ClientTransport } from "./transport.js";

export type Computer = AppOsOutput<"computers.get">;
export type ComputersPage = AppOsOutput<"computers.list">;

/** `client.computers` (spec 2773 S1, A2): platform inventory of the owner's computers. */
export interface ComputersNamespace {
  list(input?: { after?: string; limit?: number }, options?: CallOptions): Promise<ComputersPage>;
  get(computer: string, options?: CallOptions): Promise<Computer>;
}

export function createComputersNamespace(platform: ClientTransport): ComputersNamespace {
  return {
    list: (input = {}, options) => callOperation(platform, "computers.list", input, options),
    get: (computer, options) => callOperation(platform, "computers.get", { computer }, options),
  };
}

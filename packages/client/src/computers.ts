import type { AppOsInput, AppOsOutput } from "@matrix-os/contracts/app-os";
import { MatrixClientError } from "./errors.js";
import { callOperation } from "./namespaces.js";
import type { CallOptions, ClientTransport } from "./transport.js";

export type Computer = AppOsOutput<"computers.get">;
export type ComputersPage = AppOsOutput<"computers.list">;

/** `client.computers` (spec 2773 S1, A2): platform inventory of the owner's computers. */
export interface ComputersNamespace {
  list(input?: AppOsInput<"computers.list">, options?: CallOptions): Promise<ComputersPage>;
  get(computer: string, options?: CallOptions & { includeShareBaseUrl?: true }): Promise<Computer>;
}

export function createComputersNamespace(platform: ClientTransport): ComputersNamespace {
  return {
    list: (input = {}, options) => callOperation(platform, "computers.list", input, options),
    async get(computer, options) {
      const input = options?.includeShareBaseUrl ? { computer, includeShareBaseUrl: true as const } : { computer };
      const record = await callOperation(platform, "computers.get", input, options);
      if (record.runtimeSlot !== computer) throw new MatrixClientError("unavailable");
      return record;
    },
  };
}

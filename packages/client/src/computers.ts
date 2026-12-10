import type { AppOsInput, AppOsOutput } from "@matrix-os/contracts/app-os";
import { MatrixClientError } from "./errors.js";
import { callOperation } from "./namespaces.js";
import type { CallOptions, ClientTransport } from "./transport.js";

export type Computer = AppOsOutput<"computers.get">;
export type ComputersPage = AppOsOutput<"computers.list">;

/** `client.computers` (spec 2773 S1, A2): platform inventory of the owner's computers. */
export interface ComputersNamespace {
  list(input?: AppOsInput<"computers.list">, options?: CallOptions): Promise<ComputersPage>;
  update(input: AppOsInput<"computers.update">, options?: CallOptions): Promise<AppOsOutput<"computers.update">>;
  health(input: AppOsInput<"computers.health">, options?: CallOptions): Promise<AppOsOutput<"computers.health">>;
  remove(input: AppOsInput<"computers.remove">, options?: CallOptions): Promise<AppOsOutput<"computers.remove">>;
  get(computer: string, options?: CallOptions & { includeShareBaseUrl?: true }): Promise<Computer>;
  /** Each computer's chosen icon and color (Figma section 89), owner-scoped on the platform. */
  identity: {
    list(input?: AppOsInput<"computers.identity.list">, options?: CallOptions): Promise<AppOsOutput<"computers.identity.list">>;
    set(input: AppOsInput<"computers.identity.set">, options?: CallOptions): Promise<AppOsOutput<"computers.identity.set">>;
    /** The same rows with the owner's name for each computer. */
    named: {
      list(input?: AppOsInput<"computers.identity.named.list">, options?: CallOptions): Promise<AppOsOutput<"computers.identity.named.list">>;
      set(input: AppOsInput<"computers.identity.named.set">, options?: CallOptions): Promise<AppOsOutput<"computers.identity.named.set">>;
    };
    /** The owner's theme for default computer names. */
    theme: {
      get(input?: AppOsInput<"computers.identity.theme.get">, options?: CallOptions): Promise<AppOsOutput<"computers.identity.theme.get">>;
      set(input: AppOsInput<"computers.identity.theme.set">, options?: CallOptions): Promise<AppOsOutput<"computers.identity.theme.set">>;
    };
  };
}

export function createComputersNamespace(platform: ClientTransport): ComputersNamespace {
  return {
    list: (input = {}, options) => callOperation(platform, "computers.list", input, options),
    update: (input, options) => callOperation(platform, "computers.update", input, options),
    health: (input, options) => callOperation(platform, "computers.health", input, options),
    remove: (input, options) => callOperation(platform, "computers.remove", input, options),
    identity: {
      list: (input = {}, options) => callOperation(platform, "computers.identity.list", input, options),
      set: (input, options) => callOperation(platform, "computers.identity.set", input, options),
      named: {
        list: (input = {}, options) => callOperation(platform, "computers.identity.named.list", input, options),
        set: (input, options) => callOperation(platform, "computers.identity.named.set", input, options),
      },
      theme: {
        get: (input = {}, options) => callOperation(platform, "computers.identity.theme.get", input, options),
        set: (input, options) => callOperation(platform, "computers.identity.theme.set", input, options),
      },
    },
    async get(computer, options) {
      const input = options?.includeShareBaseUrl ? { computer, includeShareBaseUrl: true as const } : { computer };
      const record = await callOperation(platform, "computers.get", input, options);
      if (record.runtimeSlot !== computer) throw new MatrixClientError("unavailable");
      return record;
    },
  };
}

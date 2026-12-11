import { StudioComputerIdSchema } from "@matrix-os/contracts/studio";
import type { LocalMachine } from "../../shared/local-terminals";
import type { SenderAuthorizer } from "../ipc/sender-policy";
import { registerNativeProjectCheckoutIpc } from "./ipc";
import { createLocalCheckoutBinding } from "./local-binding";
import { createNativeProjectCheckoutPort, type NativeCheckoutInventoryRow, type NativeProjectCheckoutPort } from "./port";
import { createSavedSshCheckoutBinder, type WithSavedSshProjectRead } from "./saved-ssh-binding";
import { createNativeProjectCheckoutStore } from "./store";

export function registerLocalProjectCheckoutIpc(
  ipc: Parameters<typeof registerNativeProjectCheckoutIpc>[0],
  options: {
    directory: string;
    home: string;
    authorize: SenderAuthorizer;
    profileId(): Promise<string>;
    listMachines(): Promise<readonly LocalMachine[]>;
    withSavedSshRead?: WithSavedSshProjectRead;
  },
) {
  let port: NativeProjectCheckoutPort | undefined;
  registerNativeProjectCheckoutIpc(ipc, {
    authorize: options.authorize,
    async getPort() {
      if (port) return port;
      const profileId = await options.profileId();
      if (port) return port;
      const local = createLocalCheckoutBinding({ home: options.home, profileId });
      const bindSsh = options.withSavedSshRead ? createSavedSshCheckoutBinder(options.withSavedSshRead) : null;
      port = createNativeProjectCheckoutPort({
        store: createNativeProjectCheckoutStore({ directory: options.directory, profileId }),
        bind: async (computerId, signal) => computerId === local.computerId ? local : bindSsh?.(computerId, signal) ?? null,
        async inventory(signal) {
          const localRow = { computerId: local.computerId, status: "ready" as const };
          try {
            const machines = await options.listMachines();
            signal?.throwIfAborted();
            return [localRow, ...machines.flatMap<NativeCheckoutInventoryRow>((machine) => {
              const id = StudioComputerIdSchema.safeParse(`ssh:${machine.name}`);
              if (!id.success || machine.temporary) return [];
              if (machine.state === "needs_login") return [{ computerId: id.data, status: "auth_required" as const, kind: "computer_ssh" as const }];
              if (bindSsh && machine.state === "connected") return [{ computerId: id.data, status: "ready" as const }];
              const status = machine.state === "unreachable" ? "offline" : machine.state === "connecting" ? "loading" : "unavailable";
              return [{ computerId: id.data, status } as const];
            })];
          } catch (error: unknown) {
            signal?.throwIfAborted();
            console.warn("[studio-projects] Saved machines unavailable", error instanceof Error ? error.name : "UnknownError");
            return [localRow];
          }
        },
      });
      return port;
    },
  });
}

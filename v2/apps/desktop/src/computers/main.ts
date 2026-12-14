import path from "node:path";

import { terminalChannels } from "@mos/client/host";
import {
  ComputerId,
  JoinRequest,
  RemotePortRequest,
  RemovedComputer,
  UpdateRemoteComputer,
  type RemoteComputer,
} from "@mos/contracts";
import { MessageChannelMain, type IpcMain, type IpcMainInvokeEvent, type UtilityProcess } from "electron";
import { z } from "zod";

import type { SenderEvent } from "../files/sender.ts";
import { setChatComputers } from "./chat.ts";
import { joinHost } from "./join.ts";
import { openRegistry } from "./registry.ts";
import { readSshHosts } from "./ssh-config.ts";
import { findSsh } from "./ssh.ts";

type ComputersDeps = {
  readonly ipc: IpcMain;
  readonly isTrusted: (event: SenderEvent) => boolean;
  readonly linkProcess: () => UtilityProcess | null;
  readonly userData: string;
  readonly home: string;
  readonly appDir: string;
  readonly packaged: boolean;
  readonly resourcesPath: string;
  readonly env: NodeJS.ProcessEnv;
};

const maxJoins = 8;

export const registerComputers = async (deps: ComputersDeps) => {
  let link: UtilityProcess | null = null;
  const ssh = await findSsh(deps.env, deps.packaged);

  const tunnels = (list: readonly RemoteComputer[]) => ({
    kind: "computers:set",
    sshCommand: ssh?.command ?? null,
    computers: list.map((computer) => ({ id: computer.id, host: computer.host })),
  });

  const roots = {
    packaged: deps.packaged,
    appDir: deps.appDir,
    resourcesPath: deps.resourcesPath,
    cacheDir: path.join(deps.userData, "engine-cache"),
    env: deps.env,
  };
  const registry = await openRegistry(path.join(deps.userData, "computers.json"), (list) => {
    setChatComputers({ roots, ssh, computers: list });
    link?.postMessage(tunnels(list), []);
  });
  setChatComputers({ roots, ssh, computers: registry.list() });
  const running = new Set<string>();

  const trusted =
    <T>(handler: (event: IpcMainInvokeEvent, raw: unknown) => Promise<T>) =>
    async (event: IpcMainInvokeEvent, raw: unknown) => {
      if (!deps.isTrusted(event)) throw new Error("untrusted sender");
      return handler(event, raw);
    };

  deps.ipc.handle(
    "computers:hosts",
    trusted(async () => readSshHosts(deps.home)),
  );
  deps.ipc.handle(
    "computers:list",
    trusted(async () => registry.list()),
  );
  deps.ipc.handle(
    "computers:join",
    trusted(async (event, raw) => {
      const request = JoinRequest.parse(raw);
      if (running.has(request.joinId) || running.size >= maxJoins) throw new Error("busy");
      running.add(request.joinId);
      try {
        return await joinHost({ ssh, roots, registry }, request, (progress) => {
          if (!event.sender.isDestroyed()) event.sender.send("computers:progress", progress);
        });
      } finally {
        running.delete(request.joinId);
      }
    }),
  );
  deps.ipc.handle(
    "computers:update",
    trusted(async (_event, raw) => registry.update(UpdateRemoteComputer.parse(raw))),
  );
  deps.ipc.handle(
    "computers:remove",
    trusted(async (_event, raw) => registry.remove(RemovedComputer.parse(raw).id)),
  );
  deps.ipc.on("computers:port", (event, raw: unknown) => {
    const request = RemotePortRequest.safeParse(raw);
    const child = link ?? deps.linkProcess();
    if (!deps.isTrusted(event) || !request.success || !child) return;
    const { port1, port2 } = new MessageChannelMain();
    child.postMessage({ kind: "computers:port", role: request.data.role, computerId: request.data.computerId }, [
      port1,
    ]);
    event.sender.postMessage(terminalChannels.port, { id: request.data.id }, [port2]);
  });
  deps.ipc.on("computers:retry", (event, raw: unknown) => {
    const request = z.strictObject({ computerId: ComputerId }).safeParse(raw);
    if (!deps.isTrusted(event) || !request.success) return;
    (link ?? deps.linkProcess())?.postMessage({ kind: "computers:retry", computerId: request.data.computerId }, []);
  });

  return {
    attach: (child: UtilityProcess) => {
      link = child;
      child.on("exit", () => {
        if (link === child) link = null;
      });
      child.postMessage(tunnels(registry.list()), []);
    },
  };
};

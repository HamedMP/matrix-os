import path from "node:path";

import { terminalChannels } from "@mos/client/host";
import { PortRequest, TerminalCopy, TerminalBrowse } from "@mos/contracts";
import {
  BrowserWindow,
  clipboard,
  shell,
  MessageChannelMain,
  utilityProcess,
  type IpcMain,
  type IpcMainEvent,
  type UtilityProcess,
} from "electron";
import { z } from "zod";

type HostDeps = {
  readonly ipc: IpcMain;
  readonly isTrusted: (event: IpcMainEvent) => boolean;
  readonly appDir: string;
  readonly packaged: boolean;
  readonly resourcesPath: string;
  readonly home: string;
  readonly quit: () => void;
  readonly onLinkProcess?: (child: UtilityProcess) => void;
};

const QuitRequest = z.strictObject({ endTerminals: z.boolean() });
const stopTimeoutMs = 45_000;

export const startTerminalHost = (deps: HostDeps) => {
  let child: UtilityProcess | null = null;
  let quitting = false;

  const linkProcess = () => {
    if (child) return child;
    const spawned = utilityProcess.fork(path.join(deps.appDir, "link.cjs"), [], {
      serviceName: "Matrix terminal link",
      stdio: "inherit",
    });
    let lastCopy = 0;
    spawned.on("message", (raw: unknown) => {
      const link = TerminalBrowse.safeParse(raw);
      if (link.success && BrowserWindow.getFocusedWindow()) {
        void shell.openExternal(link.data.url).catch((error: unknown) => {
          if (!(error instanceof Error)) throw error;
          console.warn("Could not open terminal link");
        });
        return;
      }
      const request = TerminalCopy.safeParse(raw);
      if (!request.success || !BrowserWindow.getFocusedWindow() || Date.now() - lastCopy < 100) return;
      lastCopy = Date.now();
      clipboard.writeText(request.data.text);
    });
    spawned.on("exit", () => {
      if (child === spawned) child = null;
    });
    spawned.postMessage(
      {
        kind: "configure",
        packaged: deps.packaged,
        resourcesPath: deps.resourcesPath,
        appDir: deps.appDir,
        home: deps.home,
      },
      [],
    );
    child = spawned;
    deps.onLinkProcess?.(spawned);
    return spawned;
  };

  const shutdown = () => {
    quitting = true;
    child?.kill();
    child = null;
  };

  const stopThenQuit = () => {
    const link = child;
    if (!link) return deps.quit();
    quitting = true;
    const timer = setTimeout(deps.quit, stopTimeoutMs);
    link.on("message", (message: unknown) => {
      if (typeof message !== "object" || message === null || Reflect.get(message, "kind") !== "stopped") return;
      clearTimeout(timer);
      deps.quit();
    });
    link.postMessage({ kind: "stop" }, []);
  };

  deps.ipc.on(terminalChannels.port, (event, raw: unknown) => {
    const request = PortRequest.safeParse(raw);
    if (quitting || !deps.isTrusted(event) || !request.success) return;
    const { port1, port2 } = new MessageChannelMain();
    linkProcess().postMessage({ kind: "port", role: request.data.role }, [port1]);
    event.sender.postMessage(terminalChannels.port, { id: request.data.id }, [port2]);
  });

  deps.ipc.on(terminalChannels.retry, (event) => {
    if (!quitting && deps.isTrusted(event)) linkProcess().postMessage({ kind: "retry" }, []);
  });

  deps.ipc.on(terminalChannels.quit, (event, raw: unknown) => {
    const request = QuitRequest.safeParse(raw);
    if (quitting || !deps.isTrusted(event) || !request.success) return;
    if (request.data.endTerminals) stopThenQuit();
    else deps.quit();
  });

  linkProcess();
  return { shutdown, linkProcess: () => (quitting ? null : linkProcess()) };
};

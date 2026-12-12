// IPC for local terminals. Every channel is Terminal-window-only; requests are
// validated here again, and failures reach the renderer as fixed outcomes.
import { z } from "zod/v4";
import { INVOKE_CHANNELS, type InvokeRequest, type InvokeResponse } from "../../shared/ipc-contract";
import { LOCAL_TERMINAL_INVOKE_CHANNELS, type LocalCreateFailure } from "../../shared/local-terminals";
import { describeError } from "./describe-error";
import { HcCallError, HcProtocolError } from "./hc-client";
import { LocalTerminalFolderError, type LocalTerminalHost } from "./host";

/** A failed start as a bounded kind for the window; the error itself stays in this log. */
export function localCreateFailure(error: unknown): LocalCreateFailure {
  if (error instanceof HcCallError) return "refused";
  // An answer the core sent that does not have the expected shape is unexpected too.
  if (error instanceof HcProtocolError || error instanceof z.ZodError) return "protocol";
  if (error instanceof LocalTerminalFolderError) return "folder";
  const message = error instanceof Error ? error.message : "";
  if (/did not answer|timed out/.test(message)) return "timeout";
  if (/busy/.test(message)) return "busy";
  if (/disconnected/.test(message)) return "disconnected";
  return "unknown";
}

interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown> | unknown): void;
}

type Channel = (typeof LOCAL_TERMINAL_INVOKE_CHANNELS)[number];
type Handlers = { [C in Channel]: (request: InvokeRequest<C>, event: unknown) => Promise<InvokeResponse<C>> | InvokeResponse<C> };

/** A port target: the invoking window's webContents (Electron's `event.sender`), when it can take one. */
type PortWindow = { postMessage(channel: string, message: unknown, transfer: unknown[]): void };
function requestingWindow(event: unknown): PortWindow | null {
  const sender = (event as { sender?: unknown } | null | undefined)?.sender as Partial<PortWindow & { isDestroyed(): boolean }> | undefined;
  if (!sender || typeof sender.postMessage !== "function") return null;
  if (typeof sender.isDestroyed === "function" && sender.isDestroyed()) return null;
  return sender as PortWindow;
}

function logFailure(channel: string, error: unknown): void {
  console.warn(`[local-terminals] ${channel} failed:`, describeError(error));
}

export function registerLocalTerminalIpc(
  ipcMain: IpcMainLike,
  host: LocalTerminalHost,
  authorizeSender: (event: unknown, channel: string) => boolean,
  streams: { open(attachId: number, requester?: PortWindow | null): boolean; release(attachId: number): void },
): void {
  if (typeof host?.list !== "function" || typeof authorizeSender !== "function" || typeof streams?.open !== "function") {
    throw new Error("local terminal service unavailable");
  }
  // A failure while the host is otherwise healthy is still "unavailable".
  const unavailable = () => {
    const status = host.status();
    return { status: status === "ready" ? "unavailable" as const : status };
  };
  const quiet = (channel: Channel, action: () => boolean | void) => {
    try { return { ok: action() !== false }; }
    catch (error: unknown) { logFailure(channel, error); return { ok: false }; }
  };
  const handlers: Handlers = {
    "local-terminal:list": async () => {
      try { return { status: "ready", terminals: await host.list() }; }
      catch (error: unknown) { logFailure("local-terminal:list", error); return unavailable(); }
    },
    "local-terminal:create": async ({ cols, rows, agent, folder, machine }) => {
      try {
        const id = await host.create({ cols, rows }, { ...(agent ? { agent } : {}), ...(folder ? { folder } : {}), ...(machine ? { machine } : {}) });
        return id ? { status: "ready", id } : { status: "rate-limited" };
      } catch (error: unknown) {
        logFailure("local-terminal:create", error);
        const status = unavailable();
        return status.status === "unavailable" ? { ...status, reason: localCreateFailure(error) } : status;
      }
    },
    "local-terminal:kill": async ({ id }) => {
      try { await host.kill(id); return { ok: true }; }
      catch (error: unknown) { logFailure("local-terminal:kill", error); return { ok: false }; }
    },
    "local-terminal:machines": async () => {
      try { return { status: "ready", machines: await host.machines() }; }
      catch (error: unknown) { logFailure("local-terminal:machines", error); return unavailable(); }
    },
    "local-terminal:machine-add": async ({ target, name, ssh }) => {
      try { return await host.addMachine({ target, ...(name ? { name } : {}), ...(ssh ? { ssh } : {}) }); }
      catch (error: unknown) { logFailure("local-terminal:machine-add", error); return { ok: false, reason: "unavailable" }; }
    },
    "local-terminal:machine-remove": async ({ name }) => {
      try { await host.removeMachine(name); return { ok: true }; }
      catch (error: unknown) { logFailure("local-terminal:machine-remove", error); return { ok: false }; }
    },
    "local-terminal:machine-connect": async ({ name }) => {
      try { await host.connectMachine(name); return { ok: true }; }
      catch (error: unknown) { logFailure("local-terminal:machine-connect", error); return { ok: false }; }
    },
    "local-terminal:machine-install": async ({ target, name, ssh }) => {
      try { return await host.installMachine({ target, name, ...(ssh ? { ssh } : {}) }); }
      catch (error: unknown) { logFailure("local-terminal:machine-install", error); return { ok: false, reason: "unavailable" }; }
    },
    "local-terminal:machine-update": async ({ name, target, coreId, ssh }) => {
      try { return await host.updateMachine({ name, target, ...(coreId ? { coreId } : {}), ...(ssh ? { ssh } : {}) }); }
      catch (error: unknown) { logFailure("local-terminal:machine-update", error); return { ok: false, reason: "unavailable" }; }
    },
    "local-terminal:tailscale-peers": async () => {
      try { return await host.tailscalePeers(); }
      catch (error: unknown) { logFailure("local-terminal:tailscale-peers", error); return { status: "unavailable" }; }
    },
    "local-terminal:machine-login": async ({ name, cols, rows }) => {
      try {
        const id = await host.machineLogin(name, { cols, rows });
        return id && !id.includes("/") ? { status: "ready", id } : { status: "rate-limited" };
      } catch (error: unknown) { logFailure("local-terminal:machine-login", error); return unavailable(); }
    },
    "local-terminal:ssh-login": async ({ target, ssh, cols, rows }) => {
      try {
        const id = await host.sshLogin(target, { cols, rows }, ssh);
        return id && !id.includes("/") ? { status: "ready", id } : { status: "rate-limited" };
      } catch (error: unknown) { logFailure("local-terminal:ssh-login", error); return unavailable(); }
    },
    "local-terminal:remove": async ({ id }) => {
      try { await host.remove(id); return { ok: true }; }
      catch (error: unknown) { logFailure("local-terminal:remove", error); return { ok: false }; }
    },
    "local-terminal:rename": async ({ id, name }) => {
      try { await host.rename(id, name); return { ok: true }; }
      catch (error: unknown) { logFailure("local-terminal:rename", error); return { ok: false }; }
    },
    "local-terminal:put": async ({ id, name, dataBase64 }) => {
      try { return { ok: true, path: await host.put(id, name, dataBase64) }; }
      catch (error: unknown) { logFailure("local-terminal:put", error); return { ok: false }; }
    },
    "local-terminal:attach": async ({ id, cols, rows }, event) => {
      let attachId: number;
      try { attachId = await host.attach(id, { cols, rows }); }
      catch (error: unknown) {
        // A terminal whose program has ended cannot be attached; the pane shows it ended. Not a failure.
        if (!(error instanceof HcCallError && error.kind === "finished")) logFailure("local-terminal:attach", error);
        return { ok: false };
      }
      // The port goes out before the reply, so the window has it once it knows the id.
      // It goes to the window that attached: the main window for Studio v2, or the Terminal window.
      if (streams.open(attachId, requestingWindow(event))) return { ok: true, attachId };
      host.detach(attachId);
      return { ok: false };
    },
    "local-terminal:resize": ({ attachId, cols, rows }) => quiet("local-terminal:resize", () => host.resize(attachId, { cols, rows })),
    "local-terminal:detach": ({ attachId }) => quiet("local-terminal:detach", () => { streams.release(attachId); host.detach(attachId); }),
    "local-terminal:watch": async () => {
      try { return { status: "ready", terminals: await host.watch() }; }
      catch (error: unknown) { logFailure("local-terminal:watch", error); return unavailable(); }
    },
    "local-terminal:read": async ({ id }) => {
      try { return { ok: true, text: await host.read(id) }; }
      catch (error: unknown) { logFailure("local-terminal:read", error); return { ok: false }; }
    },
    "local-terminal:seen": async ({ id }) => {
      try { await host.seen(id); return { ok: true }; }
      catch (error: unknown) { logFailure("local-terminal:seen", error); return { ok: false }; }
    },
  };

  for (const channel of LOCAL_TERMINAL_INVOKE_CHANNELS) {
    ipcMain.handle(channel, async (event, payload) => {
      const request = INVOKE_CHANNELS[channel].request.safeParse(payload ?? {});
      if (!request.success || !authorizeSender(event, channel)) throw new Error("invalid request");
      const run = handlers[channel] as (input: unknown, event: unknown) => Promise<unknown> | unknown;
      const response = INVOKE_CHANNELS[channel].response.safeParse(await run(request.data, event));
      if (!response.success) throw new Error("internal error");
      return response.data;
    });
  }
}

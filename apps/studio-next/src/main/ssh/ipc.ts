import {
  SSH_CHANNELS, SshCancelRequestSchema, SshConfigHostsResponseSchema, SshInstallRequestSchema, SshInstallResponseSchema,
  SshProbeRequestSchema, SshProbeResponseSchema, SshProgressSchema,
} from "../../shared/ssh";
import type { IpcMainLike } from "../local-terminals/ipc";
import { SshInstallError, type SshService } from "./service";

const MAX_RUNNING = 16;

type Sender = { send(channel: string, payload: unknown): void; isDestroyed(): boolean };

/** Registers the SSH channels. Every request is re-validated; failures reach the page as short fixed copy. */
export function registerSshIpc(ipcMain: IpcMainLike, service: SshService, authorizeSender: (event: unknown) => boolean): void {
  const running = new Map<string, AbortController>();
  const begin = (requestId: string): AbortController => {
    if (running.size >= MAX_RUNNING) throw new Error("busy");
    const controller = new AbortController();
    running.set(requestId, controller);
    return controller;
  };

  ipcMain.handle(SSH_CHANNELS.probe, async (event, payload) => {
    const request = SshProbeRequestSchema.safeParse(payload);
    if (!request.success || !authorizeSender(event)) throw new Error("invalid request");
    let controller: AbortController;
    try { controller = begin(request.data.requestId); }
    catch (error: unknown) {
      console.warn("[ssh] probe refused:", error instanceof Error ? error.message : "unknown");
      return { ok: false, message: "Too many checks at once. Try again." };
    }
    try {
      return SshProbeResponseSchema.parse({ ok: true, result: await service.probe(request.data.target, controller.signal) });
    } catch (error: unknown) {
      console.warn("[ssh] probe failed:", error instanceof Error ? error.name : "unknown");
      return { ok: false, message: "The check didn't finish. Try again." };
    } finally { running.delete(request.data.requestId); }
  });

  ipcMain.handle(SSH_CHANNELS.install, async (event, payload) => {
    const request = SshInstallRequestSchema.safeParse(payload);
    if (!request.success || !authorizeSender(event)) throw new Error("invalid request");
    const sender = (event as { sender?: Sender }).sender;
    let controller: AbortController;
    try { controller = begin(request.data.requestId); }
    catch (error: unknown) {
      console.warn("[ssh] install refused:", error instanceof Error ? error.message : "unknown");
      return { ok: false, message: "Too many installs at once. Try again." };
    }
    try {
      await service.install(request.data.target, (progress) => {
        const message = SshProgressSchema.safeParse({ requestId: request.data.requestId, progress });
        if (message.success && sender && !sender.isDestroyed()) sender.send(SSH_CHANNELS.progress, message.data);
      }, controller.signal);
      return SshInstallResponseSchema.parse({ ok: true });
    } catch (error: unknown) {
      if (error instanceof SshInstallError) return { ok: false, message: error.message };
      console.warn("[ssh] install failed:", error instanceof Error ? error.name : "unknown");
      return { ok: false, message: "Install failed. Copy diagnostics and check the host." };
    } finally { running.delete(request.data.requestId); }
  });

  ipcMain.handle(SSH_CHANNELS.cancel, (event, payload) => {
    const request = SshCancelRequestSchema.safeParse(payload);
    if (!request.success || !authorizeSender(event)) throw new Error("invalid request");
    running.get(request.data.requestId)?.abort();
    return true;
  });

  ipcMain.handle(SSH_CHANNELS.configHosts, async (event) => {
    if (!authorizeSender(event)) throw new Error("invalid request");
    try { return SshConfigHostsResponseSchema.parse(await service.configHosts()); }
    catch (error: unknown) {
      console.warn("[ssh] config hosts unavailable:", error instanceof Error ? error.name : "unknown");
      return [];
    }
  });
}

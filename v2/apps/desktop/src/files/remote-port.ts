import { ComputerId } from "@mos/contracts";
import type { MessageChannelMain, MessagePortMain, UtilityProcess } from "electron";
import { z } from "zod";

import type { CoreLink } from "../link/core-link.ts";
import type { RemoteCall } from "./remote.ts";

export const FileMessage = z.strictObject({
  kind: z.literal("computers:files"),
  computerId: ComputerId,
  method: z.enum([
    "list",
    "stat",
    "create",
    "read",
    "write",
    "upload",
    "download",
    "rename",
    "transfer",
    "trash",
    "duplicate",
  ]),
  params: z.record(z.string(), z.unknown()),
});

const unavailable = { ok: false, error: "unavailable" } as const;

export const remoteFilePort = (link: () => UtilityProcess | null, channel: () => MessageChannelMain): RemoteCall => {
  let pending = 0;
  return async (computerId, method, params) => {
    const child = link();
    if (!child || pending >= 16) return unavailable;
    const { port1, port2 } = channel();
    pending++;
    try {
      return await new Promise<unknown>((resolve) => {
        const timer = setTimeout(() => resolve(unavailable), 12_000);
        port1.once("message", (event) => {
          clearTimeout(timer);
          resolve(event.data);
        });
        port1.once("close", () => {
          clearTimeout(timer);
          resolve(unavailable);
        });
        port1.start();
        child.postMessage({ kind: "computers:files", computerId, method, params }, [port2]);
      });
    } finally {
      pending--;
      port1.close();
    }
  };
};

export const serveFiles = async (
  port: Pick<MessagePortMain, "postMessage" | "close">,
  message: z.infer<typeof FileMessage>,
  link: Pick<CoreLink, "status" | "request"> | undefined,
) => {
  try {
    if (!link || link.status.state !== "ready" || link.status.computerId !== message.computerId) {
      port.postMessage(unavailable);
      return;
    }
    const result = await link.request(`files.${message.method}`, message.params);
    port.postMessage(result);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    port.postMessage(unavailable);
  } finally {
    port.close();
  }
};

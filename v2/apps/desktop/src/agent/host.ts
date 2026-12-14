import { existsSync } from "node:fs";
import path from "node:path";
import { chatChannels } from "@mos/client/chat";
import type { MessagePortMain } from "electron";

import { superviseAgentProcess, type AgentProcess } from "./process.ts";
import { AgentRelay } from "./relay.ts";

type Sender = {
  readonly mainFrame: unknown;
  readonly postMessage: (channel: string, message: unknown, transfer: MessagePortMain[]) => void;
};
type IpcEvent = { readonly senderFrame: { readonly url: string } | null; readonly sender: Sender };

type Options = {
  readonly ipc: { readonly on: (channel: string, listener: (event: IpcEvent, payload: unknown) => void) => unknown };
  readonly isTrusted: (event: IpcEvent) => boolean;
  readonly channel: () => { readonly port1: MessagePortMain; readonly port2: MessagePortMain };
  readonly appDir: string;
  readonly cwd: string;
};

export const agentHostEntry = (appDir: string) =>
  process.env.MOS_AGENT_HOST ?? path.resolve(appDir, "../../../packages/agent-host/src/main.ts");

export const startAgentHost = ({ ipc, isTrusted, channel, appDir, cwd }: Options) => {
  const entry = agentHostEntry(appDir);
  let agent: AgentProcess | null = null;
  const relay = new AgentRelay({ send: (message) => agent?.send(message) ?? false });
  if (existsSync(entry)) {
    agent = superviseAgentProcess({
      command: process.env.MOS_NODE ?? "node",
      args: [entry],
      cwd,
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("ELECTRON_"))),
      onLine: (line) => relay.fromHost(line),
      onDown: () => relay.hostDown(),
      onRestarted: () => relay.hostRestarted(),
    });
  } else console.error("agent host: not found at", entry);

  ipc.on(chatChannels.port, (event, payload) => {
    if (!isTrusted(event)) return;
    const id = typeof payload === "object" && payload !== null ? Reflect.get(payload, "id") : null;
    if (typeof id !== "string" || !/^[a-z0-9-]{8,64}$/.test(id)) return;
    const { port1, port2 } = channel();
    const link = relay.attach({ post: (message) => port1.postMessage(message), close: () => port1.close() });
    if (!link) return;
    port1.on("message", (message) => link.receive(message.data));
    port1.on("close", () => link.detach());
    port1.start();
    event.sender.postMessage(chatChannels.port, { id }, [port2]);
  });

  return { shutdown: () => agent?.stop() };
};

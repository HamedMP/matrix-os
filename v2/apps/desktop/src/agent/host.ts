import path from "node:path";
import { chatChannels } from "@mos/client/chat";
import { ChatRoute, type ComputerId } from "@mos/contracts";
import type { MessagePortMain } from "electron";
import { z } from "zod";

import { chatComputer, remoteCommand, watchComputers } from "../computers/chat.ts";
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

const RoutedRequest = ChatRoute.extend({ id: z.int().positive() });

export const agentHostEntry = (appDir: string) =>
  process.env.MOS_AGENT_HOST ?? path.resolve(appDir, "../../../packages/agent-host/src/main.ts");

export const startAgentHost = ({ ipc, isTrusted, channel, appDir, cwd }: Options) => {
  const hosts = new Map<ComputerId, { agent: AgentProcess; relay: AgentRelay; host: string | undefined }>();
  const hostFor = (computerId: ComputerId) => {
    const existing = hosts.get(computerId);
    if (existing) return existing;
    const remote = chatComputer(computerId);
    if (!remote && computerId !== "cmp_this") return null;
    const launch = async () =>
      remote
        ? remoteCommand(remote, cwd)
        : {
            command: process.env.MOS_NODE ?? "node",
            args: [agentHostEntry(appDir), "connect", computerId],
            cwd,
            env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("ELECTRON_"))),
          };
    const agent: AgentProcess = superviseAgentProcess({
      computerId,
      launch,
      onLine: (line) => relay.fromHost(line),
      onDown: (message) => relay.hostDown(message),
      onRestarted: () => relay.hostRestarted(),
    });
    const relay = new AgentRelay({ send: agent.send });
    const entry = { agent, relay, host: remote?.host };
    hosts.set(computerId, entry);
    return entry;
  };
  const unwatch = watchComputers(() => {
    for (const [id, entry] of hosts) {
      if (entry.host === chatComputer(id)?.host) continue;
      entry.agent.stop();
      entry.relay.hostDown("This computer is no longer connected.");
      hosts.delete(id);
    }
  });

  ipc.on(chatChannels.port, (event, payload) => {
    if (!isTrusted(event)) return;
    const id = typeof payload === "object" && payload !== null ? Reflect.get(payload, "id") : null;
    if (typeof id !== "string" || !/^[a-z0-9-]{8,64}$/.test(id)) return;
    const { port1, port2 } = channel();
    let attached: { relay: AgentRelay; link: NonNullable<ReturnType<AgentRelay["attach"]>> } | undefined;
    port1.on("message", ({ data }) => {
      const parsed = RoutedRequest.safeParse(data);
      if (!parsed.success) return;
      const { computerId, id: requestId } = parsed.data;
      const entry = hostFor(computerId);
      if (!entry)
        return port1.postMessage({ id: requestId, error: { message: "This computer is no longer connected." } });
      if (entry.relay !== attached?.relay) {
        attached?.link.detach();
        const link = entry.relay.attach({ post: (message) => port1.postMessage(message), close: () => port1.close() });
        if (!link) return;
        attached = { relay: entry.relay, link };
      }
      attached.link.receive(data);
    });
    port1.on("close", () => attached?.link.detach());
    port1.start();
    event.sender.postMessage(chatChannels.port, { id }, [port2]);
  });

  return {
    shutdown: () => {
      unwatch();
      for (const entry of hosts.values()) entry.agent.stop();
      hosts.clear();
    },
  };
};

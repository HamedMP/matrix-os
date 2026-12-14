import {
  ComputerId,
  ComputersRequest,
  LiveUnchanged,
  LiveWorld,
  RemotePortRole,
  SshTarget,
  type ComputersMessage,
} from "@mos/contracts";
import type { MessagePortMain } from "electron";
import { z } from "zod";

import { FileMessage, serveFiles } from "../files/remote-port.ts";
import { serveAttachment } from "../link/attachment.ts";
import { serveControl } from "../link/control.ts";
import { CoreLink } from "../link/core-link.ts";
import { Tunnel } from "./tunnel.ts";

const Message = z.discriminatedUnion("kind", [
  FileMessage,
  z.strictObject({
    kind: z.literal("computers:set"),
    sshCommand: z.string().startsWith("/").max(4096).nullable(),
    computers: z.array(z.strictObject({ id: ComputerId, host: SshTarget })).max(32),
  }),
  z.strictObject({ kind: z.literal("computers:port"), role: RemotePortRole, computerId: ComputerId.nullable() }),
  z.strictObject({ kind: z.literal("computers:retry"), computerId: ComputerId }),
]);

type Remote = {
  readonly host: string;
  readonly link: CoreLink;
  readonly tunnel: Tunnel;
  readonly controls: Set<{ status: () => void; close: () => void }>;
  attachments: number;
};

const maxPortsPerComputer = 64;
const maxWatchers = 16;

export const createRemoteLinks = () => {
  const remotes = new Map<string, Remote>();
  const watchers = new Set<(message: ComputersMessage) => void>();
  let sshCommand: string | null = null;

  const tunnels = (): ComputersMessage => ({
    kind: "tunnels",
    tunnels: [...remotes].map(([computerId, remote]) => ({
      computerId: ComputerId.parse(computerId),
      state: remote.tunnel.state,
      problem: remote.tunnel.problem,
    })),
  });

  const broadcast = () => {
    const message = tunnels();
    for (const watch of watchers) watch(message);
  };

  const add = (id: string, host: string) => {
    const controls = new Set<{ status: () => void; close: () => void }>();
    let tunnel: Tunnel | null = null;
    const link = new CoreLink(
      () => {
        tunnel?.onLinkStatus();
        for (const control of controls) control.status();
      },
      () => undefined,
    );
    tunnel = new Tunnel(
      SshTarget.parse(host),
      () => (sshCommand ? { command: sshCommand, env: process.env } : null),
      link,
      broadcast,
    );
    remotes.set(id, { host, link, tunnel, controls, attachments: 0 });
    tunnel.start();
  };

  const set = (list: readonly { id: string; host: string }[], command: string | null) => {
    sshCommand = command;
    const wanted = new Map(list.map((entry) => [entry.id, entry.host]));
    for (const [id, remote] of remotes) {
      if (wanted.get(id) === remote.host) continue;
      remote.tunnel.stop();
      for (const control of remote.controls) control.close();
      remotes.delete(id);
    }
    for (const [id, host] of wanted) if (!remotes.has(id)) add(id, host);
    broadcast();
  };

  const serveComputers = (port: MessagePortMain) => {
    if (watchers.size >= maxWatchers) return port.close();
    const post = (message: ComputersMessage) => port.postMessage(message);
    const live = async (request: ComputersRequest) => {
      const remote = remotes.get(request.computerId);
      try {
        if (!remote) throw new Error("unknown computer");
        const result = await remote.link.request("live.world", request.since === null ? {} : { since: request.since });
        if (LiveUnchanged.safeParse(result).success) return post({ kind: "live", id: request.id, world: null });
        post({ kind: "live", id: request.id, world: LiveWorld.parse(result) });
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        post({ kind: "live", id: request.id, world: null });
      }
    };
    watchers.add(post);
    port.on("message", (event) => {
      const request = ComputersRequest.safeParse(event.data);
      if (request.success) void live(request.data);
    });
    port.on("close", () => watchers.delete(post));
    port.start();
    post(tunnels());
  };

  const adopt = (role: RemotePortRole, computerId: string | null, port: MessagePortMain) => {
    if (role === "computers") return serveComputers(port);
    const remote = computerId ? remotes.get(computerId) : undefined;
    if (!remote || remote.controls.size + remote.attachments >= maxPortsPerComputer) return port.close();
    if (role === "attach") {
      remote.attachments++;
      serveAttachment(port, remote.link, () => remote.attachments--);
      return;
    }
    const control = serveControl(port, remote.link, () => remote.controls.delete(control));
    remote.controls.add(control);
  };

  const handle = (data: unknown, ports: readonly MessagePortMain[]) => {
    const parsed = Message.safeParse(data);
    if (!parsed.success) return false;
    const message = parsed.data;
    if (message.kind === "computers:set") set(message.computers, message.sshCommand);
    else if (message.kind === "computers:retry") remotes.get(message.computerId)?.tunnel.retry();
    else if (message.kind === "computers:files") {
      const [port] = ports;
      if (port) void serveFiles(port, message, remotes.get(message.computerId)?.link);
    } else {
      const [port] = ports;
      if (port) adopt(message.role, message.computerId, port);
    }
    return true;
  };

  const stop = () => {
    for (const remote of remotes.values()) remote.tunnel.stop();
  };

  return { handle, stop };
};

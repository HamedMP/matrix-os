import type { MessagePortMain } from "electron";

import {
  ControlRequest,
  EndTerminal,
  LayoutWrite,
  LiveEdit,
  ListAgents,
  RenameTerminal,
  StartTerminal,
  TerminalImage,
  TerminalHistory,
  type ControlMessage,
  type ControlMethod,
} from "@mos/contracts";
import { z } from "zod";

import { RpcError, type CoreLink } from "./core-link.ts";

const paramsOf: Record<ControlMethod, z.ZodType> = {
  "agents.list": ListAgents,
  "live.edit": LiveEdit,
  "terminals.start": StartTerminal,
  "terminals.history": TerminalHistory.transform(({ data, ...part }) => ({
    ...part,
    data: Buffer.from(data).toString("hex"),
  })),
  "terminals.image": TerminalImage.transform(({ data, ...part }) => ({
    ...part,
    data: Buffer.from(data).toString("hex"),
  })),
  "terminals.rename": RenameTerminal,
  "terminals.end": EndTerminal,
  "layout.read": z.strictObject({}),
  "layout.write": LayoutWrite,
};

export const serveControl = (port: MessagePortMain, link: CoreLink, onDone: () => void) => {
  let open = true;
  const post = (message: ControlMessage) => {
    if (open) port.postMessage(message);
  };
  const finish = () => {
    if (!open) return;
    open = false;
    stop();
    port.close();
    onDone();
  };

  const call = async (request: ControlRequest) => {
    const params = paramsOf[request.method].safeParse(request.params);
    if (!params.success) return post({ kind: "error", id: request.id, code: -32602, message: "invalid params" });
    try {
      post({ kind: "reply", id: request.id, result: await link.request(request.method, params.data) });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const code = error instanceof RpcError ? error.code : -32000;
      post({ kind: "error", id: request.id, code, message: code === -32000 ? "unavailable" : "rejected" });
    }
  };

  port.on("message", (event) => {
    const request = ControlRequest.safeParse(event.data);
    if (!request.success) return finish();
    void call(request.data);
  });
  port.on("close", finish);
  port.start();
  const facts = () => post({ kind: "facts", facts: { terminals: [...link.facts] } });
  const stop = link.followFacts(facts);
  post({ kind: "status", status: link.status });
  facts();
  return { status: () => post({ kind: "status", status: link.status }), facts, close: finish };
};

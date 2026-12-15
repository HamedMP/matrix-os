import type { MessagePortMain } from "electron";

import {
  AttachedTerminal,
  AttachRequest,
  creditWindow,
  frameKind,
  TerminalEnd,
  type AttachMessage,
} from "@mos/contracts";

import { RpcError, type CoreLink } from "./core-link.ts";

const sessionNotFound = -32004;

export const serveAttachment = (port: MessagePortMain, link: CoreLink, onDone: () => void) => {
  let channel = 0;
  let outstanding = 0;
  let state: "idle" | "attaching" | "attached" | "done" = "idle";

  const post = (message: AttachMessage) => {
    if (state !== "done") port.postMessage(message);
  };

  const finish = () => {
    if (state === "done") return;
    if (channel !== 0) {
      link.unbind(channel);
      link.send(channel, frameKind.close, new Uint8Array(0));
    }
    state = "done";
    port.close();
    onDone();
  };

  const parseEnd = (payload: Buffer) => {
    if (payload.byteLength === 0) return null;
    try {
      const end = TerminalEnd.safeParse(JSON.parse(payload.toString("utf8")));
      return end.success ? end.data : null;
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  };

  const closed = (payload: Buffer) => {
    channel = 0;
    const end = parseEnd(payload);
    if (end && end.reason !== "engine-restarted") post({ kind: "end", end });
    else post({ kind: "failed", reason: "unavailable" });
    finish();
  };

  const sink = {
    resize: (cols: number, rows: number) => post({ kind: "resize", cols, rows }),
    data: (payload: Buffer) => {
      outstanding += payload.byteLength;
      post({ kind: "data", data: new Uint8Array(payload) });
    },
    closed,
  };

  const attached = () => state === "attached";

  const bindEarly = (result: unknown) => {
    const reply = AttachedTerminal.safeParse(result);
    if (!reply.success) return;
    if (state !== "attaching") {
      link.send(reply.data.channel, frameKind.close, new Uint8Array(0));
      return;
    }
    channel = reply.data.channel;
    state = "attached";
    link.bind(channel, sink);
  };

  const attach = async (request: Extract<AttachRequest, { kind: "attach" }>) => {
    state = "attaching";
    try {
      const { fullHistory, ...base } = request.params;
      const params = fullHistory && link.fullHistory ? request.params : base;
      AttachedTerminal.parse(await link.request("terminals.attach", params, bindEarly));
      if (attached()) post({ kind: "attached" });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const notFound = error instanceof RpcError && error.code === sessionNotFound;
      post({ kind: "failed", reason: notFound ? "not-found" : "unavailable" });
      finish();
    }
  };

  const frame = (kind: number, payload: Uint8Array) => {
    if (state === "attached") link.send(channel, kind, payload);
  };

  port.on("message", (event) => {
    const parsed = AttachRequest.safeParse(event.data);
    if (!parsed.success) return finish();
    const request = parsed.data;
    if (request.kind === "attach") {
      if (state !== "idle") return finish();
      void attach(request);
      return;
    }
    if (request.kind === "detach") return finish();
    if (request.kind === "clipboard" || request.kind === "browse") {
      const upstream = process.parentPort;
      // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron ParentPort only takes the message
      if (attached()) upstream.postMessage(request);
      return;
    }
    if (request.kind === "input") return frame(frameKind.data, request.data);
    if (request.kind === "credit") {
      if (request.bytes > outstanding || request.bytes > creditWindow) return finish();
      outstanding -= request.bytes;
      const bytes = Buffer.alloc(4);
      bytes.writeUInt32LE(request.bytes, 0);
      return frame(frameKind.credit, bytes);
    }
    if (request.kind === "resize") {
      const bytes = Buffer.alloc(4);
      bytes.writeUInt16LE(request.cols, 0);
      bytes.writeUInt16LE(request.rows, 2);
      return frame(frameKind.resize, bytes);
    }
    if (request.kind === "focus") return frame(frameKind.focus, Uint8Array.of(request.focused ? 1 : 0));
    return frame(frameKind.facts, Buffer.from(JSON.stringify(request.display)));
  });
  port.on("close", finish);
  port.start();
};

import {
  AgentInstallations,
  AttachMessage,
  imageChunkBytes,
  ImageSaved,
  maxImageBytes,
  maxHistoryBytes,
  type SessionId,
  ControlMessage,
  LiveEdited,
  maxInputBytes,
  StartedTerminal,
  terminalPortMessage,
  type AttachRequest,
  type ControlMethod,
  type LinkStatus,
  type PortRole,
  type TerminalFacts,
} from "@mos/contracts";

import type { DesktopTerminalBridge } from "./bridge.ts";
import { TerminalsError, type TerminalsPort } from "./port.ts";

type Waiter = (port: MessagePort) => void;
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

const connecting: LinkStatus = { state: "connecting", computerId: null, core: null };
const encoder = new TextEncoder();
const callTimeoutMs = 15_000;

const randomId = () => crypto.randomUUID();

export const desktopTerminals = (bridge: DesktopTerminalBridge, remote = false): TerminalsPort => {
  const waiters = new Map<string, Waiter>();
  const pending = new Map<number, Pending>();
  const listeners = new Set<() => void>();
  let status = connecting;
  let facts: readonly TerminalFacts[] = [];
  let control: MessagePort | null = null;
  let nextId = 1;
  let saving = false;

  window.addEventListener("message", (event) => {
    const data: unknown = event.data;
    if (event.source !== window || typeof data !== "object" || data === null) return;
    if (Reflect.get(data, "type") !== terminalPortMessage) return;
    const id = Reflect.get(data, "id");
    const port = event.ports[0];
    const waiter = typeof id === "string" ? waiters.get(id) : undefined;
    if (!waiter || !port || typeof id !== "string") return;
    waiters.delete(id);
    waiter(port);
  });

  const openPort = (role: PortRole, ready: Waiter) => {
    const id = randomId();
    waiters.set(id, ready);
    bridge.requestPort(id, role);
  };

  const publish = (next: LinkStatus) => {
    status = next;
    for (const listener of listeners) listener();
  };

  openPort("control", (port) => {
    control = port;
    port.addEventListener("message", (event) => {
      const message = ControlMessage.safeParse(event.data);
      if (!message.success) return;
      if (message.data.kind === "status") return publish(message.data.status);
      if (message.data.kind === "facts") {
        facts = message.data.facts.terminals;
        return publish(status);
      }
      const waiting = pending.get(message.data.id);
      if (!waiting) return;
      pending.delete(message.data.id);
      if (message.data.kind === "reply") waiting.resolve(message.data.result);
      else waiting.reject(new TerminalsError(message.data.code === -32009 ? "conflict" : "rejected"));
    });
    port.start();
  });

  const waitForLink = () =>
    new Promise<void>((resolve, reject) => {
      const ready = () => {
        if (status.state === "connecting") return;
        clearTimeout(timer);
        listeners.delete(ready);
        resolve();
      };
      const timer = setTimeout(() => {
        listeners.delete(ready);
        reject(new TerminalsError("unavailable"));
      }, 5000);
      listeners.add(ready);
    });

  const call = async (method: ControlMethod, params: Record<string, unknown>) => {
    if (remote && status.state === "connecting") await waitForLink();
    return new Promise<unknown>((resolve, reject) => {
      if (!control || status.state !== "ready") return reject(new TerminalsError("unavailable"));
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new TerminalsError("unavailable"));
      }, callTimeoutMs);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      control.postMessage({ id, method, params }, []);
    });
  };

  const save = async (sessionId: SessionId, image: Blob, history: boolean) => {
    if (saving || image.size > (history ? maxHistoryBytes : maxImageBytes) || image.size === 0)
      throw new TerminalsError("rejected");
    saving = true;
    const transfer = (history ? "txt_" : "img_") + randomId();
    try {
      for (let offset = 0; offset < image.size; offset += imageChunkBytes) {
        const data = new Uint8Array(await image.slice(offset, offset + imageChunkBytes).arrayBuffer());
        const done = offset + data.length === image.size;
        const { path } = ImageSaved.parse(
          await call(history ? "terminals.history" : "terminals.image", { sessionId, transfer, offset, data, done }),
        );
        if (done && path) return path;
      }
      throw new TerminalsError("rejected");
    } finally {
      saving = false;
    }
  };
  return {
    availability: "desktop",
    status: () => status,
    facts: () => facts,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    listAgents: async (id) => {
      if (status.state === "connecting") await waitForLink();
      const computerId = status.computerId;
      if (!computerId || (remote && computerId !== id)) throw new TerminalsError("unavailable");
      return AgentInstallations.parse(await call("agents.list", { computerId }));
    },
    start: async (input) => {
      const computerId = status.computerId;
      if (!computerId) throw new TerminalsError("unavailable");
      const reply = StartedTerminal.parse(await call("terminals.start", { ...input, computerId }));
      return reply.sessionId;
    },
    ...(remote ? { editLive: async (edit) => LiveEdited.parse(await call("live.edit", edit)) } : {}),
    saveImage: (id, image) => save(id, image, false),
    saveHistory: (id, text) => save(id, text, true),
    rename: async (sessionId, title) => {
      await call("terminals.rename", { sessionId, title });
    },
    end: async (sessionId) => {
      await call("terminals.end", { sessionId });
    },
    attach: (params, handlers) => {
      let port: MessagePort | null = null;
      let closed = false;
      const queue: AttachRequest[] = [{ kind: "attach", params }];
      const send = (request: AttachRequest) => {
        if (closed) return;
        if (port) port.postMessage(request);
        else queue.push(request);
      };
      openPort("attach", (opened) => {
        if (closed) return opened.close();
        port = opened;
        opened.addEventListener("message", (event) => {
          const message = AttachMessage.safeParse(event.data);
          if (!message.success || closed) return;
          const value = message.data;
          if (value.kind === "resize") return handlers.onResize?.(value.cols, value.rows);
          if (value.kind === "attached") return handlers.onAttached();
          if (value.kind === "data") {
            const bytes = value.data.byteLength;
            return handlers.onData(value.data, () => send({ kind: "credit", bytes }));
          }
          closed = true;
          opened.close();
          if (value.kind === "end") handlers.onEnd(value.end);
          else handlers.onFailed(value.reason);
        });
        opened.start();
        for (const request of queue.splice(0)) opened.postMessage(request, []);
      });
      return {
        browse: (url) => send({ kind: "browse", url }),
        copy: (text) => send({ kind: "clipboard", text }),
        write: (data) => {
          const bytes = typeof data === "string" ? encoder.encode(data) : data;
          for (let at = 0; at < bytes.byteLength; at += maxInputBytes) {
            send({ kind: "input", data: bytes.slice(at, at + maxInputBytes) });
          }
        },
        resize: (cols, rows) => send({ kind: "resize", cols, rows }),
        focus: (focused) => send({ kind: "focus", focused }),
        facts: (display) => send({ kind: "facts", display }),
        detach: () => {
          send({ kind: "detach" });
          closed = true;
          port?.close();
        },
      };
    },
    retry: () => bridge.retry(),
    quit: (endTerminals) => bridge.quit(endTerminals),
  };
};

import { SessionId } from "@mos/contracts";

export type RelayPort = {
  readonly post: (message: object) => void;
  readonly close: () => void;
};

export type HostLink = { readonly send: (message: object) => boolean };

const methods = new Set([
  "harnesses",
  "startChat",
  "sendMessage",
  "stopTurn",
  "retryTurn",
  "answerRequest",
  "subscribe",
  "unsubscribe",
  "listSessions",
  "uploadAttachment",
  "readAttachment",
  "commands",
  "searchFiles",
  "readDiff",
  "workspace",
  "followUp",
]);

const maxPorts = 16;
const maxPendingPerPort = 128;
const maxRequestBytes = 600_000;
const maxUploadBytes = 15_000_000;
const requestCap = (method: string) => (method === "uploadAttachment" ? maxUploadBytes : maxRequestBytes);

const field = (raw: unknown, key: string): unknown =>
  typeof raw === "object" && raw !== null && key in raw ? Reflect.get(raw, key) : undefined;

type Attached = { readonly port: RelayPort; readonly sessions: Set<SessionId>; readonly pending: Set<number> };

export class AgentRelay {
  private readonly ports = new Map<number, Attached>();
  private readonly host: HostLink;
  private nextPort = 1;

  constructor(host: HostLink) {
    this.host = host;
  }

  attach(port: RelayPort) {
    if (this.ports.size >= maxPorts) {
      port.close();
      return null;
    }
    const key = this.nextPort++;
    this.ports.set(key, { port, sessions: new Set(), pending: new Set() });
    return {
      receive: (raw: unknown) => this.receive(key, raw),
      detach: () => this.detach(key),
    };
  }

  private watched(sessionId: SessionId) {
    for (const attached of this.ports.values()) if (attached.sessions.has(sessionId)) return true;
    return false;
  }

  private detach(key: number) {
    const attached = this.ports.get(key);
    if (!attached) return;
    this.ports.delete(key);
    for (const sessionId of attached.sessions) {
      if (!this.watched(sessionId)) this.host.send({ id: `drop-${key}`, method: "unsubscribe", params: { sessionId } });
    }
  }

  private reply(attached: Attached, id: number, body: { result: unknown } | { error: { message: string } }) {
    attached.pending.delete(id);
    attached.port.post({ id, ...body });
  }

  private receive(key: number, raw: unknown) {
    const attached = this.ports.get(key);
    const id = field(raw, "id");
    const method = field(raw, "method");
    if (!attached || typeof id !== "number" || !Number.isSafeInteger(id)) return;
    if (typeof method !== "string" || !methods.has(method)) {
      return this.reply(attached, id, { error: { message: "Unknown chat request." } });
    }
    const params = field(raw, "params");
    if (JSON.stringify(params ?? null).length > requestCap(method)) {
      const message = method === "uploadAttachment" ? "Images can be up to 10 MB." : "That message is too long.";
      return this.reply(attached, id, { error: { message } });
    }
    if (attached.pending.size >= maxPendingPerPort) {
      return this.reply(attached, id, { error: { message: "Too many chat requests at once." } });
    }
    const sessionId = SessionId.safeParse(field(params, "sessionId"));
    if (method === "subscribe" || method === "unsubscribe") {
      if (!sessionId.success) return this.reply(attached, id, { error: { message: "Unknown chat." } });
      if (method === "subscribe") attached.sessions.add(sessionId.data);
      else {
        attached.sessions.delete(sessionId.data);
        if (this.watched(sessionId.data)) return this.reply(attached, id, { result: { ok: true } });
      }
    }
    attached.pending.add(id);
    const sent = this.host.send({ id: `${key}:${id}`, method, params });
    if (!sent) this.reply(attached, id, { error: { message: "The chat engine is restarting. Try again." } });
  }

  fromHost(line: string) {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch (error) {
      if (error instanceof SyntaxError) return;
      throw error;
    }
    const method = field(message, "method");
    if (method === "stream") {
      const params = field(message, "params");
      const sessionId = SessionId.safeParse(field(params, "sessionId"));
      if (!sessionId.success) return;
      for (const attached of this.ports.values()) {
        if (attached.sessions.has(sessionId.data)) attached.port.post({ method: "stream", params });
      }
      return;
    }
    const id = field(message, "id");
    const match = typeof id === "string" ? /^(\d+):(\d+)$/.exec(id) : null;
    if (!match) return;
    const attached = this.ports.get(Number(match[1]));
    const portId = Number(match[2]);
    if (!attached || !attached.pending.has(portId)) return;
    const error = field(message, "error");
    if (error !== undefined) {
      const text = field(error, "message");
      this.reply(attached, portId, { error: { message: typeof text === "string" ? text : "Chat request failed" } });
    } else this.reply(attached, portId, { result: field(message, "result") });
  }

  hostDown(message = "The chat engine stopped. Try again.") {
    for (const attached of this.ports.values()) {
      for (const id of attached.pending) {
        this.reply(attached, id, { error: { message } });
      }
    }
  }

  hostRestarted() {
    for (const attached of this.ports.values()) attached.port.post({ method: "restarted" });
  }
}

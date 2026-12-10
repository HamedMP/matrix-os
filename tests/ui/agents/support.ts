import { Hono } from "hono";
import type { AgentsSocket, AgentsTransport } from "../../../packages/ui/src/agents/agents-client";
import type { AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context";
import { createAgentsInboxRoutes } from "../../../packages/gateway/src/agents/routes/inbox";
import { createAgentsApprovalRoutes } from "../../../packages/gateway/src/agents/routes/approvals";
import { createAgentsSpawnRoutes } from "../../../packages/gateway/src/agents/routes/spawn";
import { createAgentsNodeRoutes } from "../../../packages/gateway/src/agents/routes/nodes";
import { createAgentsWaitGraphRoutes } from "../../../packages/gateway/src/agents/routes/wait-graph";
import { createAgentsRaceRoutes } from "../../../packages/gateway/src/agents/routes/races";
import { OWNER } from "../../gateway/agents/support";

type Listener = (event: { data?: unknown }) => void;
export function fakeSocket(onClose: () => void = () => undefined) {
  const listeners = new Map<string, Listener[]>();
  const socket = {
    readyState: 0,
    send() {},
    close() { socket.readyState = 3; onClose(); },
    addEventListener(type: string, listener: Listener) { listeners.set(type, [...(listeners.get(type) ?? []), listener]); },
    emit(type: string, event: { data?: unknown } = {}) { for (const listener of listeners.get(type) ?? []) listener(event); },
  };
  return socket;
}

/** A socket bridged to the real stream hub, in-process. */
export function hubSocket(services: AgentOrchestrationServices, url: string): AgentsSocket {
  const cursorText = new URL(url).searchParams.get("after");
  const socket = fakeSocket(() => { void handle.then((h) => h.close()); });
  const handle = services.stream.subscribe(OWNER, cursorText === null ? null : Number(cursorText), {
    send: (frame) => queueMicrotask(() => socket.emit("message", { data: JSON.stringify(frame) })),
    close: () => socket.emit("close"),
  });
  queueMicrotask(() => { socket.readyState = 1; socket.emit("open"); });
  return socket;
}

export function gatewayTransport(services: AgentOrchestrationServices): AgentsTransport {
  const app = new Hono();
  const context = createAgentsRouteContext({
    enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER],
    resolveCaller: async (caller) => (caller.paneId === "1" ? { workspaceId: "w1", tabId: "t1" } : undefined), isHuman: () => true,
  });
  app.route("/api/agents", createAgentsInboxRoutes(context));
  app.route("/api/agents", createAgentsApprovalRoutes(context));
  app.route("/api/agents", createAgentsSpawnRoutes(context));
  app.route("/api/agents", createAgentsNodeRoutes(context));
  app.route("/api/agents", createAgentsRaceRoutes(context));
  app.route("/api/agents", createAgentsWaitGraphRoutes(context));
  return {
    request: (path, init) => Promise.resolve(app.request(path, init)),
    socketUrl: (path) => `ws://gateway.test${path}`,
    createSocket: (url) => hubSocket(services, url),
  };
}

export function downTransport(code: "network" | "teapot"): AgentsTransport {
  return {
    request: () => (code === "network" ? Promise.reject(new TypeError("fetch failed")) : Promise.resolve(new Response(JSON.stringify({ error: "kaboom: /home/matrix/secret" }), { status: 500 }))),
    socketUrl: (path) => `ws://down.test${path}`,
    createSocket: () => {
      const socket = fakeSocket();
      queueMicrotask(() => socket.emit("close"));
      return socket;
    },
  };
}


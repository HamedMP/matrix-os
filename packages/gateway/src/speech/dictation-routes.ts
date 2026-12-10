import type { createNodeWebSocket } from "@hono/node-ws";
import { CreateDictationSessionRequestSchema, DICTATION_STREAM_MAX_FRAME_BYTES, DICTATION_STREAM_PATH } from "@matrix-os/contracts/speech-live";
import type { SafeVoiceErrorCode } from "@matrix-os/contracts/voice-session";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { createOwnerRateLimiter } from "../voice/live/limits.js";
import { limitInboundMessageBytes } from "../voice/live/ws.js";
import { createDictationSessions } from "./dictation-sessions.js";
import { createDictationSocket, type DictationAdapterConnect, type DictationPeer } from "./dictation-ws.js";

const TICKET_PATH = "/api/speech/dictation-sessions";
const TICKET_REQUEST_BYTES = 2 * 1024;

interface DictationGatewayOptions {
  getPrincipal(context: Context): RequestPrincipal;
  isOwner(principal: RequestPrincipal): boolean;
  /** Combines the host, rollout and platform-admission capability gates. */
  enabled(): Promise<boolean>;
  canUseChat(ownerId: string, chatId: string): Promise<boolean>;
  connect: DictationAdapterConnect;
}

type Access = { ownerId: string } | { status: 401 | 403 | 503; code: "unauthorized" | "forbidden" | "unavailable" };

export function createDictationGateway(options: DictationGatewayOptions) {
  const sessions = createDictationSessions();
  const limiter = createOwnerRateLimiter();
  const routes = new Hono();
  let closed = false;

  async function access(context: Context): Promise<Access> {
    try {
      const principal = options.getPrincipal(context);
      if (!options.isOwner(principal)) return { status: 403, code: "forbidden" };
      if (closed || !(await options.enabled())) return { status: 503, code: "unavailable" };
      return { ownerId: principal.userId };
    } catch (error: unknown) {
      if (isRequestPrincipalError(error) && mapRequestPrincipalError(error).status === 401) {
        return { status: 401, code: "unauthorized" };
      }
      console.warn("[gateway-speech] dictation access failed", error instanceof Error ? error.name : "UnknownError");
      return { status: 503, code: "unavailable" };
    }
  }

  routes.use(TICKET_PATH, async (context, next) => {
    context.header("Cache-Control", "no-store, private");
    context.header("CDN-Cache-Control", "no-store");
    context.header("Cloudflare-CDN-Cache-Control", "no-store");
    await next();
  });
  routes.post(TICKET_PATH, bodyLimit({
    maxSize: TICKET_REQUEST_BYTES,
    onError: (context) => context.json({ error: "invalid_request" }, 413),
  }), async (context) => {
    const admission = await access(context);
    if ("status" in admission) return context.json({ error: admission.code }, admission.status);
    let raw: unknown;
    try { raw = await context.req.json(); }
    catch (error: unknown) {
      if (error instanceof SyntaxError) return context.json({ error: "invalid_request" }, 400);
      throw error;
    }
    const parsed = CreateDictationSessionRequestSchema.safeParse(raw);
    if (!parsed.success) return context.json({ error: "invalid_request" }, 400);
    if (!limiter.take(admission.ownerId)) return context.json({ error: "session_limit_reached" }, 429);
    try {
      if (parsed.data.chatId && !(await options.canUseChat(admission.ownerId, parsed.data.chatId))) {
        return context.json({ error: "forbidden" }, 403);
      }
      const ticket = sessions.issue(admission.ownerId, parsed.data);
      return ticket ? context.json(ticket, 201) : context.json({ error: "unavailable" }, 503);
    } catch (error: unknown) {
      console.warn("[gateway-speech] dictation ticket issuance failed", error instanceof Error ? error.name : "UnknownError");
      return context.json({ error: "unavailable" }, 503);
    }
  });

  function reject(peer: DictationPeer, code: SafeVoiceErrorCode): null {
    try { peer.send(JSON.stringify({ type: "error", epoch: 1, seq: 0, code })); }
    catch (error: unknown) { console.debug("[gateway-speech] dictation denial frame could not be sent", error instanceof Error ? error.name : "UnknownError"); }
    peer.close();
    return null;
  }

  /** Resolve gateway auth before upgrade. Claim capacity only once the socket exists. */
  async function prepareSocket(context: Context) {
    const admission = await access(context);
    if ("status" in admission) {
      const code = admission.status === 503 ? "unavailable" : "invalid_ticket";
      return (peer: DictationPeer) => reject(peer, code);
    }
    const { ownerId } = admission;
    const ticket = context.req.query("ticket") ?? "";
    return (peer: DictationPeer) => {
      const claim = sessions.claim(ownerId, ticket);
      if (!claim.ok) return reject(peer, claim.code);
      return createDictationSocket({ claim, peer, async connect(input) {
        if (input.request.chatId && !(await options.canUseChat(ownerId, input.request.chatId))) {
          throw new Error("Dictation chat admission was revoked");
        }
        input.signal.throwIfAborted();
        return options.connect(input);
      } });
    };
  }

  return {
    routes,
    prepareSocket,
    close() {
      closed = true;
      sessions.close();
    },
  };
}

export function registerDictationWebSocket({ app, upgradeWebSocket, gateway }: {
  app: Hono;
  upgradeWebSocket: ReturnType<typeof createNodeWebSocket>["upgradeWebSocket"];
  gateway: ReturnType<typeof createDictationGateway>;
}): void {
  app.get(DICTATION_STREAM_PATH, upgradeWebSocket(async (context) => {
    const attach = await gateway.prepareSocket(context);
    let socket: ReturnType<typeof attach> = null;
    return {
      onOpen(_event, ws) {
        if (!limitInboundMessageBytes(ws.raw, DICTATION_STREAM_MAX_FRAME_BYTES)) {
          console.warn("[gateway-speech] could not apply the dictation receiver limit");
          ws.close(1011, "unavailable");
          return;
        }
        socket = attach({
          send: (text) => ws.send(text),
          close: () => ws.close(),
          bufferedAmount: () => {
            const raw = ws.raw as { bufferedAmount?: unknown } | undefined;
            return typeof raw?.bufferedAmount === "number" ? raw.bufferedAmount : 0;
          },
        });
      },
      onMessage(event) {
        void socket?.receive(typeof event.data === "string" ? event.data : new Uint8Array());
      },
      onClose() { socket?.disconnect(); },
      onError() { socket?.disconnect(); },
    };
  }));
}

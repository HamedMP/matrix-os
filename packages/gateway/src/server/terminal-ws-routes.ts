import { Hono, type Context } from "hono";
import type { UpgradeWebSocket, WSContext } from "hono/ws";
import { z } from "zod/v4";
import { CanonicalChatIdSchema, TerminalRefSchema, TerminalTabClientFrameSchema } from "@matrix-os/contracts";
import type { TeamTerminalService } from "../collaboration/team-terminal-service.js";
import { readPreviewTerminalOwner } from "../auth.js";
import { terminalFailureCloseCode } from "../terminal/attachment-refusal.js";
import { parseTerminalInputCapabilityRequest } from "../terminal-input-capabilities.js";
import { shellWsMessageDataToString } from "../shell/index.js";
import type { RequestPrincipal } from "../request-principal.js";
import { createTerminalTabSession, type TerminalTabSession, type TerminalTabSessionDeps } from "../terminal/tab-session.js";

interface TerminalWebSocketRouteOptions extends Omit<TerminalTabSessionDeps, "telemetry"> {
  app: Hono;
  upgradeWebSocket: UpgradeWebSocket;
  captureTerminalEvent(event: string, properties?: Record<string, string | number | boolean | undefined>): void;
  getPrincipal(context: Context): RequestPrincipal;
  teamTerminals?(): Pick<TeamTerminalService, "noteOwnerInput"> | undefined;
  logUnexpectedJsonParseFailure(context: string, error: unknown): void;
}

/**
 * Register the workspace/tab socket and explicit upgrade responses for retired terminal sockets.
 * Returns the session dependencies, so App OS streams attach with the very same ones.
 */
/** credit-v1 (spec 2772 P7) stays off until its review and two-viewer qualification pass. */
export function terminalCreditEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MATRIX_TERMINAL_CREDIT_V1 === "1";
}

export function registerTerminalWebSocketRoutes(options: TerminalWebSocketRouteOptions): TerminalTabSessionDeps {
  const {
    app, upgradeWebSocket, captureTerminalEvent, getPrincipal, logUnexpectedJsonParseFailure, teamTerminals, ...sessionOptions
  } = options;
  const { logBestEffortFailure, logUnexpectedWsSendFailure } = sessionOptions;
  const reject = (ws: WSContext, code: string, message: string, closeCode: number) => {
    try { ws.send(JSON.stringify({ type: "error", code, message })); }
    catch (error: unknown) { logUnexpectedWsSendFailure("Terminal tab WebSocket error send failed", error); }
    ws.close(closeCode);
  };
  const sessionDeps: TerminalTabSessionDeps = {
    ...sessionOptions,
    telemetry: {
      attachRequest: (properties) => captureTerminalEvent("attach-request", properties),
      inputOverflow: (properties) => captureTerminalEvent("input-overflow", properties),
      runtimeError: (properties) => captureTerminalEvent("runtime-error", properties),
      close: (properties) => captureTerminalEvent("close", properties),
    },
  };
  app.get(
    "/ws/terminal/tab",
    upgradeWebSocket((c) => {
      const refResult = TerminalRefSchema.safeParse({
        workspaceId: c.req.query("workspaceId"),
        tabId: c.req.query("tabId"),
      });
      // CLIs released before the `cli` sizing fix declare a sized TTY as `client=hard`.
      const clientResult = z.enum(["browser", "canvas", "desktop", "electron", "mobile", "studio", "cli", "hard"])
        .transform((client) => client === "hard" ? "cli" as const : client)
        .safeParse(c.req.query("client"));
      const chatResult = c.req.query("chat") === undefined
        ? { success: true as const, data: undefined }
        : CanonicalChatIdSchema.safeParse(c.req.query("chat"));
      const attachmentTokenResult = c.req.query("attachmentToken") === undefined
        ? { success: true as const, data: undefined }
        : z.string().length(48).regex(/^[a-f0-9]+$/).safeParse(c.req.query("attachmentToken"));
      const leaseResult = c.req.query("lease") === undefined
        ? { success: true as const, data: undefined }
        : z.enum(["exclusive", "observe"]).safeParse(c.req.query("lease"));
      const fromSeqRaw = c.req.query("fromSeq") ?? "0";
      const colsRaw = c.req.query("cols") ?? "120";
      const rowsRaw = c.req.query("rows") ?? "36";
      const fromSeq = /^\d+$/.test(fromSeqRaw) ? Number(fromSeqRaw) : Number.NaN;
      const cols = /^\d+$/.test(colsRaw) ? Number(colsRaw) : Number.NaN;
      const rows = /^\d+$/.test(rowsRaw) ? Number(rowsRaw) : Number.NaN;
      const binaryInputRequested = parseTerminalInputCapabilityRequest(c.req.query("inputCapability"));
      const scrollCapabilityResult = z.literal("native-scroll-v1").optional().safeParse(c.req.query("scrollCapability"));
      const nativeScrollRequested = scrollCapabilityResult.success && scrollCapabilityResult.data !== undefined;
      // Credit flow control (spec 2772 P7) only for clients that ask; others keep today's stream.
      // Off until WS-1 qualifies it: MATRIX_TERMINAL_CREDIT_V1=1 turns the offer on.
      const creditRequested = c.req.query("creditCapability") === "credit-v1" && terminalCreditEnabled();
      const validNumbers = Number.isSafeInteger(fromSeq) && fromSeq >= 0
        && Number.isSafeInteger(cols) && cols >= 20 && cols <= 500
        && Number.isSafeInteger(rows) && rows >= 5 && rows <= 200;
      let session: TerminalTabSession | null = null;

      return {
        onOpen(_event, ws) {
          if (!refResult.success || !clientResult.success || !chatResult.success || !scrollCapabilityResult.success
            || !attachmentTokenResult.success || !leaseResult.success || !validNumbers) {
            reject(ws, "invalid_request", "Invalid request", 4400);
            return;
          }
          let principal: RequestPrincipal;
          try {
            principal = getPrincipal(c);
          } catch (error: unknown) {
            logBestEffortFailure("Terminal tab authorization failed", error);
            reject(ws, "attach_failed", "Shell attach failed", terminalFailureCloseCode(error));
            return;
          }
          session = createTerminalTabSession(sessionDeps, {
            principal,
            previewOwnerId: readPreviewTerminalOwner(c),
            terminalRef: refResult.data,
            client: clientResult.data,
            lease: leaseResult.data,
            cols,
            rows,
            fromSeq,
            chatId: chatResult.data,
            attachmentToken: attachmentTokenResult.data,
            binaryInput: binaryInputRequested,
            nativeScroll: nativeScrollRequested,
            credit: creditRequested,
            teamTerminals,
          }, {
            send: (frame) => { ws.send(JSON.stringify(frame)); },
            close: (code, reason) => { ws.close(code, reason); },
          });
        },
        onMessage(event, ws) {
          const raw = shellWsMessageDataToString(event.data);
          if (raw === null) return;
          let frame: unknown;
          try { frame = JSON.parse(raw); }
          catch (error) {
            logUnexpectedJsonParseFailure("Failed to parse terminal tab WebSocket message", error);
            ws.close(1007);
            return;
          }
          const parsed = TerminalTabClientFrameSchema.safeParse(frame);
          if (!parsed.success) {
            reject(ws, "invalid_message", "Invalid message", 1002);
            return;
          }
          session?.receive(parsed.data);
        },
        onClose() {
          session?.close();
        },
      };
    }),
  );

  const clientUpgradeRequired = (c: Context) => c.json({
    error: "client_upgrade_required",
    message: "Upgrade Matrix OS to use terminal workspaces.",
  }, 426);
  app.get("/ws/terminal/session", clientUpgradeRequired);
  app.get("/ws/terminal", clientUpgradeRequired);
  return sessionDeps;
}

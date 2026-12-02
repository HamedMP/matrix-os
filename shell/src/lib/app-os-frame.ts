import { AppGenerateContextSchema } from "@matrix-os/contracts";
import { APP_OS_ERROR_MESSAGES, APP_OS_OPERATIONS, AppOsError, appOsFailure, type AppOsCallReply, type AppOsErrorCode, type AppOsScope } from "@matrix-os/contracts/app-os";
import { z } from "zod/v4";
import type { AppOsHost, AppOsHostOptions } from "./app-os-host";

/** Calls, streams and tasks one document may have open here, counting those that wait for the owner. */
const MAX_PENDING = 32;
/** A sandboxed app frame has an opaque origin. Legacy file apps may share the shell's. */
const OPAQUE_ORIGIN = "null";

const DocumentIdSchema = z.string().min(1).max(64);
const RequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("describe") }),
  z.strictObject({ kind: z.literal("call"), operation: z.string().max(128), input: z.unknown() }),
  z.strictObject({ kind: z.literal("open"), operation: z.string().max(128), input: z.unknown() }),
]);
const StreamMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("data"), frame: z.unknown() }),
  z.strictObject({ type: z.literal("close") }),
]);

/** What an app may see of an error. The installation stays with the host. */
export function appFacingAppOsError(error: { code: AppOsErrorCode; scope?: AppOsScope }) {
  return { code: error.code, message: APP_OS_ERROR_MESSAGES[error.code], ...(error.scope ? { scope: error.scope } : {}) };
}
function appFacingReply(reply: AppOsCallReply) {
  return reply.ok ? { ok: true, result: reply.result } : { ok: false, error: appFacingAppOsError(reply.error) };
}

interface AppDocument { app: string; id: string; host: AppOsHost; pending: number; disposed: boolean }

/**
 * The trusted end of `MatrixOS.os`, `generate()` and `navigate()` for one app
 * viewer. It names the app itself and serves one loaded document at a time:
 * another document, or another app, ends everything the previous one started.
 */
export function createAppOsFrameBridge({ createHost, forgetViewer }: {
  createHost(options: Pick<AppOsHostOptions, "app" | "viewerId" | "documentId">): AppOsHost;
  forgetViewer(id: string): void;
}) {
  const viewerId = crypto.randomUUID();
  let key: { app: string; value: string } | null = null;
  let current: AppDocument | null = null;

  /** Injected into the app's document. A page the frame navigates to cannot know it, nor can the previous app. */
  function documentKey(app: string): string {
    if (key?.app !== app) key = { app, value: crypto.randomUUID() };
    return key.value;
  }
  function dispose(): void {
    const ended = current;
    current = null;
    if (!ended) return;
    ended.disposed = true;
    ended.host.dispose();
  }
  function documentOf(data: Record<string, unknown>, app: string): AppDocument | null {
    const id = DocumentIdSchema.safeParse(data.documentId);
    if (!id.success || data.app !== app || data.documentKey !== documentKey(app)) return null;
    if (current?.id !== id.data || current.app !== app) {
      dispose();
      current = { app, id: id.data, host: createHost({ app, viewerId, documentId: crypto.randomUUID() }), pending: 0, disposed: false };
    }
    return current;
  }

  async function serve(document: AppDocument, payload: unknown, port: MessagePort): Promise<void> {
    const request = RequestSchema.safeParse(payload);
    if (request.success && request.data.kind === "open") return serveStream(document, request.data, port);
    let reply: unknown = appOsFailure("invalid_request");
    try {
      if (request.success) {
        reply = request.data.kind === "describe" ? await document.host.describe()
          : appFacingReply(await document.host.call(request.data.operation, request.data.input));
      }
    } catch (error: unknown) {
      console.warn("[app-os] request unavailable", error instanceof Error ? error.name : "UnknownError");
      reply = appOsFailure("unavailable");
    }
    port.postMessage(reply);
    port.close();
  }

  async function serveStream(document: AppDocument, { operation, input }: { operation: string; input?: unknown }, port: MessagePort): Promise<void> {
    const end = (message: unknown) => { port.postMessage(message); port.close(); };
    try {
      const stream = await document.host.open(operation, input, {
        onEvent: (event) => port.postMessage({ type: "event", event }),
        onClose: (reason) => end({ type: "closed", reason }),
      });
      port.onmessage = ({ data }: MessageEvent) => {
        const message = StreamMessageSchema.safeParse(data);
        try {
          if (message.success && message.data.type === "data") stream.send(message.data.frame);
          else stream.close();
        } catch (error: unknown) {
          console.warn("[app-os] stream input refused", error instanceof Error ? error.name : "UnknownError");
          stream.close();
        }
      };
      port.postMessage({ type: "opened" });
    } catch (error: unknown) {
      end({ type: "error", error: appFacingAppOsError(error instanceof AppOsError ? error : new AppOsError("unavailable")) });
    }
  }

  function track(document: AppDocument, work: Promise<void>): void {
    document.pending++;
    void work.catch((error: unknown) => console.warn("[app-os] request failed", error instanceof Error ? error.name : "UnknownError"))
      .finally(() => { document.pending--; });
  }

  return {
    documentKey,
    /** The document went away. What the owner refused this viewer stays refused. */
    dispose,
    /** The viewer closed or shows another app, so a later document may ask again. */
    close(): void {
      dispose();
      forgetViewer(viewerId);
    },
    /** True when the message is finished with here. A task message that may go on returns false. */
    handleMessage(event: MessageEvent, { app, source }: { app: string; source: MessageEventSource | null | undefined }): boolean {
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null || !("type" in data)) return false;
      const message = data as Record<string, unknown>;
      const task = message.type === "os:generate" || message.type === "os:navigate";
      const ending = message.type === "os:bridge-dispose";
      if (!task && !ending && message.type !== "os:app-os") return false;
      if (!source || event.source !== source || (event.origin !== OPAQUE_ORIGIN && event.origin !== window.location.origin)) return !ending;
      if (ending) {
        // A late goodbye from the previous document must not end the next one.
        if (message.app === app && (message.documentId === undefined || message.documentId === current?.id)) dispose();
        return false;
      }
      const document = documentOf(message, app);
      if (task) return document === null;
      const port = event.ports[0];
      if (!document || !port) { port?.close(); return true; }
      if (document.pending >= MAX_PENDING) {
        const failure = appOsFailure("busy");
        port.postMessage(isOpen(message.payload) ? { type: "error", error: failure.error } : failure);
        port.close();
        return true;
      }
      track(document, serve(document, message.payload, port));
      return true;
    },
    /** Starts agent work for the document that just asked, once `kernel.submit` accepts its exact text. */
    submitTask(text: string, deliver: () => void): void {
      const document = current;
      const context = AppGenerateContextSchema.safeParse(text);
      if (!document || !context.success || document.pending >= MAX_PENDING) {
        console.warn("[app-os] app task refused");
        return;
      }
      track(document, (async () => {
        const reply = await document.host.call("kernel.submit", { context: context.data });
        if (document.disposed) return;
        if (reply.ok && APP_OS_OPERATIONS["kernel.submit"].output.safeParse(reply.result).success) deliver();
        else console.warn("[app-os] app task refused", reply.ok ? "invalid_reply" : reply.error.code);
      })());
    },
  };
}

function isOpen(payload: unknown): boolean {
  return typeof payload === "object" && payload !== null && "kind" in payload && payload.kind === "open";
}

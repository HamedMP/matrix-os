import { AppGenerateContextSchema } from "@matrix-os/contracts";
import { APP_OS_OPERATIONS, AppOsError, appOsFailure, appOsUtf8Bytes, isAppOsAppOperationName } from "@matrix-os/contracts/app-os";
import { appFacingAppOsError, appFacingAppOsReply, createUnreadOutput, type AppOsBinding, type AppOsHost, type AppOsHostOptions } from "@matrix-os/ui/app-os-host";
import { randomUUID } from "@matrix-os/ui/random-uuid";
import { z } from "zod/v4";

/** Calls, streams and tasks one document may have open here, counting those that wait for the owner. */
const MAX_PENDING = 32;
/** A sandboxed app frame has an opaque origin. Legacy file apps may share the shell's. */
const OPAQUE_ORIGIN = "null";

/** Loads of one viewer whose documents may still send something: the shown one always, and the latest others. */
const MAX_LOADS = 4;
/** Ended documents whose late messages are recognized. */
const MAX_ENDED = 16;

const DocumentIdSchema = z.string().min(1).max(64);
/** An app's own operation. The client checks this too, but a page can skip the client. */
const OperationSchema = z.string().refine(isAppOsAppOperationName);
const RequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("describe") }),
  z.strictObject({ kind: z.literal("call"), operation: OperationSchema, input: z.unknown() }),
  z.strictObject({ kind: z.literal("open"), operation: OperationSchema, input: z.unknown() }),
]);
const StreamMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("data"), frame: z.unknown() }),
  /** Confirms one delivered event. */
  z.strictObject({ type: z.literal("ack") }),
  z.strictObject({ type: z.literal("close") }),
]);

/** One HTML the viewer injected, with the installation that was there before it was fetched. */
interface AppLoad {
  /** The runtime slug that picked the HTML. The gateway resolves approvals from the same one. */
  slug: string;
  /** Which `beginLoad` this is. Their checks can end in any order. */
  generation: number;
  binding: AppOsBinding;
  documentId: string | null;
  checking: boolean;
  /** A later load is on its way, or was asked for. */
  superseded: boolean;
}
interface AppDocument { app: string; id: string; host: AppOsHost; pending: number; disposed: boolean }

/**
 * The trusted end of `MatrixOS.os`, `generate()` and `navigate()` for one app
 * viewer. It names the app itself and serves one loaded document at a time:
 * another document, or another app, ends everything the previous one started.
 */
export function createAppOsFrameBridge({ createHost, readBinding, onReplaced, forgetViewer }: {
  createHost(options: Pick<AppOsHostOptions, "app" | "viewerId" | "documentId" | "binding" | "onUnbound">): AppOsHost;
  readBinding(slug: string): Promise<AppOsBinding>;
  /** Another installation is there now, or one can be read where the read before the load failed, so the viewer has to load the app again. */
  onReplaced(): void;
  forgetViewer(id: string): void;
}) {
  const viewerId = randomUUID();
  /** By the key injected into the document. A page the frame navigates to cannot know it, nor can the previous app. */
  const loads = new Map<string, AppLoad>();
  let ahead: { slug: string; binding: Promise<AppOsBinding> } | null = null;
  let current: AppDocument | null = null;
  /** The key in the document the viewer shows. */
  let shown: string | null = null;
  let closes = 0;
  let generations = 0;
  /** Documents that said goodbye or lost their place, oldest first. Nothing they still send starts work. */
  const ended: string[] = [];

  const loadOf = (key: unknown): AppLoad | undefined => typeof key === "string" ? loads.get(key) : undefined;
  /** Starts the read that the next `beginLoad` of the app uses, so it can run beside other work. */
  async function prepareLoad(slug: string): Promise<void> {
    ahead = { slug, binding: readBinding(slug) };
    await ahead.binding;
  }
  /** Await this before fetching the app's HTML. Resolves with the key to inject into it. */
  async function beginLoad(slug: string): Promise<string> {
    const prepared = ahead?.slug === slug ? ahead.binding : null;
    ahead = null;
    for (const load of loads.values()) load.superseded = true;
    const key = randomUUID();
    const opened = closes;
    const generation = ++generations;
    const binding = await (prepared ?? readBinding(slug));
    if (opened !== closes) return key;
    loads.set(key, { slug, generation, binding, documentId: null, checking: false, superseded: generation !== generations });
    for (const [old] of [...loads].sort(([, one], [, other]) => one.generation - other.generation)) {
      if (loads.size > MAX_LOADS && old !== shown) loads.delete(old);
    }
    return key;
  }
  /** The viewer now shows the document with this key. Every earlier one ends at once, and its key no longer counts. */
  function showLoad(key: string): void {
    const next = loads.get(key);
    if (!next || shown === key) return;
    shown = key;
    for (const [old, { generation }] of loads) if (generation < next.generation) loads.delete(old);
    dispose();
  }
  /** A page can reload itself at any time. It keeps its installation, and gets a new frame when there is another one. */
  async function checkReload(load: AppLoad): Promise<void> {
    if (load.checking || load.superseded) return;
    load.checking = true;
    const installation = (await readBinding(load.slug))?.installation;
    load.checking = false;
    if (!installation || installation === load.binding?.installation || load.superseded) return;
    load.superseded = true;
    onReplaced();
  }
  function retire(id: string): void {
    if (ended.includes(id)) return;
    ended.push(id);
    if (ended.length > MAX_ENDED) ended.shift();
  }
  function dispose(): void {
    const last = current;
    current = null;
    if (!last) return;
    retire(last.id);
    last.disposed = true;
    last.host.dispose();
  }
  function documentOf(data: Record<string, unknown>, app: string): AppDocument | null {
    const id = DocumentIdSchema.safeParse(data.documentId);
    const load = loadOf(data.documentKey);
    if (!id.success || data.app !== app || !load || ended.includes(id.data)) return null;
    if (current?.id !== id.data || current.app !== app) {
      dispose();
      if (load.documentId !== null) void checkReload(load);
      load.documentId = id.data;
      current = { app, id: id.data, host: createHost({ app: load.slug, viewerId, documentId: randomUUID(), binding: load.binding, onUnbound: () => { void checkReload(load); } }), pending: 0, disposed: false };
    }
    return current;
  }

  async function serve(document: AppDocument, payload: unknown, port: MessagePort): Promise<void> {
    const request = RequestSchema.safeParse(payload);
    if (request.success && request.data.kind === "open") return serveStream(document, request.data, port);
    const invalid = appOsFailure("invalid_request");
    let reply: unknown = isOpen(payload) ? { type: "error", error: invalid.error } : invalid;
    try {
      if (request.success) {
        reply = request.data.kind === "describe" ? await document.host.describe()
          : appFacingAppOsReply(await document.host.call(request.data.operation, request.data.input));
      }
    } catch (error: unknown) {
      console.warn("[app-os] request unavailable", error instanceof Error ? error.name : "UnknownError");
      reply = appOsFailure("unavailable");
    }
    port.postMessage(reply);
    port.close();
  }

  async function serveStream(document: AppDocument, { operation, input }: { operation: string; input?: unknown }, port: MessagePort): Promise<void> {
    const unread = createUnreadOutput();
    let ended = false;
    const end = (message: unknown) => { ended = true; port.postMessage(message); port.close(); };
    try {
      const stream = await document.host.open(operation, input, {
        onEvent: (event) => {
          if (ended) return;
          if (unread.add(appOsUtf8Bytes(JSON.stringify(event)))) { port.postMessage({ type: "event", event }); return; }
          end({ type: "closed", reason: "overflow" });
          stream.close();
        },
        onClose: (reason) => end({ type: "closed", reason }),
      });
      port.onmessage = ({ data }: MessageEvent) => {
        const message = StreamMessageSchema.safeParse(data);
        try {
          if (message.success && message.data.type === "data") stream.send(message.data.frame);
          else if (message.success && message.data.type === "ack") unread.confirm();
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
    prepareLoad,
    beginLoad,
    showLoad,
    /** For a file request of the document with this key. */
    installationOf: (key: unknown): string | undefined => loadOf(key)?.binding?.installation,
    /** The document went away. What the owner refused this viewer stays refused. */
    dispose,
    /** The viewer closed or shows another app, so a later document may ask again. */
    close(): void {
      dispose();
      closes++;
      // A reload check still under way must not reload what the viewer shows next.
      for (const load of loads.values()) load.superseded = true;
      loads.clear();
      shown = null;
      ahead = null;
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
        if (message.app !== app) return false;
        if (message.documentId === undefined || message.documentId === current?.id) dispose();
        else {
          const id = DocumentIdSchema.safeParse(message.documentId);
          if (id.success) retire(id.data);
        }
        return false;
      }
      const document = documentOf(message, app);
      if (task) return document === null;
      const port = event.ports[0];
      if (!port) return true;
      if (!document || document.pending >= MAX_PENDING) {
        // The page waits for an answer, also one whose document is no longer served.
        const failure = appOsFailure(document ? "busy" : "unavailable");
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

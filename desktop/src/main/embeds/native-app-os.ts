import {
  APP_OS_CALL_PATH, APP_OS_HOST_TIMEOUT_MS, APP_OS_OPERATIONS, APP_OS_PROMPT_TIMEOUT_MS, APP_OS_SOCKET_PATH,
  AppOsError, MAX_APP_OS_CALL_REPLY_BYTES, MAX_APP_OS_STREAM_BUFFER_BYTES, appOsFailure, appOsUtf8Bytes, isAppOsAppOperationName,
} from "@matrix-os/contracts/app-os";
import {
  appFacingAppOsError, appFacingAppOsReply, appPermissionCopy, createAppGrantsClient, createAppOsHost, createApprovalQueue, readAppOsBinding,
  type AppOsBinding, type AppOsHost, type AppOsHostOptions, type AppOsWebSocket, type AppPermissionAsk,
} from "@matrix-os/ui/app-os-host";
import { randomUUID } from "node:crypto";
import type { BaseWindow, IpcMain, IpcMainEvent, MessageBoxOptions, MessagePortMain } from "electron";
import type { NativeAppOpenRequest, NativeAppOpenTarget } from "../../shared/native-app-open";
import { NATIVE_APP_OS_CHANNEL, NATIVE_APP_OS_MAX_PENDING, NativeAppOsRequestSchema, type NativeAppOsMessage, type NativeAppOsRequest } from "../../shared/native-app-os";
import { NativeAppHttpError, requestNativeAppJson, type CapabilitySender, type NativeAppRequesterOptions } from "./native-app-capabilities";

const MAX_GRANT_REPLY_BYTES = 256 * 1024;
const GRANT_TIMEOUT_MS = 10_000;

export interface NativeAppOsOptions extends NativeAppRequesterOptions {
  /** The installed app's entry in the catalog. Its name is shown to the owner. */
  resolveApp(request: NativeAppOpenRequest): Promise<NativeAppOpenTarget>;
  ask(request: AppPermissionAsk): Promise<boolean>;
  /** After each approval is saved, so an open permissions list can load again. */
  onGranted?(): void;
  createSocket?(url: string, headers: Record<string, string>): AppOsWebSocket;
}
/** The registration of one loaded document. Its controller aborts on navigation, destruction and every auth or computer change. */
export interface NativeAppOsIdentity {
  appIdentity: string;
  /** Picks the HTML, and so the app whose approvals count. */
  routeSlug: string;
  controller: AbortController;
  /** The only installation its document may use. */
  binding: AppOsBinding;
}
/** One embedded view: what was read before it loaded, and what to do when a later document of it finds another installation. */
export interface NativeAppOsLoad {
  binding: AppOsBinding;
  /** Call it when a read of the installation starts, and the result with the answer. False: a later read answered first. */
  beginRead?(): (next: AppOsBinding) => boolean;
  onReplaced(next: AppOsBinding): void;
}
export interface NativeAppOsDocument {
  identity: NativeAppOsIdentity;
  /** The embedded view. A refusal lasts as long as it does, and its id is never used again. */
  viewerId: string;
  /** True while this registration is the sender's current one. */
  isCurrent(): boolean;
}
interface Stream { handle: Awaited<ReturnType<AppOsHost["open"]>> | null; opened: boolean; unread: number[] }
export interface NativeAppOs {
  connect(document: NativeAppOsDocument, port: MessagePortMain): void;
  /** Await this before loading the app's document, for at most 5 s. Never rejects. */
  readBinding(routeSlug: string): Promise<AppOsBinding>;
  /** Resolves true once the gateway accepts an app task. */
  submitTask(document: NativeAppOsDocument, context: string): Promise<boolean>;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

/** A native dialog, because embedded app views draw above everything the renderer shows. */
export function createNativeAppPermissionDialog({ getWindow, showMessageBox }: {
  getWindow(): BaseWindow | null;
  showMessageBox(window: BaseWindow, options: MessageBoxOptions): Promise<{ response: number }>;
}) {
  return async ({ name, scope, signal }: AppPermissionAsk): Promise<boolean> => {
    const window = getWindow();
    if (!window || window.isDestroyed() || signal.aborted) return false;
    const copy = appPermissionCopy({ name, scope });
    const { response } = await showMessageBox(window, {
      type: "warning", message: copy.title, detail: [copy.permission, copy.warning, copy.note].join("\n\n"),
      buttons: [copy.deny, copy.allow], defaultId: 0, cancelId: 0, noLink: true, signal,
    });
    return response === 1 && !signal.aborted;
  };
}

// Node's WebSocket takes headers, so the bearer stays out of the URL.
const createAuthenticatedSocket = (url: string, headers: Record<string, string>): AppOsWebSocket =>
  new (WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => AppOsWebSocket)(url, { headers });

/** The App OS host of every embedded app. Owner credentials stay in this process. */
export function createNativeAppOs(options: NativeAppOsOptions): NativeAppOs {
  const createSocket = options.createSocket ?? createAuthenticatedSocket;
  const grants = createAppGrantsClient({
    request: (method, path, body) => requestNativeAppJson(options, path,
      { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, MAX_GRANT_REPLY_BYTES, undefined, GRANT_TIMEOUT_MS),
  });
  if (options.onGranted) grants.onGranted(options.onGranted);
  const approvals = createApprovalQueue({ ask: options.ask, grant: (request) => grants.grant(request), timeoutMs: APP_OS_PROMPT_TIMEOUT_MS });
  /** How to end the connected page of a registration. */
  const connections = new WeakMap<AbortController, () => void>();
  const taskHosts = new WeakMap<AbortController, AppOsHost>();

  async function appName({ routeSlug }: NativeAppOsIdentity): Promise<string> {
    try { return (await options.resolveApp({ name: routeSlug, path: `matrix-app:${routeSlug}` })).name; }
    catch (error: unknown) {
      console.warn("[native-app-os] app name unavailable", errorName(error));
      return routeSlug;
    }
  }

  const post: AppOsHostOptions["post"] = async (body, signal) => {
    try {
      return { status: 200, reply: await requestNativeAppJson(options, APP_OS_CALL_PATH, { method: "POST", body }, MAX_APP_OS_CALL_REPLY_BYTES, signal, APP_OS_HOST_TIMEOUT_MS) };
    } catch (error: unknown) {
      if (error instanceof NativeAppHttpError) return { status: error.status };
      throw error;
    }
  };

  function createHost({ identity, viewerId, isCurrent }: NativeAppOsDocument): AppOsHost {
    const requireCurrent = () => { if (!isCurrent()) throw new AppOsError("unavailable"); };
    return createAppOsHost({
      app: identity.routeSlug, binding: identity.binding, viewerId, documentId: randomUUID(), approvals, appName: () => appName(identity),
      async post(body, signal) {
        requireCurrent();
        return post(body, signal);
      },
      async openSocket(installation) {
        requireCurrent();
        const token = options.getToken();
        const url = new URL(APP_OS_SOCKET_PATH, options.getGatewayOrigin());
        if (!token || !["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new AppOsError("unavailable");
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        url.searchParams.set("app", identity.routeSlug);
        url.searchParams.set("installation", installation);
        return createSocket(url.toString(), { authorization: `Bearer ${token}` });
      },
    });
  }

  return {
    readBinding: (routeSlug) => readAppOsBinding({ app: routeSlug, post }),
    connect(document, port) {
      const { controller } = document.identity;
      // One page per registration: a second port means the first page is on its way out.
      connections.get(controller)?.();
      const host = createHost(document);
      const streams = new Map<number, Stream>();
      let pending = 0;
      let ended = false;

      const send = (message: NativeAppOsMessage) => { if (!ended) port.postMessage(message); };
      function end(): void {
        if (ended) return;
        controller.signal.removeEventListener("abort", end);
        if (connections.get(controller) === end) connections.delete(controller);
        // Streams say goodbye first, for a page that stays after a sign-out.
        host.dispose();
        ended = true;
        streams.clear();
        port.close();
      }

      /** Node can hand over `opened` and the first events in one go, before `host.open` resolves here. */
      function announce(id: number, stream: Stream): void {
        if (!stream.opened) send({ id, type: "opened" });
        stream.opened = true;
      }

      /**
       * Counts what the page has not confirmed, so a page that stopped reading
       * loses that stream instead of filling this process. One event larger than
       * the limit, a snapshot, may be on its way besides.
       */
      function deliver(id: number, event: unknown): void {
        const stream = streams.get(id);
        if (!document.isCurrent()) { end(); return; }
        if (!stream) return;
        announce(id, stream);
        const text = JSON.stringify(event);
        const bytes = appOsUtf8Bytes(text);
        const large = (size: number) => size > MAX_APP_OS_STREAM_BUFFER_BYTES;
        const small = stream.unread.reduce((total, size) => total + (large(size) ? 0 : size), 0);
        if (large(bytes) ? stream.unread.some(large) : large(small + bytes)) {
          streams.delete(id);
          stream.handle?.close();
          send({ id, type: "closed", reason: "overflow" });
          return;
        }
        stream.unread.push(bytes);
        send({ id, type: "event", text });
      }

      async function open(id: number, operation: string, input: unknown): Promise<void> {
        const stream: Stream = { handle: null, opened: false, unread: [] };
        streams.set(id, stream);
        try {
          stream.handle = await host.open(operation, input, {
            onEvent: (event) => deliver(id, event),
            onClose: (reason) => {
              if (!streams.delete(id)) return;
              announce(id, stream);
              send({ id, type: "closed", reason });
            },
          });
          if (streams.get(id) === stream) announce(id, stream);
          else stream.handle.close();
        } catch (error: unknown) {
          streams.delete(id);
          send({ id, type: "error", error: appFacingAppOsError(error instanceof AppOsError ? error : new AppOsError("unavailable")) });
        }
      }

      async function answer(request: Extract<NativeAppOsRequest, { kind: "describe" | "call" }>): Promise<void> {
        let reply: Parameters<typeof appFacingAppOsReply>[0];
        try {
          reply = request.kind === "call" ? await host.call(request.operation, request.input) : { ok: true, result: await host.describe() };
        } catch (error: unknown) {
          reply = appOsFailure("unavailable");
          console.warn("[native-app-os] request unavailable", errorName(error));
        }
        if (document.isCurrent()) send({ id: request.id, type: "reply", reply: appFacingAppOsReply(reply) });
        else end();
      }

      function receive(request: NativeAppOsRequest): void {
        const { id } = request;
        if (request.kind === "describe" || request.kind === "call" || request.kind === "open") {
          if (streams.has(id)) { end(); return; }
          // A page can skip the client, which checks the name too.
          const refused = request.kind !== "describe" && !isAppOsAppOperationName(request.operation) ? "invalid_request"
            : pending >= NATIVE_APP_OS_MAX_PENDING ? "busy" : null;
          if (refused) {
            const error = appFacingAppOsError(new AppOsError(refused));
            send(request.kind === "open" ? { id, type: "error", error } : { id, type: "reply", reply: { ok: false, error } });
            return;
          }
          pending++;
          void (request.kind === "open" ? open(id, request.operation, request.input) : answer(request))
            .catch((error: unknown) => console.warn("[native-app-os] reply failed", errorName(error))).finally(() => { pending--; });
          return;
        }
        // Its capacity comes back here, and the socket then counts it. The stream may have closed while this was on its way.
        if (request.kind === "data") send({ id, type: "taken", bytes: request.bytes });
        const stream = streams.get(id);
        if (request.kind === "ack") stream?.unread.shift();
        else if (request.kind === "close") stream?.handle?.close();
        else if (stream?.handle) {
          try { stream.handle.send(request.frame); }
          catch (error: unknown) {
            console.warn("[native-app-os] stream input refused", errorName(error));
            stream.handle.close();
          }
        }
      }

      connections.set(controller, end);
      controller.signal.addEventListener("abort", end, { once: true });
      port.on("close", end);
      port.on("message", ({ data }) => {
        const request = NativeAppOsRequestSchema.safeParse(data);
        if (ended) return;
        if (request.success && document.isCurrent()) receive(request.data);
        else end();
      });
      port.start();
    },

    async submitTask(document, context) {
      const { controller } = document.identity;
      let host = taskHosts.get(controller);
      if (!host) {
        host = createHost(document);
        taskHosts.set(controller, host);
        controller.signal.addEventListener("abort", host.dispose, { once: true });
      }
      const reply = await host.call("kernel.submit", { context });
      return reply.ok && APP_OS_OPERATIONS["kernel.submit"].output.safeParse(reply.result).success;
    },
  };
}

/** `authorize` returns the registration of the sending app view or throws. Only its main frame may connect. */
export function registerNativeAppOsIpc(
  ipcMain: Pick<IpcMain, "on">,
  appOs: NativeAppOs,
  documentOf: (sender: CapabilitySender) => NativeAppOsDocument,
): void {
  ipcMain.on(NATIVE_APP_OS_CHANNEL, (event: IpcMainEvent) => {
    const [port, ...extra] = event.ports;
    try {
      const isMainFrame = () => !event.sender.isDestroyed() && event.senderFrame === event.sender.mainFrame;
      if (!port || extra.length > 0 || !isMainFrame()) throw new Error("Not authorized");
      const { id } = event.sender;
      appOs.connect(documentOf({ id, get url() { return isMainFrame() ? event.sender.getURL() : ""; } }), port);
    } catch (error: unknown) {
      console.warn("[native-app-os] connection refused", errorName(error));
      for (const refused of event.ports) refused.close();
    }
  });
}

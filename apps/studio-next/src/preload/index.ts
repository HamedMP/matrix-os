import { contextBridge, ipcRenderer } from "electron";
import { APPS_PARTITION, appUrl } from "../shared/apps";
import {
  BROWSER_CHANNELS, BrowserDevtoolsRequestSchema, BrowserNetworkLogResponseSchema, BrowserPartitionRequestSchema, BrowserPartitionResponseSchema,
  BrowserRouteStateSchema,
} from "../shared/browser";
import { parseCliVersion, STUDIO_CLI_VERSION_CHANNEL } from "../shared/cli";
import { parseDeepLink } from "../shared/deep-links";
import type { LocalTerminalChannel, LocalTerminalRequest, LocalTerminalResponse, StudioDeepLink, StudioHostBridge, StudioSshProgress } from "../shared/host";
import { createStreamHandle } from "../shared/local-terminal-handle";
import { createLocalTerminalStreamBridge } from "../shared/local-terminal-stream-bridge";
import { LOCAL_TERMINAL_EVENTS, LOCAL_TERMINAL_INVOKE, type LocalTerminalFact } from "../shared/local-terminals";
import {
  SSH_CHANNELS, SshConfigHostsResponseSchema, SshInstallResponseSchema, SshProbeResponseSchema, SshProgressSchema, StudioSshTargetSchema,
} from "../shared/ssh";
import {
  AppIntentSchema, keyEventInit, STUDIO_APP_INTENT_CHANNEL, STUDIO_COMMAND_CHANNEL, STUDIO_DEEP_LINK_CHANNEL, STUDIO_DEEP_LINK_READY,
  STUDIO_THEME_CHANNEL, StudioMenuCommandSchema,
} from "../shared/window-channels";

/**
 * The only bridge between the renderer and Electron main. Requests are checked
 * here and again in main; the bearer is the one credential that crosses, and
 * only for the dev door. Sandboxed: this file is bundled into one CJS entry.
 */

const localTerminalStream = createLocalTerminalStreamBridge(ipcRenderer);

// Status facts: the latest snapshot goes to each new listener first.
let latestFacts: LocalTerminalFact[] | null = null;
const factListeners = new Set<(terminals: LocalTerminalFact[]) => void>();
ipcRenderer.on("local-terminal:facts", (_event, payload) => {
  const parsed = LOCAL_TERMINAL_EVENTS["local-terminal:facts"].safeParse(payload);
  if (!parsed.success) return;
  latestFacts = parsed.data.terminals;
  for (const listener of factListeners) listener(parsed.data.terminals);
});

function listen<T>(channel: string, parse: (payload: unknown) => T | null, listener: (value: T) => void): () => void {
  const handler = (_event: unknown, payload: unknown) => {
    const value = parse(payload);
    if (value !== null) listener(value);
  };
  ipcRenderer.on(channel, handler);
  return () => { ipcRenderer.removeListener(channel, handler); };
}

const requestId = () => crypto.randomUUID();

// Menu clicks: page listeners run the command by id; until the page wires one, the item's key
// is replayed as a keydown on the window, which the page's key bindings already handle.
const commandListeners = new Set<(commandId: string) => void>();
ipcRenderer.on(STUDIO_COMMAND_CHANNEL, (_event, payload) => {
  const parsed = StudioMenuCommandSchema.safeParse(payload);
  if (!parsed.success) return;
  if (commandListeners.size > 0) {
    for (const listener of commandListeners) listener(parsed.data.id);
    return;
  }
  const init = parsed.data.keys ? keyEventInit(parsed.data.keys, process.platform === "darwin") : null;
  if (init) window.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }));
});

/** An AbortSignal from the page may arrive without its prototype through contextBridge: use it only when it works. */
function onAbort(signal: AbortSignal | undefined, action: () => void): () => void {
  if (!signal || typeof signal.addEventListener !== "function") return () => undefined;
  if (signal.aborted) { action(); return () => undefined; }
  signal.addEventListener("abort", action, { once: true });
  return () => signal.removeEventListener("abort", action);
}

const bridge: StudioHostBridge = {
  kind: "electron",
  platform: process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux",
  bearer: () => ipcRenderer.invoke("studio:bearer") as Promise<string>,
  window: (action) => { void ipcRenderer.invoke("studio:window", action); },

  localTerminals: {
    async invoke<C extends LocalTerminalChannel>(channel: C, request: LocalTerminalRequest<C>): Promise<LocalTerminalResponse<C>> {
      const contract = LOCAL_TERMINAL_INVOKE[channel];
      if (!contract) throw new Error("unknown local terminal operation");
      const parsed = contract.request.safeParse(request ?? {});
      if (!parsed.success) throw new Error("invalid local terminal request");
      const response = contract.response.safeParse(await ipcRenderer.invoke(channel, parsed.data));
      if (!response.success) throw new Error("unexpected local terminal response");
      if (channel === "local-terminal:watch") {
        const watched = LOCAL_TERMINAL_INVOKE["local-terminal:watch"].response.parse(response.data);
        if (watched.status === "ready") latestFacts = watched.terminals;
      }
      return response.data as LocalTerminalResponse<C>;
    },
    onFacts(listener) {
      factListeners.add(listener);
      if (latestFacts) listener(latestFacts);
      return () => { factListeners.delete(listener); };
    },
    stream: (attachId, handlers) => createStreamHandle((given) => localTerminalStream(attachId, given), handlers),
  },

  ssh: {
    async probe(target, signal) {
      const id = requestId();
      const checked = StudioSshTargetSchema.parse(target);
      const stop = onAbort(signal, () => { void ipcRenderer.invoke(SSH_CHANNELS.cancel, { requestId: id }); });
      try {
        const response = SshProbeResponseSchema.parse(await ipcRenderer.invoke(SSH_CHANNELS.probe, { requestId: id, target: checked }));
        if (!response.ok) throw new Error(response.message);
        return response.result;
      } finally { stop(); }
    },
    async install(target, onProgress, signal) {
      const id = requestId();
      const checked = StudioSshTargetSchema.parse(target);
      const unlisten = listen(SSH_CHANNELS.progress, (payload) => {
        const parsed = SshProgressSchema.safeParse(payload);
        return parsed.success && parsed.data.requestId === id ? parsed.data.progress : null;
      }, (progress: StudioSshProgress) => { if (typeof onProgress === "function") onProgress(progress); });
      const stop = onAbort(signal, () => { void ipcRenderer.invoke(SSH_CHANNELS.cancel, { requestId: id }); });
      try {
        const response = SshInstallResponseSchema.parse(await ipcRenderer.invoke(SSH_CHANNELS.install, { requestId: id, target: checked }));
        if (!response.ok) throw new Error(response.message);
      } finally { stop(); unlisten(); }
    },
    async configHosts() {
      return SshConfigHostsResponseSchema.parse(await ipcRenderer.invoke(SSH_CHANNELS.configHosts));
    },
  },

  cli: {
    async version() {
      const value: unknown = await ipcRenderer.invoke(STUDIO_CLI_VERSION_CHANNEL);
      return typeof value === "string" ? parseCliVersion(value) : null;
    },
  },

  onCommand(listener) {
    commandListeners.add(listener);
    return () => { commandListeners.delete(listener); };
  },

  browser: {
    async partitionFor(computer) {
      const request = BrowserPartitionRequestSchema.parse({ computer: computer ?? null });
      const response = BrowserPartitionResponseSchema.parse(await ipcRenderer.invoke(BROWSER_CHANNELS.partition, request));
      if (!response.ok) throw new Error(response.message);
      return response.partition;
    },
    async networkLog(computer) {
      return BrowserNetworkLogResponseSchema.parse(await ipcRenderer.invoke(BROWSER_CHANNELS.networkLog, { computer }));
    },
    async openDevTools(webContentsId, mode) {
      const request = BrowserDevtoolsRequestSchema.parse({ webContentsId, ...(mode ? { mode } : {}) });
      return (await ipcRenderer.invoke(BROWSER_CHANNELS.devtools, request)) === true;
    },
    onOpenTab: (listener) => listen("studio:browser-open-tab", (payload) => {
      const url = (payload as { url?: unknown } | null)?.url;
      return typeof url === "string" && /^https?:\/\//i.test(url) && url.length <= 4096 ? url : null;
    }, listener),
    onRouteState: (listener) => listen(BROWSER_CHANNELS.routeState, (payload) => {
      const parsed = BrowserRouteStateSchema.safeParse(payload);
      return parsed.success ? parsed.data : null;
    }, (change) => listener(change.computer, change.state)),
  },

  apps: {
    frame(app, computer = "primary", query = {}) {
      const src = appUrl(app, computer, query && typeof query === "object" ? query : {});
      return src ? { partition: APPS_PARTITION, src } : null;
    },
    onIntent: (listener) => listen(STUDIO_APP_INTENT_CHANNEL, (payload) => {
      const parsed = AppIntentSchema.safeParse(payload);
      return parsed.success ? parsed.data : null;
    }, listener),
  },

  onDeepLink(listener) {
    const stop = listen<StudioDeepLink>(STUDIO_DEEP_LINK_CHANNEL, parseDeepLink, listener);
    // Main holds links that arrived before any page listened (cold start) and sends them now.
    void ipcRenderer.invoke(STUDIO_DEEP_LINK_READY);
    return stop;
  },
};

contextBridge.exposeInMainWorld("studioHost", bridge);

// The window's background and next launch's first paint follow the theme the page shows
// (<html data-theme>), so Dark never flashes white. No page code needed.
function followTheme(): void {
  const root = document.documentElement;
  if (!root) return;
  let last = "";
  const report = () => {
    const theme = root.dataset.theme;
    if ((theme === "light" || theme === "dark") && theme !== last) {
      last = theme;
      void ipcRenderer.invoke(STUDIO_THEME_CHANNEL, theme);
    }
  };
  new MutationObserver(report).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  report();
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", followTheme, { once: true });
else followTheme();

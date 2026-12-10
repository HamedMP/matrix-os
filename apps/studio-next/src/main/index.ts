import {
  app, BrowserWindow, ipcMain, Menu, MessageChannelMain, nativeTheme, net, protocol, screen, session, shell, type WebContents,
} from "electron";
import { readFile } from "node:fs/promises";
import { connect as connectSocket } from "node:net";
import { homedir, userInfo } from "node:os";
import { extname, join, normalize, resolve, sep } from "node:path";
import { APPS_PARTITION, APPS_SCHEME, isAppUrl } from "../shared/apps";
import { BROWSER_CHANNELS } from "../shared/browser";
import { STUDIO_CLI_VERSION_CHANNEL } from "../shared/cli";
import { deepLinkFromArgv, DEEP_LINK_SCHEMES } from "../shared/deep-links";
import { LOCAL_TERMINAL_VERSION, type LocalTerminalFact } from "../shared/local-terminals";
import {
  STUDIO_APP_INTENT_CHANNEL, STUDIO_COMMAND_CHANNEL, STUDIO_DEEP_LINK_CHANNEL, STUDIO_DEEP_LINK_READY, STUDIO_THEME_CHANNEL,
} from "../shared/window-channels";
import { DOOR_URL, obtainBearer } from "./auth";
import { createAppHost } from "./apps/host";
import { registerBrowser } from "./browser";
import { installedCliVersion } from "./cli";
import { studioCsp } from "./csp";
import { forwardToDoor } from "./door-forward";
import { allowFraming } from "./framing";
import { createLocalTerminalHost, type LocalTerminalHost } from "./local-terminals/host";
import { registerLocalTerminalIpc } from "./local-terminals/ipc";
import { localLoginShell, resolveLocalTerminalRuntime, startLocalTerminalCore } from "./local-terminals/runtime";
import { createLocalTerminalStreams } from "./local-terminals/streams";
import { buildMenuTemplate, type MenuCommand } from "./menu";
import { registerSshIpc } from "./ssh/ipc";
import { createSshService } from "./ssh/service";
import {
  createStateSaver, loadAppearance, loadWindowState, restorableBounds, saveAppearance, saveWindowState, type WindowState,
} from "./window-state";

/**
 * Matrix Studio main process. It owns the windows, the bearer for the dev door,
 * This Mac's terminals (a private herdr-core), the SSH add flow, the native
 * menu, deep links and (in packaged builds) the `studio://` origin that serves
 * the renderer and forwards Matrix paths to the door, so the renderer only
 * ever calls its own origin.
 */

if (process.env.OPERATOR_USER_DATA_DIR) app.setPath("userData", process.env.OPERATOR_USER_DATA_DIR);
if (process.env.STUDIO_CDP_PORT && /^\d{4,5}$/.test(process.env.STUDIO_CDP_PORT)) {
  app.commandLine.appendSwitch("remote-debugging-port", process.env.STUDIO_CDP_PORT);
}

// One app per profile: a second launch (or a deep link on Windows/Linux) focuses this one.
const primary = app.requestSingleInstanceLock();
if (!primary) app.quit();

protocol.registerSchemesAsPrivileged([
  { scheme: "studio", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false, stream: true } },
  // Gateway apps: one origin per app and computer, served only in the apps partition.
  { scheme: APPS_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

// `/billing/*` (status, details, portal) is the door's platform, like `/api/auth`.
const MATRIX_PATH = /^\/(?:api|vm|ws|files|apps|icons|billing)(?:\/|$)/;
const RENDERER_DIR = join(__dirname, "../renderer");
const DEV_URL = process.env.ELECTRON_RENDERER_URL;
const RENDERER_ORIGIN = DEV_URL ? new URL(DEV_URL).origin : "studio://app";
const MIME: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".json": "application/json",
};
const CSP = studioCsp({ dev: Boolean(DEV_URL), gatewayOrigin: DOOR_URL, ...(DEV_URL ? { devOrigin: DEV_URL } : {}) });

let bearer: Promise<string> | null = null;
/** The resolved bearer, for main-process clients that need it synchronously (the routed browser). */
let bearerValue: string | null = null;
const currentBearer = () => (bearer ??= obtainBearer().then((token) => {
  bearerValue = token;
  return token;
}, (error: unknown) => {
  bearer = null;
  bearerValue = null;
  throw error;
}));

// ---- Windows and the senders that may use the bridge -------------------------

const windows = new Set<BrowserWindow>();

/** Only our own windows' top frames, showing our renderer, may call main. */
function authorizeSender(event: unknown): boolean {
  const { sender, senderFrame } = event as { sender?: WebContents; senderFrame?: { url: string } | null };
  if (!sender || sender.isDestroyed()) return false;
  const owner = BrowserWindow.fromWebContents(sender);
  if (!owner || !windows.has(owner)) return false;
  if (!senderFrame || senderFrame !== sender.mainFrame) return false;
  return senderFrame.url.startsWith(`${RENDERER_ORIGIN}/`);
}

function focusedOrFirst(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && windows.has(focused)) return focused;
  return windows.values().next().value ?? null;
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of windows) if (!win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---- Deep links ---------------------------------------------------------------

const MAX_PENDING_LINKS = 8;
const pendingLinks: string[] = [];
let linkReceiver: WebContents | null = null;

function deliverDeepLink(link: string): void {
  const win = focusedOrFirst();
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
  if (linkReceiver && !linkReceiver.isDestroyed()) { linkReceiver.send(STUDIO_DEEP_LINK_CHANNEL, link); return; }
  if (pendingLinks.length >= MAX_PENDING_LINKS) pendingLinks.shift();
  pendingLinks.push(link);
}

// macOS delivers links through open-url, before or after ready.
app.on("open-url", (event, url) => {
  event.preventDefault();
  deliverDeepLink(url);
});
app.on("second-instance", (_event, argv) => {
  const link = deepLinkFromArgv(argv);
  if (link) { deliverDeepLink(link); return; }
  const win = focusedOrFirst();
  if (win?.isMinimized()) win.restore();
  win?.focus();
});
{
  const coldStart = deepLinkFromArgv(process.argv);
  if (coldStart) pendingLinks.push(coldStart);
}
// Registering in an unpackaged run would take matrixos:// from the installed Matrix OS app.
if (app.isPackaged || process.env.STUDIO_REGISTER_PROTOCOL === "1") {
  for (const scheme of DEEP_LINK_SCHEMES) {
    if (app.isPackaged) app.setAsDefaultProtocolClient(scheme);
    else if (process.argv[1]) app.setAsDefaultProtocolClient(scheme, process.execPath, [resolve(process.argv[1])]);
  }
}

// ---- studio:// (packaged) and CSP ----------------------------------------------

function registerStudioProtocol(): void {
  protocol.handle("studio", async (request) => {
    const url = new URL(request.url);
    if (MATRIX_PATH.test(url.pathname)) {
      const headers = new Headers(request.headers);
      headers.set("authorization", `Bearer ${await currentBearer()}`);
      const init: RequestInit & { duplex?: "half" } = { method: request.method, headers };
      if (request.method !== "GET" && request.method !== "HEAD") { init.body = request.body; init.duplex = "half"; }
      return forwardToDoor((target, options) => net.fetch(target, options), `${DOOR_URL}${url.pathname}${url.search}`, init, 30_000);
    }
    const relative = normalize(decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname)).replace(/^([/\\])+/, "");
    const file = join(RENDERER_DIR, relative);
    if (!file.startsWith(RENDERER_DIR + sep)) return new Response("Not found", { status: 404 });
    try {
      const headers: Record<string, string> = { "content-type": MIME[extname(file)] ?? "application/octet-stream" };
      if (extname(file) === ".html") headers["content-security-policy"] = CSP;
      return new Response(await readFile(file), { headers });
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Response("Not found", { status: 404 });
      console.error("[studio] renderer file read failed", error);
      return new Response("Unavailable", { status: 500 });
    }
  });
}

/**
 * One header hook for the windows' session (a session takes one): the dev server's documents
 * get the CSP (studio:// sets its own), and Browser-tab iframes inside our windows may show
 * sites that refuse framing.
 */
function installHeaderPolicy(): void {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = details.responseHeaders ?? {};
    if (details.resourceType === "mainFrame" && DEV_URL && details.url.startsWith(`${RENDERER_ORIGIN}/`)) {
      callback({ responseHeaders: { ...headers, "Content-Security-Policy": [CSP] } });
      return;
    }
    const owner = details.webContents && !details.webContents.isDestroyed() ? BrowserWindow.fromWebContents(details.webContents) : null;
    if (details.resourceType === "subFrame" && owner && windows.has(owner) && /^https?:/i.test(details.url)) {
      callback({ responseHeaders: allowFraming(headers) });
      return;
    }
    callback({});
  });
}

// ---- This Mac terminals (private herdr-core) and SSH ---------------------------

let localTerminals: LocalTerminalHost | null = null;
let releaseWindowTerminals: ((contents: unknown) => void) | null = null;
const streams = createLocalTerminalStreams({ createChannel: () => new MessageChannelMain() });

function startLocalTerminals(): void {
  const userData = app.getPath("userData");
  const runtime = resolveLocalTerminalRuntime({
    isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, userData, home: homedir(), env: process.env,
    // apps/studio-next -> <checkout>/desktop/build/herdr/hc (node scripts/release/fetch-herdr-core.mjs).
    devBinaryPath: resolve(app.getAppPath(), "../../desktop/build/herdr/hc"),
  });
  const host = createLocalTerminalHost({
    ...runtime,
    expectedVersion: LOCAL_TERMINAL_VERSION,
    home: homedir(),
    shell: localLoginShell(process.env, () => userInfo().shell),
    env: process.env,
    uid: userInfo().uid,
    startCore: startLocalTerminalCore,
    openSocket: (path) => connectSocket(path),
  }, { ...streams.sink, facts: (terminals: LocalTerminalFact[]) => broadcast("local-terminal:facts", { terminals }) });
  streams.bind(host);
  localTerminals = host;
  releaseWindowTerminals = registerLocalTerminalIpc(ipcMain, host, authorizeSender, streams);
  registerSshIpc(ipcMain, createSshService({ installMachine: (input) => host.installMachine(input) }), authorizeSender);
}

// ---- Native browser (Browser tabs as <webview>, routed per computer) -------------

let browser: ReturnType<typeof registerBrowser> | null = null;

function startBrowser(): void {
  const apps = createAppHost({
    gatewayOrigin: () => DOOR_URL,
    bearer: currentBearer,
    fetch: (url, init) => net.fetch(url, init),
    onIntent: (intent) => broadcast(STUDIO_APP_INTENT_CHANNEL, intent),
  });
  session.fromPartition(APPS_PARTITION).protocol.handle(APPS_SCHEME, (request) => apps.handle(request));
  browser = registerBrowser({
    apps: { partition: APPS_PARTITION, isAppUrl },
    ipcMain,
    authorizeSender,
    getGatewayOrigin: () => DOOR_URL,
    getToken: () => bearerValue,
    // The dev door signs in one owner; routed cookies are kept per door.
    getAccount: () => (bearerValue ? `door:${DOOR_URL}` : null),
    // The door has no /api/auth/ws-token; its gateways take the bearer on WebSockets, as the renderer's do.
    wsToken: () => bearerValue,
    onRouteState: (computer, state) => broadcast(BROWSER_CHANNELS.routeState, { computer, state }),
  });
  void currentBearer().catch((error: unknown) => console.warn("[studio] bearer unavailable:", error instanceof Error ? error.name : "unknown"));
}

// ---- Menu -----------------------------------------------------------------------

function runMenuCommand(command: MenuCommand): void {
  const win = focusedOrFirst();
  if (!win) { createWindow(); return; }
  win.webContents.send(STUDIO_COMMAND_CHANNEL, { id: command.id, ...(command.keys ? { keys: command.keys } : {}) });
}

function installMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate({
    appName: "Matrix",
    isMac: process.platform === "darwin",
    isPackaged: app.isPackaged,
    command: runMenuCommand,
    newWindow: () => { createWindow(); },
    closeWindow: () => focusedOrFirst()?.close(),
    reload: () => focusedOrFirst()?.webContents.reload(),
    toggleDevTools: () => focusedOrFirst()?.webContents.toggleDevTools(),
    zoom: (action) => {
      const contents = focusedOrFirst()?.webContents;
      if (!contents) return;
      const level = contents.getZoomLevel();
      contents.setZoomLevel(action === "reset" ? 0 : Math.max(-3, Math.min(3, level + (action === "in" ? 0.5 : -0.5))));
    },
    openExternal: (url) => { void shell.openExternal(url); },
  })));
}

// ---- Window ---------------------------------------------------------------------

let savedState: WindowState | null = null;
// The theme the page showed last, so a new window's first paint matches it (no white flash in Dark).
let pageTheme: "light" | "dark" | null = null;
const windowBackground = () => ((pageTheme ?? (nativeTheme.shouldUseDarkColors ? "dark" : "light")) === "dark" ? "#161616" : "#f5f5f5");

function createWindow(): BrowserWindow {
  const isMac = process.platform === "darwin";
  // Only the first window takes the saved place; later ones cascade from the focused one.
  const restored = windows.size === 0 ? restorableBounds(savedState, screen.getAllDisplays().map((display) => display.workArea)) : null;
  const cascade = windows.size > 0 ? focusedOrFirst()?.getBounds() : undefined;
  const win = new BrowserWindow({
    width: restored?.width ?? 1440,
    height: restored?.height ?? 900,
    ...(restored ? { x: restored.x, y: restored.y } : cascade ? { x: cascade.x + 28, y: cascade.y + 28 } : {}),
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: "Matrix",
    backgroundColor: windowBackground(),
    // Traffic lights sit inside the 36px titlebar, 14px from the left (Figma 3b.13).
    ...(isMac ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 14, y: 12 } } : { frame: false }),
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
      // Browser tabs and gateway apps; every webview is checked in will-attach-webview.
      webviewTag: true,
    },
  });
  windows.add(win);
  browser?.guard(win.webContents);
  if (restored?.maximized) win.maximize();
  if (restored?.fullScreen) win.setFullScreen(true);
  win.once("ready-to-show", () => win.show());

  const contents = win.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (!url.startsWith(`${RENDERER_ORIGIN}/`)) event.preventDefault();
  });

  // A page that reloads, crashes or closes cannot detach its terminals itself.
  // Only top-frame navigations count: Browser tabs load in subframes.
  const release = () => {
    releaseWindowTerminals?.(contents);
    if (linkReceiver === contents) linkReceiver = null;
  };
  contents.on("did-start-navigation", (details) => { if (details.isMainFrame && !details.isSameDocument) release(); });
  contents.on("render-process-gone", release);

  const saver = createStateSaver(() => {
    if (win.isDestroyed()) return Promise.resolve();
    const bounds = win.getNormalBounds();
    return saveWindowState(app.getPath("userData"), {
      x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, maximized: win.isMaximized(), fullScreen: win.isFullScreen(),
    });
  });
  const schedule = () => saver.schedule();
  win.on("resize", schedule);
  win.on("move", schedule);
  win.on("maximize", schedule);
  win.on("unmaximize", schedule);
  win.on("enter-full-screen", schedule);
  win.on("leave-full-screen", schedule);
  win.on("close", () => saver.flush());
  win.on("closed", () => {
    saver.cancel();
    windows.delete(win);
    release();
  });

  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadURL("studio://app/index.html");
  return win;
}

// ---- IPC ------------------------------------------------------------------------

ipcMain.handle("studio:bearer", (event) => {
  if (!authorizeSender(event)) throw new Error("invalid request");
  return currentBearer();
});
ipcMain.handle("studio:window", (event, action: unknown) => {
  if (!authorizeSender(event)) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  if (action === "close") win.close();
  else if (action === "minimize") win.minimize();
  else if (action === "zoom") (win.isMaximized() ? win.unmaximize() : win.maximize());
});
ipcMain.handle(STUDIO_THEME_CHANNEL, async (event, theme: unknown) => {
  if (!authorizeSender(event) || (theme !== "light" && theme !== "dark")) return false;
  if (pageTheme === theme) return true;
  pageTheme = theme;
  for (const win of windows) if (!win.isDestroyed()) win.setBackgroundColor(windowBackground());
  await saveAppearance(app.getPath("userData"), theme).catch((error: unknown) => console.warn("[studio] theme not saved:", error instanceof Error ? error.name : "unknown"));
  return true;
});
ipcMain.handle(STUDIO_CLI_VERSION_CHANNEL, async (event) => {
  if (!authorizeSender(event)) return null;
  return installedCliVersion();
});
ipcMain.handle(STUDIO_DEEP_LINK_READY, (event) => {
  if (!authorizeSender(event)) return false;
  linkReceiver = event.sender;
  for (const link of pendingLinks.splice(0)) linkReceiver.send(STUDIO_DEEP_LINK_CHANNEL, link);
  return true;
});

// ---- Lifecycle --------------------------------------------------------------------

if (primary) {
  void app.whenReady().then(async () => {
    [savedState, pageTheme] = await Promise.all([loadWindowState(app.getPath("userData")), loadAppearance(app.getPath("userData"))]);
    registerStudioProtocol();
    installHeaderPolicy();
    startLocalTerminals();
    startBrowser();
    installMenu();
    createWindow();
    app.on("activate", () => {
      if (windows.size === 0) createWindow();
    });
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// The core and its terminals keep running after the app quits; only this app's connection goes.
app.on("will-quit", () => {
  void browser?.close().catch((error: unknown) => console.warn("[studio] browser routes close failed:", error instanceof Error ? error.name : "unknown"));
  streams.releaseAll();
  localTerminals?.dispose();
  localTerminals = null;
});

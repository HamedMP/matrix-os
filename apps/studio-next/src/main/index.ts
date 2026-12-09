import { app, BrowserWindow, ipcMain, nativeTheme, net, protocol, shell } from "electron";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { DOOR_URL, obtainBearer } from "./auth";

/**
 * Matrix Studio main process. It owns the window, the bearer for the dev door
 * and (in packaged builds) the `studio://` origin that serves the renderer and
 * forwards Matrix paths to the door, so the renderer only ever calls its own origin.
 */

if (process.env.OPERATOR_USER_DATA_DIR) app.setPath("userData", process.env.OPERATOR_USER_DATA_DIR);
if (process.env.STUDIO_CDP_PORT && /^\d{4,5}$/.test(process.env.STUDIO_CDP_PORT)) {
  app.commandLine.appendSwitch("remote-debugging-port", process.env.STUDIO_CDP_PORT);
}

protocol.registerSchemesAsPrivileged([
  { scheme: "studio", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false, stream: true } },
]);

const MATRIX_PATH = /^\/(?:api|vm|ws|files|apps)(?:\/|$)/;
const RENDERER_DIR = join(__dirname, "../renderer");
const MIME: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".json": "application/json",
};

const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'";

let bearer: Promise<string> | null = null;
const currentBearer = () => (bearer ??= obtainBearer().catch((error: unknown) => {
  bearer = null;
  throw error;
}));

function registerStudioProtocol(): void {
  protocol.handle("studio", async (request) => {
    const url = new URL(request.url);
    if (MATRIX_PATH.test(url.pathname)) {
      const headers = new Headers(request.headers);
      headers.set("authorization", `Bearer ${await currentBearer()}`);
      const init: RequestInit & { duplex?: "half" } = { method: request.method, headers, signal: AbortSignal.timeout(30_000) };
      if (request.method !== "GET" && request.method !== "HEAD") { init.body = request.body; init.duplex = "half"; }
      return net.fetch(`${DOOR_URL}${url.pathname}${url.search}`, init);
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

function createWindow(): void {
  const isMac = process.platform === "darwin";
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: "Matrix",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#161616" : "#f5f5f5",
    // Traffic lights sit inside the 36px titlebar, 14px from the left (Figma 3b.13).
    ...(isMac ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 14, y: 12 } } : { frame: false }),
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.once("ready-to-show", () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  win.webContents.on("will-navigate", (event, url) => {
    const allowed = devUrl ? url.startsWith(devUrl) : url.startsWith("studio://app/");
    if (!allowed) event.preventDefault();
  });
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadURL("studio://app/index.html");
}

ipcMain.handle("studio:bearer", () => currentBearer());
ipcMain.handle("studio:window", (event, action: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  if (action === "close") win.close();
  else if (action === "minimize") win.minimize();
  else if (action === "zoom") (win.isMaximized() ? win.unmaximize() : win.maximize());
});

void app.whenReady().then(() => {
  registerStudioProtocol();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { themePreferences } from "@mos/client/host";
import { app, BrowserWindow, ipcMain, nativeTheme, net, protocol, session, shell } from "electron";
import { colors } from "@mos/ui/tokens";

import { developmentCsp, productionCsp } from "./csp.ts";

const APP_SCHEME = "app";
const APP_HOST = "matrix";
const APP_URL = `${APP_SCHEME}://${APP_HOST}/`;
const DEFAULT_DEV_URL = "http://127.0.0.1:5310";

const devUrl =
  app.isPackaged || app.commandLine.hasSwitch("dist") ? null : new URL(process.env.MOS_DEV_URL ?? DEFAULT_DEV_URL);

const rendererUrl = devUrl ? devUrl.href : APP_URL;
const rendererBase = new URL(rendererUrl);

const webDistDir = app.isPackaged ? path.join(process.resourcesPath, "web") : path.resolve(__dirname, "../../web/dist");

const isAppUrl = (raw: string): boolean => {
  try {
    const url = new URL(raw);
    return url.protocol === rendererBase.protocol && url.host === rendererBase.host;
  } catch {
    return false;
  }
};

const isExternalHttps = (raw: string): boolean => {
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
};

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true },
  },
]);

const isInside = (root: string, target: string): boolean => target === root || target.startsWith(root + path.sep);

const resolveAsset = async (root: string, pathname: string): Promise<string | null> => {
  const candidate = path.resolve(root, `.${decodeURIComponent(pathname)}`);
  if (!isInside(root, candidate)) return null;
  try {
    const real = await realpath(candidate);
    if (!isInside(root, real)) return null;
    return (await stat(real)).isFile() ? real : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};

const registerAppProtocol = async (): Promise<void> => {
  const root = await realpath(webDistDir);
  const indexHtml = path.join(root, "index.html");
  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== APP_HOST || (request.method !== "GET" && request.method !== "HEAD")) {
      return new Response(null, { status: 404 });
    }
    let file: string | null;
    try {
      file = await resolveAsset(root, url.pathname);
    } catch (error) {
      console.error("app protocol: failed to resolve", url.pathname, error);
      return new Response(null, { status: 500 });
    }
    if (!file) {
      if (path.extname(url.pathname) !== "") return new Response(null, { status: 404 });
      file = indexHtml;
    }
    return net.fetch(pathToFileURL(file).href);
  });
};

const installCsp = (): void => {
  const policy = devUrl ? developmentCsp(devUrl.origin) : productionCsp;
  const urls = devUrl ? [`${devUrl.origin}/*`] : [`${APP_URL}*`];
  session.defaultSession.webRequest.onHeadersReceived({ urls }, (details, callback) => {
    const headers = { ...details.responseHeaders };
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === "content-security-policy") delete headers[key];
    }
    headers["Content-Security-Policy"] = [policy];
    callback({ responseHeaders: headers });
  });
};

const lockDownSession = (): void => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setDevicePermissionHandler(() => false);
};

app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (isExternalHttps(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  const guardNavigation = (event: Electron.Event, url: string): void => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    if (isExternalHttps(url)) void shell.openExternal(url);
  };
  contents.on("will-navigate", guardNavigation);
  contents.on("will-redirect", guardNavigation);
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

const devIcon = app.isPackaged
  ? null
  : path.resolve(
      __dirname,
      process.platform === "darwin" ? "../resources/icon-dev-mac.png" : "../resources/icon-dev.png",
    );

ipcMain.on("theme:set", (event, preference: unknown) => {
  const sender = event.senderFrame?.url;
  if (!sender || !isAppUrl(sender)) return;
  const source = themePreferences.find((candidate) => candidate === preference);
  if (source) nativeTheme.themeSource = source;
});

let mainWindow: BrowserWindow | null = null;

const createWindow = (): void => {
  const isMac = process.platform === "darwin";
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: "Matrix",
    backgroundColor: nativeTheme.shouldUseDarkColors ? colors.dark.chrome : colors.light.chrome,
    ...(devIcon ? { icon: devIcon } : {}),
    ...(isMac ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 12 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      spellcheck: false,
      additionalArguments: [`--mos-app-version=${app.getVersion()}`],
    },
  });
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });
  mainWindow = window;
  void window.loadURL(rendererUrl).catch((error: unknown) => {
    console.error("failed to load renderer", rendererUrl, error);
  });
};

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  app
    .whenReady()
    .then(async () => {
      if (devIcon && process.platform === "darwin") app.dock?.setIcon(devIcon);
      lockDownSession();
      installCsp();
      if (!devUrl) await registerAppProtocol();
      createWindow();
    })
    .catch((error: unknown) => {
      console.error("failed to start", error);
      app.exit(1);
    });
}

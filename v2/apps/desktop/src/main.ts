import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { themePreferences, type DesktopCommand } from "@mos/client/host";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  MessageChannelMain,
  nativeTheme,
  net,
  Notification,
  protocol,
  session,
  shell,
} from "electron";
import { colors } from "@mos/ui/tokens";

import { startAgentHost } from "./agent/host.ts";
import { developmentCsp, productionCsp } from "./csp.ts";
import { guardQuitShortcut } from "./quit-guard.ts";
import { remoteFilePort } from "./files/remote-port.ts";
import { registerFileHandlers } from "./files/handlers.ts";
import { createHome } from "./files/paths.ts";
import { mediaScheme, serveMedia } from "./files/protocol.ts";
import { isTrustedSender, type SenderEvent } from "./files/sender.ts";
import { createMediaTokens } from "./files/tokens.ts";
import { registerNotifications } from "./notifications.ts";
import { startTerminalHost } from "./link/host.ts";
import { registerComputers } from "./computers/main.ts";
import { registerWallpaperPhoto } from "./wallpaper-photo.ts";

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
  { scheme: mediaScheme, privileges: { standard: true, secure: true, stream: true } },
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
  if (process.platform === "darwin") guardQuitShortcut(contents, () => contents.send("command", "quit-hint"));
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

const trustedSender = (event: SenderEvent) => isTrustedSender(event, isAppUrl);

const mediaTokens = createMediaTokens();

const registerFiles = async (): Promise<void> => {
  const home = await createHome(app.getPath("home"));
  protocol.handle(mediaScheme, async (request) => {
    try {
      return await serveMedia(request, mediaTokens, home);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      console.error("media protocol: failed", error.message);
      return new Response(null, { status: 500 });
    }
  });
  registerFileHandlers({
    ipc: ipcMain,
    home,
    tokens: mediaTokens,
    remote: remoteFilePort(
      () => terminalHost?.linkProcess() ?? null,
      () => new MessageChannelMain(),
    ),
    isTrusted: trustedSender,
    openPath: (real) => shell.openPath(real),
    platform: process.platform,
    trashItem: (real) => shell.trashItem(real),
    showItemInFolder: (real) => shell.showItemInFolder(real),
    chooseSaveTarget: async (name) => {
      const options = { defaultPath: path.join(app.getPath("downloads"), name) };
      const window = BrowserWindow.getFocusedWindow();
      const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
      return result.canceled || result.filePath === "" ? null : result.filePath;
    },
  });
};

ipcMain.on("window:sidebar-collapsed", (event, collapsed: unknown) => {
  if (!trustedSender(event) || typeof collapsed !== "boolean" || process.platform !== "darwin") return;
  BrowserWindow.fromWebContents(event.sender)?.setWindowButtonVisibility(!collapsed);
});

registerNotifications({
  ipc: ipcMain,
  isTrusted: trustedSender,
  isSupported: () => Notification.isSupported(),
  create: (options) => {
    const notification = new Notification(options);
    return {
      onClick: (listener) => notification.on("click", listener),
      onClose: (listener) => notification.on("close", listener),
      show: () => notification.show(),
    };
  },
  focus: (sender) => {
    const window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents === sender);
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  },
});

ipcMain.on("window:close", (event) => {
  if (trustedSender(event)) BrowserWindow.fromWebContents(event.sender)?.close();
});

const sendCommand = (command: DesktopCommand) => {
  const target = BrowserWindow.getFocusedWindow() ?? mainWindow;
  if (target && !target.isDestroyed()) target.webContents.send("command", command);
};

const appearance = (label: string, command: DesktopCommand, source: "system" | "light" | "dark") => ({
  label,
  type: "radio" as const,
  checked: nativeTheme.themeSource === source,
  click: () => sendCommand(command),
});

let menuMode: DesktopCommand = "mode-studio";

const viewMode = (label: string, command: "mode-studio" | "mode-desktop") => ({
  label,
  type: "radio" as const,
  checked: menuMode === command,
  click: () => {
    menuMode = command;
    sendCommand(command);
  },
});

const installMenu = () =>
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        role: "appMenu",
        submenu: [
          { role: "about" },
          { type: "separator" },
          { label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => sendCommand("open-settings") },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
          { label: "Quit and End Terminals", accelerator: "Alt+CmdOrCtrl+Q", click: quitEndingTerminals },
        ],
      },
      {
        label: "File",
        submenu: [
          {
            label: "New Terminal",
            ...(process.platform === "darwin" ? { accelerator: "Cmd+T" } : {}),
            click: () => sendCommand("new-terminal"),
          },
          { label: "Close Tab", accelerator: "CmdOrCtrl+W", click: () => sendCommand("close-tab") },
        ],
      },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", click: () => sendCommand("toggle-sidebar") },
          { type: "separator" },
          viewMode("Studio", "mode-studio"),
          viewMode("Desktop", "mode-desktop"),
          { type: "separator" },
          {
            label: "Appearance",
            submenu: [
              appearance("System", "appearance-system", "system"),
              appearance("Light", "appearance-light", "light"),
              appearance("Dark", "appearance-dark", "dark"),
            ],
          },
          { type: "separator" },
          { role: "reload" },
          { role: "forceReload" },
          { type: "separator" },
          { role: "togglefullscreen" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          ...(app.isPackaged ? [] : [{ type: "separator" as const }, { role: "toggleDevTools" as const }]),
        ],
      },
      {
        label: "Window",
        submenu: [
          { role: "minimize" },
          { role: "zoom" },
          { type: "separator" },
          { label: "Close Window", accelerator: "Shift+CmdOrCtrl+W", role: "close" },
          { type: "separator" },
          { role: "front" },
        ],
      },
    ]),
  );

ipcMain.on("theme:set", (event, preference: unknown) => {
  if (!trustedSender(event)) return;
  const source = themePreferences.find((candidate) => candidate === preference);
  if (!source || nativeTheme.themeSource === source) return;
  nativeTheme.themeSource = source;
  installMenu();
});

let mainWindow: BrowserWindow | null = null;

let terminalHost: ReturnType<typeof startTerminalHost> | null = null;

let quitting = false;

function quitEndingTerminals() {
  const target = mainWindow;
  if (!target || target.isDestroyed() || target.webContents.isCrashed()) {
    app.quit();
    return;
  }
  target.webContents.send("command", "quit-end-terminals");
}

let agentHost: ReturnType<typeof startAgentHost> | null = null;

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
      autoplayPolicy: "no-user-gesture-required",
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

  app.on("before-quit", () => {
    quitting = true;
    terminalHost?.shutdown();
    agentHost?.shutdown();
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
      installMenu();
      installCsp();
      registerWallpaperPhoto(trustedSender);
      const computers = await registerComputers({
        ipc: ipcMain,
        isTrusted: trustedSender,
        linkProcess: () => terminalHost?.linkProcess() ?? null,
        userData: app.getPath("userData"),
        home: app.getPath("home"),
        appDir: __dirname,
        packaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        env: process.env,
      });
      terminalHost = startTerminalHost({
        onLinkProcess: (child) => computers.attach(child),
        ipc: ipcMain,
        isTrusted: trustedSender,
        appDir: __dirname,
        packaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        home: app.getPath("home"),
        quit: () => {
          if (!quitting) app.quit();
        },
      });
      agentHost = startAgentHost({
        ipc: ipcMain,
        isTrusted: trustedSender,
        channel: () => new MessageChannelMain(),
        appDir: __dirname,
        cwd: app.getPath("home"),
      });
      if (!devUrl) await registerAppProtocol();
      await registerFiles();
      createWindow();
    })
    .catch((error: unknown) => {
      console.error("failed to start", error);
      app.exit(1);
    });
}

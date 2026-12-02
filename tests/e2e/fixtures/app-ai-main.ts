import { app, BrowserWindow, ipcMain, webContents } from "electron";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { appOsFailure, type AppOsDescription } from "@matrix-os/contracts/app-os";
import { NativeAppBridge, createNativeAppAiRequester } from "../../../desktop/src/main/embeds/native-app-bridge";
import { createNativeAppOs, createNativeAppPermissionDialog } from "../../../desktop/src/main/embeds/native-app-os";

// Synthetic runtime, real sandboxed preload/main/shell IPC and kernel socket.
// No customer credentials or paid inference are used by this fixture.
app.setPath("userData", process.env.APP_AI_FIXTURE_DATA!);
app.whenReady().then(async () => {
  const frames: unknown[] = [];
  const requests: unknown[] = [];
  const appOs: unknown[] = [];
  const dialogs: string[] = [];
  let granted = false;
  const description: AppOsDescription = { version: 1, operations: [], installation: "a".repeat(64) };
  const server = createServer((req, res) => {
    if (req.url === "/shell.js") { res.setHeader("content-type", "text/javascript"); res.end(readFileSync(join(__dirname, "shell.js"))); }
    else if (req.url === "/shell") { res.setHeader("content-type", "text/html"); res.end('<script src="/shell.js"></script>'); }
    else if (req.url === "/replace-app") { description.installation = "b".repeat(64); res.end(); }
    else if (req.url === "/evidence") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ frames, requests, appOs, dialogs })); }
    else if (req.url === "/api/app-os/call" || req.url === "/api/app-grants") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        const request = JSON.parse(body) as { operation?: string };
        appOs.push([req.url, req.headers.authorization, request]);
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/app-grants") granted = true;
        res.end(JSON.stringify(req.url === "/api/app-grants" ? { ok: true, result: null }
          : request.operation === "os.describe" ? { ok: true, result: description }
          : request.operation === "terminal.tabs.list" ? { ok: true, result: { workspaces: [] } }
            : request.operation !== "kernel.submit" ? appOsFailure("undeclared", "apps.write")
              : granted ? { ok: true, result: { accepted: true } } : appOsFailure("approval_required", "agents.run", "a".repeat(64))));
      });
    }
    else if (req.url === "/api/bridge/ai") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => { requests.push(JSON.parse(body)); res.setHeader("content-type", "application/json"); res.end('{"text":"synthetic completion"}'); });
    } else { res.setHeader("content-type", "text/html"); res.end("<!doctype html><title>App fixture</title>"); }
  });
  const ws = new WebSocketServer({ server });
  ws.on("connection", (socket, req) => {
    if (!req.url?.startsWith("/ws/app-os")) { socket.on("message", (data) => frames.push(JSON.parse(data.toString()))); return; }
    appOs.push([req.url, req.headers.authorization]);
    socket.on("close", () => appOs.push("socket closed"));
    socket.send('{"type":"ready"}');
    socket.on("message", (data) => {
      const { id, type } = JSON.parse(data.toString()) as { id: string; type: string };
      if (type !== "open") return;
      socket.send(JSON.stringify({ type: "opened", id }));
      socket.send(JSON.stringify({ type: "event", id, event: { type: "missed", seq: 1 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const preload = join(__dirname, "preload.cjs");
  const shell = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  ipcMain.handle("badge:set", () => ({ ok: true }));
  const bridge = new NativeAppBridge({ authGeneration: () => 0,
    gatewayOrigin: () => origin,
    getSenderLifecycle: (id) => webContents.fromId(id) ?? undefined,
    appOs: createNativeAppOs({
      getGatewayOrigin: () => origin, getToken: () => "synthetic", resolveApp: async () => ({ slug: "brain", name: "Brain", appIdentity: "owner/brain" }),
      ask: createNativeAppPermissionDialog({ getWindow: () => shell, showMessageBox: async (_window, options) => { dialogs.push(options.message); return { response: 1 }; } }),
    }),
    generate: (app, context) => shell.webContents.send("app:generate", { app, context, runtimeSlot: "primary", authGeneration: 1 }),
    aiRequest: createNativeAppAiRequester({ getGatewayOrigin: () => origin, getToken: () => "synthetic" }),
    request: async () => { throw new Error("not used"); },
    gatewayRequest: async () => { throw new Error("not used"); },
  });
  bridge.registerIpc(ipcMain);
  await shell.loadURL(`${origin}/shell`);
  const view = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, additionalArguments: ["--matrix-app-bridge"] } });
  bridge.register(view.webContents.id, "owner/brain", "brain", {
    binding: await bridge.readAppOsBinding("owner/brain"),
    onReplaced: (next) => { appOs.push(["replaced by", next?.installation]); },
  });
  await view.loadURL(`${origin}/apps/brain/`);
  app.on("before-quit", () => { bridge.clear(); ws.close(); server.close(); });
}).catch((error) => { console.error(error); app.exit(1); });
app.on("window-all-closed", () => app.quit());

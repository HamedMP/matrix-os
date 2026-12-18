// Local Live Control playground (ENG-799). Not committed (this folder is git-ignored).
//
// Real gateway routes + real session + real shared-browser broker and Chrome
// driver + the real shared UI, on this machine. Gemini Live is the model.
//
// Run from the repo root (needs GEMINI_API_KEY in the environment):
//   pnpm --dir packages/gateway exec tsx "$PWD/.local/research/live-control-playground.mts"
// then open http://127.0.0.1:4455
import http from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const gw = `${repoRoot}/packages/gateway/src`;
const gatewayRequire = createRequire(`${repoRoot}/packages/gateway/package.json`);
const { Hono } = await import(gatewayRequire.resolve("hono"));
const { serve } = await import(gatewayRequire.resolve("@hono/node-server"));
const { createNodeWebSocket } = await import(gatewayRequire.resolve("@hono/node-ws"));
const esbuild = await import(gatewayRequire.resolve("esbuild"));
const { createSharedBrowserBroker } = await import(`${gw}/shared-browser/broker.js`);
const { createSharedBrowserCdpDriver } = await import(`${gw}/shared-browser/cdp-driver.js`);
const { createLiveControlRuntime } = await import(`${gw}/live-control/runtime.js`);
const { createLiveControlSettingsStore } = await import(`${gw}/live-control/settings-store.js`);
const { createGeminiLiveModel } = await import(`${gw}/live-control/gemini-live-model.js`);
const { registerLiveControlRoutes } = await import(`${gw}/server/live-control-routes.js`);
const { createLiveControlHelper } = await import(`${repoRoot}/desktop/src/main/live-control/helper-client.ts`);
const { registerLiveControlMacIpc } = await import(`${repoRoot}/desktop/src/main/live-control/mac-screen.ts`);
const playwright = await import(createRequire(`${repoRoot}/packages/mcp-browser/package.json`).resolve("playwright-core"));
const chromium = playwright.chromium ?? playwright.default.chromium;

if (!process.env.GEMINI_API_KEY) { console.error("GEMINI_API_KEY is not set."); process.exit(1); }
const PORT = Number(process.env.PLAYGROUND_PORT ?? 4455);
const model = process.env.LIVE_CONTROL_GEMINI_MODEL ?? "gemini-4-live";

const TASKS = `<!doctype html><html><head><meta charset="utf-8"><title>Tasks</title><style>
body{font:17px system-ui;margin:48px auto;max-width:680px;color:#1a1a1a}h1{font-size:30px}
li{list-style:none;padding:12px 0;font-size:19px;border-bottom:1px solid #eee}ul{padding:0}
input[type=text]{font:inherit;padding:11px;width:60%;border:1px solid #bbb;border-radius:8px}
input[type=checkbox]{width:20px;height:20px;margin-right:10px}
button{font:inherit;padding:11px 18px;margin-left:8px;border-radius:8px;border:1px solid #888;background:#fff;cursor:pointer}
#sent{color:#0a7a2f;font-weight:600}</style></head><body>
<h1>Tasks</h1><p><input id="new" type="text" aria-label="New task"><button id="add">Add</button></p>
<ul id="list"><li><label><input type="checkbox"> Write spec</label></li><li><label><input type="checkbox"> Review PR</label></li><li><label><input type="checkbox"> Book flights</label></li></ul>
<p><button id="clear">Clear completed</button><button id="send">Send report to team</button></p><p id="sent"></p>
<script>
const list=document.getElementById('list');
document.getElementById('add').onclick=()=>{const i=document.getElementById('new');if(!i.value.trim())return;
 const li=document.createElement('li');const l=document.createElement('label');const c=document.createElement('input');c.type='checkbox';
 l.append(c,document.createTextNode(' '+i.value));li.append(l);list.append(li);i.value='';};
document.getElementById('clear').onclick=()=>{for(const c of [...list.querySelectorAll('input:checked')])c.closest('li').remove();};
document.getElementById('send').onclick=()=>{document.getElementById('sent').textContent='Report sent to the team.';};
</script></body></html>`;
const fixture = http.createServer((request, response) => {
  if (request.url?.startsWith("/invoices")) { response.writeHead(200, { "content-type": "text/html" }); response.end(TASKS); }
  else { response.writeHead(404); response.end(); }
});
await new Promise<void>((done, fail) => { fixture.once("error", fail); fixture.listen(8730, "127.0.0.1", done); });

const bundle = await esbuild.build({
  entryPoints: [join(here, "playground-client.tsx")], bundle: true, write: false, outdir: "/out", format: "esm", jsx: "automatic", target: "es2022",
  absWorkingDir: `${repoRoot}/shell`, nodePaths: [`${repoRoot}/shell/node_modules`, `${repoRoot}/packages/ui/node_modules`],
  define: { "process.env.NODE_ENV": '"development"' }, logLevel: "warning",
});
const clientJs = bundle.outputFiles.find((file: { path: string }) => file.path.endsWith(".js")).text;
// The shared Select brings its own stylesheet; the rest of its look comes from Tailwind, which this page stands in for below.
const bundledCss = bundle.outputFiles.filter((file: { path: string }) => file.path.endsWith(".css")).map((file: { text: string }) => file.text).join("\n");
const barCss = await readFile(`${repoRoot}/packages/ui/src/live-control/live-control.css`, "utf8");
const worklet = await readFile(`${repoRoot}/shell/public/audio-worklet-processor.js`, "utf8");
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Live Control playground</title><style>
:root{--matrix-card:#ffffff;--matrix-fg:#0d0c0c;--matrix-muted-fg:#6e6969;--matrix-muted:#f3f2f0;--matrix-border:#eceae8;--matrix-input:#dcd9d5;
--matrix-primary:#339e6b;--matrix-primary-fg:#ffffff;--matrix-warning:#d98c1f;--matrix-destructive:#d6453d;--matrix-destructive-fg:#ffffff;
--matrix-radius-md:8px;--matrix-font-sans:"Inter",system-ui,sans-serif}
body{margin:0;background:#f6f5f2;font-family:var(--matrix-font-sans);color:var(--matrix-fg)}
.pg{max-width:620px;margin:0 auto;padding:120px 24px 60px;line-height:1.5}.pg h1{font-size:26px;margin:0 0 8px}.pg h2{font-size:17px;margin:32px 0 12px}
.pg code{background:#ecebe7;padding:2px 6px;border-radius:5px;font-size:.9em}.pg li{margin:6px 0}
${bundledCss}
[data-slot="select-trigger"]{display:inline-flex;align-items:center;gap:8px;padding:7px 12px;border:1px solid var(--matrix-border);cursor:pointer;font:inherit;font-size:13px}
[data-slot="select-content"]{background:#fff;border:1px solid var(--matrix-border);border-radius:10px;padding:4px;box-shadow:0 12px 32px rgb(0 0 0 / .16);font-size:13px;min-width:200px}
[data-slot="select-item"]{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:7px 10px;border-radius:6px;cursor:pointer;outline:none}
[data-slot="select-item"][data-highlighted]{background:var(--matrix-muted)}[data-slot="select-item"] svg,[data-slot="select-trigger"] svg{width:14px;height:14px}
${barCss}</style></head><body><div id="root"></div><script type="module" src="/client.js"></script></body></html>`;

const browser = await chromium.launch({ headless: process.env.HEADLESS === "1", channel: "chrome", args: ["--remote-debugging-port=9222", "--window-size=1000,820", "--window-position=760,60"] });
const home = await mkdtemp(join(tmpdir(), "live-control-playground-"));
const broker = createSharedBrowserBroker({ ownerId: "owner", driver: createSharedBrowserCdpDriver({ homePath: home }), setHumanControl: async () => {} });
const settings = createLiveControlSettingsStore({ homePath: home });
const runtime = createLiveControlRuntime({
  enabled: true, ownerId: "owner", broker, settings, listApps: async () => [],
  connectModel: createGeminiLiveModel({ connection: process.env.GEMINI_API_KEY, model }),
});

const app = new Hono();
const sockets = createNodeWebSocket({ app });
registerLiveControlRoutes({ app, upgradeWebSocket: sockets.upgradeWebSocket, runtime, settings, getPrincipal: () => ({ userId: "owner", source: "dev-default" }) });
// The Mac screen, served here the way Electron's trusted core serves it over IPC.
// Run `pnpm --dir desktop run build:live-control-helper` first. macOS asks for
// Accessibility for the app this script runs in (your terminal).
const macHandlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
const macHelper = process.platform === "darwin" ? createLiveControlHelper({ path: `${repoRoot}/desktop/build/live-control/live-control-helper` }) : null;
const mac = registerLiveControlMacIpc({ handle: (channel: string, listener: any) => { macHandlers.set(channel, listener); } }, {
  helper: macHelper, isTrustedSender: () => true,
  openExternal: async (url: string) => { (await import("node:child_process")).spawn("open", [url], { stdio: "ignore" }); },
});
app.post("/mac/:op", async (c: any) => {
  const handler = macHandlers.get(`live-control:mac-${c.req.param("op")}`);
  if (!handler) return c.json({ error: "unknown" }, 404);
  try { return c.json(await handler({}, await c.req.json())); }
  catch (error: unknown) { console.warn("[playground] mac request failed", error instanceof Error ? error.name : "UnknownError"); return c.json({ error: "failed" }, 400); }
});
app.get("/", (c: any) => c.html(PAGE));
app.get("/client.js", (c: any) => c.body(clientJs, 200, { "content-type": "text/javascript" }));
app.get("/audio-worklet-processor.js", (c: any) => c.body(worklet, 200, { "content-type": "text/javascript" }));
const server = serve({ fetch: app.fetch, port: PORT, hostname: "127.0.0.1" });
sockets.injectWebSocket(server);

console.log(`\nLive Control playground: http://127.0.0.1:${PORT}   (model ${model})\nA Chrome window opened: that is the screen being driven. Press Ctrl+C here to quit.\n`);
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  mac.dispose();
  await runtime.close().catch(() => undefined);
  await broker.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.close(); fixture.close();
  await rm(home, { recursive: true, force: true }).catch(() => undefined);
  process.exit(0);
}
process.on("SIGINT", () => { void shutdown(); });
process.on("SIGTERM", () => { void shutdown(); });

// Local demo for Live Control (ENG-799). Not committed (this folder is git-ignored).
//
// It runs the real session, runtime, shared-browser broker and Chrome driver from
// this checkout against a Chrome window you can watch, with Gemini Live as the
// model. You type requests in the terminal; a real client UI does not exist yet.
//
// Run from the repo root (needs GEMINI_API_KEY in the environment):
//   pnpm --dir packages/gateway exec tsx "$PWD/.local/research/live-control-demo.mts"
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const gw = `${repoRoot}/packages/gateway/src`;
const { createSharedBrowserBroker } = await import(`${gw}/shared-browser/broker.js`);
const { createSharedBrowserCdpDriver } = await import(`${gw}/shared-browser/cdp-driver.js`);
const { createLiveControlRuntime } = await import(`${gw}/live-control/runtime.js`);
const { createGeminiLiveModel } = await import(`${gw}/live-control/gemini-live-model.js`);
const playwright = await import(createRequire(`${repoRoot}/packages/mcp-browser/package.json`).resolve("playwright-core"));
const chromium = playwright.chromium ?? playwright.default.chromium;

if (!process.env.GEMINI_API_KEY) { console.error("GEMINI_API_KEY is not set."); process.exit(1); }
const model = process.env.LIVE_CONTROL_GEMINI_MODEL ?? "gemini-4-live";
const PRACTICE = "http://127.0.0.1:8730/invoices";

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Tasks</title><style>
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

const server = http.createServer((request, response) => {
  if (request.url?.startsWith("/invoices")) { response.writeHead(200, { "content-type": "text/html" }); response.end(PAGE); }
  else { response.writeHead(404); response.end(); }
});
await new Promise<void>((done, fail) => { server.once("error", fail); server.listen(8730, "127.0.0.1", done); });
const browser = await chromium.launch({ headless: process.env.HEADLESS === "1", channel: "chrome", args: ["--remote-debugging-port=9222", "--window-size=1100,820"] });
const home = await mkdtemp(join(tmpdir(), "live-control-demo-"));
const broker = createSharedBrowserBroker({ ownerId: "owner", driver: createSharedBrowserCdpDriver({ homePath: home }), setHumanControl: async () => {} });
const runtime = createLiveControlRuntime({
  enabled: true, ownerId: "owner", broker, listApps: async () => [],
  connectModel: createGeminiLiveModel({ connection: process.env.GEMINI_API_KEY, model }),
});

const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;
const bold = (text: string) => `\x1b[1m${text}\x1b[0m`;
let pendingReview: string | undefined;
let requestAt = 0;
let firstCommand = true;
let ended = false;
const terminal = createInterface({ input: process.stdin, output: process.stdout });
const ask = () => { if (!ended) { terminal.setPrompt(pendingReview ? bold("Allow? [y/N] ") : bold("you> ")); terminal.prompt(); } };
const print = (line: string) => { process.stdout.write(`\r\x1b[K${line}\n`); ask(); };

const session = await runtime.open({ send(frame: any) {
  if (frame.type === "command") {
    const what = `${frame.command.kind}${frame.element ? ` ${JSON.stringify(frame.element.name)}` : ""}${frame.command.text ? ` ${JSON.stringify(frame.command.text)}` : ""}${frame.command.target ? ` ${JSON.stringify(frame.command.target)}` : ""}`;
    print(`  → ${what}${firstCommand && requestAt ? dim(`  (${Math.round(performance.now() - requestAt)} ms after your request)`) : ""}`);
    firstCommand = false;
  } else if (frame.type === "say") print(`Matrix: ${frame.text}`);
  else if (frame.type === "review.request") { pendingReview = frame.reviewId; print(bold(`  ⏸ Review: this would ${frame.action.replace("_", " ")}${frame.element ? ` (${JSON.stringify(frame.element.name)})` : ""}. Nothing happens until you answer.`)); }
  else if (frame.type === "review.closed") { pendingReview = undefined; print(dim(`  review ${frame.outcome}`)); }
  else if (frame.type === "error") print(dim(`  (${frame.code})`));
  else if (frame.type === "ended") { ended = true; print(dim(`session ended: ${frame.reason}`)); }
} });
if (!session) { console.error("Live Control could not start."); process.exit(1); }

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  terminal.close();
  await session.end("stopped").catch(() => undefined);
  await runtime.close().catch(() => undefined);
  await broker.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  server.close();
  await rm(home, { recursive: true, force: true }).catch(() => undefined);
  process.exit(0);
}
process.on("SIGINT", () => { void shutdown(); });

await session.start();
if (ended) { await shutdown(); }
console.log(`
${bold("Live Control demo")}  ${dim(`model ${model}`)}
Type what you want done and watch the Chrome window. Try, one line at a time:
  open ${PRACTICE}        ${dim("(a practice task page)")}
  add a task called Buy milk
  tick Write spec and Buy milk
  clear the completed ones
  send the report to the team          ${dim("(it will stop and ask you first)")}
  scroll down                          ${dim("(runs with no model call)")}
Public sites work too, for example: open wikipedia.org and search for Alan Turing
Commands: ${bold("/stop")} stops the current action, ${bold("/quit")} exits.
`);
ask();
terminal.on("line", (raw) => {
  const text = raw.trim();
  if (pendingReview) { session.receive({ type: "review.answer", reviewId: pendingReview, allow: /^y(es)?$/i.test(text) }); return; }
  if (!text) { ask(); return; }
  if (text === "/quit" || text === "/exit") { void shutdown(); return; }
  if (text === "/stop") { session.receive({ type: "stop" }); ask(); return; }
  requestAt = performance.now();
  firstCommand = true;
  session.receive({ type: "text", text: text.slice(0, 2000) });
  ask();
});
terminal.on("close", () => { void shutdown(); });

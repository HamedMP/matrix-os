import { lstat, mkdtemp, readFile, rm, stat, symlink, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import {
  createLocalTerminalAgentToken,
  isLocalTerminalAgentRoute,
  LOCAL_TERMINAL_AGENT_ROUTES,
} from "../../packages/gateway/src/terminal-agent/local-token.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function home() {
  const path = await mkdtemp(join(tmpdir(), "matrix-local-token-"));
  homes.push(path);
  return path;
}

const WS = `tws_${"0".repeat(32)}`;
const TAB = `tt_${"1".repeat(32)}`;
const LOCAL = "c".repeat(64);

function app() {
  const server = new Hono();
  server.use("*", authMiddleware("owner-runtime-token-that-is-long", { localTerminalAgentToken: () => LOCAL }));
  server.all("*", (c) => c.json({ ok: true }));
  return server;
}

function call(path: string, init: { method?: string; token?: string; headers?: Record<string, string>; peer?: string } = {}) {
  return app().request(path, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${init.token ?? LOCAL}`, ...init.headers },
  }, { incoming: { socket: { remoteAddress: init.peer ?? "127.0.0.1" } } });
}

// Fault detected (live test on the #3300 preview): agents in a Matrix terminal had no way
// to reach the gateway, so Herdr-style helpers could not be run from inside a terminal.
describe("local terminal-agent token", () => {
  it("is written owner-only, atomically, and replaced on every start", async () => {
    const path = await home();
    const first = await createLocalTerminalAgentToken({ homePath: path });
    const file = join(path, ".cache", "matrix", "terminal-agent.token");
    expect((await readFile(file, "utf8")).trim()).toBe(first.token);
    expect(first.token).toMatch(/^[a-f0-9]{64}$/);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(path, ".cache", "matrix"))).mode & 0o777).toBe(0o700);
    const second = await createLocalTerminalAgentToken({ homePath: path });
    expect(second.token).not.toBe(first.token);
    expect((await readFile(file, "utf8")).trim()).toBe(second.token);
    await second.close();
    await expect(lstat(file)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a symlinked token directory", async () => {
    const path = await home();
    const elsewhere = await home();
    await mkdir(join(path, ".cache"), { recursive: true });
    await symlink(elsewhere, join(path, ".cache", "matrix"));
    await expect(createLocalTerminalAgentToken({ homePath: path })).rejects.toThrow();
  });

  it("opens only the terminal-agent routes, only from a direct loopback caller", async () => {
    expect((await call(`/api/terminal/workspaces/${WS}/tabs/${TAB}/read`)).status).toBe(200);
    expect((await call("/api/terminal/agents/run", { method: "POST" })).status).toBe(200);
    expect((await call("/api/terminal/workspaces")).status).toBe(200);
    expect((await call("/api/files/list")).status).toBe(401);
    expect((await call(`/api/terminal/workspaces/${WS}/tabs/${TAB}/read`, { peer: "10.0.0.5" })).status).toBe(401);
    expect((await call(`/api/terminal/workspaces/${WS}/tabs/${TAB}/read`, { headers: { "x-real-ip": "203.0.113.9" } })).status).toBe(401);
    expect((await call(`/api/terminal/workspaces/${WS}/tabs/${TAB}/read`, { token: "d".repeat(64) })).status).toBe(401);
  });

  it("lists exactly the routes an agent uses", () => {
    expect(isLocalTerminalAgentRoute("GET", "/api/terminal/templates")).toBe(true);
    expect(isLocalTerminalAgentRoute("GET", "/api/coding-agents/summary")).toBe(true);
    expect(isLocalTerminalAgentRoute("POST", "/api/terminal/workspaces/ensure")).toBe(true);
    expect(isLocalTerminalAgentRoute("POST", `/api/terminal/workspaces/${WS}/tabs`)).toBe(false);
    expect(isLocalTerminalAgentRoute("POST", `/api/terminal/workspaces/${WS}/tabs/${TAB}/send`)).toBe(true);
    expect(isLocalTerminalAgentRoute("DELETE", `/api/terminal/workspaces/${WS}/tabs/${TAB}`)).toBe(false);
    expect(isLocalTerminalAgentRoute("POST", `/api/terminal/workspaces/${WS}/tabs/${TAB}/../../files`)).toBe(false);
    expect(isLocalTerminalAgentRoute("GET", "/api/terminal/preferences")).toBe(false);
  });

  // WS-1 Codex P1-7 (requests/ws1-to-ws4-spawn-agent-token): an agent in a pane reaches the
  // terminal spawn verbs with the local token; nothing else widens.
  it("opens POST /api/terminal/spawn, /wait and /send for the local token, and only those", () => {
    for (const verb of ["spawn", "wait", "send"]) {
      expect(isLocalTerminalAgentRoute("POST", `/api/terminal/${verb}`), verb).toBe(true);
      for (const method of ["GET", "PUT", "PATCH", "DELETE"]) expect(isLocalTerminalAgentRoute(method, `/api/terminal/${verb}`), `${method} ${verb}`).toBe(false);
      expect(isLocalTerminalAgentRoute("POST", `/api/terminal/${verb}/x`)).toBe(false);
      expect(isLocalTerminalAgentRoute("POST", `/api/terminal/${verb}/../files`)).toBe(false);
      expect(isLocalTerminalAgentRoute("POST", `/api/terminal/${verb}?x=1`)).toBe(false);
    }
    expect(isLocalTerminalAgentRoute("POST", "/api/terminal/spawned")).toBe(false);
    expect(isLocalTerminalAgentRoute("POST", "/api/terminal/appearance")).toBe(false);
  });

  // Any widening of the token's reach is a reviewed change: the allowlist is pinned here exactly.
  it("refuses the token on every route outside this exact list", () => {
    // A flag such as `i` or `m` widens a pattern without changing its source, so no route may carry one.
    expect(LOCAL_TERMINAL_AGENT_ROUTES.filter((route) => route.path.flags !== "")).toEqual([]);
    expect(LOCAL_TERMINAL_AGENT_ROUTES.map((route) => `${route.methods.join(",")} ${route.path.source}`)).toEqual([
      "GET ^\\/api\\/terminal\\/workspaces$",
      "GET ^\\/api\\/coding-agents\\/summary$",
      "POST ^\\/api\\/terminal\\/workspaces\\/ensure$",
      "GET ^\\/api\\/terminal\\/workspaces\\/[A-Za-z0-9_]{1,64}\\/tabs\\/[A-Za-z0-9_]{1,64}$",
      "GET ^\\/api\\/terminal\\/workspaces\\/[A-Za-z0-9_]{1,64}\\/tabs\\/[A-Za-z0-9_]{1,64}\\/(?:read|agent)$",
      "POST ^\\/api\\/terminal\\/workspaces\\/[A-Za-z0-9_]{1,64}\\/tabs\\/[A-Za-z0-9_]{1,64}\\/(?:send|keys|interrupt|wait)$",
      "PATCH ^\\/api\\/terminal\\/workspaces\\/[A-Za-z0-9_]{1,64}\\/tabs\\/[A-Za-z0-9_]{1,64}\\/labels$",
      "POST ^\\/api\\/terminal\\/agents\\/(?:run|report|resolve|wait-children)$",
      "GET ^\\/api\\/terminal\\/templates$",
      "POST ^\\/api\\/terminal\\/(?:spawn|wait|send)$",
      "POST ^\\/api\\/agents\\/approvals(?:\\/pane-resolved)?$",
      "GET ^\\/api\\/agents\\/approvals\\/[0-9a-f-]{36}\\/await$",
      "POST ^\\/api\\/agents\\/approvals\\/[0-9a-f-]{36}\\/applied$",
      "POST ^\\/api\\/agents\\/spawn$",
      "GET ^\\/api\\/agents\\/nodes\\/[A-Za-z0-9_.:-]{1,400}\\/(?:children|notes)$",
      "POST ^\\/api\\/agents\\/nodes\\/[A-Za-z0-9_.:-]{1,400}\\/(?:send|notes)$",
      "POST ^\\/api\\/agents\\/children\\/send$",
      "POST ^\\/api\\/agents\\/decisions$",
      "GET ^\\/api\\/agents\\/decisions\\/[0-9a-f-]{36}(?:\\/await)?$",
      "POST ^\\/api\\/agents\\/review-comments\\/[0-9a-f-]{36}\\/addressed$",
      "POST ^\\/api\\/agents\\/handoffs$",
    ]);
  });

  it("the new verbs open only from a direct loopback caller with the current token", async () => {
    expect((await call("/api/terminal/spawn", { method: "POST" })).status).toBe(200);
    expect((await call("/api/terminal/spawn", { method: "POST", peer: "10.0.0.5" })).status).toBe(401);
    expect((await call("/api/terminal/spawn", { method: "POST", headers: { "x-forwarded-for": "203.0.113.9" } })).status).toBe(401);
    expect((await call("/api/terminal/send", { method: "POST", token: "d".repeat(64) })).status).toBe(401);
  });
});

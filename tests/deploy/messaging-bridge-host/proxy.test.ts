import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NETWORKS, TEST_INPUTS, makeStateDir, readSecret, removeDir, runBootstrap } from "./helpers.js";

const CADDY = spawnSync("sh", ["-c", "command -v caddy"], { encoding: "utf8" }).stdout.trim() || null;

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Returns the body of the first `<prefix> {` block, brace-balanced. */
function block(source: string, prefix: string): string {
  const start = source.indexOf(`${prefix} {`);
  if (start < 0) throw new Error(`block not found: ${prefix}`);
  let depth = 0;
  for (let index = source.indexOf("{", start); index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(source.indexOf("{", start) + 1, index);
    }
  }
  throw new Error(`unbalanced block: ${prefix}`);
}

function lines(body: string): string[] {
  return body
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

describe("bridge host reverse proxy", () => {
  let state: string;
  let caddyfile: string;
  let gate: string;
  let site: string;

  beforeAll(() => {
    state = makeStateDir();
    const run = runBootstrap(state);
    expect(run.status).toBe(0);
    caddyfile = readFileSync(join(state, "caddy/Caddyfile"), "utf8");
    gate = readSecret(state, "gate-secret");
    site = block(caddyfile, TEST_INPUTS.MBH_PUBLIC_HOSTNAME);
  });
  afterAll(() => removeDir(state));

  it("serves one HTTPS site with automatic TLS and no admin endpoint", () => {
    expect(caddyfile).not.toContain("auto_https off");
    expect(caddyfile).not.toMatch(/^http:\/\//m);
    expect(caddyfile.startsWith("{\n")).toBe(true);
    expect(lines(caddyfile.slice(1, caddyfile.indexOf("\n}\n")))).toEqual(
      expect.arrayContaining([`email ${TEST_INPUTS.MBH_ACME_EMAIL}`, "admin off"]),
    );
    expect(site).toContain("Strict-Transport-Security");
  });

  it("generates a strong gate secret", () => {
    expect(gate).toMatch(/^[0-9a-f]{64}$/);
  });

  it("gates the homeserver admin API and client login behind the platform secret", () => {
    expect(lines(block(site, "@platform_admin"))).toEqual([
      "path /_synapse/admin/* /_matrix/client/v3/login",
      `header X-Matrix-Bridge-Gate ${gate}`,
    ]);
    const handler = lines(block(site, "handle @platform_admin"));
    expect(handler).toEqual(["request_header -X-Matrix-Bridge-Gate", "reverse_proxy synapse:8008"]);
  });

  it.each(NETWORKS)("gates only the %s provisioning API, under a stable prefix", (network) => {
    expect(lines(block(site, `@platform_${network}`))).toEqual([
      `path /bridges/${network}/_matrix/provision/*`,
      `header X-Matrix-Bridge-Gate ${gate}`,
    ]);
    const handler = lines(block(site, `handle @platform_${network}`));
    expect(handler[0]).toBe("request_header -X-Matrix-Bridge-Gate");
    expect(handler).toContain(`uri strip_prefix /bridges/${network}`);
    expect(handler.at(-1)).toMatch(new RegExp(`^reverse_proxy mautrix-${network}:\\d+$`));
  });

  // Exactly the client routes an owner gateway calls (packages/gateway/src/messages/bridge-matrix-client.ts),
  // plus the unauthenticated versions probe used by health.sh. Everything else, including login,
  // registration under every version prefix and all media routes, answers 404 without the gate.
  const CLIENT_PATH_RE =
    "^/_matrix/client/(versions|v3/(sync|rooms/[^/]+/(send/m\\.room\\.message/[^/]+|state|join|messages)))$";
  // Synapse routes on the raw path; Caddy's path_regexp sees the decoded, dot-cleaned path. A raw
  // request target with encoded slashes or dots, dot segments or empty segments is refused so the
  // two can never disagree.
  const CLIENT_RAW_DENY_RE = "^[^?]*(%2[eEfF]|%5[cC]|/\\.|//)";

  it("exposes only the allowlisted client routes without the gate", () => {
    expect(lines(block(site, "@client"))).toEqual([
      `path_regexp ${CLIENT_PATH_RE}`,
      `not vars_regexp {http.request.orig_uri} ${CLIENT_RAW_DENY_RE}`,
    ]);
    const handler = lines(block(site, "handle @client"));
    expect(handler).toEqual(["request_header -X-Matrix-Bridge-Gate", "reverse_proxy synapse:8008"]);
    expect(site).not.toContain("/_matrix/media");
  });

  /**
   * Runs the whole rendered Caddyfile (global options included) in a real Caddy on a local plain
   * HTTP port, with every upstream replaced. Returns the port and Caddy's collected log output.
   */
  async function startCaddy(name: string, upstream: string): Promise<{ caddy: ChildProcess; port: number; logs: () => string }> {
    const port = await freePort();
    const config = join(state, `Caddyfile.${name}`);
    writeFileSync(
      config,
      caddyfile
        .replace("\tadmin off\n", "\tadmin off\n\tauto_https off\n")
        .replace(`\n${TEST_INPUTS.MBH_PUBLIC_HOSTNAME} {`, `\nhttp://127.0.0.1:${port} {`)
        .replace(/reverse_proxy \S+/g, `reverse_proxy ${upstream}`),
    );
    let output = "";
    const caddy = spawn(CADDY!, ["run", "--config", config, "--adapter", "caddyfile"], {
      env: { ...process.env, XDG_CONFIG_HOME: state, XDG_DATA_HOME: state },
      stdio: ["ignore", "pipe", "pipe"],
    });
    caddy.stdout!.on("data", (chunk) => { output += chunk; });
    caddy.stderr!.on("data", (chunk) => { output += chunk; });
    await vi.waitFor(() => request(port, "/", {}), { timeout: 15_000, interval: 100 });
    return { caddy, port, logs: () => output };
  }

  function request(port: number, target: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: target, headers }, (res) => {
        let body = "";
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on("error", reject);
      req.end();
    });
  }

  // The rendered site block runs in a real Caddy with every upstream pointed at a local stub, so
  // these cases check Caddy's own path handling. CI images without Caddy skip this block.
  describe.skipIf(!CADDY)("public proxy in Caddy, against raw request targets (needs caddy on PATH)", () => {
    let caddy: ChildProcess;
    let stub: Server;
    let port = 0;

    beforeAll(async () => {
      stub = createServer((_req, res) => res.end("upstream"));
      await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
      ({ caddy, port } = await startCaddy("paths", `127.0.0.1:${(stub.address() as AddressInfo).port}`));
    }, 20_000);
    afterAll(async () => {
      caddy?.kill();
      await new Promise((resolve) => stub?.close(resolve));
    });

    /** True when Caddy forwards this raw request target to the upstream. */
    async function reachesUpstream(target: string, headers: Record<string, string> = {}): Promise<boolean> {
      return (await request(port, target, headers)).body === "upstream";
    }

    const room = encodeURIComponent(`!AbCdEfGhIjKlMnOpQr:${TEST_INPUTS.MBH_SERVER_NAME}`);
    const filter = encodeURIComponent(JSON.stringify({ room: { timeline: { limit: 50 } } }));

    it.each([
      "/_matrix/client/versions",
      `/_matrix/client/v3/sync?filter=${filter}&timeout=30000&since=s72594_4483_1934`,
      `/_matrix/client/v3/rooms/${room}/send/m.room.message/0f6c4c2b-txn_01`,
      `/_matrix/client/v3/rooms/${room}/state`,
      `/_matrix/client/v3/rooms/${room}/join`,
      `/_matrix/client/v3/rooms/${room}/messages?dir=b&from=t1-2_3&limit=50&filter=${filter}`,
    ])("serves the gateway route %s", async (target) => {
      expect(await reachesUpstream(target)).toBe(true);
    });

    it.each([
      "/_matrix/client/v3/login",
      "/_matrix/client/r0/login",
      "/_matrix/client/api/v1/login",
      "/_matrix/client/unstable/login",
      "/_matrix/client/v3/login/sso/redirect",
      "/_matrix/client/r0/register",
      "/_matrix/client/api/v1/register",
      "/_matrix/client/v3/register/available?username=x",
      "/_matrix/client/v3/logout",
      "/_matrix/client/v3/account/whoami",
      "/_matrix/client/v3/createRoom",
      "/_matrix/client/v3/keys/upload",
      `/_matrix/client/v3/rooms/${room}/invite`,
      `/_matrix/client/v3/rooms/${room}/send/m.room.encrypted/txn`,
      `/_matrix/client/v3/rooms/${room}/state/m.room.name/`,
      "/_matrix/client/r0/sync",
      "/_matrix/media/v3/upload",
      "/_matrix/media/r0/upload",
      "/_matrix/media/v1/create",
      "/_matrix/media/v3/download/server/media",
      "/_matrix/client/v1/media/download/server/media",
      "/_matrix/client/v1/media/config",
    ])("refuses %s", async (target) => {
      expect(await reachesUpstream(target)).toBe(false);
    });

    it.each([
      `/_matrix/client/v3/rooms/${room}/state/m.room.name/%2e%2e`,
      `/_matrix/client/v3/rooms/${room}/state/m.room.name/..`,
      "/_matrix/client/v3/login/..%2Fsync",
      "/_matrix/client/v3/login/%2E%2E/sync",
      "/_matrix/client/v3//sync",
      `/_matrix/client/v3/rooms/a%2Fb/join`,
      `/_matrix/client/v3/rooms/a%5Cb/join`,
    ])("refuses a raw target whose decoded path only looks allowed: %s", async (target) => {
      expect(await reachesUpstream(target)).toBe(false);
    });

    it("forwards client login and the admin API only with the gate", async () => {
      expect(await reachesUpstream("/_matrix/client/v3/login")).toBe(false);
      expect(await reachesUpstream("/_matrix/client/v3/login", { "x-matrix-bridge-gate": gate })).toBe(true);
      expect(await reachesUpstream("/_synapse/admin/v1/server_version", { "x-matrix-bridge-gate": "wrong" })).toBe(false);
    });
  });

  // Caddy's error log for a failed upstream copies the original request headers, taken before the
  // handler strips the gate header. The global log encoder must drop it.
  describe.skipIf(!CADDY)("gate secret in Caddy's logs when an upstream is down (needs caddy on PATH)", () => {
    let caddy: ChildProcess;
    let port = 0;
    let logs: () => string;

    beforeAll(async () => {
      const down = await freePort();
      ({ caddy, port, logs } = await startCaddy("down", `127.0.0.1:${down}`));
    }, 20_000);
    afterAll(() => {
      caddy?.kill();
    });

    it.each([
      "/_synapse/admin/v1/server_version",
      "/_matrix/client/v3/login",
      "/bridges/whatsapp/_matrix/provision/v3/login/flows",
    ])("logs the failed gated request %s without the gate secret", async (target) => {
      expect((await request(port, target, { "x-matrix-bridge-gate": gate })).status).toBe(502);
      await vi.waitFor(() => expect(logs()).toContain(`"uri":"${target}"`), { timeout: 5_000 });
      expect(logs()).toMatch(/"status":502/);
      expect(logs()).not.toContain(gate);
    });
  });

  it("caps request bodies at a size no public or gated route needs more than", () => {
    expect(lines(block(site, "request_body"))).toEqual(["max_size 1MB"]);
  });

  it("blocks federation and answers 404 for everything else", () => {
    expect(site).toMatch(/@federation path \/_matrix\/federation\/\* \/_matrix\/key\/\* \/\.well-known\/matrix\/\*\n/);
    expect(lines(block(site, "handle @federation"))).toEqual(["respond 404"]);
    expect(lines(block(site, "handle"))).toEqual(["respond 404"]);
  });

  it("never routes to a bridge or the admin API except through a gated matcher", () => {
    const upstreams = site.match(/reverse_proxy \S+/g) ?? [];
    const bridgeUpstreams = upstreams.filter((upstream) => upstream.includes("mautrix-"));
    expect(bridgeUpstreams).toHaveLength(NETWORKS.length);
    expect(site.match(new RegExp(`header X-Matrix-Bridge-Gate ${gate}`, "g"))).toHaveLength(NETWORKS.length + 1);
    expect(site).not.toMatch(/\/_synapse\/client/);
  });

  it("does not write access logs that could capture the gate header", () => {
    expect(site).not.toMatch(/^\s*log\b/m);
  });
});

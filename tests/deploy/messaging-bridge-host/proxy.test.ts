import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NETWORKS, TEST_INPUTS, makeStateDir, readSecret, removeDir, runBootstrap } from "./helpers.js";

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

  describe("public client matcher, evaluated against request targets", () => {
    /** True when the rendered @client matcher would forward this raw request target to Synapse. */
    function servesWithoutGate(target: string): boolean {
      const matcher = lines(block(site, "@client"));
      const pathRe = new RegExp(matcher[0].slice("path_regexp ".length));
      const rawDeny = new RegExp(matcher[1].slice("not vars_regexp {http.request.orig_uri} ".length));
      const rawPath = target.split("?")[0];
      // Caddy matches path_regexp against the decoded path with dot segments and repeated slashes cleaned.
      const cleaned = posix.normalize(decodeURIComponent(rawPath));
      return pathRe.test(cleaned) && !rawDeny.test(target);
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
    ])("serves the gateway route %s", (target) => {
      expect(servesWithoutGate(target)).toBe(true);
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
    ])("refuses %s", (target) => {
      expect(servesWithoutGate(target)).toBe(false);
    });

    it.each([
      `/_matrix/client/v3/rooms/${room}/state/m.room.name/%2e%2e`,
      `/_matrix/client/v3/rooms/${room}/state/m.room.name/..`,
      "/_matrix/client/v3/login/..%2Fsync",
      "/_matrix/client/v3/login/%2E%2E/sync",
      "/_matrix/client/v3//sync",
      `/_matrix/client/v3/rooms/a%2Fb/join`,
      `/_matrix/client/v3/rooms/a%5Cb/join`,
    ])("refuses a raw target whose decoded path only looks allowed: %s", (target) => {
      expect(servesWithoutGate(target)).toBe(false);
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
    expect(caddyfile).not.toMatch(/^\s*log\b/m);
  });
});

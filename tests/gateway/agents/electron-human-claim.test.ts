import { Hono, type Context } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY, JWT_CLAIMS_CONTEXT_KEY, VERIFIED_RUNTIME_BEARER_CONTEXT_KEY, type RequestPrincipal,
} from "../../../packages/gateway/src/request-principal.js";
import { isHumanCaller, mountAgentOrchestration, type AgentOrchestrationMount } from "../../../packages/gateway/src/server/agents-routes.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const UUID = "00000000-0000-4000-8000-000000000abc";
const NATIVE = "x-matrix-native-app-session";
const DEVICE = "x-matrix-verified-human-device";
const production = { NODE_ENV: "production" };
const soon = () => Math.floor(Date.now() / 1000) + 600;
/** What the platform device flow signs for a trusted native desktop client (WS-15, ENG-771). */
const desktopClaims = (overrides: Record<string, unknown> = {}) => ({
  sub: OWNER, session_provenance: "clerk-device", verified_human_device: true, client: "matrix-os-desktop", exp: soon(), ...overrides,
});

// Outcome: the owner can answer approvals and decisions from Electron Desktop.
// Fault detected: the trusted-desktop claim is refused, or anything that is not that claim
// (the CLI, a forged or misplaced header, an expired token, an agent credential) passes as a person.
describe("trusted desktop device claim (APR-6)", () => {
  function context(input: { values?: Record<string, unknown>; headers?: Record<string, string>; remoteAddress?: string }): Context {
    return {
      get: (key: string) => input.values?.[key],
      req: { header: (name: string) => input.headers?.[name.toLowerCase()] },
      env: { incoming: { socket: { remoteAddress: input.remoteAddress ?? "203.0.113.9" } } },
    } as unknown as Context;
  }
  const as = (source: RequestPrincipal["source"]) => () => ({ userId: OWNER, source });
  const jwt = (claims: Record<string, unknown>, headers: Record<string, string> = {}) =>
    isHumanCaller(context({ values: { [JWT_CLAIMS_CONTEXT_KEY]: claims }, headers }), as("jwt"), production);
  const proxied = (headers: Record<string, string>, values: Record<string, unknown> = {}) =>
    isHumanCaller(context({ headers, values }), as("platform-verified"), production);

  describe("direct JWT", () => {
    it("counts the desktop and macOS clients with the device proof", () => {
      expect(jwt(desktopClaims())).toBe(true);
      expect(jwt(desktopClaims({ client: "matrix-os-macos" }))).toBe(true);
    });

    it("keeps the verified browser rule", () => {
      expect(jwt({ sub: OWNER, session_provenance: "clerk-browser", verified_human_browser: true })).toBe(true);
    });

    it("refuses the CLI and every incomplete or mismatched claim", () => {
      expect(jwt({ sub: OWNER, session_provenance: "clerk-device" }), "CLI token").toBe(false);
      expect(jwt(desktopClaims({ client: undefined })), "no client").toBe(false);
      expect(jwt(desktopClaims({ client: "matrixos-cli" })), "CLI client").toBe(false);
      expect(jwt(desktopClaims({ client: "matrix-os-ios" })), "unknown client").toBe(false);
      expect(jwt(desktopClaims({ client: ["matrix-os-desktop"] })), "client not a string").toBe(false);
      expect(jwt(desktopClaims({ verified_human_device: undefined })), "flag missing").toBe(false);
      expect(jwt(desktopClaims({ verified_human_device: "true" })), "flag not true").toBe(false);
      expect(jwt(desktopClaims({ verified_human_device: 1 })), "flag truthy").toBe(false);
      expect(jwt(desktopClaims({ session_provenance: "clerk-browser" })), "browser provenance + device flag").toBe(false);
      expect(jwt(desktopClaims({ session_provenance: undefined })), "no provenance").toBe(false);
      expect(jwt({ sub: OWNER, session_provenance: "clerk-device", verified_human_browser: true, client: "matrix-os-desktop" }), "browser flag on a device token").toBe(false);
    });

    it("refuses a device claim inside the verifier's clock tolerance or without an expiry", () => {
      const now = Math.floor(Date.now() / 1000);
      expect(jwt(desktopClaims({ exp: now - 5 }))).toBe(false);
      expect(jwt(desktopClaims({ exp: undefined }))).toBe(false);
      expect(jwt(desktopClaims({ exp: String(now + 600) }))).toBe(false);
    });

    it("never reads the device header", () => {
      expect(jwt({ sub: OWNER, session_provenance: "clerk-device" }, { [DEVICE]: "matrix-os-desktop" })).toBe(false);
      expect(jwt({ sub: OWNER, session_provenance: "clerk-device" }, { [NATIVE]: "1", [DEVICE]: "matrix-os-desktop" })).toBe(false);
      expect(jwt(desktopClaims({ client: "matrixos-cli" }), { [DEVICE]: "matrix-os-desktop" })).toBe(false);
    });

    it("refuses the claim from this machine's loopback (an agent holding the token)", () => {
      const local = context({ remoteAddress: "127.0.0.1", values: { [JWT_CLAIMS_CONTEXT_KEY]: desktopClaims(), [VERIFIED_RUNTIME_BEARER_CONTEXT_KEY]: true } });
      expect(isHumanCaller(local, as("jwt"), production)).toBe(false);
    });
  });

  describe("proxied by the platform", () => {
    // Fault detected (review of 73a0a1ff48): today's platform does not strip this header, so an
    // unsigned value would let a CLI token pass as human through the proxy. It never counts; the
    // proxied Electron path waits for a platform-signed device proof.
    it("never counts an unsigned device header on a native-app session", () => {
      expect(proxied({ [NATIVE]: "1", [DEVICE]: "matrix-os-desktop" })).toBe(false);
      expect(proxied({ [NATIVE]: "1", [DEVICE]: "matrix-os-macos" })).toBe(false);
    });

    it("refuses a native-app session without the header or with any other value", () => {
      expect(proxied({ [NATIVE]: "1" })).toBe(false);
      for (const value of ["matrixos-cli", "1", "true", "", "Matrix-OS-Desktop", " matrix-os-desktop", "matrix-os-desktop,matrixos-cli", "matrix-os-ios"]) {
        expect(proxied({ [NATIVE]: "1", [DEVICE]: value }), JSON.stringify(value)).toBe(false);
      }
    });

    // Fault detected (Codex round 3 P0): a CLI device JWT carried in the app-session cookie reaches
    // the gateway without the native-app marker. The platform marks every auth session that is not
    // a verified browser with x-matrix-human-unverified (stripped inbound); that alone refuses it.
    it("refuses a proxied session the platform marked as not a verified human", () => {
      expect(proxied({ "x-matrix-human-unverified": "1" })).toBe(false);
      expect(proxied({ "x-matrix-human-unverified": "" })).toBe(false);
      expect(proxied({ "x-matrix-human-unverified": "1", [DEVICE]: "matrix-os-desktop" })).toBe(false);
    });

    it("a browser session behaves as before, whatever the device header says", () => {
      expect(proxied({})).toBe(true);
      expect(proxied({ [DEVICE]: "matrix-os-desktop" })).toBe(true);
      expect(proxied({ [DEVICE]: "matrixos-cli" })).toBe(true);
    });

    it("the device header never lifts a delegated run, a loopback bearer, a configured owner or dev", () => {
      const headers = { [NATIVE]: "1", [DEVICE]: "matrix-os-desktop" };
      expect(proxied(headers, { [DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY]: true })).toBe(false);
      const terminal = context({ remoteAddress: "127.0.0.1", headers, values: { [VERIFIED_RUNTIME_BEARER_CONTEXT_KEY]: true } });
      expect(isHumanCaller(terminal, as("platform-verified"), production)).toBe(false);
      expect(isHumanCaller(terminal, as("configured-container"), production)).toBe(false);
      expect(isHumanCaller(context({ headers }), as("configured-container"), production)).toBe(false);
      expect(isHumanCaller(context({ headers }), as("dev-default"), production)).toBe(false);
      expect(isHumanCaller(context({ headers: { [NATIVE]: "1" } }), as("dev-default"), { NODE_ENV: "development" })).toBe(true);
    });
  });

  // The real routes behind the real mount: a refused caller is 403 before the body is read,
  // an accepted one reaches body validation (400 for the malformed JSON sent here).
  describe("routes", () => {
    const ROUTES = [
      ["approval approve/deny", "POST", `/api/agents/approvals/${UUID}/decision`],
      ["approval revoke", "POST", `/api/agents/approvals/${UUID}/revoke`],
      ["decision choose", "POST", `/api/agents/decisions/${UUID}/choose`],
      ["session rename", "POST", "/api/agents/sessions/main:w1:t1:1/rename"],
      ["session pin", "POST", "/api/agents/sessions/main:w1:t1:1/pin"],
    ] as const;
    let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
    let mount: AgentOrchestrationMount | null = null;
    beforeEach(async () => {
      fixture = await createAgentsTestDb();
    });
    afterEach(async () => {
      await mount?.close();
      mount = null;
      await fixture.close();
    });
    function app(source: RequestPrincipal["source"], claims?: Record<string, unknown>) {
      const hono = new Hono();
      // Stands in for the auth middleware: it stores the verified claims of a direct JWT.
      hono.use("*", async (c, next) => {
        if (claims) c.set(JWT_CLAIMS_CONTEXT_KEY as never, claims as never);
        await next();
      });
      mount = mountAgentOrchestration({
        app: hono, upgradeWebSocket: (() => () => new Response(null)) as never, db: fixture.db, ownerIds: [OWNER],
        getPrincipal: () => ({ userId: OWNER, source }), env: { MATRIX_FLAGS: "all", NODE_ENV: "production" },
      });
      return hono;
    }
    async function statuses(hono: Hono, headers: Record<string, string>) {
      const out: Record<string, number> = {};
      for (const [name, method, path] of ROUTES) {
        out[name] = (await hono.request(path, { method, headers: { "content-type": "application/json", ...headers }, body: "{oops" })).status;
      }
      return out;
    }
    const all = (status: number) => Object.fromEntries(ROUTES.map(([name]) => [name, status]));

    it("a native-app session through the proxy stays refused, unsigned device header or not", async () => {
      const hono = app("platform-verified");
      expect(await statuses(hono, { [NATIVE]: "1", [DEVICE]: "matrix-os-desktop" }), "unsigned device header").toEqual(all(403));
      expect(await statuses(hono, { [NATIVE]: "1" }), "CLI through the proxy").toEqual(all(403));
      expect(await statuses(hono, { [NATIVE]: "1", [DEVICE]: "matrixos-cli" }), "wrong header value").toEqual(all(403));
    });

    it("Electron Desktop with its own JWT reaches every human-only route", async () => {
      expect(await statuses(app("jwt", desktopClaims()), {})).toEqual(all(400));
    });

    it("a CLI JWT is refused on every human-only route, device header or not", async () => {
      const hono = app("jwt", { sub: OWNER, session_provenance: "clerk-device", client: "matrixos-cli", exp: soon() });
      expect(await statuses(hono, {})).toEqual(all(403));
      expect(await statuses(hono, { [NATIVE]: "1", [DEVICE]: "matrix-os-desktop" })).toEqual(all(403));
    });
  });
});

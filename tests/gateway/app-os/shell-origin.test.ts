import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGateway, platformHeaders, stubManagedEnv, TOKEN } from "./gateway";
import { createHome, installApp, installationOf, removeHome } from "./helpers";

// Fault detected: a page that is not Matrix's shell uses the credentials an ingress adds to its requests.
let home: string;
beforeEach(async () => { home = await createHome(); await installApp(home, "term", { permissions: ["terminal.control"] }); });
afterEach(async () => { vi.doUnmock("@clerk/nextjs/server"); vi.resetModules(); vi.unstubAllEnvs(); vi.restoreAllMocks(); await removeHome(home); });

type Headers_ = Record<string, string>;
interface Deployment { env: Record<string, string>; shell: string; ingress(headers: Headers_): Headers_ }
const bearer = { authorization: `Bearer ${TOKEN}` };
const selfHosted = (shell: string, env: Record<string, string>): Deployment => ({
  shell, env: { MATRIX_SELF_HOSTED: "1", MATRIX_HANDLE: "owner", SHELL_ORIGIN: shell, ...env },
  // nginx adds the bearer here and passes everything else on, X-Forwarded-Host too: a location with its own headers inherits none.
  ingress: headers => ({ ...headers, host: "127.0.0.1:4000", ...bearer }),
});
const managed = (host: string): Deployment => ({
  shell: `https://${host}`, env: { UPGRADE_TOKEN: TOKEN },
  ingress: headers => ({ ...headers, ...platformHeaders(), "x-forwarded-host": host, "x-forwarded-proto": "https" }),
});
const deployments: Record<string, Deployment> = {
  "a private self-hosted computer": selfHosted("https://box.tail1.ts.net", { MATRIX_ACCESS_MODE: "tailscale", MATRIX_TAILNET_URL: "https://box.tail1.ts.net" }),
  "a private self-hosted computer on plain HTTP": selfHosted("http://box.hs.example", { MATRIX_ACCESS_MODE: "headscale", MATRIX_TAILNET_URL: "http://box.hs.example" }),
  "a public self-hosted computer on plain HTTP": selfHosted("http://203.0.113.7", { MATRIX_ACCESS_MODE: "public" }),
  "the hosted platform": managed("app.matrix-os.com"),
  "a preview of the hosted platform": managed("pr-7.preview.example"),
};

/** The same request through nginx or the platform to the gateway, and through the real shell proxy to it. */
async function open({ env, ingress }: Deployment) {
  stubManagedEnv(env);
  vi.stubEnv("GATEWAY_URL", "http://127.0.0.1:4000");
  vi.doMock("@clerk/nextjs/server", () => ({ clerkMiddleware: () => () => new Response(null, { status: 401 }) }));
  const { proxy } = await import("../../../shell/src/proxy");
  const { app } = createGateway(home, { streams: true });
  const installation = await installationOf(home, "term");
  const requests: [string, string, object?][] = [
    ["POST", "/api/app-os/call", { app: "term", operation: "os.describe", input: {} }],
    ["GET", "/api/app-grants"],
    ["GET", `/ws/app-os?app=term&installation=${installation}`],
    ["POST", "/api/app-grants", { app: "term", scope: "terminal.control", installation }],
    ["DELETE", "/api/app-grants/term/terminal.control"],
  ];
  return async (page: (method: string, path: string) => Headers_) => {
    const statuses = new Set<number>();
    for (const [method, path, body] of requests) {
      const init = { method, ...(body ? { body: JSON.stringify(body) } : {}) };
      const headers = ingress({ ...(body ? { "content-type": "application/json" } : {}), ...page(method, path) });
      statuses.add((await app.request(path, { ...init, headers })).status);
      const rewritten = await proxy(new NextRequest(`http://127.0.0.1:3000${path}`, { method, headers }) as never, {} as never) as Response;
      const forwarded = rewritten.headers.get("x-middleware-override-headers")!.split(",")
        .map((name): [string, string] => [name, rewritten.headers.get(`x-middleware-request-${name}`)!]);
      const target = new URL(rewritten.headers.get("x-middleware-rewrite")!);
      statuses.add((await app.request(`${target.pathname}${target.search}`, { ...init, headers: forwarded })).status);
    }
    return [...statuses];
  };
}
/** What a browser sends for a page: no Origin on the page's own GETs, and Sec-Fetch headers only from secure pages. */
const own = (shell: string) => (method: string, path: string): Headers_ => ({
  ...(method !== "GET" || path.startsWith("/ws") ? { origin: shell } : {}), ...(shell.startsWith("https") ? { "sec-fetch-site": "same-origin" } : {}),
});

describe.each(Object.entries(deployments))("who may use the host-only routes of %s", (_name, deployment) => {
  it("is its shell and clients that are no browser, and no other page", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const send = await open(deployment);
    expect(await send(own(deployment.shell))).toEqual([200]);
    expect(await send(() => ({}))).toEqual([200]);
    const foreign = ["null", "https://foreign.example", `${deployment.shell}.foreign.example`, `${deployment.shell}:8443`];
    for (const origin of foreign) expect(await send(() => ({ origin })), origin).toEqual([403]);
    // A header of the caller's own names no shell.
    expect(await send(() => ({ origin: "https://foreign.example", "x-forwarded-host": "foreign.example" }))).toEqual([403]);
    for (const site of ["cross-site", "same-site"]) expect(await send(() => ({ "sec-fetch-site": site })), site).toEqual([403]);
  });
});

it("takes a body only as application/json, which no page can send elsewhere without being asked first", async () => {
  stubManagedEnv();
  const { send } = createGateway(home);
  const installation = await installationOf(home, "term");
  for (const [path, body] of [["/api/app-os/call", { app: "term", operation: "os.describe", input: {} }],
    ["/api/app-grants", { app: "term", scope: "terminal.control", installation }]] as const) {
    const code = async (type: string) => {
      const reply = await (await send("POST", path, body, { ...platformHeaders(), "content-type": type })).json() as { ok: boolean; error?: { code: string } };
      return reply.ok || reply.error!.code;
    };
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "text/plain; application/json", "application/json-seq"]) expect(await code(type), type).toBe("invalid_request");
    expect(await code("Application/JSON; charset=utf-8")).toBe(true);
  }
});

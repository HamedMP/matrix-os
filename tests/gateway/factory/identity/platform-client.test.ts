/**
 * The main computer's identity client for the platform (spec 2730 "Platform
 * pieces"): runtime headers, a timeout and no redirects on every call,
 * contract-validated answers, and failures as values.
 */
import { describe, expect, it } from "vitest";
import { createFactoryIdentityPlatform } from "../../../../packages/gateway/src/factory/identity/platform-client.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

function client(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const platform = createFactoryIdentityPlatform({
    platformUrl: "https://platform.example", runtimeToken: "t".repeat(64), machineId: "mach_1", slot: "primary", log: () => undefined,
    fetchImpl: (async (url: string, init: RequestInit) => { calls.push({ url, init }); return respond(url, init); }) as typeof fetch,
  });
  return { platform, calls };
}

describe("factory identity platform client", () => {
  it("puts an avatar with the runtime headers, its content type, a timeout and no redirects", async () => {
    const { platform, calls } = client(() => Response.json({ url: `https://api.example/factory/avatars/${"a".repeat(43)}` }));
    expect(await platform.putAvatar("emp_ada000001", "png", PNG)).toEqual({ ok: true, url: `https://api.example/factory/avatars/${"a".repeat(43)}` });
    const [call] = calls;
    expect(call!.url).toBe("https://platform.example/internal/factory/employee-avatars/emp_ada000001");
    expect(call!.init).toMatchObject({ method: "PUT", redirect: "error" });
    expect(call!.init.signal).toBeInstanceOf(AbortSignal);
    expect(call!.init.headers).toMatchObject({
      authorization: `Bearer ${"t".repeat(64)}`, "x-matrix-machine-id": "mach_1", "x-matrix-runtime-slot": "primary", "content-type": "image/png",
    });
  });

  // Fault detected: a malformed or hostile platform answer was trusted, or a network failure threw into a route.
  it("turns bad answers and network failures into values", async () => {
    expect(await client(() => Response.json({ url: "javascript:alert(1)" })).platform.putAvatar("emp_ada000001", "png", PNG)).toEqual({ ok: false });
    expect(await client(() => { throw new TypeError("fetch failed"); }).platform.linkedAccounts()).toBeNull();
    expect(await client(() => new Response("not json")).platform.linkedAccounts()).toBeNull();
    expect(await client(() => new Response("", { status: 404 })).platform.linearUserLookup("a@b.example")).toEqual({ ok: false, code: "link_not_found" });
    expect(await client(() => new Response("", { status: 503 })).platform.linearUserLookup("a@b.example")).toEqual({ ok: false, code: "linear_unavailable" });
  });

  it("reads a repo the platform does not know as an unknown permission, and an outage as a failure", async () => {
    expect(await client(() => Response.json({ permission: "write" })).platform.githubPermission("HamedMP/matrix-os", "nima")).toEqual({ ok: true, permission: "write" });
    expect(await client(() => new Response("", { status: 404 })).platform.githubPermission("HamedMP/matrix-os", "nima")).toEqual({ ok: true, permission: null });
    expect(await client(() => new Response("", { status: 503 })).platform.githubPermission("HamedMP/matrix-os", "nima")).toEqual({ ok: false });
  });

  // Fault detected: an oversized or endless platform answer was buffered whole before the size cap applied.
  it("stops reading at the response cap and never buffers error or delete bodies", async () => {
    let pulled = 0;
    let cancelled = 0;
    const endless = () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(16 * 1024).fill(0x20)); },
      cancel() { cancelled += 1; },
    }), { status: 200, headers: { "content-type": "application/json" } });
    expect(await client(endless).platform.linkedAccounts()).toBeNull();
    expect(cancelled).toBe(1);
    expect(pulled).toBeLessThan(20);

    pulled = 0;
    const errorBody = () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(16 * 1024)); },
      cancel() { cancelled += 1; },
    }), { status: 503 });
    expect(await client(errorBody).platform.linearUserLookup("a@b.example")).toEqual({ ok: false, code: "linear_unavailable" });
    expect(await client(errorBody).platform.deleteAvatar("emp_ada000001")).toBe(false);
    expect(cancelled).toBe(3);
    expect(pulled).toBeLessThan(3);

    const declared = () => new Response("{}", { headers: { "content-length": String(10 * 1024 * 1024) } });
    expect(await client(declared).platform.linkedAccounts()).toBeNull();
  });
});

import { describe, expect, it, vi } from "vitest";
import { createPlatformClient, PlatformClientError } from "../../packages/guardian/src/platform-client.js";

const TOKEN = "t".repeat(40);
const USER = "user_2abcDEF123";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function clientWith(response: () => Response | Promise<Response>) {
  const fetchImpl = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => response());
  const client = createPlatformClient({ url: "https://platform.internal/", token: TOKEN, fetchImpl });
  return { client, fetchImpl };
}

const incident = {
  id: `ginc_${"a".repeat(32)}`,
  clerkUserId: USER,
  handle: "alice",
  source: "vps",
  ruleId: "gateway-crash",
  errorClass: "gateway-crash",
  phase: "first_run",
  payload: { count: 2 },
  dedupKey: "k",
  receivedAt: "2026-12-03T10:00:00.000Z",
};

describe("platform client", () => {
  it("authenticates, bounds and refuses redirects on every request", async () => {
    const { client, fetchImpl } = clientWith(() => jsonResponse({ incidents: [incident], nextCursor: "12:3" }));
    const page = await client.incidentsAfter("12:2");
    expect(page.nextCursor).toBe("12:3");
    expect(page.incidents[0]!.id).toBe(incident.id);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://platform.internal/internal/guardian/incidents?after=12%3A2");
    expect(new Headers(init!.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(init!.redirect).toBe("error");
    expect(init!.signal).toBeInstanceOf(AbortSignal);
  });

  it("omits the cursor when starting from the beginning", async () => {
    const { client, fetchImpl } = clientWith(() => jsonResponse({ users: [], nextCursor: null }));
    await client.listUsers(null);
    expect(String(fetchImpl.mock.calls[0]![0])).toBe("https://platform.internal/internal/guardian/users");
  });

  it("validates every response against the shared contracts", async () => {
    const { client } = clientWith(() => jsonResponse({ incidents: [{ ...incident, clerkUserId: "nope" }], nextCursor: null }));
    await expect(client.incidentsAfter(null)).rejects.toMatchObject({ name: "PlatformClientError", kind: "invalid_response" });
    const rules = clientWith(() => jsonResponse({ rules: [{ phase: "provisioning", maxDurationSeconds: 900, severity: "warn" }] }));
    expect(await rules.client.stallRules()).toEqual([{ phase: "provisioning", maxDurationSeconds: 900, severity: "warn" }]);
  });

  it("raises a typed error for non-2xx answers without reading the body", async () => {
    const { client } = clientWith(() => jsonResponse({ error: "db exploded at host 10.0.0.1" }, 503));
    const error = await client.stallRules().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(PlatformClientError);
    expect(error).toMatchObject({ kind: "http", status: 503 });
    expect((error as Error).message).not.toContain("10.0.0.1");
  });

  it("wraps network failures", async () => {
    const { client } = clientWith(() => { throw new TypeError("fetch failed"); });
    await expect(client.listUsers(null)).rejects.toMatchObject({ kind: "network" });
  });

  it("sends a validated message and returns its status", async () => {
    const { client, fetchImpl } = clientWith(() => jsonResponse({ status: "stored" }));
    const status = await client.sendMessage({ clerkUserId: USER, incidentId: "inc-1", text: "We are on it.", surface: "pre_vps" });
    expect(status).toBe("stored");
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://platform.internal/internal/guardian/messages");
    expect(init!.method).toBe("POST");
    expect(JSON.parse(String(init!.body))).toEqual({ clerkUserId: USER, incidentId: "inc-1", text: "We are on it.", surface: "pre_vps" });
    await expect(client.sendMessage({ clerkUserId: "bad", incidentId: "inc-1", text: "x", surface: "vps" })).rejects.toMatchObject({ kind: "invalid_request" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("accepts the platform's surface_mismatch answer", async () => {
    const { client } = clientWith(() => jsonResponse({ status: "surface_mismatch" }));
    expect(await client.sendMessage({ clerkUserId: USER, incidentId: "inc-1", text: "Hi", surface: "vps" })).toBe("surface_mismatch");
  });

  it("refuses an invalid cursor before calling the platform", async () => {
    const { client, fetchImpl } = clientWith(() => jsonResponse({}));
    await expect(client.incidentsAfter("1:2&evil=1")).rejects.toMatchObject({ kind: "invalid_request" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

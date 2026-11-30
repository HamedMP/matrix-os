import { describe, expect, it } from "vitest";
import { createLinearAgentApi, LinearApiError } from "../../../../packages/platform/src/factory/linear/api.js";

interface Seen { url: string; init: RequestInit }

function fakeFetch(seen: Seen[], respond: (url: string, init: RequestInit) => Response | Promise<Response>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, init: init ?? {} });
    return respond(url, init ?? {});
  }) as typeof fetch;
}

describe("Linear agent API client", () => {
  it("bounds every call with a 10 s timeout, refuses redirects, and sends the activity with a caller id", async () => {
    const seen: Seen[] = [];
    const api = createLinearAgentApi({
      clientId: "client12345", clientSecret: "secret",
      fetchImpl: fakeFetch(seen, () => Response.json({ data: { agentActivityCreate: { success: true, agentActivity: { id: "act-1" } } } })),
    });
    const result = await api.createActivity({ accessToken: "tok", sessionId: "sess-1", activityId: "uuid-1", kind: "elicitation", body: "Ready to merge?" });
    expect(result).toEqual({ activityId: "act-1" });
    expect(seen[0]!.url).toBe("https://api.linear.app/graphql");
    expect(seen[0]!.init.redirect).toBe("error");
    expect(seen[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    const sent = JSON.parse(String(seen[0]!.init.body)) as { variables: { input: unknown } };
    expect(sent.variables.input).toEqual({ id: "uuid-1", agentSessionId: "sess-1", content: { type: "elicitation", body: "Ready to merge?" } });
  });

  it("maps auth failures, GraphQL errors, network failures and oversize bodies to coarse codes", async () => {
    const code = (promise: Promise<unknown>) => promise.then(() => "ok", (error: unknown) => (error instanceof LinearApiError ? error.code : "other"));
    const make = (respond: () => Response | Promise<Response>) => createLinearAgentApi({ clientId: "c", clientSecret: "s", fetchImpl: fakeFetch([], respond) });
    expect(await code(make(() => new Response("no", { status: 401 })).identity({ accessToken: "t" }))).toBe("unauthorized");
    expect(await code(make(() => Response.json({ errors: [{ message: "Entity not found: secret detail" }] })).identity({ accessToken: "t" }))).toBe("invalid");
    expect(await code(make(() => { throw new TypeError("fetch failed"); }).identity({ accessToken: "t" }))).toBe("unavailable");
    expect(await code(make(() => new Response("x".repeat(70_000))).identity({ accessToken: "t" }))).toBe("invalid");
    expect(await code(make(() => new Response("{}", { status: 500 })).identity({ accessToken: "t" }))).toBe("unavailable");
  });

  it("stops reading an oversize body once the limit is passed instead of buffering it all", async () => {
    let pulled = 0;
    let cancelled = false;
    const chunk = new TextEncoder().encode("x".repeat(1024));
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { pulled += 1; if (pulled > 10_000) controller.close(); else controller.enqueue(chunk); },
      cancel() { cancelled = true; },
    });
    const api = createLinearAgentApi({ clientId: "c", clientSecret: "s", fetchImpl: fakeFetch([], () => new Response(stream)) });
    await expect(api.identity({ accessToken: "t" })).rejects.toMatchObject({ code: "invalid" });
    expect(pulled).toBeLessThan(80);
    expect(cancelled).toBe(true);
  });

  it("exchanges the code with the form body and returns an expiry", async () => {
    const seen: Seen[] = [];
    const api = createLinearAgentApi({
      clientId: "client12345", clientSecret: "secret", now: () => new Date("2026-11-29T10:00:00Z"),
      fetchImpl: fakeFetch(seen, () => Response.json({ access_token: "a", refresh_token: "r", expires_in: 86_400, token_type: "Bearer" })),
    });
    expect(await api.exchangeCode({ code: "c1", redirectUri: "https://app.matrix-os.com/cb" }))
      .toEqual({ accessToken: "a", refreshToken: "r", expiresAt: new Date("2026-11-30T10:00:00Z") });
    const form = new URLSearchParams(String(seen[0]!.init.body));
    expect(Object.fromEntries(form)).toMatchObject({ grant_type: "authorization_code", code: "c1", client_id: "client12345" });
  });

  // Fault detected: linked accounts showed a wrong or ambiguous Linear user, or the session URL mutation was malformed.
  it("finds exactly one named user by email and sets a session's external URL", async () => {
    const seen: Seen[] = [];
    let nodes: unknown[] = [{ id: "lin-1", name: "Nima N", displayName: "nima" }];
    const api = createLinearAgentApi({
      clientId: "c", clientSecret: "s",
      fetchImpl: fakeFetch(seen, (_url, init) => (String(init.body).includes("agentSessionUpdate")
        ? Response.json({ data: { agentSessionUpdate: { success: true } } })
        : Response.json({ data: { users: { nodes } } }))),
    });
    expect(await api.userForEmail!({ accessToken: "t", email: "nima@example.com" })).toEqual({ id: "lin-1", name: "Nima N" });
    nodes = [{ id: "a" }, { id: "b" }];
    expect(await api.userForEmail!({ accessToken: "t", email: "x@example.com" })).toBeNull();
    nodes = [];
    expect(await api.userForEmail!({ accessToken: "t", email: "x@example.com" })).toBeNull();
    await api.setSessionExternalUrl!({ accessToken: "t", sessionId: "sess-1", url: "https://app.example.com/r", label: "Run in Control Tower" });
    const sent = JSON.parse(String(seen.at(-1)!.init.body)) as { variables: unknown };
    expect(sent.variables).toEqual({ id: "sess-1", input: { externalUrls: [{ label: "Run in Control Tower", url: "https://app.example.com/r" }] } });
  });
});

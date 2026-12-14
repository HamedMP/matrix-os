import { FeatureUnsupportedError, defaultMobileClientDeps } from "../../lib/client";

jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ getToken: async () => "t" }) }));

function respond(status: number, body: unknown) {
  return jest.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

describe("inbox and decision HTTP (real request code, fake fetch)", () => {
  const original = global.fetch;
  afterEach(() => { global.fetch = original; });
  const deps = defaultMobileClientDeps(async () => "clerk-token");
  const direct = <T,>(task: () => Promise<T>) => task();
  const request = { revision: 1, decision: "allow_once" as const, actionDigest: "a".repeat(64), sessionGeneration: 1, clientRequestId: "00000000-0000-4000-8000-000000000001" };

  it("reads the inbox from /api/agents/inbox on the computer", async () => {
    const fetchMock = respond(200, { items: [], nextCursor: null });
    global.fetch = fetchMock as unknown as typeof fetch;
    await expect(deps.inboxList("https://app.matrix-os.com/vm/alice", async () => "t", null, direct)).resolves.toEqual({ items: [], nextCursor: null });
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("https://app.matrix-os.com/vm/alice/api/agents/inbox?limit=100");
  });

  it("treats 404 as a computer without the agents inbox", async () => {
    global.fetch = respond(404, { error: "not_found" }) as unknown as typeof fetch;
    await expect(deps.inboxList("https://app.matrix-os.com/vm/alice", async () => "t", null, direct)).rejects.toBeInstanceOf(FeatureUnsupportedError);
  });

  it("maps 409 stale_approval to the outcome that won", async () => {
    global.fetch = respond(409, { outcome: "stale", decision: "deny", decidedVia: "Mac" }) as unknown as typeof fetch;
    await expect(deps.decideApproval("https://app.matrix-os.com/vm/alice", async () => "t", "apr_1", request)).resolves.toEqual({ outcome: "stale", decision: "deny", decidedVia: "Mac" });
    global.fetch = respond(409, { code: "stale_approval" }) as unknown as typeof fetch;
    await expect(deps.decideApproval("https://app.matrix-os.com/vm/alice", async () => "t", "apr_1", request)).resolves.toEqual({ outcome: "stale" });
  });

  it("posts the APR-8 body", async () => {
    const fetchMock = respond(200, { outcome: "applied", revision: 2, decidedAt: 1, replayed: false });
    global.fetch = fetchMock as unknown as typeof fetch;
    await deps.decideApproval("https://app.matrix-os.com/vm/alice?runtime=mac", async () => "t", "apr 1", request);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe("https://app.matrix-os.com/vm/alice/api/agents/approvals/apr%201/decision?runtime=mac");
    expect(JSON.parse(String(init.body))).toEqual(request);
  });
});

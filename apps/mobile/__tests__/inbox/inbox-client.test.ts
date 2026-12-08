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
  const request = { decision: "allow_once" as const, actionDigest: "a".repeat(64), sessionGeneration: "gen-1", revision: 1, clientRequestId: "00000000-0000-4000-8000-000000000001", device: "iPhone" };
  const approval = (over: Record<string, unknown> = {}) => ({
    id: "11111111-1111-4111-8111-111111111111", nodeId: "n", workspaceId: "tws_1", tabId: "tt_1", harness: "codex", requestId: "r",
    sessionGeneration: "gen-1", actionSummary: "Edit 3 files", actionDigest: "a".repeat(64),
    options: [{ decision: "allow_once", label: "Approve" }, { decision: "deny", label: "Deny" }],
    state: "pending", decision: null, decidedVia: null, decisionId: null, revision: 1,
    holdUntil: new Date(Date.now() + 60_000).toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString(), decidedAt: null, appliedAt: null,
    ...over,
  });

  it("reads the WS-4 inbox and loads each approval for its card", async () => {
    const item = {
      id: "22222222-2222-4222-8222-222222222222", source: "approval", sourceRef: "x", kind: "approval", state: "open", revision: 1,
      title: "Approve 3 file changes", preview: null, harness: "codex", computerId: null,
      target: { kind: "approval", approvalId: "11111111-1111-4111-8111-111111111111", workspaceId: "tws_1", tabId: "tt_1" },
      actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null, createdAt: new Date(1_000).toISOString(), updatedAt: new Date(1_000).toISOString(), seq: 1,
    };
    const fetchMock = jest.fn(async (url: unknown) => String(url).includes("/approvals/")
      ? new Response(JSON.stringify({ approval: approval() }), { status: 200 })
      : new Response(JSON.stringify({ items: [item, { ...item, id: "33333333-3333-4333-8333-333333333333", state: "resolved" }], nextCursor: null, counts: {} }), { status: 200 }));
    global.fetch = fetchMock as unknown as typeof fetch;
    const result = await deps.inboxList("https://app.matrix-os.com/vm/alice", async () => "t", null, direct);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("https://app.matrix-os.com/vm/alice/api/agents/inbox?limit=100");
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ kind: "approval", state: "needs_you", sessionRef: "tws_1:tt_1", actor: { harness: "codex" }, approval: { approvalId: approval().id, sessionGeneration: "gen-1", options: ["allow_once", "deny"] } });
  });

  it("treats 404 as a computer without the agents inbox", async () => {
    global.fetch = respond(404, { error: "not_found" }) as unknown as typeof fetch;
    await expect(deps.inboxList("https://app.matrix-os.com/vm/alice", async () => "t", null, direct)).rejects.toBeInstanceOf(FeatureUnsupportedError);
  });

  it("maps 409 stale_approval to the outcome that won", async () => {
    global.fetch = respond(409, { error: "stale_approval", approval: approval({ state: "applied", decision: "deny", decidedVia: "Mac" }) }) as unknown as typeof fetch;
    await expect(deps.decideApproval("https://app.matrix-os.com/vm/alice", async () => "t", "apr_1", request)).resolves.toEqual({ outcome: "stale", decision: "deny", decidedVia: "Mac" });
    global.fetch = respond(409, { error: "stale_approval" }) as unknown as typeof fetch;
    await expect(deps.decideApproval("https://app.matrix-os.com/vm/alice", async () => "t", "apr_1", request)).resolves.toEqual({ outcome: "stale" });
  });

  it("posts the APR-8 body", async () => {
    const fetchMock = respond(200, { approval: approval({ state: "decided", decision: "allow_once", decisionId: "00000000-0000-4000-8000-000000000001", revision: 2 }), replayed: false });
    global.fetch = fetchMock as unknown as typeof fetch;
    await deps.decideApproval("https://app.matrix-os.com/vm/alice?runtime=mac", async () => "t", "apr 1", request);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe("https://app.matrix-os.com/vm/alice/api/agents/approvals/apr%201/decision?runtime=mac");
    expect(JSON.parse(String(init.body))).toEqual(request);
    await expect(deps.decideApproval("https://app.matrix-os.com/vm/alice", async () => "t", "apr_1", request)).resolves.toEqual({ outcome: "applied", revision: 2, replayed: false, decisionId: "00000000-0000-4000-8000-000000000001" });
  });
});

import { act, renderHook } from "@testing-library/react-native";

import type { ApprovalDecisionRequest, ApprovalDecisionResult } from "../../lib/inbox/contract";
import type { MergedInboxItem } from "../../lib/inbox/model";
import { useDecide } from "../../lib/inbox/use-decide";

let mockResult: () => Promise<ApprovalDecisionResult> = async () => ({ outcome: "applied" });
const mockDecide = jest.fn((_id: string, _request: ApprovalDecisionRequest) => mockResult());
let mockRevokeOutcome: "revoked" | "conflict" = "revoked";
const mockRevoke = jest.fn(async (_id: string, _request: { decisionId: string }) => ({ outcome: mockRevokeOutcome }));
const mockClient = { computer: () => ({ agents: { approvals: { decide: mockDecide, revoke: mockRevoke } } }) };
jest.mock("../../lib/client", () => ({ useMobileClient: () => mockClient }));
const mockHaptic = jest.fn();
jest.mock("../../lib/haptics", () => ({ successHaptic: () => mockHaptic() }));
let mockReduceMotion = false;
jest.mock("../../lib/use-reduce-motion", () => ({ useReduceMotion: () => mockReduceMotion }));

const item: MergedInboxItem = {
  id: "inb_1", source: "agents", kind: "approval", state: "needs_you", title: "Approve 3 file changes",
  actor: { name: "ux-pass", harness: "codex" }, createdAt: 0, revision: 4, computerId: "a:primary", computerLabel: "Main computer",
  approval: { approvalId: "apr_1", revision: 7, actionDigest: "c".repeat(64), sessionGeneration: "gen-3", actionSummary: "edit", options: ["allow_once", "deny"], expiresAt: Date.now() + 60_000 },
};

describe("deciding an approval (MB-I4, APR-8)", () => {
  beforeEach(() => {
    mockHaptic.mockClear();
    mockReduceMotion = false;
    mockDecide.mockClear();
    mockResult = async () => ({ outcome: "applied" });
  });

  it("paints in the same act and sends the bound decision", async () => {
    let release: (value: ApprovalDecisionResult) => void = () => undefined;
    mockResult = () => new Promise((resolve) => { release = resolve; });
    const { result } = renderHook(() => useDecide());
    let pending: Promise<void> = Promise.resolve();
    act(() => { pending = result.current.decide(item, "allow_once"); });
    expect(result.current.viewOf(item)).toEqual({ phase: "sending", option: "allow_once" });
    const [approvalId, body] = mockDecide.mock.calls[0]!;
    expect(approvalId).toBe("apr_1");
    expect(body).toMatchObject({ revision: 7, decision: "allow_once", actionDigest: "c".repeat(64), sessionGeneration: "gen-3", device: expect.any(String) });
    expect(body.clientRequestId).toMatch(/^[0-9a-f-]{36}$/);
    await act(async () => { release({ outcome: "applied" }); await pending; });
    expect(result.current.viewOf(item)).toMatchObject({ phase: "applied", option: "allow_once" });
  });

  it("reuses the clientRequestId on a retry so the decision applies once", async () => {
    mockResult = async () => { throw new Error("network"); };
    const { result } = renderHook(() => useDecide());
    await act(async () => { await result.current.decide(item, "allow_once"); });
    expect(result.current.viewOf(item)).toEqual({ phase: "failed", option: "allow_once" });
    mockResult = async () => ({ outcome: "applied", replayed: true });
    await act(async () => { await result.current.decide(item, "allow_once"); });
    expect(mockDecide.mock.calls[0]![1].clientRequestId).toBe(mockDecide.mock.calls[1]![1].clientRequestId);
    expect(result.current.viewOf(item)).toMatchObject({ phase: "applied", option: "allow_once" });
  });

  it("shows the real outcome when another device answered first, never an error", async () => {
    mockResult = async () => ({ outcome: "stale", decision: "deny", decidedVia: "Mac" });
    const { result } = renderHook(() => useDecide());
    await act(async () => { await result.current.decide(item, "allow_once"); });
    expect(result.current.viewOf(item)).toEqual({ phase: "elsewhere", option: "deny", via: "Mac" });
  });

  it("keeps the item that lost the race so its detail still says what won after the refresh drops it (Codex run 4 P1-3)", async () => {
    mockResult = async () => ({ outcome: "stale", decision: "deny", decidedVia: "Mac" });
    const { result } = renderHook(() => useDecide());
    await act(async () => { await result.current.decide(item, "allow_once"); });
    const kept = result.current.decidedItem(item.computerId, item.id);
    expect(kept).toEqual(item);
    expect(result.current.viewOf(kept!)).toEqual({ phase: "elsewhere", option: "deny", via: "Mac" });
  });

  it("plays the hitstop on approve, and none under reduced motion or on deny", async () => {
    const { result } = renderHook(() => useDecide());
    await act(async () => { await result.current.decide(item, "allow_once"); });
    expect(mockHaptic).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.decide({ ...item, id: "inb_2" }, "deny"); });
    expect(mockHaptic).toHaveBeenCalledTimes(1);
    mockReduceMotion = true;
    const reduced = renderHook(() => useDecide());
    await act(async () => { await reduced.result.current.decide({ ...item, id: "inb_3" }, "allow_once"); });
    expect(mockHaptic).toHaveBeenCalledTimes(1);
  });

  it("offers Undo after an applied decision and revokes it (D16)", async () => {
    mockResult = async () => ({ outcome: "applied", decisionId: "dec_1", revision: 8 });
    mockRevokeOutcome = "revoked";
    const { result } = renderHook(() => useDecide());
    await act(async () => { await result.current.decide({ ...item, id: "u1" }, "allow_once"); });
    expect(result.current.viewOf({ ...item, id: "u1" })).toMatchObject({ phase: "applied", undo: "available", decisionId: "dec_1" });
    let outcome = "";
    await act(async () => { outcome = await result.current.undo({ ...item, id: "u1" }); });
    expect(outcome).toBe("revoked");
    expect(mockRevoke).toHaveBeenCalledWith("apr_1", expect.objectContaining({ decisionId: "dec_1", revision: 8 }));
    expect(result.current.viewOf({ ...item, id: "u1" })).toBeUndefined();
  });

  it("says Already applied when the agent acted before Undo", async () => {
    mockResult = async () => ({ outcome: "applied", decisionId: "dec_2", revision: 9 });
    mockRevokeOutcome = "conflict";
    const { result } = renderHook(() => useDecide());
    await act(async () => { await result.current.decide({ ...item, id: "u2" }, "allow_once"); });
    await act(async () => { await result.current.undo({ ...item, id: "u2" }); });
    expect(result.current.viewOf({ ...item, id: "u2" })).toMatchObject({ phase: "applied", undo: "gone" });
  });

  it("keeps Undo after the refresh drops the approval from the item (Greptile #4133)", async () => {
    mockResult = async () => ({ outcome: "applied", decisionId: "dec_3", revision: 10 });
    mockRevokeOutcome = "revoked";
    mockRevoke.mockClear();
    const { result } = renderHook(() => useDecide());
    await act(async () => { await result.current.decide({ ...item, id: "u3" }, "allow_once"); });
    // After the refresh the item no longer carries `approval`, or is gone from the list.
    const refreshed: MergedInboxItem = { ...item, id: "u3", approval: undefined, state: "resolved" as MergedInboxItem["state"] };
    expect(result.current.decidedItem("a:primary", "u3")).toMatchObject({ id: "u3", approval: { approvalId: "apr_1" } });
    let outcome = "";
    await act(async () => { outcome = await result.current.undo(refreshed); });
    expect(outcome).toBe("revoked");
    expect(mockRevoke).toHaveBeenCalledWith("apr_1", expect.objectContaining({ decisionId: "dec_3", revision: 10 }));
    expect(result.current.decidedItem("a:primary", "u3")).toBeUndefined();
  });
});

describe("decision views stay bounded (Greptile #4132)", () => {
  it("keeps the newest 64 and never evicts one still sending", () => {
    const { MAX_DECISION_VIEWS, withDecisionView } = require("../../lib/inbox/use-decide");
    let views: Record<string, unknown> = { sending: { phase: "sending", option: "allow_once" } };
    for (let i = 0; i < MAX_DECISION_VIEWS + 10; i += 1) views = withDecisionView(views, `k${i}`, { phase: "failed", option: "deny" });
    expect(Object.keys(views)).toHaveLength(MAX_DECISION_VIEWS);
    expect(views.sending).toBeDefined();
    expect(views[`k${MAX_DECISION_VIEWS + 9}`]).toBeDefined();
    expect(views.k0).toBeUndefined();
  });
});

describe("a request that changed before the answer arrived (Codex run 2 P1)", () => {
  it("shows it as changed and answers the next tap as a new decision", async () => {
    mockDecide.mockClear();
    mockResult = async () => ({ outcome: "changed" });
    const { result } = renderHook(() => useDecide());
    await act(async () => { await result.current.decide({ ...item, id: "c1" }, "allow_once"); });
    expect(result.current.viewOf({ ...item, id: "c1" })).toEqual({ phase: "changed" });
    mockResult = async () => ({ outcome: "applied", decisionId: "dec_c1", revision: 7 });
    await act(async () => { await result.current.decide({ ...item, id: "c1" }, "allow_once"); });
    expect(mockDecide).toHaveBeenCalledTimes(2);
    expect(mockDecide.mock.calls[0]![1].clientRequestId).not.toBe(mockDecide.mock.calls[1]![1].clientRequestId);
  });
});

describe("a reopened approval asks again (Codex run 3 P1-5)", () => {
  beforeEach(() => { mockDecide.mockClear(); });

  it("drops 'Already answered' once the approval is pending at a newer revision, and answers it as a new decision", async () => {
    mockResult = async () => ({ outcome: "stale", decision: "allow_once", decidedVia: "Mac" });
    const { result } = renderHook(() => useDecide());
    const asked = { ...item, id: "r1" };
    await act(async () => { await result.current.decide(asked, "deny"); });
    expect(result.current.viewOf(asked)).toMatchObject({ phase: "elsewhere" });
    // Same approval, same revision: still answered elsewhere.
    expect(result.current.viewOf({ ...asked })).toMatchObject({ phase: "elsewhere" });
    // The Mac undid its answer: WS-4 reopens the same row at a newer revision.
    const reopened = { ...asked, approval: { ...asked.approval!, revision: 9 } };
    expect(result.current.viewOf(reopened)).toBeUndefined();
    mockResult = async () => ({ outcome: "applied", decisionId: "dec_r1", revision: 10 });
    await act(async () => { await result.current.decide(reopened, "deny"); });
    expect(mockDecide.mock.calls[1]![1]).toMatchObject({ revision: 9 });
    expect(mockDecide.mock.calls[1]![1].clientRequestId).not.toBe(mockDecide.mock.calls[0]![1].clientRequestId);
    expect(result.current.viewOf(reopened)).toMatchObject({ phase: "applied", revision: 10 });
  });

  it("keeps an applied answer while the list still shows the revision it answered", async () => {
    mockResult = async () => ({ outcome: "applied", decisionId: "dec_r2", revision: 8 });
    const { result } = renderHook(() => useDecide());
    const asked = { ...item, id: "r2" };
    await act(async () => { await result.current.decide(asked, "allow_once"); });
    expect(result.current.viewOf({ ...asked, approval: { ...asked.approval!, revision: 8 } })).toMatchObject({ phase: "applied" });
    expect(result.current.viewOf({ ...asked, approval: { ...asked.approval!, revision: 11 } })).toBeUndefined();
    // A different approval on the same row is a new question too.
    expect(result.current.viewOf({ ...asked, approval: { ...asked.approval!, approvalId: "apr_other" } })).toBeUndefined();
  });
});

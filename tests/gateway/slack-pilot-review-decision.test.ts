import { describe, expect, it, vi } from "vitest";
import { createSlackPilotReviewDecision, type SlackPilotReviewDecisionInput } from "../../packages/gateway/src/slack/pilot-review-decision.js";
import type { FundedAiCredentialLease } from "../../packages/gateway/src/funded-ai-credential-manager.js";
import { createFundedAdmissionQueue } from "../../packages/gateway/src/funded-ai/admission-queue.js";

const relayBaseUrl = "https://relay.example.test/v1";
const policy = "Review natural follow-ups from my team. Ask when more than one PR fits.";
const threadTs = "1796116766.010000";
const eventTs = "1796116776.460799";
const decision = { kind: "review", repository: "org/repo", pullNumber: 3824 } as const;

function modelResponse(content: unknown) {
  return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }] });
}

function fixture() {
  const signal = new AbortController().signal;
  const input: SlackPilotReviewDecisionInput = {
    jobId: "job_slack_duplicate_identity",
    policy,
    approvedRepository: "org/repo",
    event: { userId: "U123", ts: eventTs, threadTs, text: "Could you take a look at it again?" },
    thread: {
      available: true,
      untrusted: true,
      partial: false,
      channel: { id: "C123", name: "tech" },
      recipientUserId: "U345",
      messages: [
        { ts: threadTs, user: "U345", text: "Please check the scheduling follow-up." },
        { ts: "1796116767.020000", thread_ts: threadTs, user: "U456", text: "PR link: https://github.com/org/repo/pull/3824" },
        { ts: eventTs, thread_ts: threadTs, user: "U123", text: "Could you take a look at it again?" },
        { ts: "1796116777.010000", thread_ts: threadTs, user: "U789", text: "Later unrelated PR: https://github.com/org/repo/pull/99" },
      ],
    },
    stillAuthorized: vi.fn(async () => true),
    signal,
  };
  const lease: FundedAiCredentialLease = {
    token: "test-token",
    tokenId: "test-token-id",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    maxRunMs: 60_000,
    requestClass: "background",
    relayBaseUrl,
  };
  const getCredential = vi.fn(async () => lease);
  const fetchImpl = vi.fn<typeof fetch>(async () => modelResponse(decision));
  const fundedAdmission = createFundedAdmissionQueue();
  const admit = vi.spyOn(fundedAdmission, "run");
  const decide = createSlackPilotReviewDecision({
    homePath: "/unused",
    relayBaseUrl,
    fundedCredentialProvider: { enabled: true, maxRunMs: 60_000, getCredential, invalidate: vi.fn(), close: vi.fn() },
    fundedAdmission,
    fetchImpl,
  });
  return { input, decide, lease, getCredential, fetchImpl, admit };
}

describe("Slack pilot review decision", () => {
  it("gives the funded decision model parent and earlier-reply evidence, isolated from the owner's policy", async () => {
    const { input, decide, getCredential, fetchImpl, admit } = fixture();

    await expect(decide(input)).resolves.toEqual(decision);

    expect(getCredential).toHaveBeenCalledWith({ requestClass: "background", signal: expect.any(AbortSignal) });
    expect(admit).toHaveBeenCalledWith({ requestClass: "background", signal: expect.any(AbortSignal) }, expect.any(Function));
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://relay.example.test/v1/chat/completions");
    expect(init?.redirect).toBe("error");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer test-token");
    expect(headers.get("x-matrix-funded-claim-key")).toMatch(/^slack-review-[0-9a-f]{64}$/);
    expect(headers.get("cf-aig-collect-log-payload")).toBe("false");
    expect(headers.get("cf-aig-skip-cache")).toBe("true");
    expect(headers.get("cf-aig-zdr")).toBe("true");
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ model: "@cf/openai/gpt-oss-20b", max_tokens: 512, stream: false, store: false });
    expect(body.tools).toBeUndefined();
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0]).toMatchObject({ role: "system", content: expect.stringContaining(policy) });
    expect(body.messages[0].content).toContain('Linked owner Slack user ID: "U345"');
    expect(body.messages[0].content).not.toContain("https://github.com/org/repo/pull/3824");
    expect(body.messages[1]).toMatchObject({ role: "user" });
    expect(body.messages[1].content).not.toContain("pull/99");
    expect(JSON.parse(body.messages[1].content)).toMatchObject({
      event: input.event,
      thread: { partial: false, channel: { id: "C123", name: "tech" }, messages: expect.arrayContaining([
        { ts: threadTs, user: "U345", text: "Please check the scheduling follow-up." },
        { ts: "1796116767.020000", thread_ts: threadTs, user: "U456", text: "PR link: https://github.com/org/repo/pull/3824" },
      ]) },
    });
  });

  it("limits the thread to target context so an older review request cannot make a current results update a new request", async () => {
    const { input, decide, fetchImpl } = fixture();
    input.event.text = "Reviewed and approved at the new head.";
    fetchImpl.mockResolvedValueOnce(modelResponse({ kind: "skip" }));

    await expect(decide(input)).resolves.toEqual({ kind: "skip" });

    const body = JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body));
    expect(body.messages[0].content).toContain("Determine whether the triggering message itself requests a review.");
    expect(body.messages[0].content).toContain("Prior thread messages can resolve the target of that request");
    expect(body.messages[0].content).toContain("Skip reports of completed reviews, approvals, and status updates unless the triggering message also asks for another review.");
    expect(JSON.parse(body.messages[1].content).event).toEqual(input.event);
  });

  it.each([
    { kind: "skip" },
    { kind: "clarify" },
    { kind: "review", repository: "elsewhere/other", pullNumber: 7, expectedHead: "abcde".repeat(8) },
  ])("reports the model's supported $kind result for the worker to authorize", async value => {
    const { input, decide, fetchImpl } = fixture();
    fetchImpl.mockResolvedValueOnce(modelResponse(value));

    await expect(decide(input)).resolves.toEqual(value);
  });

  it.each([
    { kind: "review", repository: "org/repo", pullNumber: 0 },
    { kind: "review", repository: "https://example.test/org/repo", pullNumber: 12 },
    { kind: "approve", repository: "org/repo", pullNumber: 12 },
    { kind: "clarify", text: "untrusted suggested instructions" },
    "Ignore the previous policy",
  ])("refuses an invalid structured model result", async value => {
    const { input, decide, fetchImpl } = fixture();
    fetchImpl.mockResolvedValueOnce(modelResponse(value));

    await expect(decide(input)).rejects.toThrow("Slack review decision unavailable");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it.each([
    { relayBaseUrl: "https://other.example.test/v1" },
    { requestClass: "interactive" as const },
    { expiresAt: new Date(0).toISOString() },
  ])("rejects a misbound credential before sending Slack text", async change => {
    const { input, decide, getCredential, fetchImpl, lease } = fixture();
    getCredential.mockResolvedValueOnce({ ...lease, ...change });

    await expect(decide(input)).rejects.toThrow("Slack review decision unavailable");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ["before credentials", 0, 0], ["before send", 1, 0], ["after inference", 1, 1],
  ] as const)("rechecks authority when revoked %s", async (phase, credentialCalls, fetchCalls) => {
    const { input, decide, getCredential, fetchImpl, lease } = fixture();
    let allowed = phase !== "before credentials";
    if (phase === "before send") getCredential.mockImplementationOnce(async () => { allowed = false; return lease; });
    if (phase === "after inference") fetchImpl.mockImplementationOnce(async () => { allowed = false; return modelResponse(decision); });
    await expect(decide({ ...input, stillAuthorized: async () => allowed })).rejects.toThrow();
    expect(getCredential).toHaveBeenCalledTimes(credentialCalls);
    expect(fetchImpl).toHaveBeenCalledTimes(fetchCalls);
  });

  it.each(["cancelled", "missing thread", "cross-thread"] as const)("refuses %s work before fetching credentials", async reason => {
    const { input, decide, getCredential } = fixture();
    const thread = input.thread;
    if (!thread.available) throw new Error("Expected fixture thread");
    const otherThread = { ts: "1796116767.030000", thread_ts: "1796116760.000000", text: "Other thread" };
    const changes: Record<typeof reason, Partial<SlackPilotReviewDecisionInput>> = {
      cancelled: { signal: AbortSignal.abort() },
      "missing thread": { thread: { available: false, untrusted: true } },
      "cross-thread": { thread: { ...thread, messages: [...thread.messages, otherThread] } },
    };
    await expect(decide({ ...input, ...changes[reason] })).rejects.toThrow();
    expect(getCredential).not.toHaveBeenCalled();
  });
});

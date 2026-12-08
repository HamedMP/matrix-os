/**
 * Spec 2795 R-S4 (owner side). Outcomes: a burst of progress becomes one immediate edit plus one
 * coalesced edit with the latest state; identical states send nothing; edits stop at the cap; a failed
 * send never throws into the request; close cancels pending edits.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { SlackProgressReporter } from "../../packages/gateway/src/slack/progress-reporter.js";
import type { SlackHomeEnvelope } from "../../packages/gateway/src/slack/schemas.js";

const envelope = { ownerId: "user_owner", organizationId: "org_1", actorId: "user_owner", channelScopeId: "10000000-0000-4000-8000-000000000001",
  event: { appId: "A123", teamId: "T123", userId: "U123", channelId: "C123", eventId: "Ev1", ts: "1.0", text: "hi", kind: "mention" } } as SlackHomeEnvelope;
const step = (label: string, done = false) => [{ label: "Read your request", done: true }, { label, done }];
afterEach(() => { vi.useRealTimers(); });

describe("SlackProgressReporter", () => {
  it("sends at once, then coalesces a burst into one edit 1.5 s later with the latest state", async () => {
    vi.useFakeTimers();
    let now = 0;
    const send = vi.fn(async () => undefined);
    const reporter = new SlackProgressReporter(send, () => now);
    reporter.report(envelope, step("Working on it"));
    reporter.report(envelope, step("Searching"));
    reporter.report(envelope, step("Writing the answer"));
    expect(send).toHaveBeenCalledTimes(1);
    now = 1_500; await vi.advanceTimersByTimeAsync(1_500);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(envelope, step("Writing the answer"));
    reporter.report(envelope, step("Writing the answer"));
    now = 4_000; await vi.advanceTimersByTimeAsync(2_500);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("caps items, labels and the number of edits", async () => {
    let now = 0;
    const send = vi.fn(async () => undefined);
    const reporter = new SlackProgressReporter(send, () => now);
    reporter.report(envelope, Array.from({ length: 20 }, (_, i) => ({ label: `${i} ${"x".repeat(200)}`, done: false })));
    const first = (send.mock.calls[0] as unknown as [unknown, Array<{ label: string }>])[1];
    expect(first).toHaveLength(12);
    expect(first[0]!.label).toHaveLength(120);
    for (let i = 0; i < 60; i++) { now += 2_000; reporter.report(envelope, step(`step ${i}`)); }
    expect(send.mock.calls.length).toBeLessThanOrEqual(41);
  });

  it("never throws when the platform is unavailable, and close cancels pending edits", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const send = vi.fn(async () => { throw new Error("offline"); });
    const reporter = new SlackProgressReporter(send, () => 0);
    expect(() => reporter.report(envelope, step("a"))).not.toThrow();
    reporter.report(envelope, step("b"));
    reporter.close();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("SlackProgressReporter throttled edits", () => {
  it("resends the latest state when the platform answers throttled", async () => {
    vi.useFakeTimers();
    let now = 0;
    const send = vi.fn(async () => "throttled" as const).mockResolvedValueOnce("posted").mockResolvedValueOnce("throttled").mockResolvedValue("updated");
    const reporter = new SlackProgressReporter(send, () => now);
    reporter.report(envelope, step("a"));
    now = 1_500; await vi.advanceTimersByTimeAsync(0);
    reporter.report(envelope, step("b"));
    await vi.advanceTimersByTimeAsync(0);
    now = 3_000; await vi.advanceTimersByTimeAsync(1_500);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenLastCalledWith(envelope, step("b"));
  });
});

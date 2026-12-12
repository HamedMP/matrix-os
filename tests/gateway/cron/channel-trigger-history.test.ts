import { describe, expect, it, vi } from "vitest";
import { createCronChannelTrigger } from "../../../packages/gateway/src/cron/channel-trigger.js";
import type { CronJob } from "../../../packages/gateway/src/cron/types.js";

const job: CronJob = {
  id: "daily", name: "Daily reminder", message: "Check in",
  schedule: { type: "cron", cron: "0 9 * * *" },
  target: { channel: "push", chatId: "owner" },
  createdAt: "2026-12-11T09:00:00Z",
};

function setup(send = vi.fn(async () => {})) {
  const begin = vi.fn(async () => ({ runId: "run-id" }));
  const finish = vi.fn(async () => {});
  const logBestEffortFailure = vi.fn();
  const trigger = createCronChannelTrigger({
    channelManager: { send }, logBestEffortFailure,
    history: { ownerId: "owner_a", runs: { begin, finish } },
  });
  return { trigger, send, begin, finish, logBestEffortFailure };
}

describe("scheduled channel delivery history", () => {
  it("records the real channel delivery and its settled result", async () => {
    const { trigger, begin, send, finish } = setup();
    await trigger(job);
    expect(begin).toHaveBeenCalledWith({ ownerId: "owner_a", jobId: job.id, trigger: "schedule" });
    expect(send).toHaveBeenCalledWith({ channelId: "push", chatId: "owner", text: job.message });
    expect(finish).toHaveBeenCalledWith({
      ownerId: "owner_a", runId: "run-id", status: "succeeded", summary: "Completed", failureCode: null, sessionId: null,
    });
  });

  it("records a safe failure and preserves the existing delivery logging", async () => {
    const failure = new Error("private provider error");
    const { trigger, finish, logBestEffortFailure } = setup(vi.fn().mockRejectedValue(failure));
    await trigger(job);
    expect(logBestEffortFailure).toHaveBeenCalledWith("Scheduled message to push failed", failure);
    expect(finish).toHaveBeenCalledWith({
      ownerId: "owner_a", runId: "run-id", status: "failed", summary: "Failed", failureCode: "failed", sessionId: null,
    });
  });

  it("preserves targetless behavior and still sends when the history store fails", async () => {
    const { trigger, begin, send, finish, logBestEffortFailure } = setup();
    await trigger({ ...job, target: undefined });
    expect(begin).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    begin.mockRejectedValue(new Error("history unavailable"));
    await trigger(job);
    expect(logBestEffortFailure).toHaveBeenCalledWith("Cron run history could not start", expect.any(Error));
    expect(send).toHaveBeenCalledOnce();
    expect(finish).not.toHaveBeenCalled();
  });
});

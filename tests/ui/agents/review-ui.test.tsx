// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReviewBatch } from "@matrix-os/contracts/agents-orchestration";
import { ReviewBatchPanel } from "../../../packages/ui/src/agents/ReviewBatchPanel";
import { reviewFooter } from "../../../packages/ui/src/agents/review-model";
import type { AgentsClient } from "../../../packages/ui/src/agents/agents-client";

const comment = (id: number, path: string, line: number | null, body: string, addressed?: { name: string; commit: string }) => ({
  id: `00000000-0000-4000-8000-00000000060${id}`, kind: "diff" as const, path, line, endLine: null, body,
  addressedBy: addressed ? { nodeId: `main:w1:${addressed.name}:1`, name: addressed.name } : null,
  addressedCommit: addressed?.commit ?? null, addressedAt: addressed ? "2026-12-08T07:00:00.000Z" : null,
});
const BATCH: ReviewBatch = {
  id: "00000000-0000-4000-8000-000000000600", title: "PR #3761", state: "draft", revision: 2,
  comments: [
    comment(1, "packages/gateway/src/terminal/reconnect.ts", 41, "Use the AbortSignal for the listener too", { name: "fix-ci", commit: "3e1f2a9" }),
    comment(2, "packages/gateway/src/terminal/reconnect.ts", 43, "Name the 2000ms constant"),
    comment(3, "docs/dev/releases.md", 12, "Mention the soak test in the checklist"),
  ],
  recipients: [], counts: { total: 3, addressed: 1 },
};

// Fault detected (BRD-2, 3h.4): the batch hides which comments are addressed, sends to no
// one, or counts disagree with the comments.
describe("review batch panel (3h.4)", () => {
  afterEach(cleanup);

  it("footer counts who addressed what in which commit", () => {
    expect(reviewFooter(BATCH)).toBe("1 of 3 addressed by fix-ci in 3e1f2a9");
    expect(reviewFooter({ ...BATCH, comments: BATCH.comments.map((c) => ({ ...c, addressedBy: null, addressedCommit: null })), counts: { total: 3, addressed: 0 } })).toBe("0 of 3 addressed");
  });

  it("lists comments with their state, and sends the batch to the chosen agents", async () => {
    const send = vi.fn(async () => ({ ...BATCH, state: "sent" as const, recipients: [{ nodeId: "main:w1:ux-pass:1", name: "ux-pass", state: "delivered" as const }] }));
    const client = { reviewBatches: { get: vi.fn(async () => BATCH), send } } as unknown as AgentsClient;
    render(<ReviewBatchPanel client={client} batchId={BATCH.id} agents={[{ nodeId: "main:w1:fix-ci:1", name: "fix-ci" }, { nodeId: "main:w1:ux-pass:1", name: "ux-pass" }]} onClose={() => undefined} />);
    expect(await screen.findByText("3 comments")).toBeInTheDocument();
    expect(screen.getByText("reconnect.ts:43")).toBeInTheDocument();
    expect(screen.getByLabelText("Addressed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send batch" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "ux-pass" }));
    fireEvent.click(screen.getByRole("button", { name: "Send batch" }));
    expect(await screen.findByText("Sent to ux-pass")).toBeInTheDocument();
    expect(send).toHaveBeenCalledWith(BATCH.id, ["main:w1:ux-pass:1"]);
    expect(screen.getByText("1 of 3 addressed by fix-ci in 3e1f2a9")).toBeInTheDocument();
  });

  it("keeps the successful retry visible when an older partial-delivery refresh arrives late", async () => {
    const agents = [{ nodeId: "main:w1:fix-ci:1", name: "fix-ci" }, { nodeId: "main:w1:ux-pass:1", name: "ux-pass" }];
    const sent: ReviewBatch = { ...BATCH, state: "sent", revision: 3, recipients: [
      { ...agents[0]!, state: "delivered" }, { ...agents[1]!, state: "failed" },
    ] };
    const send = vi.fn<AgentsClient["reviewBatches"]["send"]>()
      .mockResolvedValueOnce(sent)
      .mockResolvedValue({ ...sent, revision: 4, recipients: agents.map((agent) => ({ ...agent, state: "delivered" })) });
    const refresh = Promise.withResolvers<ReviewBatch>();
    const get = vi.fn<AgentsClient["reviewBatches"]["get"]>().mockResolvedValueOnce(BATCH).mockReturnValueOnce(refresh.promise);
    const client = { reviewBatches: { get, send } } as unknown as AgentsClient;
    const props = { client, batchId: BATCH.id, agents, onClose: () => undefined };
    const { rerender } = render(<ReviewBatchPanel {...props} />);
    await screen.findByText("3 comments");
    fireEvent.click(screen.getByRole("button", { name: "fix-ci" }));
    fireEvent.click(screen.getByRole("button", { name: "ux-pass" }));
    fireEvent.click(screen.getByRole("button", { name: "Send batch" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Sent to fix-ci");
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t send to ux-pass");
    rerender(<ReviewBatchPanel {...props} revision={3} />);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Send batch" }));
    expect(send).toHaveBeenLastCalledWith(BATCH.id, [agents[1]!.nodeId]);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    await act(async () => refresh.resolve(sent));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Sent to fix-ci, ux-pass");
  });

  it("disables sending when the only selected agent is no longer available", async () => {
    const agent = { nodeId: "main:w1:ux-pass:1", name: "ux-pass" };
    const send = vi.fn();
    const client = { reviewBatches: { get: vi.fn(async () => BATCH), send } } as unknown as AgentsClient;
    const { rerender } = render(<ReviewBatchPanel client={client} batchId={BATCH.id} agents={[agent]} onClose={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "ux-pass" }));
    expect(screen.getByRole("button", { name: "Send batch" })).toBeEnabled();
    rerender(<ReviewBatchPanel client={client} batchId={BATCH.id} agents={[]} onClose={() => undefined} />);
    const sendButton = screen.getByRole("button", { name: "Send batch" });
    expect(sendButton).toBeDisabled();
    fireEvent.click(sendButton);
    expect(send).not.toHaveBeenCalled();
  });

  // Fault detected: a comment added from the diff after the panel opened never showed, and remounting to
  // show it dropped the agents already picked under Send to.
  it("re-reads the batch when the host bumps revision and keeps the chosen agents", async () => {
    const one = { ...BATCH, comments: BATCH.comments.slice(0, 1), counts: { total: 1, addressed: 1 } };
    const get = vi.fn(async () => one);
    const client = { reviewBatches: { get } } as unknown as AgentsClient;
    const agents = [{ nodeId: "main:w1:ux-pass:1", name: "ux-pass" }];
    const { rerender } = render(<ReviewBatchPanel client={client} batchId={BATCH.id} agents={agents} revision={1} onClose={() => undefined} />);
    expect(await screen.findByText("1 comment")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "ux-pass" }));
    get.mockResolvedValue(BATCH);
    rerender(<ReviewBatchPanel client={client} batchId={BATCH.id} agents={agents} revision={2} onClose={() => undefined} />);
    expect(await screen.findByText("3 comments")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ux-pass" })).toHaveAttribute("aria-pressed", "true");
  });
});

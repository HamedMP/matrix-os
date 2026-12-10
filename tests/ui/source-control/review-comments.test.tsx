// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReviewBatch } from "@matrix-os/contracts";
import type { AgentsClient } from "../../../packages/ui/src/agents/agents-client.js";
import { SourceControlView } from "../../../packages/ui/src/source-control/SourceControlView.js";
import { createFixtureSourceControlPort } from "../../../packages/ui/src/source-control/source-control-port.js";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const BATCH_ID = "0b6f4f0e-6a63-4c55-9d0e-1c8b4ad6a1b1";

function reviewClient() {
  let batch: ReviewBatch = { id: BATCH_ID, title: "Review · fix-ci", state: "draft", comments: [], recipients: [], counts: { total: 0, addressed: 0 }, revision: 1 };
  const create = vi.fn(async () => batch);
  const add = vi.fn(async (_id: string, comments: Array<{ kind: "diff" | "markdown"; path: string; line?: number; body: string }>) => {
    batch = {
      ...batch,
      comments: [...batch.comments, ...comments.map((comment, index) => ({ id: `c${batch.comments.length + index}`, ...comment, addressedBy: null }))] as ReviewBatch["comments"],
      counts: { total: batch.counts.total + comments.length, addressed: 0 },
      revision: batch.revision + 1,
    };
    return batch;
  });
  const get = vi.fn(async () => batch);
  const send = vi.fn(async () => batch);
  return { client: { reviewBatches: { create, add, get, send } } as unknown as AgentsClient, create, add };
}

// Fault: a diff line can't be commented on, or each comment opens a new batch instead of joining one.
it("comments on a diff line join one review batch, shown bottom-right (Figma 3h.4)", async () => {
  const { client, create, add } = reviewClient();
  render(<SourceControlView port={createFixtureSourceControlPort()} review={{ client, agents: [{ nodeId: "node-1", name: "fix-ci", harness: "claude" }] }} />);
  const diff = await screen.findByRole("region", { name: "Diff of packages/gateway/src/terminal/reconnect.ts" });
  fireEvent.click(await within(diff).findByRole("button", { name: "Comment on line 41" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Comment on line 41" }), { target: { value: "Name the 2000ms constant" } });
  fireEvent.click(screen.getByRole("button", { name: "Add to review" }));
  await waitFor(() => expect(add).toHaveBeenCalledWith(BATCH_ID, [{ kind: "diff", path: "packages/gateway/src/terminal/reconnect.ts", line: 41, body: "Name the 2000ms constant" }]));
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]![0]).toMatchObject({ title: "Review · fix-ci" });
  expect(await screen.findByRole("region", { name: "Review batch" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Comment on line 41" })).toBeNull();

  fireEvent.click(within(diff).getByRole("button", { name: "Comment on line 42" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Comment on line 42" }), { target: { value: "Use the AbortSignal for the listener too" } });
  fireEvent.click(screen.getByRole("button", { name: "Add to review" }));
  await waitFor(() => expect(add).toHaveBeenCalledTimes(2));
  expect(create).toHaveBeenCalledTimes(1);
});

// Fault: without the agents dependency the Comment action still shows and goes nowhere.
it("hides line comments when the host gives no review client", async () => {
  render(<SourceControlView port={createFixtureSourceControlPort()} />);
  const diff = await screen.findByRole("region", { name: "Diff of packages/gateway/src/terminal/reconnect.ts" });
  await within(diff).findByText("const timer = deps.timer ?? setTimeout;", { exact: false });
  expect(within(diff).queryByRole("button", { name: /^Comment on line/ })).toBeNull();
});

// Fault: a failed add closes the composer and loses the typed comment.
it("keeps the typed comment and says so when adding fails", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { client, add } = reviewClient();
  add.mockRejectedValueOnce(new Error("gateway 500"));
  render(<SourceControlView port={createFixtureSourceControlPort()} review={{ client, agents: [] }} />);
  const diff = await screen.findByRole("region", { name: "Diff of packages/gateway/src/terminal/reconnect.ts" });
  fireEvent.click(await within(diff).findByRole("button", { name: "Comment on line 41" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Comment on line 41" }), { target: { value: "Keep me" } });
  fireEvent.click(screen.getByRole("button", { name: "Add to review" }));
  expect(await screen.findByText("Couldn't add the comment. Try again.")).toBeTruthy();
  expect((screen.getByRole("textbox", { name: "Comment on line 41" }) as HTMLTextAreaElement).value).toBe("Keep me");
  expect(screen.queryByText(/gateway 500/)).toBeNull();
});

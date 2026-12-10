// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MatrixClientError } from "@matrix-os/client";
import type { RunShareReview } from "../../../packages/contracts/src/growth/index.js";
import { RunShareDialog } from "../../../packages/ui/src/growth/RunShareDialog.js";

/**
 * Share review (spec 2793 R-SHR-2). Faults detected: publishing before the
 * owner reviews, removed steps still sent, the name shown by default, an
 * optimistic publish, and Google material offered for sharing.
 */
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => cleanup());

const PREVIEW: RunShareReview = {
  runRef: "main_tab-1-t1",
  reviewId: "00000000-0000-4000-8000-000000000001",
  snapshot: {
    title: "OpenCode finished a task", harness: "opencode", outcome: "completed", durationSeconds: 240,
    steps: ["Ran the tests in [file path removed]", "Fixed null customer", "48 passed"],
    removals: { path: 3, repository: 1, name: 2, email: 0, token: 0, host: 0, ip: 0 },
  },
};

function client(overrides = {}) {
  return {
    preview: vi.fn(async () => PREVIEW),
    publish: vi.fn(async () => ({ id: "opencode-finished-a-task-Ab3dE6gH9k", url: "https://matrix.page/s/opencode-finished-a-task-Ab3dE6gH9k" })),
    revoke: vi.fn(async () => ({ revoked: true } as const)),
    ...overrides,
  };
}

describe("RunShareDialog", () => {
  it("leads with the removal summary and publishes only on Publish, without the removed steps or the name", async () => {
    const c = client();
    render(<RunShareDialog client={c} runRef="main_tab-1-t1" onClose={vi.fn()} />);
    expect(await screen.findByText("Removed before anyone sees it: 3 paths, 1 repository, 2 names")).toBeInTheDocument();
    expect(c.publish).not.toHaveBeenCalled();
    expect(screen.getByRole("switch")).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Remove step 2" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Publish" })); });
    expect(c.publish).toHaveBeenCalledWith({ runRef: "main_tab-1-t1", reviewId: PREVIEW.reviewId, removeSteps: [1], showName: false });
    expect(await screen.findByText("https://matrix.page/s/opencode-finished-a-task-Ab3dE6gH9k")).toBeInTheDocument();
  });

  it("cannot publish with every step removed", async () => {
    render(<RunShareDialog client={client()} runRef="main_tab-1-t1" onClose={vi.fn()} />);
    await screen.findByText(/Removed before anyone sees it/);
    for (const index of [1, 2, 3]) fireEvent.click(screen.getByRole("button", { name: `Remove step ${index}` }));
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
  });

  it("keeps the public URL available for manual copying when clipboard access is unavailable", async () => {
    render(<RunShareDialog client={client()} runRef="main_tab-1-t1" onClose={vi.fn()} />);
    await screen.findByText(/Removed before anyone sees it/);
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    fireEvent.click(await screen.findByRole("button", { name: "Copy link" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/select and copy the link/i);
    expect(screen.getByText("https://matrix.page/s/opencode-finished-a-task-Ab3dE6gH9k")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Share link" })).not.toBeInTheDocument();
  });

  it.each(["AbortError", "NotAllowedError"])("shares only the published URL and keeps Copy link available after %s", async (name) => {
    const share = vi.fn().mockRejectedValue(new DOMException("Share failed", name));
    const original = Object.getOwnPropertyDescriptor(navigator, "share");
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    try {
      const c = client();
      render(<RunShareDialog client={c} runRef="main_tab-1-t1" onClose={vi.fn()} />);
      await screen.findByText(/Removed before anyone sees it/);
      expect(screen.queryByRole("button", { name: "Share link" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Publish" }));
      const shareLink = await screen.findByRole("button", { name: "Share link" });
      await act(async () => { fireEvent.click(shareLink); });
      expect(share).toHaveBeenCalledWith({ url: "https://matrix.page/s/opencode-finished-a-task-Ab3dE6gH9k" });
      expect(screen.getByRole("button", { name: "Copy link" })).toBeEnabled();
      if (name === "AbortError") expect(screen.queryByText(/Couldn’t open sharing/)).not.toBeInTheDocument();
      else expect(screen.getByRole("status")).toHaveTextContent(/copy the link/i);
      expect(c.publish).toHaveBeenCalledTimes(1);
    } finally {
      if (original) Object.defineProperty(navigator, "share", original);
      else Reflect.deleteProperty(navigator, "share");
    }
  });

  it("explains a refused share (Google data) instead of offering Publish", async () => {
    render(<RunShareDialog client={client({ preview: vi.fn(async () => { throw new MatrixClientError("denied"); }) })} runRef="x" onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/private Google data/);
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
  });

  it("revokes the published page", async () => {
    const c = client();
    render(<RunShareDialog client={c} runRef="main_tab-1-t1" onClose={vi.fn()} />);
    await screen.findByText(/Removed before anyone sees it/);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Publish" })); });
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Remove page" })); });
    expect(c.revoke).toHaveBeenCalledWith({ id: "opencode-finished-a-task-Ab3dE6gH9k" });
    expect(screen.getByText(/The page is gone/)).toBeInTheDocument();
  });

  it("asks the owner to review a replacement snapshot before making another publish request", async () => {
    const c = client();
    c.publish.mockRejectedValueOnce(new MatrixClientError("conflict"));
    render(<RunShareDialog client={c} runRef={PREVIEW.runRef} onClose={vi.fn()} />);
    await screen.findByText(/Removed before anyone sees it/);
    fireEvent.click(screen.getByRole("button", { name: "Remove step 2" }));
    fireEvent.click(screen.getByRole("switch"));

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const reviewAgain = await screen.findByRole("button", { name: "Review again" });
    expect(screen.getByRole("alert")).toHaveTextContent(/review changed or expired/);
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();

    const nextReviewId = "00000000-0000-4000-8000-000000000002";
    c.preview.mockResolvedValueOnce({ ...PREVIEW, reviewId: nextReviewId });
    fireEvent.click(reviewAgain);
    const publish = await screen.findByRole("button", { name: "Publish" });
    expect(screen.getByRole("switch")).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Remove step 2" })).toBeVisible();
    fireEvent.click(publish);
    expect(c.publish).toHaveBeenLastCalledWith({
      runRef: PREVIEW.runRef, reviewId: nextReviewId, showName: false, removeSteps: [],
    });
  });
});

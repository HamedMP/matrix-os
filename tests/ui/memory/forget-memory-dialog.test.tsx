// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { ForgetMemoryDialog } from "../../../packages/ui/src/memory/ForgetMemoryDialog.js";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(cleanup);

const item = {
  id: "umem_dialog0001", content: "Has a dog named Rex", kind: "fact", scope: "everywhere", source: { kind: "chat", label: "x" },
  state: "active", pinned: false, revision: 1, useCount: 0, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
} as never;

// Fault (Codex P2): a failed usage lookup left "Checking where this is used…" on screen forever with no way to retry.
it("says the usage check failed and retries it", async () => {
  let fail = true;
  const loadUsages = vi.fn(async () => { if (fail) { fail = false; throw new Error("offline"); } return []; });
  render(<ForgetMemoryDialog item={item} loadUsages={loadUsages} onCancel={() => {}} onForget={() => {}} />);
  await waitFor(() => expect(screen.getByTestId("forget-used-by").textContent).toContain("Couldn't check where this is used."));
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getByTestId("forget-used-by").textContent).toBe("Not used anywhere yet."));
  expect(loadUsages).toHaveBeenCalledTimes(2);
});

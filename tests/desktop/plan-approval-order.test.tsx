// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../desktop/src/renderer/src/features/support/desktop-feature-flags", () => ({
  createDesktopFeatureFlagSource: () => ({ subscribe: (_key: string, listener: (value: boolean) => void) => { listener(true); return () => {}; } }),
}));
const { useDesktopPlanMode } = await import("../../desktop/src/renderer/src/features/chat/use-desktop-plan-mode.js");
afterEach(cleanup);

// Fault: Approve plan switches the selection first, which cancels its own in-flight submission.
it("submits the approval before switching to Act mode, and switches once the send settles", async () => {
  const order: string[] = [];
  let settle!: () => void;
  const catalog = { instances: [{ id: "inst", supports: { interactionModes: ["default", "review"] } }] } as never;
  const selection = { instanceId: "inst", model: "m", interactionMode: "review", permissionMode: "supervised" } as never;
  function Host() {
    return <>{useDesktopPlanMode({ catalog, selection, canApprove: true, draftEmpty: true,
      onSelectionChange: (next) => { order.push(`select:${next.interactionMode}`); },
      onSubmit: (submission) => { order.push(`submit:${submission.interactionMode}`); return new Promise<void>((resolve) => { settle = resolve; }); } })}</>;
  }
  render(<Host />);
  fireEvent.click(screen.getByRole("button", { name: /Approve plan/ }));
  expect(order).toEqual(["submit:default"]);
  await act(async () => { settle(); await Promise.resolve(); await Promise.resolve(); });
  expect(order).toEqual(["submit:default", "select:default"]);
});

// Fault: an approval that settles after the owner changed model writes the old settings back.
it("does not write back stale settings when the selection changed during the approval", async () => {
  const changes: string[] = [];
  let settle!: () => void;
  const catalog = { instances: [{ id: "inst", supports: { interactionModes: ["default", "review"] } }] } as never;
  function Host({ model }: { model: string }) {
    const selection = { instanceId: "inst", model, interactionMode: "review", permissionMode: "supervised" } as never;
    return <>{useDesktopPlanMode({ catalog, selection, canApprove: true, draftEmpty: true,
      onSelectionChange: (next) => { changes.push(next.model); },
      onSubmit: () => new Promise<void>((resolve) => { settle = resolve; }) })}</>;
  }
  const view = render(<Host model="m1" />);
  fireEvent.click(screen.getByRole("button", { name: /Approve plan/ }));
  view.rerender(<Host model="m2" />);
  await act(async () => { settle(); await Promise.resolve(); await Promise.resolve(); });
  expect(changes).toEqual([]);
});

// Fault (Greptile #4155): an approval that settled after the owner opened another chat with the same model switched
// that other chat's composer to Act.
it("does not switch another chat to Act when the approval settles after a chat switch", async () => {
  const changes: string[] = [];
  let settle!: () => void;
  const catalog = { instances: [{ id: "inst", supports: { interactionModes: ["default", "review"] } }] } as never;
  const selection = { instanceId: "inst", model: "m", interactionMode: "review", permissionMode: "supervised" } as never;
  function Host({ chatId }: { chatId: string }) {
    return <>{useDesktopPlanMode({ catalog, selection, chatId, canApprove: true, draftEmpty: true,
      onSelectionChange: (next) => { changes.push(next.interactionMode); },
      onSubmit: () => new Promise<void>((resolve) => { settle = resolve; }) })}</>;
  }
  const view = render(<Host chatId="chat_a" />);
  fireEvent.click(screen.getByRole("button", { name: /Approve plan/ }));
  view.rerender(<Host chatId="chat_b" />);
  await act(async () => { settle(); await Promise.resolve(); await Promise.resolve(); });
  expect(changes).toEqual([]);
});

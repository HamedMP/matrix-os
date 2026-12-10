// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createAgentsFixtureStore } from "../../../packages/ui/src/agents/agents-fixture";
import { SessionHistoryDialog, sessionDetail } from "../../../packages/ui/src/agents/SessionHistoryDialog";

HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };

// Outcome (Figma 17.8): one searchable list of agent sessions on every computer; Open jumps to a session's
// terminal and Restore brings an archived one back first. Faults detected: sessions from other computers
// missing, archived sessions not listed, or Restore opening the terminal before the restore succeeded.
describe("Session history (17.8)", () => {
  it("lists sessions across computers, filters them, and restores an archived one before opening it", async () => {
    const store = createAgentsFixtureStore();
    try {
      await waitFor(() => expect(store.getSnapshot().every((computer) => computer.nodesStatus === "ready")).toBe(true));
      const releaseNotes = Object.values(store.getSnapshot()[1]!.nodes).find((node) => node.name === "release-notes")!;
      await store.clientFor("this-mac")!.sessions.archive(releaseNotes.id, false);
      const open = vi.fn();
      render(<SessionHistoryDialog open onClose={vi.fn()} store={store} onOpen={open} />);
      expect(await screen.findByText("deploy-check")).toBeVisible();
      expect(screen.getByText("docs-sync")).toBeVisible();
      expect(await screen.findByText("release-notes")).toBeVisible();
      fireEvent.change(screen.getByRole("searchbox", { name: "Search sessions" }), { target: { value: "release" } });
      expect(screen.queryByText("deploy-check")).toBeNull();
      expect(screen.getByText("Archived")).toBeVisible();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Restore release-notes" })); });
      await waitFor(() => expect(open).toHaveBeenCalledWith({ kind: "terminal", workspaceId: releaseNotes.workspaceId, tabId: releaseNotes.tabId }, { computerId: "this-mac" }));
      await waitFor(() => expect(Object.values(store.getSnapshot()[1]!.nodes).find((node) => node.id === releaseNotes.id)?.archived).toBe(false));
    } finally {
      store.stop();
    }
  });

  it("restores only once when Enter is pressed again while the session is restoring", async () => {
    const store = createAgentsFixtureStore();
    try {
      await waitFor(() => expect(store.getSnapshot().every((computer) => computer.nodesStatus === "ready")).toBe(true));
      const releaseNotes = Object.values(store.getSnapshot()[1]!.nodes).find((node) => node.name === "release-notes")!;
      const client = store.clientFor("this-mac")!;
      await client.sessions.archive(releaseNotes.id, false);
      const pending = Promise.withResolvers<typeof releaseNotes>();
      const restore = vi.spyOn(client.sessions, "restore").mockReturnValue(pending.promise);
      const open = vi.fn();
      render(<SessionHistoryDialog open onClose={vi.fn()} store={store} onOpen={open} />);
      await screen.findByRole("button", { name: "Restore release-notes" });
      const search = screen.getByRole("searchbox", { name: "Search sessions" });
      fireEvent.change(search, { target: { value: "release" } });
      fireEvent.keyDown(search, { key: "Enter" });
      fireEvent.keyDown(search, { key: "Enter" });
      expect(restore).toHaveBeenCalledTimes(1);
      expect(open).not.toHaveBeenCalled();
      await act(async () => pending.resolve(releaseNotes));
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      store.stop();
    }
  });

  it("announces the restore and leaves the current view alone if the dialog is dismissed", async () => {
    const store = createAgentsFixtureStore();
    try {
      await waitFor(() => expect(store.getSnapshot().every((computer) => computer.nodesStatus === "ready")).toBe(true));
      const releaseNotes = Object.values(store.getSnapshot()[1]!.nodes).find((node) => node.name === "release-notes")!;
      const client = store.clientFor("this-mac")!;
      await client.sessions.archive(releaseNotes.id, false);
      const pending = Promise.withResolvers<typeof releaseNotes>();
      vi.spyOn(client.sessions, "restore").mockReturnValue(pending.promise);
      const onOpen = vi.fn();
      const onClose = vi.fn();
      const props = { store, onOpen, onClose };
      const { rerender } = render(<SessionHistoryDialog {...props} open />);
      fireEvent.click(await screen.findByRole("button", { name: "Restore release-notes" }));
      const restoring = screen.queryByText("Restoring…");
      fireEvent(screen.getByRole("dialog", { name: "Session history" }), new Event("cancel", { cancelable: true }));
      expect(onClose).toHaveBeenCalledTimes(1);
      rerender(<SessionHistoryDialog {...props} open={false} />);
      await act(async () => pending.resolve(releaseNotes));
      expect(onOpen).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(restoring).not.toBeNull();
    } finally {
      store.stop();
    }
  });

  // Figma 17.8 subline. Fault detected: a failed session without an exit code read "exit ?".
  it("says project, computer and how the session ended", () => {
    expect(sessionDetail({ state: "failed", exitCode: null }, "QA Laptop", null)).toBe("QA Laptop · failed");
    expect(sessionDetail({ state: "finished", exitCode: 1 }, "Main computer", "matrix-os")).toBe("matrix-os · Main computer · exit 1");
    expect(sessionDetail({ state: "finished", exitCode: 0 }, "Main computer", null)).toBe("Main computer · finished");
    expect(sessionDetail({ state: "live", exitCode: null }, "This Mac", "kiki")).toBe("kiki · This Mac · running");
  });
});

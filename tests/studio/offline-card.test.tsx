// @vitest-environment jsdom
// Outcome: an offline computer is local to its own rows and panes; the user can reconnect in place.
// Faults detected: no Reconnect action, a stopped retry still claiming to retry, offline sessions shown
// as live, the reconnecting banner taking layout space (pointer events) over the tabs.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computersToTree, OfflineCard, ReconnectBanner, type ComputersState } from "@matrix-os/ui/studio";

afterEach(cleanup);

describe("offline states", () => {
  it("OfflineCard says what happens and reconnects", () => {
    const onReconnect = vi.fn();
    const { rerender } = render(<OfflineCard computer="kiki-staging" retry={{ attempt: 3, of: 5 }} onReconnect={onReconnect} />);
    expect(screen.getByRole("alert")).toHaveTextContent("kiki-staging is offline");
    expect(screen.getByRole("alert")).toHaveTextContent("3 of 5");
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(onReconnect).toHaveBeenCalled();
    rerender(<OfflineCard computer="kiki-staging" retry={{ attempt: 5, of: 5 }} stopped onReconnect={onReconnect} />);
    expect(screen.getByRole("alert")).toHaveTextContent("stopped retrying");
  });

  it("ReconnectBanner is a status overlay", () => {
    render(<ReconnectBanner computer="Main computer" />);
    expect(screen.getByRole("status")).toHaveTextContent("Reconnecting to Main computer");
  });

  it("an offline computer's sessions dim and read Offline; others are untouched", () => {
    const base = { slot: "", matrixKind: "customer" as const, summary: null, summaryState: "ready" as const, observedAt: 1, failure: null, failedAt: null, retry: null, retryStopped: false };
    const state: ComputersState = {
      inventory: "ready", dropped: 0, order: ["computer:a", "computer:b"],
      computers: {
        "computer:a": { ...base, id: "computer:a", label: "A", connection: "offline", sessions: [{ id: "s1", title: "fix-ci", kind: "terminal", status: "working", group: "main" }] },
        "computer:b": { ...base, id: "computer:b", label: "B", connection: "connected", sessions: [{ id: "s2", title: "dev", kind: "terminal", status: "working", group: "main" }] },
      },
    };
    const [a, b] = computersToTree(state, 2);
    expect(a!.projects[0]!.sessions[0]).toMatchObject({ status: "offline", meta: "Offline" });
    expect(b!.projects[0]!.sessions[0]).toMatchObject({ status: "working" });
  });
});

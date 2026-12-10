// @vitest-environment jsdom
// Lead (L10.2): on Web, ending a running terminal asks in its own pane (parity with Electron's EndTerminalConfirm).
// Faults detected: the card showing in another terminal's pane, End not deleting the tab, Keep deleting anyway.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://gw" }));
import { useWebEndTerminalRequest, WebEndTerminalConfirm } from "../../shell/src/components/studio/web-end-terminal";

afterEach(() => { cleanup(); vi.restoreAllMocks(); useWebEndTerminalRequest.getState().clear(); });

describe("Web in-pane End confirm", () => {
  it("shows only in the pending terminal's pane; End deletes its tab; Keep leaves it", async () => {
    const onEnded = vi.fn();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    render(<><WebEndTerminalConfirm terminalRef="tws_a:tt_2" onEnded={onEnded} /><WebEndTerminalConfirm terminalRef="tws_a:tt_1" onEnded={onEnded} /></>);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    act(() => useWebEndTerminalRequest.getState().request({ terminalRef: "tws_a:tt_1", title: "fix-ci", program: "claude" }));
    expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => useWebEndTerminalRequest.getState().request({ terminalRef: "tws_a:tt_1", title: "fix-ci", program: "claude" }));
    fireEvent.click(screen.getByRole("button", { name: "End" }));
    await waitFor(() => expect(onEnded).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledWith("http://gw/api/terminal/workspaces/tws_a/tabs/tt_1", expect.objectContaining({ method: "DELETE" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

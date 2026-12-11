// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { ComputerBindingContext, createBindingRequest, createComputerBindingStore } from "@matrix-os/ui/computers";
import { invoke } from "@desktop/renderer/src/lib/operator";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { useStudioPaneTrees } from "@desktop/renderer/src/stores/studio/studio-pane-trees";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { StudioPaneActionsContext } from "@desktop/renderer/src/features/studio/studio-pane-context";
import { StudioTerminalPane } from "@desktop/renderer/src/features/studio/StudioTerminalPane";
import { closeStudioTab, runStudioShortcut, useStudioTabsView } from "@desktop/renderer/src/features/studio/studio-actions";
import { useEndTerminalRequest } from "@desktop/renderer/src/features/studio/EndTerminalDialog";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(), onEvent: vi.fn(() => () => {}) }));

const workspaceId = `tws_${"1".repeat(32)}`;
const tabId = `tt_${"2".repeat(32)}`;
const incarnation = `ti_${"3".repeat(32)}`;
const name = `${workspaceId}:${tabId}`;
const target = { ownerId: "owner", machineId: "machine", runtimeSlot: "owned-7" };
const path = `/api/terminal/workspaces/${workspaceId}/tabs/${tabId}/end?expectedIncarnation=${incarnation}`;
const transport = vi.fn<(path: string, init: { headers: Record<string, string>; method: string }) => Promise<Response>>();

function PaneCloseControl() {
  const host = React.useContext(StudioPaneActionsContext);
  return <button onClick={() => host?.endPane?.(name)}>Close terminal pane</button>;
}

function openPane(program: { name: string } | null, sessionName = name) {
  const signal = new AbortController().signal;
  const store = createComputerBindingStore({ status: "bound", binding: {
    kind: "hosted", computerId: "computer:owned-7", target, generation: 1, signal,
    request: createBindingRequest({ target, signal, transport }),
  } });
  const id = useTabs.getState().openTab({ kind: "terminal", title: "Work shell", sessionName, closable: true });
  render(
    <ComputerBindingContext.Provider value={store}>
      <StudioTerminalPane tabId={id} title="Work shell" sharedChrome
        computer={{ name: "Work computer", kind: "owned", connection: "connected" }}
        describe={() => ({ title: "Work shell", program })}
        onClose={() => closeStudioTab(id)}
      ><PaneCloseControl />Terminal output</StudioTerminalPane>
    </ComputerBindingContext.Provider>,
  );
  return id;
}

beforeEach(() => {
  useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: "owned-7", authGeneration: 1 });
  useTabs.setState({ tabs: [], activeTabId: null });
  useStudioPaneTrees.setState({ trees: {}, order: [] });
  useEndTerminalRequest.getState().clear();
  useStudioTabsView.getState().setMounted(true);
  useShellSessions.setState({ sessions: [{ name, incarnation, workspaceId, tabId, revision: 1, workspaceRevision: 1, cwd: "projects/current", subtitle: "Work shell" }] });
  transport.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  vi.mocked(invoke).mockReset();
});
afterEach(() => { cleanup(); useStudioTabsView.getState().setMounted(false); });

describe("Studio hides and ends separately", () => {
  it("Cmd+W hides a busy pane without a confirmation or terminating its session", () => {
    openPane({ name: "node" });
    act(() => { runStudioShortcut("tabs.close"); });
    expect(useTabs.getState().tabs).toEqual([]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(transport).not.toHaveBeenCalled();
    expect(useShellSessions.getState().sessions.map((session) => session.name)).toEqual([name]);
  });

  it("Cmd+Alt+W confirms a non-shell program and uses the bound guarded route", async () => {
    const id = openPane({ name: "node" });
    transport.mockResolvedValueOnce(new Response(null, { status: 409 }));
    act(() => { runStudioShortcut("terminal.end"); });
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("node is still running.");
    expect(transport).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "End" }));
    await waitFor(() => expect(dialog).toHaveTextContent("It could not be ended."));
    expect(useTabs.getState().activeTabId).toBe(id);
    expect(useShellSessions.getState().sessions).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "End" }));
    await waitFor(() => expect(useTabs.getState().tabs).toEqual([]));
    expect(transport).toHaveBeenLastCalledWith(path, expect.objectContaining({
      method: "DELETE", headers: expect.objectContaining({ [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(target) }),
    }));
    expect(useShellSessions.getState().sessions).toEqual([]);
  });

  it("ends a shell when the pane header sends its exact close target", async () => {
    openPane({ name: "bash" });
    fireEvent.click(screen.getByRole("button", { name: "Close terminal pane" }));
    await waitFor(() => expect(useShellSessions.getState().sessions).toEqual([]));
    expect(transport).toHaveBeenCalledWith(path, expect.objectContaining({ method: "DELETE" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("ends a verified SSH shell by its exact native address without confirmation", async () => {
    openPane({ name: "bash" }, "local:ci/t7");
    vi.mocked(invoke).mockResolvedValue({ ok: true });
    await act(async () => { runStudioShortcut("terminal.end"); });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(invoke).toHaveBeenCalledWith("local-terminal:kill", { id: "ci/t7" });
    expect(transport).not.toHaveBeenCalled();
    expect(useTabs.getState().tabs).toEqual([]);
  });
});

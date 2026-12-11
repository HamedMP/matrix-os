// @vitest-environment jsdom
// Lead (L10.2): on Web, ending a running terminal asks in its own pane (parity with Electron's EndTerminalConfirm).
// Faults detected: the card showing in another terminal's pane, End not deleting the tab, Keep deleting anyway.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const route = vi.hoisted(() => ({ document: "http://gw" }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => route.document }));
import { requestWebTerminalClose, useWebEndTerminalRequest, WebEndTerminalConfirm } from "../../shell/src/components/studio/web-end-terminal";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBindingRequest, useComputerBinding } from "@matrix-os/ui/computers";
import { useTerminalAgentEvents } from "../../shell/src/stores/terminal-agent-events";
import { webTerminalInventoryKey, type HostedWebTerminalBinding } from "../../shell/src/lib/web-terminal-binding";

import { WebComputerBindingProvider } from "../../shell/src/components/settings/sections/WebComputerBindingProvider";
import { useWebTerminalClose } from "../../shell/src/components/studio/use-web-terminal-close";

const ref = { workspaceId: `tws_${"1".repeat(32)}`, tabId: `tt_${"2".repeat(32)}` };
const terminalRef = `${ref.workspaceId}:${ref.tabId}`;
const incarnation = `ti_${"3".repeat(32)}`;
const gatewayUrl = "http://gw/vm/owner/~runtime/owned-laptop";

function observation(name: string, generation = 9, currentIncarnation = incarnation) {
  useTerminalAgentEvents.setState({ connected: true, connectedBindingGeneration: generation, connectedGatewayUrl: gatewayUrl, tabs: {
    [terminalRef]: { ref, name: "fixture", cwd: "projects", state: "live", sidebar: {
      incarnation: currentIncarnation, workspaceTab: ref, foreground: { name },
    } },
  } });
}

function bindingFixture(status = 204) {
  const target = { ownerId: "owner", machineId: "laptop", runtimeSlot: "owned-laptop" };
  const signal = new AbortController().signal;
  const transport = vi.fn(async () => new Response(null, { status }));
  const request = createBindingRequest({ signal, target, transport });
  const binding: HostedWebTerminalBinding = { kind: "hosted", computerId: "computer:owned-laptop", signal, target,
    gatewayUrl, documentGatewayUrl: "http://gw", generation: 9, request, requestWhen: async (path, init, canDispatch) => canDispatch() ? request(path, init) : null };
  return { binding, transport };
}

afterEach(() => { cleanup(); route.document = "http://gw"; vi.restoreAllMocks(); useWebEndTerminalRequest.getState().clear(); });

describe("Guarded Web Close terminal", () => {
  it("ends a verified idle shell without prompting, using the expected target and incarnation", async () => {
    const { binding, transport } = bindingFixture();
    observation("bash");
    const onEnded = vi.fn();
    await requestWebTerminalClose(binding, { terminalRef, incarnation, title: "fixture" }, onEnded);
    expect(useWebEndTerminalRequest.getState().pending).toBeNull();
    expect(transport).toHaveBeenCalledExactlyOnceWith(
      `/api/terminal/workspaces/${ref.workspaceId}/tabs/${ref.tabId}/end?expectedIncarnation=${incarnation}`,
      expect.objectContaining({ method: "DELETE", headers: expect.objectContaining({ "x-matrix-expected-target": expect.any(String) }) }),
    );
    expect(onEnded).toHaveBeenCalledOnce();
  });

  it("keeps the terminal if the observed runtime or incarnation changes during confirmation", async () => {
    const { binding, transport } = bindingFixture();
    observation("codex");
    render(<WebEndTerminalConfirm terminalRef={terminalRef} />);
    const onEnded = vi.fn();
    await act(async () => { await requestWebTerminalClose(binding, { terminalRef, incarnation, title: "fixture" }, onEnded); });
    expect(screen.getByRole("alertdialog")).toHaveTextContent("codex");
    observation("bash", 10, `ti_${"4".repeat(32)}`);
    fireEvent.click(screen.getByRole("button", { name: "End" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /retry|end/i })).toBeEnabled());
    expect(transport).not.toHaveBeenCalled();
    expect(onEnded).not.toHaveBeenCalled();
  });

  it("keeps the terminal after a refused guarded request", async () => {
    const { binding, transport } = bindingFixture(409);
    observation("zsh");
    const onEnded = vi.fn();
    await requestWebTerminalClose(binding, { terminalRef, incarnation, title: "fixture" }, onEnded);
    expect(transport).toHaveBeenCalledOnce();
    expect(onEnded).not.toHaveBeenCalled();
  });
});

it("removes the acknowledged incarnation immediately from the selected runtime cache", async () => {
  const { binding, transport } = bindingFixture();
  const client = new QueryClient();
  const key = webTerminalInventoryKey("web-studio-terminals", binding);
  const oldKey = webTerminalInventoryKey("web-studio-terminals", { ...binding, generation: 4 });
  const target = { name: terminalRef, incarnation };
  const sibling = { name: `${ref.workspaceId}:tt_${"5".repeat(32)}`, incarnation };
  const replacement = { ...target, incarnation: `ti_${"4".repeat(32)}` };
  client.setQueryData(key, [target, sibling, replacement]);
  client.setQueryData(oldKey, [target]);
  observation("bash");
  const { result } = renderHook(() => useWebTerminalClose(binding), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });

  await act(async () => { await result.current({ terminalRef, incarnation, title: "fixture" }); });

  expect(transport).toHaveBeenCalledOnce();
  expect(client.getQueryData(key)).toEqual([sibling, replacement]);
  expect(client.getQueryData(oldKey)).toEqual([target]);
});

it("asks in the requested pane and sends the exact guarded End only after confirmation", async () => {
  const { binding, transport } = bindingFixture();
  const onEnded = vi.fn();
  const target = { terminalRef, incarnation, title: "fix-ci", paneId: "right", windowId: "studio" };
  observation("claude");
  render(<><WebEndTerminalConfirm terminalRef={terminalRef} paneId="left" windowId="studio" />
    <WebEndTerminalConfirm terminalRef={terminalRef} paneId="right" windowId="studio" /></>);
  await act(async () => { await requestWebTerminalClose(binding, target, onEnded); });
  expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Keep" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(transport).not.toHaveBeenCalled();
  await act(async () => { await requestWebTerminalClose(binding, target, onEnded); });
  fireEvent.click(screen.getByRole("button", { name: "End" }));
  await waitFor(() => expect(onEnded).toHaveBeenCalledOnce());
  expect(transport).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("rechecks the foreground after the real hosted write preflight and asks before sending End", async () => {
  route.document = `${window.location.origin}/vm/design`;
  const selected = `${route.document}/~runtime/primary`;
  const identity = { runtime: { handle: "design", runtimeSlot: "primary", machineId: "main-machine" } };
  let preflight!: (response: Response) => void;
  let hold = false;
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (String(input).endsWith("/api/system/info")) {
      if (hold) return new Promise<Response>((resolve) => { preflight = resolve; });
      return Response.json(identity);
    }
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    throw new Error("Unexpected request");
  });
  const session = { key: "session-a", isCurrent: () => true, token: async () => "fixture-token" };
  const ended = vi.fn();
  function Terminal() {
    const current = useComputerBinding();
    if (current.status !== "bound") return null;
    const binding = current.binding as HostedWebTerminalBinding;
    return <><button onClick={() => {
      observation("bash", binding.generation);
      useTerminalAgentEvents.setState({ connectedGatewayUrl: selected });
      void requestWebTerminalClose(binding, { terminalRef, incarnation, title: "fixture" }, ended);
    }}>Close terminal</button><WebEndTerminalConfirm terminalRef={terminalRef} /></>;
  }
  render(<WebComputerBindingProvider gatewayUrl={route.document} ownerId="owner" session={session}><Terminal /></WebComputerBindingProvider>);
  const close = await screen.findByRole("button", { name: "Close terminal" });
  hold = true;
  fireEvent.click(close);
  await waitFor(() => expect(preflight).toBeTypeOf("function"));
  const generation = useTerminalAgentEvents.getState().connectedBindingGeneration!;
  observation("codex", generation);
  useTerminalAgentEvents.setState({ connectedGatewayUrl: selected });
  hold = false;
  await act(async () => preflight(Response.json(identity)));
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(0);
  expect(ended).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toHaveTextContent("codex is still running.");
  fireEvent.click(screen.getByRole("button", { name: "End" }));
  await waitFor(() => expect(ended).toHaveBeenCalledOnce());
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1);
});

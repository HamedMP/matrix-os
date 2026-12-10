// @vitest-environment jsdom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useWebStudioTerminals } from "../../shell/src/components/studio/use-web-studio-terminals";

const notify = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }));
vi.mock("sonner", () => ({ toast: notify }));

const workspaceId = `tws_${"1".repeat(32)}`;
const tabId = `tt_${"2".repeat(32)}`;
const incarnation = `ti_${"3".repeat(32)}`;
const ref = `${workspaceId}:${tabId}`;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  notify.mockReset();
  notify.error.mockReset();
});

function mountTerminal() {
  let state = { incarnation, themeOverrideId: "matrix-night", revision: 1 };
  const writes: Array<{ body: unknown; resolve(response: Response): void }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.endsWith("/api/workspace/projects")) return Response.json({ projects: [] });
    if (path.endsWith("/ui-state") && init?.method === "PATCH") {
      return new Promise<Response>((resolve) => writes.push({ body: JSON.parse(String(init.body)), resolve }));
    }
    if (path.endsWith("/api/terminal/workspaces?cwd=live")) {
      return Response.json({ workspaces: [{ id: workspaceId, scope: "main", tabs: [{
        id: tabId, name: "docs", status: "running", incarnation: state.incarnation, revision: state.revision,
        uiState: { themeOverrideId: state.themeOverrideId },
      }] }] });
    }
    throw new Error(`Unexpected fixture route: ${path}`);
  });
  const client = new QueryClient();
  const hook = renderHook(useWebStudioTerminals, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  return { ...hook, writes, replace: (next: typeof state) => { state = next; } };
}

describe("Web Studio pane theme writes", () => {
  it("paints immediately, keeps a conflicting look and can retry against the server's new revision", async () => {
    const { result, writes, replace } = mountTerminal();
    const shown = () => result.current.sessions[0]?.themeOverrideId;
    await waitFor(() => expect(shown()).toBe("matrix-night"));
    act(() => { void result.current.savePaneTheme(ref, incarnation, 1, "paper"); });
    expect(shown()).toBe("paper");
    expect(writes[0]?.body).toEqual({ expectedIncarnation: incarnation, baseRevision: 1, themeOverrideId: "paper" });

    replace({ incarnation, themeOverrideId: "graphite", revision: 2 });
    await act(async () => { writes[0]?.resolve(Response.json({ error: "conflict" }, { status: 409 })); });
    await waitFor(() => expect(notify).toHaveBeenCalledWith(
      "Changed on another device", expect.objectContaining({ action: expect.objectContaining({ label: "Keep mine" }), cancel: expect.objectContaining({ label: "Use theirs" }) }),
    ));
    expect(shown()).toBe("paper");
    act(() => { notify.mock.calls[0]?.[1].action.onClick(); });
    await waitFor(() => expect(writes[1]?.body).toEqual({ expectedIncarnation: incarnation, baseRevision: 2, themeOverrideId: "paper" }));
    replace({ incarnation, themeOverrideId: "paper", revision: 3 });
    await act(async () => { writes[1]?.resolve(Response.json({ tab: {} })); });
    await waitFor(() => expect(result.current.sessions[0]?.revision).toBe(3));
    expect(shown()).toBe("paper");
  });

  it("can take the server look and does not apply or retry a draft on a reused tab", async () => {
    const { result, writes, replace } = mountTerminal();
    const shown = () => result.current.sessions[0]?.themeOverrideId;
    await waitFor(() => expect(shown()).toBe("matrix-night"));
    act(() => { void result.current.savePaneTheme(ref, incarnation, 1, "paper"); });
    replace({ incarnation, themeOverrideId: "graphite", revision: 2 });
    await act(async () => { writes[0]?.resolve(Response.json({ error: "conflict" }, { status: 409 })); });
    await waitFor(() => expect(notify).toHaveBeenCalledOnce());
    act(() => { notify.mock.calls[0]?.[1].cancel.onClick(); });
    expect(shown()).toBe("graphite");
    act(() => { notify.mock.calls[0]?.[1].action.onClick(); });
    expect(writes).toHaveLength(1);

    act(() => { void result.current.savePaneTheme(ref, incarnation, 2, "paper"); });
    expect(shown()).toBe("paper");
    replace({ incarnation: `ti_${"4".repeat(32)}`, themeOverrideId: "matrix-night", revision: 1 });
    await act(async () => { writes[1]?.resolve(Response.json({ error: "conflict" }, { status: 409 })); });
    await waitFor(() => expect(shown()).toBe("matrix-night"));
    expect(notify).toHaveBeenCalledOnce();
    expect(writes).toHaveLength(2);
  });
});

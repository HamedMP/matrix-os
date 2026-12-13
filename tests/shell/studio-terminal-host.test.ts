// D14 option B: Web Studio's terminal requests moved into the host adapter. Faults detected: a moved request
// changing method, path, body or losing its timeout signal; a failed request throwing into a menu handler.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  renameStudioProject, readStudioProjects, readStudioTerminalWorkspaces, renameStudioTerminalTab, studioTerminalTabRequest,
} from "../../shell/src/lib/studio-terminal-host";

vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://gw" }));

afterEach(() => { vi.restoreAllMocks(); });

const call = (mock: ReturnType<typeof vi.spyOn>) => mock.mock.calls[0] as [string, RequestInit];

describe("studio terminal host adapter (web)", () => {
  it("reads the workspace and project lists with a timeout, and throws on a refused read", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ workspaces: [] })).mockResolvedValueOnce(Response.json({ projects: [] }));
    await expect(readStudioTerminalWorkspaces()).resolves.toEqual({ workspaces: [] });
    await expect(readStudioProjects()).resolves.toEqual({ projects: [] });
    // WS-1 live cwd: the list opts into each tab's incarnation-bound currentFolder (direct owner only).
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["http://gw/api/terminal/workspaces?cwd=live", "http://gw/api/workspace/projects"]);
    for (const [, init] of fetchMock.mock.calls as [string, RequestInit][]) expect(init.signal).toBeInstanceOf(AbortSignal);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(readStudioTerminalWorkspaces()).rejects.toThrow("Request failed (503)");
  });

  it("renames with PATCH at the base revision, encoding the ref, and throws when refused", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("{}"));
    await renameStudioTerminalTab("tws_a", "tt/1", "fix-ci", 4);
    const [url, init] = call(fetchMock);
    expect(url).toBe("http://gw/api/terminal/workspaces/tws_a/tabs/tt%2F1");
    expect(init).toMatchObject({ method: "PATCH", body: JSON.stringify({ name: "fix-ci", baseRevision: 4 }) });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 409 }));
    await expect(renameStudioTerminalTab("tws_a", "tt_1", "x", 4)).rejects.toThrow("Rename failed (409)");
  });

  it("deletes with DELETE and reports the gateway's answer", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(studioTerminalTabRequest("tws_a:tt_1", "", "DELETE")).resolves.toBe(true);
    await expect(studioTerminalTabRequest("tws_a:tt_1", "", "DELETE")).resolves.toBe(false);
    const [url, init] = call(fetchMock);
    expect(url).toBe("http://gw/api/terminal/workspaces/tws_a/tabs/tt_1");
    expect(init.method).toBe("DELETE");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends interrupt and ui-state actions with their bodies, never throwing", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    await expect(studioTerminalTabRequest("tws_a:tt_1", "/interrupt", "POST")).resolves.toBe(true);
    await expect(studioTerminalTabRequest("tws_a:tt_1", "/ui-state", "PATCH", { pinned: true, baseRevision: 2 })).resolves.toBe(true);
    expect(fetchMock.mock.calls.map(([url, init]) => [url, (init as RequestInit).method, (init as RequestInit).body])).toEqual([
      ["http://gw/api/terminal/workspaces/tws_a/tabs/tt_1/interrupt", "POST", "{}"],
      ["http://gw/api/terminal/workspaces/tws_a/tabs/tt_1/ui-state", "PATCH", JSON.stringify({ pinned: true, baseRevision: 2 })],
    ]);
    for (const [, init] of fetchMock.mock.calls as [string, RequestInit][]) expect(init.signal).toBeInstanceOf(AbortSignal);

    fetchMock.mockClear();
    await expect(studioTerminalTabRequest("not-a-ref", "/interrupt", "POST")).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await expect(studioTerminalTabRequest("tws_a:tt_1", "/interrupt", "POST")).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith("[studio] terminal request failed:", "TypeError");
  });
});

it("renames the selected project through its bound computer and rejects a replaced project", async () => {
  const project = {id:"proj_docs",slug:"docs"};
  const request = vi.fn().mockResolvedValueOnce(Response.json({project:{...project,name:"Handbook"}}))
    .mockResolvedValueOnce(Response.json({project:{...project,id:"proj_other",name:"Handbook"}}));
  const binding = {request,signal:new AbortController().signal} as unknown as import("@matrix-os/ui/computers").ComputerBinding;
  await renameStudioProject(project,"Handbook",binding);
  expect(request).toHaveBeenCalledWith("/api/projects/docs",{method:"PATCH",body:{name:"Handbook"},timeoutMs:10000});
  await expect(renameStudioProject(project,"Handbook",binding)).rejects.toThrow();
});

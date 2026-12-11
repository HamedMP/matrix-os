// @vitest-environment jsdom
// Outcome: Web Studio's folder page (Figma 99.1) reads WS-4's folder metadata from this computer's gateway, lists the
// terminals and agents live in the folder, and its actions open a terminal there, show the folder in Files, start an
// inline New row in it, and open a live row's terminal.
// Faults detected: the metadata read sent to the wrong route or path, git state not derived from the source-control
// tab, another computer's folder read through this gateway, a malformed reply accepted, actions sent to the wrong place.
import React from "react";
import { renderToString } from "react-dom/server";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const terminals = vi.hoisted(() => ({
  openWebTerminalInFolder: vi.fn(async () => true),
  openWebTerminalRef: vi.fn(),
  sessions: [] as unknown[],
}));
const files = vi.hoisted(() => ({ requestFilesLocation: vi.fn() }));
const agentTask = vi.hoisted(() => ({ open: vi.fn(() => true), ready: vi.fn((slot: string | null) => slot === "preview") }));
vi.mock("@/components/agents/studio-registrations", () => ({ openWebFolderAgentTask: agentTask.open, useWebFolderAgentTaskReady: agentTask.ready }));
vi.mock("@/components/studio/use-web-studio-terminals", () => ({
  openWebTerminalInFolder: terminals.openWebTerminalInFolder,
  openWebTerminalRef: terminals.openWebTerminalRef,
  useWebStudioTerminals: () => ({ sessions: terminals.sessions, projects: [] }),
}));
vi.mock("@matrix-os/ui/files-explorer", async (importOriginal) => ({ ...(await importOriginal<object>()), requestFilesLocation: files.requestFilesLocation }));

import { createWebFolderPageHost, readWebFolderInfo, registerWebAgentFolder, registerWebShareFolder } from "../../shell/src/components/studio/web-folder-page-host";

afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("readWebFolderInfo", () => {
  it("reads folder-metadata for the path and derives git from the source-control tab", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ path: "code/kiki-tools", hasMetadata: false, projectId: null, projectSlug: null, tabs: ["files", "source-control"] }));
    expect(await readWebFolderInfo("computer:primary", "code/kiki-tools", new AbortController().signal, { thisComputerId: "computer:primary", gatewayUrl: "http://gw", fetchImpl: fetchImpl as unknown as typeof fetch }))
      .toEqual({ hasMetadata: false, git: true });
    expect(fetchImpl).toHaveBeenCalledWith("http://gw/api/projects/folder-metadata?path=code%2Fkiki-tools", expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it("refuses another computer and a malformed or failed reply", async () => {
    const options = { thisComputerId: "computer:primary", gatewayUrl: "http://gw" };
    await expect(readWebFolderInfo("node:box", "code", new AbortController().signal, { ...options, fetchImpl: vi.fn() as unknown as typeof fetch })).rejects.toThrow();
    await expect(readWebFolderInfo("computer:primary", "code", new AbortController().signal, { ...options, fetchImpl: (async () => Response.json({ tabs: "x" })) as unknown as typeof fetch })).rejects.toThrow();
    await expect(readWebFolderInfo("computer:primary", "code", new AbortController().signal, { ...options, fetchImpl: (async () => new Response(null, { status: 503 })) as unknown as typeof fetch })).rejects.toThrow();
  });
});

describe("registerWebAgentFolder", () => {
  it("posts only to the current document's exact slot and discards a late result after navigation", async () => {
    window.history.replaceState(null, "", "/vm/studio-dev?runtime=preview");
    let reply: (response: Response) => void = () => undefined;
    const fetchImpl = vi.fn<typeof fetch>(() => new Promise<Response>(resolve => { reply = resolve; }));
    const options = { thisComputerId: "computer:primary", fetchImpl };
    const signal = new AbortController().signal;
    const folderPath = "projects/kiki/repo";
    await expect(registerWebAgentFolder("computer:primary", "primary", folderPath, signal, options)).resolves.toBeNull();
    await expect(registerWebAgentFolder("local", "preview", folderPath, signal, options)).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    const result = registerWebAgentFolder("computer:primary", "preview", folderPath, signal, options);
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}/vm/studio-dev/~runtime/preview/api/projects/folder-target`, expect.objectContaining({ method: "POST", body: JSON.stringify({ path: folderPath }) }));
    window.history.replaceState(null, "", "/vm/studio-dev?runtime=owned-12345678");
    reply(Response.json({ path: folderPath, projectId: "proj_kiki" }));
    await expect(result).resolves.toBeNull();
  });
});

// ENG-767 TS-02. Fault: Share registering through anything but this computer's folder-target with the exact path, or
// a refusal's code lost.
describe("registerWebShareFolder", () => {
  it("posts the exact folder to folder-target and returns the canonical path and project, or the refusal code", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ path: "code/kiki-tools/web", projectId: "proj_web", projectSlug: "folder-ab" }, { status: 200 }));
    const options = { gatewayUrl: "http://gw", fetchImpl: fetchImpl as unknown as typeof fetch };
    expect(await registerWebShareFolder("code/kiki-tools/web", new AbortController().signal, options)).toEqual({ ok: true, path: "code/kiki-tools/web", projectId: "proj_web" });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("http://gw/api/projects/folder-target");
    expect(init).toMatchObject({ method: "POST", body: JSON.stringify({ path: "code/kiki-tools/web" }), signal: expect.any(AbortSignal) });
    fetchImpl.mockResolvedValueOnce(Response.json({ error: { code: "folder_project_limit", message: "x" } }, { status: 409 }));
    expect(await registerWebShareFolder("code", new AbortController().signal, options)).toEqual({ ok: false, code: "folder_project_limit" });
  });
});

describe("createWebFolderPageHost", () => {
  it("mounts Start an agent with the document slot and passes the registered folder to the picker", async () => {
    window.history.replaceState(null, "", "/vm/studio-dev?runtime=preview");
    const folderPath = "projects/kiki/repo";
    const request = vi.fn(async () => Response.json({ path: folderPath, projectId: "proj_kiki" }));
    vi.stubGlobal("fetch", request);
    const host = createWebFolderPageHost({ thisComputerId: "computer:primary", thisComputerName: "Preview", open: vi.fn(), openNew: vi.fn() });
    const StartAgentAction = host.StartAgentAction!;
    const props = { computerId: "computer:primary", path: folderPath, active: true, onRegistered: vi.fn() };
    expect(renderToString(<StartAgentAction {...props} />)).not.toContain("Start an agent");
    render(<StartAgentAction {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "Start an agent" }));
    await waitFor(() => expect(agentTask.open).toHaveBeenCalledExactlyOnceWith({ runtimeSlot: "preview", folderPath, projectId: "proj_kiki" }));
    expect(agentTask.ready).toHaveBeenCalledWith("preview");
    expect(request).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}/vm/studio-dev/~runtime/preview/api/projects/folder-target`, expect.objectContaining({ method: "POST", body: JSON.stringify({ path: folderPath }) }));
  });

  it("uses the exact folder and its returned slug for Source control on this computer", async () => {
    const fixture = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.endsWith("/api/projects/folder-target")) return Response.json({ path: "code/kiki-tools", projectId: "p1", projectSlug: "folder-ab" });
      return Response.json({ commitId: "abc1234" });
    });
    vi.stubGlobal("fetch", fixture);
    const host = createWebFolderPageHost({ thisComputerId: "computer:primary", thisComputerName: "Main computer", open: vi.fn(), openNew: vi.fn() });
    const signal = new AbortController().signal;
    const port = await host.openSourceControl!("computer:primary", "code/kiki-tools", signal);
    await port.commit("Fix", { paths: ["src/a.ts"] });
    expect(fixture.mock.calls.map(([url, init]) => [url, init?.method, JSON.parse(String(init?.body))])).toEqual([
      [expect.stringMatching(/\/api\/projects\/folder-target$/), "POST", { path: "code/kiki-tools" }],
      [expect.stringMatching(/\/api\/studio\/source-control\/commit$/), "POST", { slug: "folder-ab", message: "Fix", paths: ["src/a.ts"] }],
    ]);
    await expect(host.openSourceControl!("computer:other", "code/kiki-tools", signal)).rejects.toThrow();
    expect(fixture).toHaveBeenCalledTimes(2);
  });

  it("opens a terminal in the folder, shows it in Files, starts an inline New row there, and opens live rows", () => {
    const open = vi.fn();
    const openNew = vi.fn();
    const host = createWebFolderPageHost({ thisComputerId: "computer:primary", thisComputerName: "Main computer", open, openNew });
    expect(host.computerName("computer:primary")).toBe("Main computer");
    host.openTerminal("computer:primary", "code/kiki-tools");
    expect(terminals.openWebTerminalInFolder).toHaveBeenCalledWith("code/kiki-tools", "kiki-tools");
    host.showInFiles?.("computer:primary", "code/kiki-tools");
    expect(files.requestFilesLocation).toHaveBeenCalledWith({ computerId: "computer:primary", path: "code/kiki-tools" });
    expect(open).toHaveBeenCalledWith("Files", "__file-browser__");
    host.openNew?.("computer:primary", "code/kiki-tools");
    expect(openNew).toHaveBeenCalledWith("computer:primary", "code/kiki-tools");
    host.openLive("ws1:t1");
    expect(terminals.openWebTerminalRef).toHaveBeenCalledWith("ws1:t1");
  });
});

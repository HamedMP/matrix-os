// @vitest-environment jsdom
// Outcome: Web Studio's folder page (Figma 99.1) reads WS-4's folder metadata from this computer's gateway, lists the
// terminals and agents live in the folder, and its actions open a terminal there, show the folder in Files, start an
// inline New row in it, and open a live row's terminal.
// Faults detected: the metadata read sent to the wrong route or path, git state not derived from the source-control
// tab, another computer's folder read through this gateway, a malformed reply accepted, actions sent to the wrong place.
import { afterEach, describe, expect, it, vi } from "vitest";

const terminals = vi.hoisted(() => ({
  openWebTerminalInFolder: vi.fn(async () => true),
  openWebTerminalRef: vi.fn(),
  sessions: [] as unknown[],
}));
const files = vi.hoisted(() => ({ requestFilesLocation: vi.fn() }));
vi.mock("@/components/studio/use-web-studio-terminals", () => ({
  openWebTerminalInFolder: terminals.openWebTerminalInFolder,
  openWebTerminalRef: terminals.openWebTerminalRef,
  useWebStudioTerminals: () => ({ sessions: terminals.sessions, projects: [] }),
}));
vi.mock("@matrix-os/ui/files-explorer", async (importOriginal) => ({ ...(await importOriginal<object>()), requestFilesLocation: files.requestFilesLocation }));

import { createWebFolderPageHost, readWebFolderInfo } from "../../shell/src/components/studio/web-folder-page-host";

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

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

describe("createWebFolderPageHost", () => {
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

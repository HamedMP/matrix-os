// @vitest-environment jsdom
// Outcome: Electron Studio's folder page (Figma 99.1) reads WS-4's folder metadata through the current Matrix computer's
// client, lists its terminals and agents live in the folder, and its actions open a live row's terminal tab, show the
// folder in Files and start an inline New row there.
// Faults detected: metadata read through the wrong computer or route, This computer read with no local gateway yet, a
// malformed reply accepted, live rows from another computer, actions sent to the wrong place.
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
const files = vi.hoisted(() => ({ requestFilesLocation: vi.fn() }));
const terminalHost = vi.hoisted(() => ({ createStudioTerminalInFolder: vi.fn(async () => "tws_1:t9" as string | null) }));
const agentTask = vi.hoisted(() => ({ open: vi.fn(() => true), ready: vi.fn((slot: string | null) => slot === "primary") }));
vi.mock("@desktop/renderer/src/features/agents/studio-registrations", () => ({ openDesktopFolderAgentTask: agentTask.open, useDesktopFolderAgentTaskReady: agentTask.ready }));
const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@desktop/renderer/src/lib/studio-terminal-host", async (importOriginal) => ({ ...(await importOriginal<object>()), createStudioTerminalInFolder: terminalHost.createStudioTerminalInFolder }));
vi.mock("@matrix-os/ui/files-explorer", async (importOriginal) => ({ ...(await importOriginal<object>()), requestFilesLocation: files.requestFilesLocation }));

import { readDesktopProjectRoot, desktopFolderLive, readDesktopFolderInfo, createDesktopFolderPageHost, registerDesktopAgentFolder, registerDesktopShareFolder } from "@desktop/renderer/src/features/studio/desktop-folder-page-host";
import { AppError } from "@desktop/shared/app-error";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { readShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { useTabs } from "@desktop/renderer/src/stores/tabs";

afterEach(() => {
  cleanup();
  useConnection.setState({ api: null, runtimeSlot: null, status: "signed-out", userId: null, authGeneration: 0 } as never);
  vi.clearAllMocks();
});

describe("registerDesktopAgentFolder", () => {
  it("matches the folder, selected computer and authenticated generation before opening a task", async () => {
    let reply: (record: unknown) => void = () => undefined;
    const post = vi.fn(() => new Promise<unknown>(resolve => { reply = resolve; }));
    const forSession = vi.fn(() => ({ post }));
    useConnection.setState({ status: "signed-in", userId: "user_qa", authGeneration: 12, runtimeSlot: "primary", api: { forSession } as never });
    const signal = new AbortController().signal;
    const folderPath = "projects/kiki/repo";
    await expect(registerDesktopAgentFolder("computer:primary", "preview", folderPath, signal)).resolves.toBeNull();
    await expect(registerDesktopAgentFolder("local", "primary", folderPath, signal)).resolves.toBeNull();
    expect(forSession).not.toHaveBeenCalled();
    const result = registerDesktopAgentFolder("computer:primary", "primary", folderPath, signal);
    expect(forSession).toHaveBeenCalledExactlyOnceWith({ runtimeSlot: "primary", authGeneration: 12 });
    expect(post).toHaveBeenCalledExactlyOnceWith("/api/projects/folder-target", { path: folderPath }, expect.objectContaining({ signal }));
    useConnection.setState({ authGeneration: 13 });
    reply({ path: folderPath, projectId: "proj_kiki" });
    await expect(result).resolves.toBeNull();
  });
});

describe("readDesktopFolderInfo", () => {
  it("reads folder-metadata through the current computer's client and derives git", async () => {
    const get = vi.fn(async () => ({ path: "code", hasMetadata: true, projectId: "p1", projectSlug: "code", tabs: ["files", "chats", "source-control"] }));
    const forRuntime = vi.fn(() => ({ get }));
    useConnection.setState({ api: { forRuntime } as never, runtimeSlot: "primary" } as never);
    expect(await readDesktopFolderInfo("computer:primary", "code/kiki tools", new AbortController().signal)).toEqual({ hasMetadata: true, git: true });
    expect(forRuntime).toHaveBeenCalledWith("primary");
    expect(get).toHaveBeenCalledWith("/api/projects/folder-metadata?path=code%2Fkiki%20tools", expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it("refuses This computer (no local gateway until spec 2800), another computer, and a malformed reply", async () => {
    const get = vi.fn(async () => ({ tabs: "x" }));
    useConnection.setState({ api: { forRuntime: () => ({ get }) } as never, runtimeSlot: "primary" } as never);
    await expect(readDesktopFolderInfo("local", "code", new AbortController().signal)).rejects.toThrow();
    await expect(readDesktopFolderInfo("computer:owned-1a2b3c4d", "code", new AbortController().signal)).rejects.toThrow();
    await expect(readDesktopFolderInfo("computer:primary", "code", new AbortController().signal)).rejects.toThrow();
  });
});

describe("desktopFolderLive", () => {
  it("lists the current computer's sessions in the folder, and nothing for another computer", () => {
    const sessions = [
      { name: "s1", subtitle: "kiki-tools", cwd: "code/kiki-tools", status: "active" as const },
      { name: "s2", subtitle: "elsewhere", cwd: "notes", status: "active" as const },
    ];
    expect(desktopFolderLive(sessions as never, "computer:primary", "computer:primary", "code/kiki-tools").map((item) => [item.id, item.title])).toEqual([["s1", "kiki-tools"]]);
    expect(desktopFolderLive(sessions as never, "computer:primary", "local", "code/kiki-tools")).toEqual([]);
  });

  it("counts the exact live cwd returned by the gateway instead of grouping a moved tab by its launch cwd", async () => {
    const workspaceId = `tws_${"1".repeat(32)}`;
    const tabId = `tt_${"2".repeat(32)}`;
    const incarnation = `ti_${"3".repeat(32)}`;
    const tab = { id: tabId, incarnation, name: "noble-harbor", cwd: "", status: "running" };
    const home = "projects/fid-j5/repo";
    const get = vi.fn(async (url: string) => ({ workspaces: [{ id: workspaceId, tabs: [{ ...tab,
      ...(url === "/api/terminal/workspaces?cwd=live" ? { currentFolder: { cwd: home, incarnation, updatedAt: "2026-12-10T21:47:01.822Z" } } : {}),
    }] }] }));
    const sessions = await readShellSessions({ get } as never);
    expect(desktopFolderLive(sessions, "computer:primary", "computer:primary", home).map(({ id, title }) => [id, title])).toEqual([[`${workspaceId}:${tabId}`, "noble-harbor"]]);

    get.mockResolvedValueOnce({ workspaces: [{ id: workspaceId, tabs: [{ ...tab,
      currentFolder: { cwd: home, incarnation: `ti_${"4".repeat(32)}`, updatedAt: "2026-12-10T21:47:01.822Z" },
    }] }] });
    const replaced = await readShellSessions({ get } as never);
    expect(desktopFolderLive(replaced, "computer:primary", "computer:primary", home)).toEqual([]);
  });
});

describe("createDesktopFolderPageHost", () => {
  it("mounts Start an agent through the signed-in desktop slot and passes the exact registered folder to the picker", async () => {
    const folderPath = "projects/kiki/repo";
    const post = vi.fn(async () => ({ path: folderPath, projectId: "proj_kiki" }));
    const forSession = vi.fn(() => ({ post }));
    useConnection.setState({ status: "signed-in", userId: "user_qa", authGeneration: 12, runtimeSlot: "primary", api: { forSession } as never });
    const host = createDesktopFolderPageHost({ computerName: () => "Main computer", openNew: vi.fn(), openFiles: vi.fn() });
    render(createElement(host.StartAgentAction!, { computerId: "computer:primary", path: folderPath, active: true, onRegistered: vi.fn() }));

    fireEvent.click(screen.getByRole("button", { name: "Start an agent" }));
    await waitFor(() => expect(agentTask.open).toHaveBeenCalledExactlyOnceWith({ runtimeSlot: "primary", folderPath, projectId: "proj_kiki" }));
    expect(agentTask.ready).toHaveBeenCalledWith("primary");
    expect(forSession).toHaveBeenCalledExactlyOnceWith({ runtimeSlot: "primary", authGeneration: 12 });
    expect(post).toHaveBeenCalledExactlyOnceWith("/api/projects/folder-target", { path: folderPath }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it("binds Source control to the folder's runtime and rejects calls after a computer switch", async () => {
    const post = vi.fn(async () => ({ path: "code/kiki-tools", projectId: "p1", projectSlug: "folder-ab" }));
    const get = vi.fn(async (url: string) => url.includes("/pull-request")
      ? { pullRequest: null, canOpen: false }
      : { branch: "main", base: null, ahead: 0, behind: 0, hasRemote: false, truncated: false, files: [] });
    const forRuntime = vi.fn(() => ({ post, get }));
    useConnection.setState({ api: { forRuntime } as never, runtimeSlot: "primary" } as never);
    const host = createDesktopFolderPageHost({ computerName: () => "Main computer", openNew: vi.fn(), openFiles: vi.fn() });
    const signal = new AbortController().signal;
    const port = await host.openSourceControl!("computer:primary", "code/kiki-tools", signal);
    expect(post).toHaveBeenCalledExactlyOnceWith("/api/projects/folder-target", { path: "code/kiki-tools" }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(await port.getStatus()).toMatchObject({ branch: "main" });
    expect(get).toHaveBeenCalledWith("/api/studio/source-control/status?slug=folder-ab", expect.anything());
    expect(forRuntime.mock.calls).toEqual([["primary"]]);
    useConnection.setState({ api: { forRuntime } as never });
    expect(await port.getStatus()).toMatchObject({ branch: "main" });
    useConnection.setState({ runtimeSlot: "owned-1a2b3c4d" } as never);
    await expect(port.commit("Fix")).rejects.toThrow();
    expect(post).toHaveBeenCalledTimes(1);
    post.mockRejectedValueOnce(new AppError("server", { detail: "folder_project_limit", httpStatus: 409 }));
    await expect(host.openSourceControl!("computer:owned-1a2b3c4d", "code/kiki-tools", signal)).rejects.toMatchObject({ status: 409, code: "folder_project_limit" });
  });

  it("opens a live row's terminal tab, shows the folder in Files and starts an inline New row", () => {
    const openNew = vi.fn();
    const openFiles = vi.fn();
    const host = createDesktopFolderPageHost({ computerName: () => "Main computer", openNew, openFiles });
    host.openLive("s1");
    expect(useTabs.getState().tabs.some((tab) => tab.kind === "terminal" && tab.sessionName === "s1")).toBe(true);
    host.showInFiles?.("computer:primary", "code/kiki-tools");
    expect(files.requestFilesLocation).toHaveBeenCalledWith({ computerId: "computer:primary", path: "code/kiki-tools" });
    expect(openFiles).toHaveBeenCalledOnce();
    host.openNew?.("computer:primary", "code");
    expect(openNew).toHaveBeenCalledWith("computer:primary", "code");
  });

  // fid-shell 1b457bd221: Electron can now start a terminal in a folder on the window's Matrix computer.
  it("Open terminal here starts a terminal in the folder and opens its tab; a refusal says so", async () => {
    const host = createDesktopFolderPageHost({ computerName: () => "Main computer", openNew: vi.fn(), openFiles: vi.fn() });
    await host.openTerminal?.("computer:primary", "code/kiki-tools");
    expect(terminalHost.createStudioTerminalInFolder).toHaveBeenCalledWith("computer:primary", "code/kiki-tools");
    expect(useTabs.getState().tabs.some((tab) => tab.kind === "terminal" && tab.sessionName === "tws_1:t9")).toBe(true);
    terminalHost.createStudioTerminalInFolder.mockResolvedValueOnce(null);
    await host.openTerminal?.("local", "code");
    expect(toast.error).toHaveBeenCalledWith("Couldn't start a terminal in this folder. Try again.");
  });
});

// ENG-767 TS-02. Fault: Share registering on another computer than the folder's (the current Matrix computer), with a
// different path, or a refusal's code lost.
describe("registerDesktopShareFolder", () => {
  it("posts the exact folder to the current computer's folder-target; other computers are refused", async () => {
    const post = vi.fn(async () => ({ path: "code/web", projectId: "proj_web", projectSlug: "folder-ab" }));
    const forRuntime = vi.fn(() => ({ post }));
    useConnection.setState({ api: { forRuntime } as never, runtimeSlot: "primary" } as never);
    expect(await registerDesktopShareFolder("computer:primary", "code/web", new AbortController().signal)).toEqual({ ok: true, path: "code/web", projectId: "proj_web" });
    expect(forRuntime).toHaveBeenCalledWith("primary");
    expect(post).toHaveBeenCalledWith("/api/projects/folder-target", { path: "code/web" }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    post.mockRejectedValueOnce(new AppError("server", { detail: "folder_project_limit", httpStatus: 409 }));
    expect(await registerDesktopShareFolder("computer:primary", "code", new AbortController().signal)).toEqual({ ok: false, code: "folder_project_limit" });
    expect(await registerDesktopShareFolder("local", "code", new AbortController().signal)).toEqual({ ok: false, code: "unavailable" });
  });
});

it("resolves only the signed-in computer's project folder and discards stale replies", async () => {
  const project = { id: "proj_docs", slug: "docs" };
  const get = vi.fn().mockResolvedValue({path:"projects/docs"});
  const forSession = vi.fn(() => ({get}));
  useConnection.setState({status:"signed-in",userId:"qa",authGeneration:4,runtimeSlot:"primary",api:{forSession} as never});
  await expect(readDesktopProjectRoot("computer:other", project)).resolves.toBeNull();
  expect(get).not.toHaveBeenCalled();
  await expect(readDesktopProjectRoot("computer:primary", project)).resolves.toBe("projects/docs");
  expect(forSession).toHaveBeenCalledWith({runtimeSlot:"primary",authGeneration:4});
  expect(get).toHaveBeenCalledWith("/api/projects/docs/files-location?projectId=proj_docs",expect.objectContaining({timeoutMs:10000}));
  get.mockResolvedValueOnce({path:"../other"});
  await expect(readDesktopProjectRoot("computer:primary", project)).resolves.toBeNull();
  const pending = readDesktopProjectRoot("computer:primary", project);
  useConnection.setState({authGeneration:5});
  await expect(pending).resolves.toBeNull();
});

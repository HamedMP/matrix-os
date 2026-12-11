// Outcome (ENG-758 `matrix open [path]`, requests/ws2-ws3-cli-open-project.md): Electron turns
// matrixos://open?computer=local&path=<absolute folder> into one folder-open request for the main renderer, which hands
// it to Files (WS-9's requestFilesLocation). The path is checked where it enters (t22n).
// Faults detected: another computer's id opening anything, a relative / overlong / control-character / `..` path
// passing the bridge, a link arriving before the renderer listens being lost, a link sent twice, other deep links
// (shared-app, app, auth) taken as folder opens.
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseOpenFolderDeepLink } from "@desktop/shared/open-folder-deep-link-ipc";
import { createOpenFolderDeepLinks, registerOpenFolderDeepLinkIpc } from "@desktop/main/open-folder-deep-link";

const schemes = ["matrixos", "matrixos-dev"];
const link = (path: string, computer = "local") => `matrixos://open?${new URLSearchParams({ computer, path })}`;

describe("parseOpenFolderDeepLink", () => {
  it("accepts a local absolute folder (POSIX and Windows) and ignores unknown params", () => {
    expect(parseOpenFolderDeepLink(link("/home/hamed/projects/site"), schemes)).toEqual({ kind: "open", computerId: "local", path: "/home/hamed/projects/site" });
    expect(parseOpenFolderDeepLink(`${link("/Users/me/My Folder")}&utm=cli`, schemes)).toEqual({ kind: "open", computerId: "local", path: "/Users/me/My Folder" });
    expect(parseOpenFolderDeepLink(link("C:\\Users\\me\\code"), schemes)).toEqual({ kind: "open", computerId: "local", path: "C:\\Users\\me\\code" });
    expect(parseOpenFolderDeepLink(`matrixos-dev://open?${new URLSearchParams({ computer: "local", path: "/tmp/x" })}`, schemes)).toMatchObject({ kind: "open" });
  });

  it("refuses another computer and any unsafe path, as an invalid link (shown, never opened)", () => {
    expect(parseOpenFolderDeepLink(link("/srv/x", "computer:primary"), schemes)).toEqual({ kind: "invalid", reason: "computer" });
    for (const path of ["projects/site", "", "/a/../etc", "/a/b/..", "C:\\a\\..\\b", `/a${"b".repeat(4096)}`, "/a\u0000b", "/a\nb", "/a\u007fb"]) {
      expect(parseOpenFolderDeepLink(link(path), schemes)).toEqual({ kind: "invalid", reason: "path" });
    }
    expect(parseOpenFolderDeepLink("matrixos://open?computer=local", schemes)).toEqual({ kind: "invalid", reason: "path" });
  });

  it("is not a folder link for other deep links or other schemes", () => {
    expect(parseOpenFolderDeepLink("matrixos://shared-app/scope_1", schemes)).toBeNull();
    expect(parseOpenFolderDeepLink("matrixos://auth?status=approved", schemes)).toBeNull();
    expect(parseOpenFolderDeepLink(`https://open?${new URLSearchParams({ computer: "local", path: "/x" })}`, schemes)).toBeNull();
    expect(parseOpenFolderDeepLink("not a url", schemes)).toBeNull();
  });
});

describe("createOpenFolderDeepLinks", () => {
  it("holds a link until the renderer takes it, then sends later links once each", () => {
    const send = vi.fn(() => true);
    const links = createOpenFolderDeepLinks({ schemes, send });
    expect(links.handle(link("/a"))).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(links.take()).toEqual({ kind: "open", computerId: "local", path: "/a" });
    expect(links.take()).toBeNull();
    links.handle(link("/b"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ kind: "open", computerId: "local", path: "/b" });
    expect(links.take()).toBeNull();
    links.rendererReset();
    links.handle(link("/c"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(links.take()).toEqual({ kind: "open", computerId: "local", path: "/c" });
    expect(links.handle("matrixos://shared-app/scope_1")).toBe(false);
  });

  it("delivers an invalid link too, so the renderer can say so; a failed send is held", () => {
    const send = vi.fn(() => false);
    const links = createOpenFolderDeepLinks({ schemes, send });
    links.take();
    links.handle(link("/x", "computer:primary"));
    expect(send).toHaveBeenCalledWith({ kind: "invalid", reason: "computer" });
    expect(links.take()).toEqual({ kind: "invalid", reason: "computer" });
  });
});

it("resolves a local folder through main IPC and refuses files, symlink escapes, and other windows", async () => {
  const root = await mkdtemp(join(tmpdir(), "matrix-open-folder-"));
  const home = join(root, "home");
  const folder = join(home, "my folder");
  const outside = join(root, "outside");
  try {
    await mkdir(folder, { recursive: true });
    await mkdir(outside);
    await writeFile(join(home, "file.txt"), "file");
    await symlink(folder, join(home, "inside"), "junction");
    await symlink(outside, join(home, "escape"), "junction");
    const ipc = { handle: vi.fn<(channel: string, handler: (sender: unknown, payload: unknown) => Promise<unknown>) => void>() };
    registerOpenFolderDeepLinkIpc(ipc, { home: () => home, take: () => null, chooseFolder: async () => null, isMainWindowSender: (sender) => sender === "main" });
    const handler = ipc.handle.mock.calls.find(([channel]) => channel === "deeplink:resolve-open-folder")?.[1];
    expect(handler).toBeTypeOf("function");
    await expect(handler!("main", { path: home })).resolves.toEqual({ path: "" });
    await expect(handler!("main", { path: join(home, "inside") })).resolves.toEqual({ path: "my folder" });
    await expect(handler!("main", { path: join(home, "escape") })).resolves.toEqual({ path: null });
    await expect(handler!("main", { path: join(home, "file.txt") })).resolves.toEqual({ path: null });
    await expect(handler!("main", { path: outside })).resolves.toEqual({ path: null });
    await expect(handler!("main", { path: "a/../b" })).rejects.toThrow("invalid request");
    await expect(handler!("terminal", { path: folder })).rejects.toThrow("invalid request");
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("picks an existing local project folder only for the current trusted main window", async () => {
  const root = await mkdtemp(join(tmpdir(), "matrix-pick-folder-"));
  const home = join(root, "home");
  const folder = join(home, "checkout");
  const outside = join(root, "outside");
  let current = true;
  const chooseFolder = vi.fn<() => Promise<string | null>>();
  const ipc = { handle: vi.fn<(channel: string, handler: (sender: unknown, payload: unknown) => Promise<unknown>) => void>() };
  try {
    await mkdir(folder, { recursive: true });
    await mkdir(outside);
    await symlink(folder, join(home, "alias"), "junction");
    await symlink(outside, join(home, "escape"), "junction");
    registerOpenFolderDeepLinkIpc(ipc, { home: () => home, take: () => null, isMainWindowSender: (sender) => current && sender === "main", chooseFolder });
    const choose = ipc.handle.mock.calls.find(([channel]) => channel === "studio:pick-local-project-folder")?.[1];
    expect(choose).toBeTypeOf("function");
    await expect(choose!("terminal", {})).rejects.toThrow("invalid request");
    await expect(choose!("main", { computerId: "ssh:ci" })).rejects.toThrow("invalid request");
    expect(chooseFolder).not.toHaveBeenCalled();

    chooseFolder.mockResolvedValueOnce(join(home, "alias")).mockResolvedValueOnce(join(home, "escape")).mockResolvedValueOnce(null);
    await expect(choose!("main", {})).resolves.toEqual({ status: "selected", path: "checkout" });
    await expect(choose!("main", {})).resolves.toEqual({ status: "unavailable" });
    await expect(choose!("main", {})).resolves.toEqual({ status: "cancelled" });

    let deliver!: (path: string) => void;
    chooseFolder.mockImplementationOnce(() => new Promise((resolve) => { deliver = resolve; }));
    const retired = choose!("main", {});
    await expect(choose!("main", {})).resolves.toEqual({ status: "unavailable" });
    expect(chooseFolder).toHaveBeenCalledTimes(4);
    current = false;
    deliver(folder);
    await expect(retired).resolves.toEqual({ status: "unavailable" });
  } finally { await rm(root, { force: true, recursive: true }); }
});

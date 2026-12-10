// Outcome (ENG-758 `matrix open [path]`, requests/ws2-ws3-cli-open-project.md): Electron turns
// matrixos://open?computer=local&path=<absolute folder> into one folder-open request for the main renderer, which hands
// it to Files (WS-9's requestFilesLocation). The path is checked where it enters (t22n).
// Faults detected: another computer's id opening anything, a relative / overlong / control-character / `..` path
// passing the bridge, a link arriving before the renderer listens being lost, a link sent twice, other deep links
// (shared-app, app, auth) taken as folder opens.
import { describe, expect, it, vi } from "vitest";
import { parseOpenFolderDeepLink } from "@desktop/shared/open-folder-deep-link-ipc";
import { createOpenFolderDeepLinks } from "@desktop/main/open-folder-deep-link";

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

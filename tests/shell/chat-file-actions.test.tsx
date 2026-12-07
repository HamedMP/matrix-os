// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RichContent } from "../../shell/src/components/ui-blocks";
import { ChatFileActionsContext, webChatFileActions, type WebChatFileActions } from "../../shell/src/components/chat/web-chat-file-actions";
import { WebChatFileTree } from "../../shell/src/components/chat/WebChatFileTree";
import { ChatFilePanel } from "../../shell/src/components/chat/ChatFilePanel";

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
});

function deps() {
  return {
    copy: vi.fn(async (_text: string) => {}),
    projectRoot: vi.fn(async (_projectId: string) => "code/app"),
    openFilesAt: vi.fn((_homePath: string) => {}),
    download: vi.fn(async () => {}),
  };
}

describe("webChatFileActions", () => {
  it("copies the full path of a home file", async () => {
    const d = deps();
    const actions = webChatFileActions(d, { kind: "home", path: ".config/stripe/credentials.json" }, "file");
    await actions.onCopyFullPath?.();
    expect(d.copy).toHaveBeenCalledWith("/home/matrix/home/.config/stripe/credentials.json");
    expect(actions.name).toBe("credentials.json");
  });

  it("joins a project file to its project root for the full path and Files", async () => {
    const d = deps();
    const actions = webChatFileActions(d, { kind: "project", projectId: "p1", path: "src/a.ts" }, "file");
    await actions.onCopyFullPath?.();
    expect(d.copy).toHaveBeenCalledWith("/home/matrix/home/code/app/src/a.ts");
    await actions.onOpenInFiles?.();
    expect(d.openFilesAt).toHaveBeenCalledWith("code/app/src");
  });

  it("omits the full path and Files for a worktree file", () => {
    const actions = webChatFileActions(deps(), { kind: "project", projectId: "p1", worktreeId: "w1", path: "src/a.ts" }, "file");
    expect(actions.onCopyFullPath).toBeUndefined();
    expect(actions.onOpenInFiles).toBeUndefined();
    expect(actions.onCopyPath).toBeDefined();
  });

  it("offers no Editor and no folder download", () => {
    const actions = webChatFileActions(deps(), { kind: "home", path: "apps" }, "directory");
    expect(actions.onOpenInEditor).toBeUndefined();
    expect(actions.onDownload).toBeUndefined();
  });
});

function contextValue(openInSidebar = vi.fn()): WebChatFileActions & { sidebar: ReturnType<typeof vi.fn> } {
  const d = deps();
  return {
    sidebar: openInSidebar,
    forMessagePath: (path, kind) => webChatFileActions(d, { kind: "home", path: path.replace(/^~\//, "") }, kind, () => openInSidebar(path)),
    forResource: (resource, kind) => webChatFileActions(d, resource, kind),
  };
}

it("offers file actions when a web message path chip is right-clicked", async () => {
  const value = contextValue();
  render(<ChatFileActionsContext.Provider value={value}>
    <RichContent openFile={vi.fn()}>{"Saved in `~/.config/stripe/credentials.json`."}</RichContent>
  </ChatFileActionsContext.Provider>);
  fireEvent.contextMenu(screen.getByRole("button", { name: "Open credentials.json" }));
  await screen.findByRole("menu");
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Open in sidebar", "Open in Files", "Copy full path", "Copy relative path", "Download",
  ]);
  expect(screen.queryByRole("menuitem", { name: /Copy chat ID/ })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "Open in sidebar credentials.json" }));
  expect(value.sidebar).toHaveBeenCalledWith("~/.config/stripe/credentials.json");
});

it("offers file actions on a web tree row", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ entries: [{ name: "notes.md", type: "file" }] })));
  render(<ChatFileActionsContext.Provider value={contextValue()}>
    <WebChatFileTree gatewayUrl="https://gw.test" onOpenFile={vi.fn()} />
  </ChatFileActionsContext.Provider>);
  fireEvent.contextMenu(await screen.findByRole("treeitem", { name: "notes.md" }));
  expect(await screen.findByRole("menuitem", { name: "Copy full path notes.md" })).toBeTruthy();
});

it("offers file actions on the web preview header", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));
  render(<ChatFileActionsContext.Provider value={contextValue()}>
    <ChatFilePanel embedded path="notes/todo.md" resource={{ kind: "home", path: "notes/todo.md" }} onClose={vi.fn()} gatewayUrl="https://gw.test" />
  </ChatFileActionsContext.Provider>);
  fireEvent.contextMenu(screen.getByText("todo.md"));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Copy full path todo.md" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Path copied"));
});

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ userId: "user_1", sessionId: "sess_1" }) }));

it("keeps the web file-actions context stable across parent renders and uses the latest resolver", async () => {
  const { WebChatFileActionsProvider } = await import("../../shell/src/components/chat/WebChatFileActionsProvider");
  const seen: unknown[] = [];
  function Probe() { seen.push(React.useContext(ChatFileActionsContext)); return null; }
  const tree = (resolved: string) => <WebChatFileActionsProvider gatewayUrl="https://gw.test"
    resolveMessagePath={() => ({ kind: "home", path: resolved })} openInSidebar={() => {}}><Probe /></WebChatFileActionsProvider>;
  const { rerender } = render(tree("first.md"));
  rerender(tree("second.md"));
  expect(seen.length).toBeGreaterThanOrEqual(2);
  expect(seen.at(-1)).toBe(seen[0]);
  expect((seen.at(-1) as WebChatFileActions).forMessagePath("x", "file")?.name).toBe("second.md");
});

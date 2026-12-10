import { Terminal } from "lucide-react";
import { describe, expect, it } from "vitest";
import type { SessionRow } from "@/platform/feature";
import { appTab, deepLinkAction, intentAction, popupTab } from "./host-actions";

const row = (id: string, computer: string | null): SessionRow => ({ id, computer, icon: Terminal, title: id, status: "idle", open: () => {} });

describe("deepLinkAction", () => {
  const rows = {
    terminals: [row("primary|ws_main:tt_abc", "primary"), row("owned-1|ws_main:tt_abc", "owned-1")],
    chats: [row("chat:c1", "primary")],
  };

  it("opens a running terminal through its session row, on the named computer", () => {
    const action = deepLinkAction({ kind: "open", target: "terminal", id: "tt_abc", computer: "owned-1" }, rows);
    expect(action).toMatchObject({ kind: "row", row: { id: "owned-1|ws_main:tt_abc" } });
  });

  it("says so when the terminal is gone, instead of opening a dead tab", () => {
    expect(deepLinkAction({ kind: "open", target: "terminal", id: "tt_zzz" }, rows)).toMatchObject({ kind: "none" });
  });

  it("opens a known chat by its row and an unknown one as a chat tab", () => {
    expect(deepLinkAction({ kind: "open", target: "chat", id: "c1" }, rows)).toMatchObject({ kind: "row", row: { id: "chat:c1" } });
    expect(deepLinkAction({ kind: "open", target: "chat", id: "c9", computer: "owned-1" }, rows))
      .toEqual({ kind: "tab", tab: { kind: "chat", title: "Chat", computer: "owned-1", params: { chatId: "c9" } } });
  });

  it("opens apps, computers and projects; auth links only focus", () => {
    expect(deepLinkAction({ kind: "open", target: "app", id: "notes" }, rows)).toMatchObject({ kind: "tab", tab: { kind: "apps.app", computer: "primary", params: { slug: "notes", path: "/apps/notes/" } } });
    expect(deepLinkAction({ kind: "open", target: "computer", id: "owned-1" }, rows)).toMatchObject({ kind: "tab", tab: { kind: "computer", params: { card: "slot:owned-1" } } });
    expect(deepLinkAction({ kind: "open", target: "project", id: "proj_1", computer: "primary" }, rows)).toEqual({ kind: "project", computer: "primary", id: "proj_1" });
    expect(deepLinkAction({ kind: "auth", status: "approved" }, rows)).toMatchObject({ kind: "none" });
  });

  it("refuses an app or computer id that isn't a slug", () => {
    expect(deepLinkAction({ kind: "open", target: "app", id: "Notes.App" }, rows)).toMatchObject({ kind: "none" });
    expect(deepLinkAction({ kind: "open", target: "computer", id: "a:b" }, rows)).toMatchObject({ kind: "none" });
  });
});

describe("intentAction", () => {
  it("sends generate and navigate to an agent as a draft, like Web Desktop's kernel message", () => {
    expect(intentAction({ type: "generate", app: "notes", computer: "primary", context: "Summarise this note" }))
      .toEqual({ kind: "draft", computer: "primary", text: "[App: notes] Summarise this note" });
    expect(intentAction({ type: "navigate", app: "todo", computer: "owned-1", route: "/settings", context: "theme" }))
      .toEqual({ kind: "draft", computer: "owned-1", text: "[App: todo] Navigate to /settings: theme" });
  });

  it("opens Office apps on their file, and other apps by their folder", () => {
    expect(intentAction({ type: "open-app", app: "files", computer: "primary", name: "Docs", path: "/files/docs/plan.md" }))
      .toMatchObject({ kind: "tab", tab: { kind: "app", title: "plan.md", params: { app: "docs", path: "docs/plan.md" } } });
    expect(intentAction({ type: "open-app", app: "launcher", computer: "primary", name: "2048", path: "apps/games/2048/index.html" }))
      .toMatchObject({ kind: "tab", tab: { kind: "apps.app", params: { slug: "2048", path: "/apps/2048/" } } });
  });

  it("opens the folder of any other file, and never a path that climbs out", () => {
    expect(intentAction({ type: "open-app", app: "notes", computer: "primary", name: "Viewer", path: "notes/a/b.txt" }))
      .toMatchObject({ kind: "tab", tab: { kind: "files", params: { location: "folder:notes/a" } } });
    expect(intentAction({ type: "open-app", app: "notes", computer: "primary", name: "Bad App", path: "../../etc/passwd" })).toMatchObject({ kind: "none" });
  });
});

describe("appTab / popupTab", () => {
  it("builds an app path only from a slug", () => {
    expect(appTab("../x", "primary")).toBeNull();
    expect(appTab("notes", null, undefined, { path: "a b" })?.params.path).toBe("/apps/notes/?path=a+b");
  });

  it("opens http(s) popups as Browser tabs on the active computer only", () => {
    expect(popupTab("https://example.com/", "owned-1")).toEqual({ kind: "browser", title: "New tab", computer: "owned-1", params: { url: "https://example.com/" } });
    expect(popupTab("javascript:alert(1)", null)).toBeNull();
  });
});

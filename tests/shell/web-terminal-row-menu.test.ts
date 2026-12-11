// @vitest-environment jsdom
// Web Studio row actions retain their exact terminal and computer context.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildRowMenu, sidebarRowMenus, studioHost, subscribeSidebarRename } from "@matrix-os/ui/studio";

const openWebTerminalRef = vi.fn();
const openWebTerminalBeside = vi.fn();
vi.mock("../../shell/src/components/studio/use-web-studio-terminals", () => ({ openWebTerminalRef: (ref: string) => openWebTerminalRef(ref), openWebTerminalBeside: (ref: string) => openWebTerminalBeside(ref) }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://gw" }));

const resumeApi = vi.hoisted(() => ({ computer: vi.fn(), resume: vi.fn() }));
vi.mock("@/lib/matrix-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/matrix-client")>(),
  getShellMatrixClient: () => ({ computer: resumeApi.computer }),
}));

import { registerWebTerminalRowMenu, setWebTerminalRowMenuState } from "../../shell/src/components/studio/web-terminal-row-menu";
import { webTerminalSessions } from "../../shell/src/components/studio/web-studio-terminals";

const ctx = { rowKind: "session" as const, id: "tws_a:tt_1", computerId: "computer:primary" };
const labels = (c: typeof ctx & { incarnation?: string } = ctx) => buildRowMenu(c, sidebarRowMenus.list(), () => true).flatMap((section) => section.items.map((item) => item.label));

beforeEach(() => { sidebarRowMenus.clear(); registerWebTerminalRowMenu(); });
afterEach(() => { sidebarRowMenus.clear(); vi.restoreAllMocks(); });

describe("Web terminal row menu", () => {
  it("passes the exact row to Close terminal only on the current computer", () => {
    const close = vi.fn();
    const context = { ...ctx, incarnation: `ti_${"1".repeat(32)}` };
    setWebTerminalRowMenuState("computer:primary", [{ name: ctx.id, title: "fix-ci", status: "active" }], undefined, undefined, undefined, close);
    const sections = buildRowMenu(context, sidebarRowMenus.list(), () => true);
    expect(sections.map(section => section.items.map(item => item.label))).toEqual([
      ["Open in new tab", "Open to the side", "Rename", "Copy ID"], ["Close terminal"],
    ]);
    sections[1]!.items[0]!.run?.(context);
    expect(close).toHaveBeenCalledExactlyOnceWith(context);
    expect(labels({ ...context, computerId: "computer:other" })).toEqual([]);
    expect(labels(ctx)).not.toContain("Close terminal");
  });

  // Lead (L10.2 on QA): Open to the side exists now that Studio splits panes; it shows the terminal beside the focused pane.
  it("Open to the side opens that terminal beside the focused pane", () => {
    setWebTerminalRowMenuState("computer:primary", [{ name: "tws_a:tt_1", status: "active", visualStatus: "idle" }]);
    sidebarRowMenus.get("web.session.open-side")!.run(ctx);
    expect(openWebTerminalBeside).toHaveBeenCalledWith("tws_a:tt_1");
  });

  // Hamed 2026-12-10: Rename edits the sidebar row in place; Copy ID copies the terminal's tab ID.
  it("Rename starts the sidebar's inline edit and Copy ID copies the tab ID", async () => {
    setWebTerminalRowMenuState("computer:primary", [{ name: "tws_a:tt_1", status: "active", visualStatus: "idle" }]);
    const renames: string[] = [];
    const stop = subscribeSidebarRename((id) => renames.push(id));
    openWebTerminalRef.mockClear();
    sidebarRowMenus.get("web.session.rename")!.run(ctx);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    stop();
    expect(renames).toEqual(["tws_a:tt_1"]);
    expect(openWebTerminalRef).not.toHaveBeenCalled();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    sidebarRowMenus.get("web.session.copy-id")!.run(ctx);
    expect(writeText).toHaveBeenCalledWith("tt_1");
  });

  // Launch item: a terminal whose agent hit a usage limit offers "Choose another account" after Rename.
  it("Choose another account appears only for a limited terminal and opens its harness's pool", () => {
    const presenceOf = (name: string) => (name === "tws_a:tt_1" ? { agent: "claude", status: "needs-you" as const, kind: "limit" as const, activity: null } : null);
    setWebTerminalRowMenuState("computer:primary", [{ name: "tws_a:tt_1", status: "active", agentVisualStatus: "running" }], undefined, undefined, presenceOf);
    expect(labels()).toEqual(["Open in new tab", "Open to the side", "Rename", "Choose another account", "Copy ID"]);
    const opened: unknown[] = [];
    const unbind = studioHost.bind({ openTab: () => undefined, openSettings: (pageId, options) => opened.push([pageId, options]) });
    sidebarRowMenus.get("web.session.account-pool")!.run(ctx);
    unbind();
    expect(opened).toEqual([["agents-providers", { pool: "claude" }]]);
    setWebTerminalRowMenuState("computer:primary", [{ name: "tws_a:tt_1", status: "active", agentVisualStatus: "running" }], undefined, undefined, () => ({ agent: "claude", status: "working" as const, activity: null }));
    expect(labels()).not.toContain("Choose another account");
    expect(labels({ ...ctx, computerId: "computer:other" })).toEqual([]);
  });

  it("another computer's rows get nothing from this menu", () => {
    setWebTerminalRowMenuState("computer:primary", [{ name: "tws_a:tt_1", status: "active" }]);
    expect(labels({ ...ctx, computerId: "computer:other" })).toEqual([]);
  });
});

it("unpins the exact Web workspace/tab using its listed revision and refreshes the sidebar", async () => {
  const refresh = vi.fn();
  const live = webTerminalSessions({ workspaces: [{ id: "tws_a", tabs: [{ id: "tt_1", name: "Agent", status: "running", revision: 4, uiState: { pinned: true } }] }] });
  setWebTerminalRowMenuState("computer:primary", live, refresh);
  const items = buildRowMenu(ctx, sidebarRowMenus.list(), () => true).flatMap(section => section.items);
  const action = items.find(item => item.label === "Unpin");
  expect(action).toBeDefined();
  const patch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
  action!.run?.(ctx);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(patch).toHaveBeenCalledWith("http://gw/api/terminal/workspaces/tws_a/tabs/tt_1/ui-state", expect.objectContaining({
    method: "PATCH", body: JSON.stringify({ pinned: false, baseRevision: 4 }),
  }));
  expect(labels({ ...ctx, computerId: "computer:other" })).not.toContain("Unpin");
});


it("asks the Web row's own computer and re-reads verified Claude facts before copying", async () => {
  const terminal = `tws_${"a".repeat(32)}:tt_${"b".repeat(32)}`;
  const incarnation = `ti_${"c".repeat(32)}`;
  const context = { rowKind: "session" as const, id: terminal, incarnation, computerId: "computer:build" };
  const id = "550e8400-e29b-41d4-a716-446655440000";
  resumeApi.computer.mockReset().mockReturnValue({ agents: { sessions: { resumeCommand: resumeApi.resume } } });
  resumeApi.resume.mockReset()
    .mockResolvedValueOnce({ available: false, reason: "no_native_session" })
    .mockResolvedValueOnce({ available: true, harness: "claude", sessionId: id, command: `claude --resume ${id}`, cwd: "old" })
    .mockResolvedValueOnce({ available: true, harness: "claude", sessionId: id, command: `claude --resume ${id}`, cwd: "projects/owner's work" });
  const clipboard = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText: clipboard }, configurable: true });

  const action = sidebarRowMenus.get("web.session.resume");
  expect(action?.resolve).toBeTypeOf("function");
  const signal = new AbortController().signal;
  await expect(action!.resolve!(context, signal)).resolves.toBe(false);
  await expect(action!.resolve!(context, signal)).resolves.toBe(true);
  expect(clipboard).not.toHaveBeenCalled();
  action!.run(context);
  await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith(
    String.raw`cd -- "$HOME"/'projects/owner'\''s work' && claude --resume ${id}`,
  ));
  expect(resumeApi.resume).toHaveBeenCalledTimes(3);
  expect(resumeApi.computer.mock.calls).toEqual([["build"], ["build"], ["build"]]);
  expect(resumeApi.resume).toHaveBeenNthCalledWith(1, { sessionRef: `terminal:${terminal}`, incarnation }, { signal });
});

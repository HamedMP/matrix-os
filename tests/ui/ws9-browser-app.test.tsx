// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BROWSER_TABS_MAX, fileBrowserPath, fileBrowserUrl, normalizeBrowserUrl, type BrowserTabsState } from "@matrix-os/contracts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { createGatewayFilesProvider } from "../../packages/ui/src/files";
import {
  BrowserApp,
  EMPTY_BROWSER_TABS,
  parseBrowserTabs,
  reduceBrowserTabs,
  type BrowserComputer,
} from "../../packages/ui/src/browser-app";

const id = (seed: number) => `bt_${seed.toString(16).padStart(24, "0")}`;

describe("WS-9 Browser tab store", () => {
  it("caps tabs at 50 and keeps the active one when the oldest gives way", () => {
    let state = EMPTY_BROWSER_TABS;
    for (let index = 0; index < 60; index += 1) {
      state = reduceBrowserTabs(state, { kind: "open", tabId: id(index), computerId: "computer:main", mode: "routed", url: "" });
    }
    expect(state.tabs).toHaveLength(BROWSER_TABS_MAX);
    expect(state.activeTabId).toBe(id(59));
    expect(state.tabs[0]?.tabId).toBe(id(10));
  });

  it("drops a persisted state that fails the schema instead of crashing", () => {
    expect(parseBrowserTabs({ version: 1, tabs: [{ tabId: "x" }], activeTabId: null, lastComputerId: null })).toEqual(EMPTY_BROWSER_TABS);
    expect(parseBrowserTabs(null)).toEqual(EMPTY_BROWSER_TABS);
    const valid: BrowserTabsState = { version: 1, tabs: [{ tabId: id(1), computerId: "computer:main", mode: "streamed", url: "" }], activeTabId: id(9), lastComputerId: null };
    expect(parseBrowserTabs(valid).activeTabId).toBe(id(1));
  });

  it("closing the active tab activates its neighbour", () => {
    let state = EMPTY_BROWSER_TABS;
    for (const seed of [1, 2, 3]) state = reduceBrowserTabs(state, { kind: "open", tabId: id(seed), computerId: "c", mode: "routed", url: "" });
    state = reduceBrowserTabs(state, { kind: "activate", tabId: id(2) });
    state = reduceBrowserTabs(state, { kind: "close", tabId: id(2) });
    expect(state.activeTabId).toBe(id(3));
  });

  // Codex r2 P1: a computer has one streamed browser, so a second streamed tab on it was
  // another label for the same view. Until the broker gives each tab its own page, one
  // streamed tab per computer: opening or moving to it selects the one that exists.
  it("keeps one streamed tab per computer: a new one selects the existing tab", () => {
    let state = reduceBrowserTabs(EMPTY_BROWSER_TABS, { kind: "open", tabId: id(1), computerId: "computer:main", mode: "streamed", url: "" });
    state = reduceBrowserTabs(state, { kind: "open", tabId: id(2), computerId: "computer:other", mode: "streamed", url: "" });
    state = reduceBrowserTabs(state, { kind: "open", tabId: id(3), computerId: "computer:main", mode: "streamed", url: "" });
    expect(state.tabs.map((tab) => tab.tabId)).toEqual([id(1), id(2)]);
    expect(state.activeTabId).toBe(id(1));
    expect(state.lastComputerId).toBe("computer:main");
  });

  it("moving a tab to a computer that already streams merges it into that tab", () => {
    let state = reduceBrowserTabs(EMPTY_BROWSER_TABS, { kind: "open", tabId: id(1), computerId: "computer:main", mode: "streamed", url: "" });
    state = reduceBrowserTabs(state, { kind: "open", tabId: id(2), computerId: "computer:other", mode: "streamed", url: "" });
    state = reduceBrowserTabs(state, { kind: "move", tabId: id(2), computerId: "computer:main", mode: "streamed" });
    expect(state.tabs.map((tab) => tab.tabId)).toEqual([id(1)]);
    expect(state.activeTabId).toBe(id(1));
  });

  it("still opens several routed tabs on one computer", () => {
    let state = EMPTY_BROWSER_TABS;
    for (const seed of [1, 2]) state = reduceBrowserTabs(state, { kind: "open", tabId: id(seed), computerId: "computer:main", mode: "routed", url: "" });
    expect(state.tabs).toHaveLength(2);
  });

  it("accepts only http(s) addresses", () => {
    expect(normalizeBrowserUrl("example.com")).toBe("https://example.com/");
    expect(normalizeBrowserUrl("http://localhost:5173/x")).toBe("http://localhost:5173/x");
    expect(normalizeBrowserUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeBrowserUrl("file:///etc/passwd")).toBeNull();
    expect(normalizeBrowserUrl("localhost:5173/x")).toBe("https://localhost:5173/x");
  });
});

describe("WS-9 Browser app on the web (streamed only)", () => {
  afterEach(cleanup);

  const main: BrowserComputer = { id: "computer:main", name: "Main computer", kind: "cloud", status: "online", streamed: true };
  const ssh: BrowserComputer = { id: "ssh:build", name: "build-server", kind: "ssh", status: "online", streamed: false };
  const offline: BrowserComputer = { id: "computer:spare", name: "Spare", kind: "cloud", status: "offline", streamed: true };

  it("opens a streamed tab on a computer with a browser runtime and says it is streamed", async () => {
    render(<BrowserApp platform="web" computers={[ssh, main]} renderStreamed={(computer, active) => <p data-active={active}>stream of {computer.name}</p>} />);
    expect(await screen.findByText("stream of Main computer")).toBeTruthy();
    expect(screen.getByRole("note").textContent).toContain("streamed from Main computer");
    expect(document.querySelector("[data-via-chip='streamed']")).toBeTruthy();
  });

  it("explains when the streamed browser isn't available on a computer, and disables offline ones with a reason", async () => {
    render(<BrowserApp platform="web" computers={[ssh, offline]} renderStreamed={() => <p>stream</p>} />);
    expect((await screen.findByRole("status")).textContent).toContain("Streamed browser isn't available on build-server");
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.getAttribute("aria-disabled"))).toEqual(["true", "true"]);
    expect(options[1]?.textContent).toContain("Spare is offline");
    expect(screen.queryByText("stream")).toBeNull();
  });

  it("keeps one stream per computer mounted, and ⌘T on a streaming computer selects its tab", async () => {
    let mounts = 0;
    function Stream() {
      React.useEffect(() => { mounts += 1; }, []);
      return <p>stream</p>;
    }
    render(<BrowserApp platform="web" computers={[main]} renderStreamed={() => <Stream />} />);
    await screen.findByText("stream");
    fireEvent.keyDown(screen.getByRole("region", { name: "Browser" }), { key: "t", metaKey: true });
    // The computer has one streamed browser: no second label for the same page.
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(mounts).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: /^Close / }));
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
  });

  it("opens each link another surface asks for once, in a new tab, and tells the host", async () => {
    const mac: BrowserComputer = { id: "local", name: "This Mac", kind: "this_mac", status: "online", streamed: false };
    const handled: number[] = [];
    const pages: string[] = [];
    const view = (request: { id: number; url: string } | null) => (
      <BrowserApp platform="electron" computers={[mac]} navigationRequest={request} onNavigationHandled={(requestId) => handled.push(requestId)}
        renderStreamed={() => null} renderPage={(tab) => { pages.push(tab.url); return <p>page {tab.url}</p>; }} />
    );
    const { rerender } = render(view({ id: 1, url: "https://matrix-os.com/help" }));
    expect(await screen.findByText("page https://matrix-os.com/help")).toBeTruthy();
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    rerender(view({ id: 1, url: "https://matrix-os.com/help" }));
    rerender(view({ id: 2, url: "localhost:5173" }));
    expect(await screen.findByText("page https://localhost:5173/")).toBeTruthy();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(handled).toEqual([1, 2]);
  });

  it("lets a web user move a healthy streamed tab to another computer", async () => {
    const build: BrowserComputer = { id: "computer:build", name: "Build", kind: "cloud", status: "online", streamed: true };
    render(<BrowserApp platform="web" computers={[main, build]} renderStreamed={(computer, active) => active ? <p>stream of {computer.name}</p> : null} />);
    expect(await screen.findByText("stream of Main computer")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change computer" }));
    fireEvent.click(screen.getAllByRole("option").find((option) => option.textContent?.includes("Build"))!.querySelector("button")!);
    expect(await screen.findByText("stream of Build")).toBeTruthy();
  });

  it("restores saved tabs and saves changes", async () => {
    const saved: BrowserTabsState[] = [];
    const persisted: BrowserTabsState = { version: 1, tabs: [{ tabId: id(5), computerId: "computer:main", mode: "streamed", url: "https://example.com/", title: "Example" }], activeTabId: id(5), lastComputerId: "computer:main" };
    render(<BrowserApp platform="web" computers={[main]} renderStreamed={() => null} persistence={{ load: () => persisted, save: (state) => saved.push(state) }} />);
    expect(await screen.findByRole("tab", { name: /Example/ })).toBeTruthy();
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(saved.at(-1)?.tabs[0]?.tabId).toBe(id(5));
  });
});

describe("WS-9 Browser app on Electron (routed)", () => {
  afterEach(cleanup);
  const main: BrowserComputer = { id: "computer:main", name: "Main computer", kind: "cloud", status: "online", streamed: true };
  const mac: BrowserComputer = { id: "local", name: "This Mac", kind: "this_mac", status: "online", streamed: false };

  it("reloads the shown page with Reload, without remounting it (Codex r2 P2)", async () => {
    const reloads: number[] = [];
    let mounts = 0;
    function Page({ reload }: { reload: number }) {
      React.useEffect(() => { mounts += 1; }, []);
      reloads.push(reload);
      return <p>page</p>;
    }
    render(<BrowserApp platform="electron" computers={[main]} renderStreamed={() => null}
      renderPage={(_tab, _computer, _active, reload) => <Page reload={reload} />} />);
    const input = await screen.findByRole("textbox", { name: "Search or enter address" });
    fireEvent.change(input, { target: { value: "localhost:5173" } });
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByText("page")).toBeTruthy();
    expect(reloads.at(-1)).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reloads.at(-1)).toBe(1);
    expect(mounts).toBe(1);
  });

  it("says when a routed tab's route is lost, with Retry and Open via This Mac (Codex r2 P1)", async () => {
    const mac: BrowserComputer = { id: "local", name: "This Mac", kind: "this_mac", status: "online", streamed: false };
    const pages: string[] = [];
    let route: "connected" | "reconnecting" | "lost" = "connected";
    const view = () => (
      <BrowserApp platform="electron" computers={[main, mac]} renderStreamed={() => null} routeState={() => route}
        renderPage={(tab, computer, _active, reload) => { pages.push(`${tab.mode}:${computer?.name}:${reload}`); return <p>page</p>; }} />
    );
    const { rerender } = render(view());
    const input = await screen.findByRole("textbox", { name: "Search or enter address" });
    fireEvent.change(input, { target: { value: "localhost:5173" } });
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByText("page")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    route = "reconnecting"; rerender(view());
    expect(screen.getByRole("alert").textContent).toContain("Reconnecting to Main computer");
    route = "lost"; rerender(view());
    expect(screen.getByRole("alert").textContent).toContain("The route to Main computer was lost");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(pages.at(-1)).toBe("routed:Main computer:1");
    fireEvent.click(screen.getByRole("button", { name: "Open via This Mac" }));
    await waitFor(() => expect(pages.at(-1)?.startsWith("this_mac:This Mac:")).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("tells the host about a tab the 50-tab cap pushed out, so its page and route are released (Codex r3 P1)", async () => {
    const tabs = Array.from({ length: BROWSER_TABS_MAX }, (_, index) => ({ tabId: id(index + 1), computerId: "computer:main", mode: "routed" as const, url: `https://example.com/${index}` }));
    const persisted: BrowserTabsState = { version: 1, tabs, activeTabId: id(BROWSER_TABS_MAX), lastComputerId: "computer:main" };
    const closed: string[] = [];
    render(<BrowserApp platform="electron" computers={[main]} persistence={{ load: () => persisted, save: () => {} }}
      renderStreamed={() => null} renderPage={() => <p>page</p>} onTabClosed={(tabId) => closed.push(tabId)} />);
    await screen.findAllByRole("tab");
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await waitFor(() => expect(closed).toEqual([id(1)]));
  });

  it("disables Reload where the host shows no page (Codex r2 P2)", async () => {
    render(<BrowserApp platform="electron" computers={[main]} renderStreamed={() => null} />);
    const input = await screen.findByRole("textbox", { name: "Search or enter address" });
    fireEvent.change(input, { target: { value: "localhost:5173" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect((screen.getByRole("button", { name: "Reload" }) as HTMLButtonElement).disabled).toBe(true));
  });

  it("opens a new tab on the routing computer, then routes the typed address through it", async () => {
    const pages: string[] = [];
    render(<BrowserApp platform="electron" computers={[main, mac]} renderStreamed={() => null}
      renderPage={(tab, computer) => { pages.push(`${tab.mode}:${computer?.name}:${tab.url}`); return <p>page</p>; }} />);
    const input = await screen.findByRole("textbox", { name: "Search or enter address" });
    fireEvent.change(input, { target: { value: "localhost:5173/recipes" } });
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByText("page")).toBeTruthy();
    expect(pages.at(-1)).toBe("routed:Main computer:https://localhost:5173/recipes");
    expect(document.querySelector("[data-via-chip='routed']")?.textContent).toContain("via Main computer");
    const address = screen.getByRole("textbox", { name: "Address" });
    fireEvent.change(address, { target: { value: "http://10.0.0.5:3000" } });
    fireEvent.submit(address.closest("form")!);
    await waitFor(() => expect(pages.at(-1)).toBe("routed:Main computer:http://10.0.0.5:3000/"));
  });

  it("opens This Mac tabs directly and explains an offline routing computer without loading", async () => {
    const pages: string[] = [];
    const persisted: BrowserTabsState = {
      version: 1,
      tabs: [
        { tabId: id(1), computerId: "computer:spare", mode: "routed", url: "https://example.com/" },
        { tabId: id(2), computerId: "local", mode: "this_mac", url: "https://example.org/" },
      ],
      activeTabId: id(1),
      lastComputerId: "local",
    };
    render(<BrowserApp platform="electron" persistence={{ load: () => persisted, save: () => {} }}
      computers={[{ ...main, id: "computer:spare", name: "Spare", status: "offline" }, mac]} renderStreamed={() => null}
      renderPage={(tab) => { pages.push(tab.url); return <p>page</p>; }} />);
    expect((await screen.findAllByText("Spare is offline")).length).toBeGreaterThan(0);
    expect(screen.getByText("Matrix never sends this tab through another network on its own.")).toBeTruthy();
    expect(pages).toEqual([]);
    fireEvent.click(screen.getAllByRole("tab")[1]!);
    await waitFor(() => expect(pages).toEqual(["https://example.org/"]));
  });
});

describe("WS-9 C3 file:// on the routing computer", () => {
  let home: string;
  afterEach(() => { cleanup(); rmSync(home, { recursive: true, force: true }); });

  it("reads only file:// addresses, home-relative with ~", () => {
    home = mkdtempSync(join(tmpdir(), "ws9-fileurl-"));
    expect(fileBrowserPath("file://~/docs/")).toBe("docs");
    expect(fileBrowserPath("file:///etc/shadow")).toBe("/etc/shadow");
    expect(fileBrowserPath("file://~")).toBe("");
    expect(fileBrowserPath("https://example.com")).toBeNull();
    expect(fileBrowserPath("file://host/share")).toBeNull();
    for (const name of ["docs/100%.txt", "docs/report%20final.txt", "/home/matrix/a b.md"]) expect(fileBrowserPath(fileBrowserUrl(name))).toBe(name);
  });

  it("lists a folder and previews a file from the computer's Files API, and refuses paths outside the home", async () => {
    home = mkdtempSync(join(tmpdir(), "ws9-fileview-"));
    mkdirSync(join(home, "docs"));
    writeFileSync(join(home, "docs", "notes.md"), "# Routed notes");
    const app = new Hono();
    registerFileRoutes(app, { homePath: home });
    const provider = createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      return app.request(`${url.pathname}${url.search}`, { method: init?.method, headers: init?.headers });
    }) as typeof fetch);
    const build: BrowserComputer = { id: "computer:build", name: "Build", kind: "cloud", status: "online", streamed: false };
    const pages: string[] = [];
    render(<BrowserApp platform="electron" computers={[build]} filesFor={() => provider}
      renderStreamed={() => null} renderPage={(tab) => { pages.push(tab.url); return <p>page</p>; }} />);
    const address = await screen.findByRole("textbox", { name: "Search or enter address" });
    fireEvent.change(address, { target: { value: "file://~/docs" } });
    fireEvent.submit(address.closest("form")!);
    const listed = await screen.findByRole("list", { name: "Files in docs" });
    fireEvent.click(listed.querySelector("[data-file-address='docs/notes.md']")!);
    expect(await screen.findByText("# Routed notes")).toBeTruthy();
    const bar = screen.getByRole("textbox", { name: "Address" });
    fireEvent.change(bar, { target: { value: "file:///etc/shadow" } });
    fireEvent.submit(bar.closest("form")!);
    expect(await screen.findByText("Can't open this path on Build")).toBeTruthy();
    // file:// never reaches the page view (which would read the Mac's disk).
    expect(pages.some((url) => url.startsWith("file:"))).toBe(false);
  });

  it("explains that file:// on This Mac isn't shown here", async () => {
    home = mkdtempSync(join(tmpdir(), "ws9-filemac-"));
    const mac: BrowserComputer = { id: "local", name: "This Mac", kind: "this_mac", status: "online", streamed: false };
    render(<BrowserApp platform="electron" computers={[mac]} renderStreamed={() => null} renderPage={() => <p>page</p>} />);
    const address = await screen.findByRole("textbox", { name: "Search or enter address" });
    fireEvent.change(address, { target: { value: "file:///Users/me" } });
    fireEvent.submit(address.closest("form")!);
    expect(await screen.findByText("file:// works on your Matrix computers")).toBeTruthy();
  });
});

describe("WS-9 C3 network panel", () => {
  afterEach(cleanup);
  it("shows a routed tab's requests via its computer and opens DevTools for that page", async () => {
    const build: BrowserComputer = { id: "computer:build", name: "Build", kind: "cloud", status: "online", streamed: false };
    const opened: string[] = [];
    const tools = {
      networkLog: async () => [{ at: 1, method: "GET", url: "http://localhost:5173/app.js", status: 200, via: "build" }],
      openDevTools: (_computer: BrowserComputer, url: string) => { opened.push(url); },
    };
    render(<BrowserApp platform="electron" computers={[build]} routedTools={tools} renderStreamed={() => null} renderPage={() => <p>page</p>} />);
    const address = await screen.findByRole("textbox", { name: "Search or enter address" });
    fireEvent.change(address, { target: { value: "localhost:5173" } });
    fireEvent.submit(address.closest("form")!);
    fireEvent.click(await screen.findByRole("button", { name: "Network" }));
    const panel = await screen.findByRole("region", { name: "Network" });
    expect(await within(panel).findByText("http://localhost:5173/app.js")).toBeTruthy();
    expect(within(panel).getAllByText("via Build").length).toBeGreaterThan(0);
    fireEvent.click(within(panel).getByRole("button", { name: "Open full DevTools" }));
    expect(opened).toEqual(["https://localhost:5173/"]);
  });
});

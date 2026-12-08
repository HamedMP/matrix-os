// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BROWSER_TABS_MAX, normalizeBrowserUrl, type BrowserTabsState } from "@matrix-os/contracts";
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
      state = reduceBrowserTabs(state, { kind: "open", tabId: id(index), computerId: "computer:main", mode: "streamed", url: "" });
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

  it("accepts only http(s) addresses", () => {
    expect(normalizeBrowserUrl("example.com")).toBe("https://example.com/");
    expect(normalizeBrowserUrl("http://localhost:5173/x")).toBe("http://localhost:5173/x");
    expect(normalizeBrowserUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeBrowserUrl("file:///etc/passwd")).toBeNull();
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

  it("keeps one stream per computer mounted across tabs, and ⌘T / close manage tabs", async () => {
    let mounts = 0;
    function Stream() {
      React.useEffect(() => { mounts += 1; }, []);
      return <p>stream</p>;
    }
    render(<BrowserApp platform="web" computers={[main]} renderStreamed={() => <Stream />} />);
    await screen.findByText("stream");
    fireEvent.keyDown(screen.getByRole("region", { name: "Browser" }), { key: "t", metaKey: true });
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    fireEvent.click(screen.getAllByRole("tab")[0]!);
    expect(mounts).toBe(1);
    fireEvent.click(screen.getAllByRole("button", { name: /^Close / })[0]!);
    expect(screen.getAllByRole("tab")).toHaveLength(1);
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

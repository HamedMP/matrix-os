// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserApp, type BrowserAppProps, type BrowserComputer } from "../../packages/ui/src/browser-app/BrowserApp";

/**
 * Figma 83.2 `3245:202637`: a remote agent drives a tab on This computer. The tab says who is driving, the
 * page is outlined while it does, its current step shows on the page, and you can take over or stop it.
 */
const mac: BrowserComputer = { id: "mac", name: "This computer", kind: "this_mac", status: "online", streamed: false };

function renderMacTab(props: Partial<BrowserAppProps> = {}) {
  return render(
    <BrowserApp computers={[mac]} platform="electron" renderStreamed={() => null}
      renderPage={(tab) => <div data-testid="page">{tab.url}</div>} initialUrl="http://localhost:5173/" {...props} />,
  );
}

afterEach(cleanup);

describe("remote agent on a This computer tab (Figma 83.2)", () => {
  it("names the driving agent, outlines the page and shows its current step", () => {
    renderMacTab({ localAgentFor: () => ({ agentName: "site-redesign", step: "clicking “Menu”" }), onTakeOverLocal: vi.fn(), onStopLocal: vi.fn() });

    const banner = screen.getByRole("region", { name: "site-redesign driving this tab" });
    expect(within(banner).getByRole("button", { name: "Take over" })).toBeTruthy();
    expect(within(banner).getByRole("button", { name: "Stop" })).toBeTruthy();
    const frame = screen.getByTestId("page").closest("[data-agent-driven]") as HTMLElement;
    expect(frame.getAttribute("data-agent-driven")).toBe("site-redesign");
    expect(screen.getByRole("status", { name: "Agent step" }).textContent).toBe("site-redesign · clicking “Menu”");
  });

  it("takes over or stops the agent from the banner", () => {
    const onTakeOverLocal = vi.fn();
    const onStopLocal = vi.fn();
    renderMacTab({ localAgentFor: () => ({ agentName: "site-redesign" }), onTakeOverLocal, onStopLocal });

    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onTakeOverLocal).toHaveBeenCalledWith(expect.objectContaining({ url: "http://localhost:5173/" }));
    expect(onStopLocal).toHaveBeenCalledWith(expect.objectContaining({ url: "http://localhost:5173/" }));
  });

  it("shows nothing extra when no agent drives the tab", () => {
    renderMacTab({ localAgentFor: () => null });
    expect(screen.queryByRole("region", { name: /driving this tab/ })).toBeNull();
    expect(document.querySelector("[data-agent-driven]")).toBeNull();
  });
});

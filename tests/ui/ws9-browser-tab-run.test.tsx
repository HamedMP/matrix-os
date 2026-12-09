// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserApp, type BrowserComputer } from "../../packages/ui/src/browser-app";
import { createBrowserRunsFixtureClient } from "../../packages/ui/src/browser-runs";

/**
 * Section 84.4 / Figma 20.3: when an agent's browser run drives this computer's window, the Browser tab
 * shows section 84's wide ControlBar above the page and its step column beside it, instead of WS-9's
 * fallback banner, and the bar's actions go to the host.
 */
const now = () => new Date("2026-12-09T10:00:00.000Z");
const main: BrowserComputer = { id: "computer:primary", name: "Main computer", kind: "cloud", status: "online", streamed: true };

async function anyRun(state?: string) {
  const client = createBrowserRunsFixtureClient({ now });
  const { runs } = await client.list({ limit: 100 });
  const run = runs.find((candidate) => !state || candidate.state === state) ?? runs[0]!;
  return { client, run };
}

afterEach(cleanup);

describe("Browser tab with a section-84 browser run", () => {
  it("shows the wide control bar and the steps column for the computer's run", async () => {
    const { client, run } = await anyRun("browsing");
    render(<BrowserApp platform="web" computers={[main]} renderStreamed={() => <p>stream</p>}
      browserRunFor={() => ({ run, client })} />);

    const bar = screen.getByTestId("browser-control-bar");
    expect(bar.getAttribute("role")).toBe("toolbar");
    expect(screen.getByRole("complementary", { name: "Agent steps" })).toBeTruthy();
    // Section 84 replaces the fallback banner, so there is one control strip.
    expect(document.querySelector("[data-agent-tab]")).toBeNull();
    // The steps column sits right of the page.
    expect(screen.getByText("stream").compareDocumentPosition(screen.getByRole("complementary", { name: "Agent steps" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("hands the bar's actions to the host", async () => {
    const { client, run } = await anyRun("browsing");
    const onAction = vi.fn();
    render(<BrowserApp platform="web" computers={[main]} renderStreamed={() => <p>stream</p>}
      browserRunFor={() => ({ run, client, onAction })} />);

    const take = await screen.findByRole("button", { name: /Take control/ });
    fireEvent.click(take);
    await waitFor(() => expect(onAction).toHaveBeenCalledWith(expect.any(String), run));
  });

  it("keeps WS-9's fallback when the computer has no run", () => {
    render(<BrowserApp platform="web" computers={[main]} renderStreamed={() => <p>stream</p>} browserRunFor={() => null} />);
    expect(screen.queryByTestId("browser-control-bar")).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Agent steps" })).toBeNull();
  });
});

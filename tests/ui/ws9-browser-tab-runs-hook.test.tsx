// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserRunsClient } from "@matrix-os/client";
import { useBrowserTabRuns } from "../../packages/ui/src/browser-app/use-browser-tab-runs";
import { createBrowserRunsFixtureClient } from "../../packages/ui/src/browser-runs";

/**
 * Section 84 host wiring: the Browser asks which run drives each computer's window. Only runs that hold a
 * window (browsing, waiting for approval, handed off, owner control) count; queued and finished runs don't.
 */
const now = () => new Date("2026-12-09T10:00:00.000Z");

function Probe({ client, computerId }: { client: BrowserRunsClient; computerId: string }) {
  const runs = useBrowserTabRuns(client, 0);
  const found = runs.runFor(computerId);
  return <p data-testid="probe">{found ? `${found.run.computerId}:${found.run.state}` : "none"}</p>;
}

afterEach(cleanup);

describe("bound browser-runs client", () => {
  it("is null until a host binds a gateway client, so the Browser never shows fixture runs", async () => {
    const { bindBrowserRunsClient, boundBrowserRunsClient } = await import("../../packages/ui/src/browser-runs/default-client");
    expect(boundBrowserRunsClient()).toBeNull();
    const gateway = createBrowserRunsFixtureClient({ now });
    const unbind = bindBrowserRunsClient(gateway);
    expect(boundBrowserRunsClient()).toBe(gateway);
    unbind();
    expect(boundBrowserRunsClient()).toBeNull();
  });
});

describe("useBrowserTabRuns", () => {
  it("finds the run that holds the computer's window", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const { runs } = await client.list({ limit: 100 });
    const holding = runs.find((run) => ["browsing", "owner_control", "waiting_approval", "handoff"].includes(run.state))!;
    render(<Probe client={client} computerId={holding.computerId} />);

    await waitFor(() => expect(screen.getByTestId("probe").textContent).toMatch(new RegExp(`^${holding.computerId}:(browsing|owner_control|waiting_approval|handoff)$`)));
  });

  it("on a single-computer host, finds this gateway's run whatever its computer id (runFor(null))", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    function AnyRun() {
      const runs = useBrowserTabRuns(client, 0);
      return <p data-testid="probe">{runs.runFor(null) ? "run" : "none"}</p>;
    }
    render(<AnyRun />);
    await waitFor(() => expect(screen.getByTestId("probe").textContent).toBe("run"));
  });

  it("finds nothing for a computer whose runs are only queued or finished", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    render(<Probe client={client} computerId="computer:nowhere" />);
    await waitFor(() => expect(screen.getByTestId("probe").textContent).toBe("none"));
  });

  it("finds nothing and polls nothing without a bound client", () => {
    function Unbound() {
      const runs = useBrowserTabRuns(null, 0);
      return <p data-testid="probe">{runs.runFor("computer:main") ? "run" : "none"}</p>;
    }
    render(<Unbound />);
    expect(screen.getByTestId("probe").textContent).toBe("none");
  });

  it("finds nothing when the client is unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = { list: vi.fn(async () => { throw new Error("unavailable"); }) } as unknown as BrowserRunsClient;
    render(<Probe client={client} computerId="computer:main" />);
    await waitFor(() => expect(client.list).toHaveBeenCalled());
    expect(screen.getByTestId("probe").textContent).toBe("none");
    warn.mockRestore();
  });
});

// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SetupImportClient } from "@matrix-os/client";
import { BringYourSetupView, createSetupImportFixtureClient } from "../../../packages/ui/src/setup-import/index.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function toImport(client: SetupImportClient) {
  render(<BringYourSetupView client={client} computerId="local" />);
  fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
  fireEvent.click(await screen.findByRole("button", { name: "Import" }));
  await screen.findByTestId("import-progress");
}

describe("Bring your setup recovery (UI re-review P2-8, N1)", () => {
  // Fault: one failed progress read freezes the bar for good.
  it("retries a failed progress read with backoff, says it is reconnecting, and recovers", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = createSetupImportFixtureClient({ stepsToFinish: 50 });
    const get = client.runs.get;
    let failures = 2;
    client.runs.get = vi.fn(async (input, options) => {
      if (failures > 0) { failures -= 1; throw new Error("unavailable"); }
      return get(input, options);
    });
    await toImport(client);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_600); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    expect(screen.getByText("Reconnecting…")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_600); });
    await waitFor(() => expect(screen.queryByText("Reconnecting…")).toBeNull());
    const calls = (client.runs.get as ReturnType<typeof vi.fn>).mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(1_600); });
    expect((client.runs.get as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(calls);
  });

  // Fault: Pause after a missed progress read sends a stale revision and fails with "conflict".
  it("reads the latest revision before Pause or Cancel", async () => {
    const client = createSetupImportFixtureClient({ stepsToFinish: 50 });
    const control = vi.spyOn(client.runs, "control");
    await toImport(client);
    const shown = Number((await client.runs.get({ runId: "run-1" })).revision);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(control).toHaveBeenCalled());
    expect(control.mock.calls[0]![0].baseRevision).toBeGreaterThan(shown);
    expect(await screen.findByText("Import cancelled")).toBeTruthy();
  });

});

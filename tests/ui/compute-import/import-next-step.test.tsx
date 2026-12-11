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

describe("Bring your setup next step (UI re-review N1)", () => {
  // Fault: a cancelled import, or a failed one with nothing imported, leaves no next step.
  it("offers Start again after a cancel, and Retry after a failure", async () => {
    const client = createSetupImportFixtureClient();
    await toImport(client);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start again" }));
    expect(await screen.findByRole("button", { name: "Preview" })).toBeTruthy();
    cleanup();

    const failing = createSetupImportFixtureClient();
    const apply = failing.runs.apply;
    failing.runs.apply = async (input, options) => {
      const run = await apply(input, options);
      return { ...run, status: "failed", items: run.items.map((item) => ({ ...item, status: "failed" as const })), counts: { ...run.counts, imported: 0, failed: run.items.length } };
    };
    const create = vi.spyOn(failing.runs, "create");
    await toImport(failing);
    expect(await screen.findByText("Import failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start again" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1]![0]).toEqual(create.mock.calls[0]![0]);
    expect(await screen.findByText("Review import")).toBeTruthy();
  });

  it("retries a partially imported selection through a fresh preview without applying it again", async () => {
    const client = createSetupImportFixtureClient();
    const originalApply = client.runs.apply;
    const apply = vi.spyOn(client.runs, "apply").mockImplementation(async (input, options) => {
      const run = await originalApply(input, options);
      return { ...run, status: "partial", counts: { ...run.counts, imported: 1, failed: 1 } };
    });
    const create = vi.spyOn(client.runs, "create");
    await toImport(client);
    expect(await screen.findByRole("progressbar", { name: "Import progress" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1]![0]).toEqual(create.mock.calls[0]![0]);
    expect(await screen.findByText("Review import")).toBeTruthy();
    expect(apply).toHaveBeenCalledTimes(1);
  });
});

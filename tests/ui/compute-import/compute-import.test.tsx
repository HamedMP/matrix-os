// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddComputerView, createComputeNodesFixtureClient, registerComputeOnboardingStudio } from "../../../packages/ui/src/compute-onboarding/index.js";
import { BringYourSetupView, createSetupImportFixtureClient, registerSetupImportStudio } from "../../../packages/ui/src/setup-import/index.js";
import { createActions, studioCommands, tabSurfaces, visibleEntries } from "../../../packages/ui/src/studio/registry/registries.js";
import { settingsPages } from "../../../packages/ui/src/settings/registry.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);

describe("Add a computer (87.1-87.4)", () => {
  it("rebuilds the install command from the chosen footprint and connection", async () => {
    render(<AddComputerView client={createComputeNodesFixtureClient({ now })} />);
    const command = await screen.findByTestId("install-command");
    expect(await within(command).findByText(/--join --pair K7M4-P9Q2$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Browser sidecar" }));
    expect(await within(command).findByText(/--browser$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Raspberry Pi/ }));
    expect(screen.getByRole("radio", { name: /Raspberry Pi/ }).getAttribute("aria-checked")).toBe("true");
  });

  // Fault: a lookalike code (O/0) is sent for approval, approving the wrong machine.
  it("only accepts a valid pairing code, then shows the fingerprint and readiness checks", async () => {
    render(<AddComputerView client={createComputeNodesFixtureClient({ now })} />);
    const pairing = await screen.findByTestId("pairing");
    const input = within(pairing).getByRole("textbox", { name: "Pairing code" });
    fireEvent.change(input, { target: { value: "K7M0-P9Q2" } });
    expect((within(pairing).getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "k7m4-p9q2" } });
    fireEvent.click(within(pairing).getByRole("button", { name: "Continue" }));
    const approval = await within(pairing).findByTestId("pairing-approval");
    expect(within(approval).getByText(/SHA256:/)).toBeTruthy();
    fireEvent.click(within(approval).getByRole("button", { name: "Approve" }));
    expect(await within(pairing).findByText("Terminal engine running")).toBeTruthy();
  });

  it("lists computers with a fix card for a sleeping one, and an empty state with none", async () => {
    render(<AddComputerView client={createComputeNodesFixtureClient({ now })} />);
    expect((await screen.findAllByTestId("compute-node")).length).toBe(2);
    expect(screen.getByText("matrix node power --keep-awake-ac on")).toBeTruthy();
    cleanup();
    render(<AddComputerView client={createComputeNodesFixtureClient({ scenario: "empty" })} />);
    expect(await screen.findByText("No computers yet")).toBeTruthy();
  });
});

describe("Bring your setup (87.5-87.8)", () => {
  it("detects tools, previews with a conflict and rejected rule, imports, undoes and shows the report", async () => {
    const client = createSetupImportFixtureClient({ now });
    const apply = vi.spyOn(client.runs, "apply");
    render(<BringYourSetupView client={client} computerId="local" />);
    expect((await screen.findAllByTestId("detected-tool")).length).toBe(7);
    expect(screen.getByText("5 tools · 2,066 sessions · 23 skills · 6 MCPs")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    const preview = await screen.findByTestId("import-preview");
    expect(within(preview).getByText("Grants root; never imported")).toBeTruthy();
    // Keychain hand-off is opt-in: off until the owner turns it on.
    expect(within(preview).getByRole("switch", { name: /Keychain/ }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(within(preview).getByRole("button", { name: "Import" }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith(expect.objectContaining({ vaultHandoff: false })));
    const progress = await screen.findByTestId("import-progress");
    expect(within(progress).getByText("Imported 3, skipped 1, failed 1")).toBeTruthy();
    fireEvent.click(within(progress).getAllByRole("button", { name: "Undo" })[0]!);
    expect(await within(progress).findByText("Imported 2, skipped 1, failed 1")).toBeTruthy();
    expect(await screen.findByText("2,192")).toBeTruthy();
  });

  it("shows the empty scan and the scan error", async () => {
    render(<BringYourSetupView client={createSetupImportFixtureClient({ scenario: "empty" })} computerId="local" />);
    expect(await screen.findByText("No tools found")).toBeTruthy();
    cleanup();
    render(<BringYourSetupView client={createSetupImportFixtureClient({ scenario: "error" })} computerId="local" />);
    expect(await screen.findByText("Scan unavailable")).toBeTruthy();
  });
});

describe("registrations", () => {
  it("registers both surfaces, commands, the New… entry and Settings pages behind their own flags", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    const undo = [registerComputeOnboardingStudio(host), registerSetupImportStudio(host)];
    createActions.get("add-computer")!.run();
    studioCommands.get("setup-import.open")!.run();
    expect(host.openTab.mock.calls.map(([ref]) => ref.path)).toEqual(["__add-computer__", "__setup-import__"]);
    expect(settingsPages.get("add-computer")?.flag).toBe("studio_v2_compute_nodes");
    expect(settingsPages.get("bring-your-setup")?.flag).toBe("studio_v2_setup_import");
    const visible = visibleEntries(tabSurfaces.list(), (flag) => flag === "studio_v2_compute_nodes").map((s) => s.id);
    expect(visible).toContain("builtin:__add-computer__");
    expect(visible).not.toContain("builtin:__setup-import__");
    for (const remove of undo) remove();
  });
});

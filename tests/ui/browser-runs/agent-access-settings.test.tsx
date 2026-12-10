// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  AgentAccessSettings, computerAccessLine, createBrowserRunsFixtureClient, groupCapacityLine, preapprovalLine,
} from "../../../packages/ui/src/browser-runs/index.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);

describe("Settings › Browser › Agent access (84.16)", () => {
  it("lists every computer with its windows, queue and switch", async () => {
    render(<AgentAccessSettings client={createBrowserRunsFixtureClient({ now })} />);
    expect(await screen.findByText("Agents may use the browser on")).toBeTruthy();
    expect(screen.getByText("Starter · 2/2 windows · 1 queued")).toBeTruthy();
    expect(screen.getByText("Builder · 1/4 windows")).toBeTruthy();
    expect(screen.getByText("Ledger's own computer · 2 windows")).toBeTruthy();
    expect(screen.getByText("Your machine (8 GB) · 1 window · offline")).toBeTruthy();
    const laptop = screen.getByRole("switch", { name: "Agents can use the browser on old-laptop" });
    expect(laptop.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(laptop);
    await waitFor(() => expect(screen.getByRole("switch", { name: "Agents can use the browser on old-laptop" }).getAttribute("aria-checked")).toBe("true"));
  });

  it("sets one approval mode for all computers, and revokes a routine's pre-approvals", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    render(<AgentAccessSettings client={client} />);
    const modes = await screen.findByRole("tablist", { name: "When agents ask you" });
    expect(within(modes).getByRole("tab", { name: "Before risky steps" }).getAttribute("aria-selected")).toBe("true");
    const every = within(modes).getByRole("tab", { name: "Before every action" });
    fireEvent.mouseDown(every);
    fireEvent.click(every);
    await waitFor(async () => expect((await client.agentAccess.list()).computers.every((row) => row.mode === "every_action")).toBe(true));
    expect(await screen.findByText("Submit forms on web.dev · Download from vercel.com")).toBeTruthy();
    const row = screen.getByText("Pixel · Weekly Lighthouse").parentElement!;
    fireEvent.click(within(row).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(screen.queryByText("Pixel · Weekly Lighthouse")).toBeNull());
    expect(screen.getByText("Ledger · Monthly expenses")).toBeTruthy();
  });

  // Fault: a failed write flips the switch anyway, so the owner believes agents are blocked.
  it("keeps the saved state and says so when a write fails", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const failing = { ...client, agentAccess: { ...client.agentAccess, set: async () => { throw new Error("conflict"); } } };
    render(<AgentAccessSettings client={failing} />);
    fireEvent.click(await screen.findByRole("switch", { name: "Agents can use the browser on build-server" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't save. Nothing changed.");
    expect(screen.getByRole("switch", { name: "Agents can use the browser on build-server" }).getAttribute("aria-checked")).toBe("true");
  });

  it("states the egress rules in plain words and handles no computers", async () => {
    render(<AgentAccessSettings client={createBrowserRunsFixtureClient({ scenario: "empty" })} />);
    expect(await screen.findByText("No computers yet")).toBeTruthy();
    expect(screen.getByText("Blocks private networks, local services, non-web ports · 50 conn/s.")).toBeTruthy();
    expect(screen.getByText("No routine is pre-approved.")).toBeTruthy();
  });

  it("formats access and pre-approval lines without inferring billing plans from windowCap", () => {
    expect(computerAccessLine({ computerId: "c", state: "unset", mode: "risky", windowsInUse: 0, windowCap: 2, signedInSites: [], revision: 0 })).toBe("2 windows · not asked yet");
    // Fault: guessing billing plan names (Free/Starter/Builder) from windowCap mislabels a Builder computer capped at 2.
    expect(computerAccessLine({ computerId: "c1", computerKind: "cloud", state: "allowed", mode: "risky", windowsInUse: 1, windowCap: 2, signedInSites: [], revision: 1 })).toBe("Cloud · 1/2 windows");
    expect(computerAccessLine({ computerId: "c2", computerKind: "cloud", state: "allowed", mode: "risky", windowsInUse: 5, windowCap: 5, queued: 1, signedInSites: [], revision: 1 })).toBe("Cloud · 5/5 windows · 1 queued");
    expect(computerAccessLine({ computerId: "c3", computerKind: "cloud", state: "allowed", mode: "risky", windowsInUse: 0, windowCap: 1, signedInSites: [], revision: 1 })).toBe("Cloud · 1 window");
    // Explicit plan or machine labels pass through unchanged regardless of windowCap.
    expect(computerAccessLine({ computerId: "c4", computerKind: "Builder", state: "allowed", mode: "risky", windowsInUse: 1, windowCap: 2, signedInSites: [], revision: 1 })).toBe("Builder · 1/2 windows");
    expect(groupCapacityLine(
      { computerId: "c2", computerName: "Main computer", live: [], queued: [] },
      { computerId: "c2", computerKind: "cloud", state: "allowed", mode: "risky", windowsInUse: 5, windowCap: 5, signedInSites: [], revision: 1 },
    )).toBe("5 of 5 browser windows · Cloud");
    expect(preapprovalLine({ rabbitId: "r", routineId: "t", rabbitName: "R", routineName: "T", items: [
      { id: "p", rabbitId: "r", routineId: "t", routineRevision: 1, origin: "united.com", actionClass: "purchase", maxAmountMinor: 50000, currency: "USD", createdAt: now().toISOString(), revokedAt: null },
    ] })).toBe("Buy on united.com up to $500.00");
  });

  // Fault: native <details> disclosure renders browser ▶ instead of the library collapsible "Details" trigger.
  it("uses Radix collapsible disclosures instead of native <details> elements", async () => {
    const { container } = render(<AgentAccessSettings client={createBrowserRunsFixtureClient({ now })} />);
    expect(await screen.findByText("When agents ask you")).toBeTruthy();
    expect(container.querySelectorAll("details")).toHaveLength(0);
    expect(container.querySelectorAll("summary")).toHaveLength(0);
    const triggers = screen.getAllByRole("button", { name: "Details" });
    expect(triggers).toHaveLength(2);
    expect(triggers[0]!.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/Risky steps are sign-ins/)).toBeNull();
    fireEvent.click(triggers[0]!);
    expect(triggers[0]!.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Risky steps are sign-ins/)).toBeTruthy();
    fireEvent.click(triggers[1]!);
    expect(triggers[1]!.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Only http and https/)).toBeTruthy();
  });
});

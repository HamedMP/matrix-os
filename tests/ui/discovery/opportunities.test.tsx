// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DiscoverApp } from "../../../packages/ui/src/discovery/DiscoverApp.js";
import { createDiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, staticGate } from "../../gateway/discovery/helpers.js";

describe("Opportunities and idea detail (78.19, 78.20)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;

  function client() {
    const app = new Hono().route("/api/discovery", runtime.routes);
    return createDiscoveryClient({ baseUrl: "http://g.test", headers: () => ({ "x-test-actor": "admin" }), fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init))) as typeof fetch });
  }

  beforeEach(async () => {
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0 });
    await runtime.programmes!.create("owner_1", { title: "Finance ops", teams: ["Finance", "Sales"], weeks: 6 });
  });
  afterEach(async () => { cleanup(); await runtime.close(); await handle.destroy(); });

  it("adds an idea, shows it on the matrix and ranked list, and makes it a project", async () => {
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Opportunities/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Add an idea" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByPlaceholderText("Supplier invoice coding"), { target: { value: "Supplier invoice coding" } });
    fireEvent.change(within(dialog).getByLabelText("Impact"), { target: { value: "3" } });
    fireEvent.change(within(dialog).getByLabelText("Effort"), { target: { value: "1" } });
    fireEvent.change(within(dialog).getByLabelText("Hours saved per week"), { target: { value: "26" } });
    fireEvent.change(within(dialog).getByLabelText("Value per year"), { target: { value: "48000" } });
    fireEvent.change(within(dialog).getByLabelText("Setup cost"), { target: { value: "8000" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add idea" }));

    expect(await screen.findByRole("heading", { name: "Supplier invoice coding" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Supplier invoice coding: score 5\.0, quick win/ })).toBeTruthy();
    expect(screen.getByText("2 months")).toBeTruthy();
    expect(screen.getByText(/Low · interviews only/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Make a project" }));
    expect(await screen.findByText("Project", { selector: ".mdisc-pill" })).toBeTruthy();
  });

  it("asks for a reason before declining", async () => {
    render(<DiscoverApp client={client()} pollMs={60_000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Opportunities/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Add an idea" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByPlaceholderText("Supplier invoice coding"), { target: { value: "Quote follow-ups" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add idea" }));
    fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
    const form = screen.getByLabelText("Why decline?").closest("form")!;
    expect((within(form).getByRole("button", { name: "Decline" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Why decline?"), { target: { value: "Not now" } });
    fireEvent.click(within(form).getByRole("button", { name: "Decline" }));
    expect(await screen.findByText("Declined: Not now")).toBeTruthy();
  });
});

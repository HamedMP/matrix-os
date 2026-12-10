// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CompanyBrainSample } from "../../../packages/ui/src/brain/company/CompanyBrainSample.js";

HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
HTMLDialogElement.prototype.close ??= function () { this.open = false; };

afterEach(cleanup);
it("lets the owner acknowledge the stale Pricing FAQ once in the sample workspace", () => {
  render(<CompanyBrainSample page="company-home" onOpen={vi.fn()} />);
  const faq = screen.getByRole("region", { name: "Pricing FAQ" });
  fireEvent.click(within(faq).getByRole("button", { name: "Nudge owner" }));
  expect(within(faq).getByRole("button", { name: "Nudged" })).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("Sample nudge recorded for Theo Ruiz.");
});

it("shows sample tool health and keeps a simulated reconnect inside the sample", () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network call"));
  try {
    render(<CompanyBrainSample page="company-health" onOpen={vi.fn()} />);
    const drive = screen.getByRole("row", { name: /Google Drive/ });
    expect(drive).toHaveTextContent("Paused");
    fireEvent.click(within(drive).getByRole("button", { name: "Reconnect" }));
    expect(drive).toHaveTextContent("Healthy");
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); }
});

it("shows only openable citations in the refusal example", () => {
  render(<CompanyBrainSample page="company-ask" onOpen={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /staff designer/i }));
  expect(screen.getByRole("heading", { name: "I can’t show you this" })).toBeVisible();
  expect(screen.getByRole("button", { name: /Careers.*Staff Designer/ })).toBeVisible();
  expect(screen.queryByRole("button", { name: /salary band document/i })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Request access from Priya Nair" }));
  const preview = screen.getByRole("region", { name: "Sample request to Priya Nair" });
  expect(preview).toHaveTextContent("Staff Designer");
  expect(preview).not.toHaveTextContent("Refund policy");
});

it("previews the sample answer and its three accessible citations for the support channel", () => {
  render(<CompanyBrainSample page="company-ask" onOpen={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Share to #support" }));
  const preview = screen.getByRole("region", { name: "Sample draft for #support" });
  expect(preview).toHaveTextContent("30 days");
  expect(preview).toHaveTextContent("FIN-212 Refund approvals");
  expect(preview).not.toHaveTextContent("Staff Designer");
});


it.each([
  ["Connect a tool", "Add a sample connector"],
  ["Google Drive", "Google Drive source details"],
])("uses native modal dismissal for %s", (trigger, title) => {
  render(<CompanyBrainSample page="company-home" onOpen={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: trigger, exact: true }));
  const dialog = screen.getByRole("dialog", { name: title });
  expect(dialog).toBeInstanceOf(HTMLDialogElement);
  expect(dialog).toHaveAttribute("open");
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(dialog, cancel);
  expect(cancel.defaultPrevented).toBe(true);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("keeps a sample tool awaiting consent out of the connected and fresh totals", () => {
  render(<CompanyBrainSample page="company-home" onOpen={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Connect a tool" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Add a sample connector" })).getByRole("button", { name: "Jira" }));
  expect(screen.getByRole("row", { name: /Jira/ })).toHaveTextContent("Awaiting consent");
  expect(screen.getByText("Tools connected").closest("section")?.querySelector("strong")).toHaveTextContent(/^7$/);
  expect(screen.getByText("Fresh (under 1 h)").closest("section")?.querySelector("strong")).toHaveTextContent(/^86%$/);
});

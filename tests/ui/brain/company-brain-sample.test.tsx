// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CompanyBrainSample } from "../../../packages/ui/src/brain/company/CompanyBrainSample.js";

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
    fireEvent.click(within(drive).getByRole("button", { name: "Reconnect Google Drive" }));
    expect(drive).toHaveTextContent("Healthy");
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); }
});

it("shows the B5 admin summary and preserves the connector context after assigning an owner", () => {
  render(<CompanyBrainSample page="company-health" onOpen={vi.fn()} />);
  expect(screen.getByText("Admin · 7 connected")).toBeVisible();
  expect(screen.getByText("Drive paused until sync recovers.")).toBeVisible();
  expect(within(screen.getByRole("row", { name: /GitHub/ })).getByText("310k")).toBeVisible();
  const hubspot = screen.getByRole("row", { name: /HubSpot/ });
  fireEvent.click(within(hubspot).getByRole("button", { name: "Assign an owner to HubSpot" }));
  expect(within(hubspot).getByText("Jordan Lee")).toBeVisible();
  expect(screen.getByText("Stores only DMs, @Matrix mentions, and threads. Context dropped.")).toBeVisible();
  expect(screen.getByRole("list", { name: "Available to connect" })).toHaveTextContent("Microsoft Teams");
  fireEvent.click(screen.getByRole("button", { name: "Add connector" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Add a sample connector" })).getByRole("button", { name: "Jira" }));
  expect(screen.getByRole("row", { name: /Jira/ })).toHaveTextContent("Awaiting consent");
  expect(screen.getByText("Admin · 7 connected")).toBeVisible();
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

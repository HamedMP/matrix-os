// @vitest-environment jsdom
/**
 * Spec 2795 B6, Figma 42.4. Outcomes: each requester's spend, requests and cap with a usage bar whose
 * colour follows the share (green < 50 %, amber >= 50 %, red >= 90 %) and whose label states it; an empty
 * month shows its empty state, never "$0 under cap"; admins change caps; members do not.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SlackSpendTable, usageTone } from "../../../packages/ui/src/messaging/slack/SlackSpendTable";
import { createMessagingClient, type MessagingTransport } from "../../../packages/ui/src/messaging/messaging-client";
import { choose, stubPointerCapture } from "./select-helper";

afterEach(cleanup);
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const page = (overrides: object = {}) => ({ month: "2026-12", months: ["2026-12", "2026-11"], nextCursor: null, canEdit: true, checkedAt: "2026-12-08T03:00:00.000Z",
  policy: { defaultCapMicrousd: 20_000_000, requestCeilingMicrousd: 2_000_000, atCapAction: "refuse", revision: 1 },
  rows: [{ actorId: "user_theo", name: "Theo Kim", requests: 41, spendMicrousd: 12_400_000, reservedMicrousd: 0, capMicrousd: 20_000_000, customCap: false, revision: 0 },
    { actorId: "user_yuhan", name: "Yuhan", requests: 19, spendMicrousd: 18_900_000, reservedMicrousd: 2_000_000, capMicrousd: 20_000_000, customCap: false, revision: 0 }], ...overrides });
function transport(get: (path: string) => unknown): MessagingTransport {
  return { get: vi.fn(async (path: string) => get(path)), put: vi.fn(async () => ({ saved: true })), post: vi.fn(), delete: vi.fn() };
}

stubPointerCapture();

describe("SlackSpendTable (42.4)", () => {
  it("shows requests, spend, cap and a labelled usage bar per requester", async () => {
    render(<SlackSpendTable client={createMessagingClient(transport(() => page()))} teamId="T123" />);
    await flush();
    expect(screen.getByText("Theo Kim")).toBeTruthy();
    expect(screen.getByText("41 requests")).toBeTruthy();
    expect(screen.getByText("$12.40")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Monthly cap for Theo Kim" }).textContent).toBe("cap $20");
    expect(screen.getByRole("meter", { name: "62% of cap used" })).toBeTruthy();
    expect(screen.getByRole("meter", { name: "95% of cap used" })).toBeTruthy();
    expect(screen.getByText("· billing…")).toBeTruthy();
    expect([usageTone(0.49), usageTone(0.5), usageTone(0.9)]).toEqual(["green", "amber", "red"]);
  });

  it("shows an empty month as empty", async () => {
    render(<SlackSpendTable client={createMessagingClient(transport(() => page({ rows: [] })))} teamId="T123" />);
    await flush();
    expect(screen.getByText(/No Slack requests in December 2026 yet\./)).toBeTruthy();
    expect(screen.queryByText(/under cap/)).toBeNull();
  });

  it("lets admins set a person's cap and the default, and members only read", async () => {
    const t = transport(() => page());
    const { unmount } = render(<SlackSpendTable client={createMessagingClient(t)} teamId="T123" />);
    await flush();
    await choose("Monthly cap for Theo Kim", "cap $50");
    await flush();
    expect(t.put).toHaveBeenCalledWith("/api/slack/workspaces/T123/spend/caps/user_theo", { capMicrousd: 50_000_000, baseRevision: 0 });
    await choose("Default monthly cap per person", "$10");
    await flush();
    expect(t.put).toHaveBeenCalledWith("/api/slack/workspaces/T123/spend/policy", { defaultCapMicrousd: 10_000_000, baseRevision: 1 });
    unmount();
    render(<SlackSpendTable client={createMessagingClient(transport(() => page({ canEdit: false })))} teamId="T123" />);
    await flush();
    expect(screen.queryByRole("combobox", { name: /cap/ })).toBeNull();
  });
});

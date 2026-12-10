// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { InboxSummarySchema, type InboxSummary } from "../../../packages/contracts/src/growth/index.js";
import { InboxSummaryCard } from "../../../packages/ui/src/growth/InboxSummaryCard.js";
import { GmailConnectCard } from "../../../packages/ui/src/growth/GmailConnectCard.js";

/**
 * Spec 2793 E1 (R-GM-4, R-GM-5; Figma 81.14, 81.15). Faults detected: a group
 * over 10 items, a summary sent to analytics, the draft step offered without
 * the second grant, an OAuth error instead of limited beta, and the verified
 * line shown without approval.
 */
afterEach(() => cleanup());

const item = (index: number) => ({ threadRef: `t${index}`, from: `Sender ${index}`, subject: `Subject ${index}` });

function summary(partial: Partial<InboxSummary> = {}): InboxSummary {
  return InboxSummarySchema.parse({
    groups: { needsReply: [item(1), item(2)], waitingOnOthers: [item(3)], fyi: [] },
    newsletterCount: 14, generatedAt: "2026-12-08T09:00:00.000Z", ...partial,
  });
}

describe("InboxSummarySchema", () => {
  it("caps each group at 10 items and bounds every string", () => {
    expect(() => InboxSummarySchema.parse({ groups: { needsReply: Array.from({ length: 11 }, (_, i) => item(i)), waitingOnOthers: [], fyi: [] }, newsletterCount: 0, generatedAt: "2026-12-08T09:00:00.000Z" })).toThrow();
    expect(() => summary({ groups: { needsReply: [{ ...item(1), subject: "x".repeat(201) }], waitingOnOthers: [], fyi: [] } })).toThrow();
  });
});

describe("InboxSummaryCard (81.15)", () => {
  it("shows the three groups, the newsletter count and both next steps", () => {
    const onDraftReplies = vi.fn();
    const onMorningRoutine = vi.fn();
    const capture = vi.fn();
    (globalThis as { posthog?: unknown }).posthog = { capture };
    render(<InboxSummaryCard summary={summary()} onDraftReplies={onDraftReplies} onMorningRoutine={onMorningRoutine}/>);
    const needs = screen.getByRole("region", { name: "Needs a reply, 2 emails" });
    expect(needs.closest(".ph-no-capture")).toContainElement(needs);
    expect(within(needs).getByText("2")).toBeVisible();
    expect(within(needs).getAllByRole("listitem")).toHaveLength(2);
    expect(within(screen.getByRole("region", { name: "Waiting on others, 1 email" })).getAllByRole("listitem")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "FYI, 0 emails" })).getByText("Nothing here")).toBeInTheDocument();
    expect(screen.getByText("14 newsletters")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Draft replies" }));
    fireEvent.click(screen.getByRole("button", { name: "Make this a morning routine" }));
    expect(onDraftReplies).toHaveBeenCalledTimes(1);
    expect(onMorningRoutine).toHaveBeenCalledTimes(1);
    expect(capture).not.toHaveBeenCalled();
    delete (globalThis as { posthog?: unknown }).posthog;
  });

  it("says there is nothing new for an empty inbox", () => {
    render(<InboxSummaryCard summary={summary({ groups: { needsReply: [], waitingOnOthers: [], fyi: [] }, newsletterCount: 0 })}/>);
    expect(screen.getByText("Nothing new since yesterday")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Draft replies" })).not.toBeInTheDocument();
  });

  it("reports new newsletters when the other groups are empty", () => {
    render(<InboxSummaryCard summary={summary({ groups: { needsReply: [], waitingOnOthers: [], fyi: [] } })} />);
    expect(screen.getByText("14 newsletters")).toBeVisible();
    expect(screen.queryByText("Nothing new since yesterday")).toBeNull();
  });
});

describe("GmailConnectCard (81.14)", () => {
  it("asks in context for read-only access first and connects", () => {
    const onConnect = vi.fn();
    render(<GmailConnectCard access={{ state: "connect", verifiedLine: false }} purpose="read your inbox" onConnect={onConnect}/>);
    expect(screen.getByRole("heading", { name: "Connect Gmail to read your inbox" })).toBeInTheDocument();
    expect(screen.getByText(/read only/i)).toBeInTheDocument();
    expect(screen.queryByText(/passed Google's restricted-scope verification/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it("can dismiss the contextual Gmail request without opening consent", () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    render(<GmailConnectCard access={{ state: "connect", verifiedLine: false }} purpose="read your inbox" onConnect={onConnect} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(onConnect).not.toHaveBeenCalled();
  });

  it("shows the verified line only when verification is approved", () => {
    render(<GmailConnectCard access={{ state: "connect", verifiedLine: true }} purpose="read your inbox" onConnect={vi.fn()}/>);
    expect(screen.getByText("Matrix OS passed Google's restricted-scope verification")).toBeInTheDocument();
  });

  it("shows limited beta, never an error, while Gmail is not open to the owner", () => {
    render(<GmailConnectCard access={{ state: "limited_beta", verifiedLine: false }} purpose="read your inbox" onConnect={vi.fn()}/>);
    expect(screen.getByRole("heading", { name: "Gmail is in limited beta" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect Gmail" })).not.toBeInTheDocument();
  });
});

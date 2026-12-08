// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PlanCards,
  RegionPicker,
  latencyLabel,
  lifecycleFlagsOn,
  fetchBillingOffers,
} from "../../../packages/ui/src/billing/index.js";

afterEach(cleanup);

// Spec 2792 LC-3/LC-4/LC-5, Figma L4.1 (3183:123715). User outcomes: the plan
// cards show the new RAM with no network, the Free card swaps for the waitlist
// card when free capacity is full, and a latency figure appears only when it
// was measured. Faults caught: an error card in place of Free, a fabricated
// latency, or a stale RAM value.
describe("PlanCards", () => {
  it("renders Free, Starter and Builder from the catalog checkout sells, and no Max", () => {
    render(<PlanCards regionSlug="region_fsn1" selected="matrix_builder" onSelect={() => undefined} freeOffer={null} catalog="studio-v2" />);
    const cards = screen.getAllByRole("button");
    expect(cards.map((card) => card.querySelector(".mx-plan-card__name")?.textContent)).toEqual(["Free", "Starter", "Builder"]);
    expect(cards[2]!.textContent).toContain("32 GB · always on · about 12 agents");
    expect(cards[0]!.textContent).toContain("Runs in Europe");
    expect(cards[2]!.getAttribute("aria-pressed")).toBe("true");
    expect(cards[2]!.textContent).toContain("Selected");
    expect(screen.queryByText("Max")).toBeNull();
  });

  it("offers 64 GB as Contact us and the waitlist, never as a checkout", () => {
    const onSelect = vi.fn();
    const { rerender } = render(<PlanCards regionSlug="region_ash" selected={null} onSelect={onSelect} catalog="studio-v2" />);
    const card = screen.getByRole("group", { name: "Need 64 GB?" });
    const contact = screen.getByRole("link", { name: "Contact us" });
    expect(contact.getAttribute("href")).toMatch(/^mailto:support@matrix-os\.com\?subject=64/);
    expect(card.querySelector("button")).toBeNull();
    rerender(<PlanCards regionSlug="region_ash" selected={null} onSelect={onSelect} catalog="studio-v2" largeWaitlist={() => <button type="button">Join the waitlist</button>} />);
    expect(screen.getByRole("button", { name: "Join the waitlist" })).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("never promises the Studio v2 memory unless the server sells that catalog", () => {
    render(<PlanCards regionSlug="region_fsn1" selected={null} onSelect={() => undefined} />);
    const text = screen.getAllByRole("button").map((card) => card.textContent ?? "").join(" | ");
    expect(text).not.toContain("32 GB");
  });

  it("shows the memory the server says checkout sells, over either bundled catalog", () => {
    const machines = [
      { planSlug: "matrix_builder", regionSlug: "region_fsn1", memoryGb: 24 },
      { planSlug: "matrix_builder", regionSlug: "region_ash", memoryGb: 48 },
    ] as const;
    render(<PlanCards regionSlug="region_fsn1" selected={null} onSelect={() => undefined} catalog="studio-v2" machines={machines} />);
    const builder = screen.getByText("Builder").closest("button")!.textContent ?? "";
    expect(builder).toContain("24 GB · always on");
    expect(builder).not.toContain("32 GB");
    // A plan the server's answer does not name here cannot be picked (Codex review P1); Max is never offered.
    const starter = screen.getByText("Starter").closest("button")!;
    expect(starter.textContent).toContain("Not offered in this region");
    expect(starter.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByText("Max")).toBeNull();
  });

  it("falls back to today's shapes, all selectable, when the server has not answered", () => {
    render(<PlanCards regionSlug="region_fsn1" selected={null} onSelect={() => undefined} />);
    const starter = screen.getByText("Starter").closest("button")!;
    expect(starter.textContent).toContain("4 GB");
    expect(starter.hasAttribute("disabled")).toBe(false);
  });

  it("says the Free computer sleeps after the threshold the server reports", () => {
    const { rerender } = render(<PlanCards regionSlug="region_fsn1" selected={null} onSelect={() => undefined} freeOffer="open" />);
    expect(screen.getByText("Free").closest("button")!.textContent).toContain("sleeps after 6 h idle");
    rerender(<PlanCards regionSlug="region_fsn1" selected={null} onSelect={() => undefined} freeOffer="open" freeIdleSleepMinutes={90} />);
    const text = screen.getByText("Free").closest("button")!.textContent ?? "";
    expect(text).toContain("sleeps after 90 min idle");
    expect(text).not.toContain("6 h");
  });

  it("reports the chosen plan", () => {
    const onSelect = vi.fn();
    render(<PlanCards regionSlug="region_ash" selected={null} onSelect={onSelect} freeOffer="open" />);
    fireEvent.click(screen.getByText("Builder").closest("button")!);
    fireEvent.click(screen.getByText("Free").closest("button")!);
    expect(onSelect.mock.calls).toEqual([["matrix_builder"], ["matrix_free"]]);
  });

  it("puts WS-16's waitlist card in the Free slot when free capacity is full or closed", () => {
    const waitlist = vi.fn(() => <div data-testid="waitlist">waitlist</div>);
    const { rerender } = render(
      <PlanCards regionSlug="region_fsn1" selected={null} onSelect={() => undefined} freeOffer="full" waitlist={waitlist} />,
    );
    expect(screen.getByTestId("waitlist")).toBeTruthy();
    expect(screen.queryByText("Free")).toBeNull();
    rerender(<PlanCards regionSlug="region_fsn1" selected={null} onSelect={() => undefined} freeOffer="closed" waitlist={waitlist} />);
    expect(screen.getByTestId("waitlist")).toBeTruthy();
    rerender(<PlanCards regionSlug="region_fsn1" selected={null} onSelect={() => undefined} freeOffer="unavailable" waitlist={waitlist} />);
    expect(screen.queryByTestId("waitlist")).toBeNull();
    expect(screen.queryByText("Free")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renders nothing in the slot while full when no waitlist card is mounted yet", () => {
    render(<PlanCards regionSlug="region_fsn1" selected={null} onSelect={() => undefined} freeOffer="closed" />);
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });
});

describe("RegionPicker", () => {
  it("uses one tab stop and moves focus and selection with arrow keys", () => {
    const onSelect = vi.fn();
    const { rerender } = render(<RegionPicker selected="region_fsn1" onSelect={onSelect} allowed={["region_fsn1", "region_ash"]} />);
    const [europe, america] = screen.getAllByRole("radio");
    expect([europe!.tabIndex, america!.tabIndex]).toEqual([0, -1]);
    europe!.focus();
    fireEvent.keyDown(europe!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(america);
    expect(onSelect).toHaveBeenLastCalledWith("region_ash");

    rerender(<RegionPicker selected="region_ash" onSelect={onSelect} allowed={["region_fsn1", "region_ash"]} />);
    expect([europe!.tabIndex, america!.tabIndex]).toEqual([-1, 0]);
    expect(america!.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(america!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(europe);
    expect(onSelect).toHaveBeenLastCalledWith("region_fsn1");
  });

  it("shows a latency figure only for a finished probe, and EU data residency", () => {
    render(<RegionPicker selected="region_fsn1" onSelect={() => undefined} latencies={{ region_fsn1: 17.6 }} />);
    const options = screen.getAllByRole("radio");
    expect(options[0]!.textContent).toContain("Europe · Falkenstein");
    expect(options[0]!.textContent).toContain("About 18 ms from you · EU data residency");
    expect(options[3]!.textContent).not.toMatch(/ms from you/);
    expect(options[0]!.getAttribute("aria-checked")).toBe("true");
  });

  it("never shows an impossible latency", () => {
    expect(latencyLabel(undefined)).toBeNull();
    expect(latencyLabel(Number.NaN)).toBeNull();
    expect(latencyLabel(-1)).toBeNull();
    expect(latencyLabel(5_000)).toBeNull();
    expect(latencyLabel(0.2)).toBe("About 1 ms from you");
  });
});

describe("lifecycle flag stub and offers client", () => {
  it("needs both Studio v2 flags", () => {
    expect(lifecycleFlagsOn("studio_v2,studio_v2_lifecycle")).toBe(true);
    expect(lifecycleFlagsOn("studio_v2")).toBe(false);
    expect(lifecycleFlagsOn("all")).toBe(true);
    expect(lifecycleFlagsOn("all,-studio_v2_lifecycle")).toBe(false);
    expect(lifecycleFlagsOn(undefined)).toBe(false);
  });

  it("answers null for a failed, malformed or unavailable offers response", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await fetchBillingOffers(async () => new Response("{}", { status: 503 }))).toBeNull();
    expect(await fetchBillingOffers(async () => Response.json({ free: { state: "weird", region: "eu" } }))).toBeNull();
    expect(await fetchBillingOffers(async () => { throw new TypeError("offline"); })).toBeNull();
    const ok = {
      free: { state: "full", region: "eu", idleSleepMinutes: 360 },
      catalog: "current",
      machines: [{ planSlug: "matrix_builder", regionSlug: "region_fsn1", memoryGb: 24 }],
      observedAt: "2026-12-08T01:00:00.000Z",
    };
    expect(await fetchBillingOffers(async () => Response.json(ok))).toEqual(ok);
    warn.mockRestore();
  });
});

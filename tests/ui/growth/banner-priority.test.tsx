// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreditState } from "@matrix-os/contracts/growth";
import { ShellBannerOutlet, studioCommands } from "@matrix-os/ui/studio";
import { registerGrowthStudioSurfaces } from "../../../packages/ui/src/growth/studio-registrations.js";

const fetchFixture = vi.hoisted(() => {
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", request);
  return request;
});
const now = "2026-12-10T09:00:00.000Z";
const credit: CreditState = {
  promotionalRemainingMicrousd: 5_000_000, promotionalGrantedMicrousd: 5_000_000,
  addonRemainingMicrousd: 0, addonNeverExpires: false, dailyCapMicrousd: 1_000_000,
  spentTodayMicrousd: 100_000, resetAt: "2026-12-11T00:00:00.000Z", computedAt: now,
};
let unregister: () => void;

function mountOwner(state: CreditState, firstRun: boolean) {
  let visible = firstRun;
  fetchFixture.mockImplementation(async (input) => {
    switch (String(input)) {
      case "/api/growth/celebration": return Response.json({ celebration: null });
      case "/api/growth/credit-state": return Response.json(state);
      case "/api/growth/first-run":
        return Response.json(visible ? { visible: true } : { visible: false, reason: "dismissed" });
      case "/api/growth/first-run/dismiss": visible = false; return new Response(null, {status:204});
      case "/api/growth/first-run/reopen": visible = true; return new Response(null, {status:204});
      default: return new Response(null, {status:404});
    }
  });
  unregister = registerGrowthStudioSurfaces();
  return render(<ShellBannerOutlet isFlagOn={flag => flag === "studio_v2_growth"} />);
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
});
afterEach(() => {
  cleanup();
  unregister?.();
  vi.useRealTimers();
  fetchFixture.mockReset();
});

describe("Studio growth banner priority for the signed-in owner", () => {
  it("shows a first-run card when it is the only eligible banner and reopens it after dismissal", async () => {
    mountOwner(credit, true);
    await act(async () => {});
    expect(screen.getByRole("heading", {name:"Start your first agent"})).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", {name:"Dismiss"})); });
    expect(document.querySelector("[data-banner]")).toBeNull();
    const reopen = studioCommands.list().find(command => command.id === "growth-start-agent");
    expect(reopen).toBeDefined();
    await act(async () => { reopen!.run(); });
    expect(screen.getByRole("heading", {name:"Start your first agent"})).toBeTruthy();
  });

  it("shows credit after two low samples, then releases the slot on dismissal", async () => {
    mountOwner({...credit, promotionalRemainingMicrousd:600_000}, false);
    await act(async () => {});
    expect(screen.queryByTestId("growth-credit-low-banner")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByTestId("growth-credit-low-banner").textContent).toContain("$0.60");
    await act(async () => { fireEvent.click(screen.getByRole("button", {name:"Dismiss"})); });
    expect(document.querySelector("[data-banner]")).toBeNull();
  });

  it("gives a reached daily limit priority, then shows first run when the owner chooses to wait", async () => {
    mountOwner({...credit, spentTodayMicrousd:1_000_000}, true);
    await act(async () => {});
    expect(screen.getByRole("dialog", {name:"Today's AI limit reached"})).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", {name:"Okay"})); });
    expect(screen.getByRole("heading", {name:"Start your first agent"})).toBeTruthy();
    expect(document.querySelectorAll("[data-banner]")).toHaveLength(1);
  });
});

// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import type { CreditState, MilestoneEvent } from "@matrix-os/contracts/growth";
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

function mountOwner(state: CreditState, firstRun: boolean, activation: MilestoneEvent | null = null) {
  let visible = firstRun;
  fetchFixture.mockImplementation(async (input, init) => {
    switch (String(input)) {
      case "/api/growth/celebration": return Response.json({ celebration: activation });
      case "/api/growth/celebration/ack": return new Response(null, {status:204});
      case "/api/v1/growth.runShares.preview":
        if (init?.method !== "POST" || init.body !== JSON.stringify({ runRef: "run-demo" })) {
          return Response.json({ ok: false, error: { code: "invalid_request" } }, { status: 400 });
        }
        return Response.json({ ok: true, result: {
          runRef: "run-demo", reviewId: "00000000-0000-4000-8000-000000000001",
          snapshot: {title:"Finished task", harness:"opencode", outcome:"completed", durationSeconds:60,
            steps:["Finished the example"], removals:{path:0,repository:0,name:0,email:0,token:0,host:0,ip:0}},
        } });
      case "/api/growth/credit-state": return Response.json(state);
      case "/api/growth/first-run":
        return Response.json(visible ? { visible: true } : { visible: false, reason: "dismissed" });
      case "/api/growth/first-run/dismiss": visible = false; return new Response(null, {status:204});
      case "/api/growth/first-run/reopen": visible = true; return new Response(null, {status:204});
      default: return new Response(null, {status:404});
    }
  });
  const sdk = createMatrixClient({ gatewayUrl: "", platformUrl: "", auth: { kind: "session" }, fetch: fetchFixture });
  unregister = registerGrowthStudioSurfaces(undefined, sdk.growth.runShares);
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

  it("keeps the owner's share preview open after acknowledging activation, then releases the banner slot", async () => {
    mountOwner(credit, false, { milestone: "agent_task_completed", runRef: "run-demo", harness: "opencode",
      firstTime: true, activated: true, occurredAt: now, confirmedAt: now, durationSeconds: 60 });
    await act(async () => {});
    await act(async () => { fireEvent.click(screen.getByRole("button", {name:/Share what it did/})); });
    expect(screen.getByRole("dialog", {name:"Share what it did"})).toBeTruthy();
    expect(screen.getByText("Finished the example")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", {name:"Cancel"})); });
    expect(document.querySelector("[data-banner]")).toBeNull();
    expect(fetchFixture.mock.calls.filter(([url]) => url === "/api/growth/celebration/ack")).toHaveLength(1);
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

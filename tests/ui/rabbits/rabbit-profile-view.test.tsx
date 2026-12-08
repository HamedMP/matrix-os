// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RabbitProfileSchema, type RabbitPatchRequest, type RabbitProfile } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitProfileView } from "../../../packages/ui/src/rabbits/RabbitProfileView.js";
import type { RabbitMutation, RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { PROFILE_SAVE_DEBOUNCE_MS } from "../../../packages/ui/src/rabbits/use-rabbit-profile.js";

const at = new Date().toISOString();
const profile = (revision: number, overrides: Partial<RabbitProfile> = {}) => RabbitProfileSchema.parse({
  rabbitId: "bot_0123456789abcdef", handle: "pixel", name: "Pixel", career: "Frontend engineer", isMatrixRabbit: false, scope: "personal",
  look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" }, status: { state: "working", asOf: at },
  home: { computerId: null, label: "This Mac", kind: "matrix" }, today: { kind: "unknown" }, revision, createdAt: at, updatedAt: at,
  pronouns: "they/them", purpose: null, aspirations: ["Ship the landing page"], traitChips: ["Tidy"], autonomy: "act_report", actionOverrides: {}, pausedUntil: null,
  sliders: { careful_bold: 30, concise_thorough: 70, asks_does: 60, formal_casual: 80 }, ...overrides,
});

function client(update: (patch: RabbitPatchRequest) => Promise<RabbitMutation>) {
  const call = (_rabbitId: string, patch: RabbitPatchRequest) => update(patch);
  return {
    profile: vi.fn(async () => profile(3)),
    lifeEvents: vi.fn(async () => [{ kind: "hatched" as const, at, label: "Hatched" }]),
    update: vi.fn(call),
    memory: { list: vi.fn(async () => []) },
  } as unknown as RabbitsClient & { update: ReturnType<typeof vi.fn> };
}

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("RabbitProfileView (R.2)", () => {
  it("renders identity, traits, honest empty needs and skills, and life events", async () => {
    render(<RabbitProfileView client={client(async () => ({ ok: true, profile: profile(4) }))} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    expect(await screen.findByRole("heading", { name: /Pixel/ })).toBeTruthy();
    expect(screen.getByText("Career · Frontend engineer")).toBeTruthy();
    expect(screen.getByText("Autonomy · Act and report")).toBeTruthy();
    expect(screen.getByText("Level 1 · No measured results yet")).toBeTruthy();
    expect(screen.getByText("Not measured yet.")).toBeTruthy();
    expect(screen.getByRole("slider", { name: "Careful to Bold" }).getAttribute("aria-valuetext")).toBe("Mostly careful");
    expect(await screen.findByText(/^Hatched ·/)).toBeTruthy();
  });

  it("applies a slider edit at once and saves it once after the debounce", async () => {
    const view = client(async (patch) => ({ ok: true, profile: profile(4, { sliders: patch.sliders! }) }));
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    const slider = await screen.findByRole("slider", { name: "Careful to Bold" });
    fireEvent.change(slider, { target: { value: "90" } });
    expect(slider.getAttribute("aria-valuetext")).toBe("Very bold");
    expect(view.update).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    expect(view.update).toHaveBeenCalledTimes(1);
    expect(view.update.mock.calls[0]![1]).toMatchObject({ baseRevision: 3, sliders: { careful_bold: 90 } });
  });

  it("keeps the user's value on conflict and resubmits with Use mine", async () => {
    const view = client(async (patch) => patch.baseRevision === 3
      ? { ok: false, conflict: profile(5, { sliders: { careful_bold: 10, concise_thorough: 70, asks_does: 60, formal_casual: 80 } }) }
      : { ok: true, profile: profile(6, { sliders: patch.sliders! }) });
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    const slider = await screen.findByRole("slider", { name: "Careful to Bold" });
    fireEvent.change(slider, { target: { value: "90" } });
    await act(async () => { vi.advanceTimersByTime(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    expect(await screen.findByText(/changed somewhere else/)).toBeTruthy();
    expect((slider as HTMLInputElement).value).toBe("90");
    fireEvent.click(screen.getByRole("button", { name: "Use mine" }));
    await act(async () => { vi.advanceTimersByTime(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    expect(view.update).toHaveBeenCalledTimes(2);
    expect(view.update.mock.calls[1]![1]).toMatchObject({ baseRevision: 5, sliders: { careful_bold: 90 } });
  });
});

describe("AutonomyControl (R.11)", () => {
  it("sets the level and a merge override through the human-only route", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    const setAutonomy = vi.fn(async () => ({ ok: true as const, profile: profile(4, { autonomy: "act_report", actionOverrides: { merge_pr: { rule: "ask" } } }) }));
    (view as unknown as { setAutonomy: typeof setAutonomy }).setAutonomy = setAutonomy;
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    fireEvent.change(await screen.findByRole("combobox", { name: "Merge a pull request" }), { target: { value: "ask" } });
    await act(async () => { await Promise.resolve(); });
    expect(setAutonomy).toHaveBeenCalledWith("bot_0123456789abcdef", { baseRevision: 3, autonomy: "act_report", overrides: { merge_pr: { rule: "ask" } } });
    expect(await screen.findByText(/Act and report/, { selector: "[role=radio][aria-checked=true]" })).toBeTruthy();
  });
});

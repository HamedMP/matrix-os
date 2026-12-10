// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RabbitSummarySchema, type RabbitSummary } from "../../../packages/contracts/src/rabbits/index.js";
import { WorldView } from "../../../packages/ui/src/rabbits/world/WorldView.js";

// R.9 World (live Figma 3157:105679): computers as places, each showing the rabbits that live there and what they do.
// Fault caught: a rabbit drawn on the wrong computer, an offline computer that looks healthy, an inert rabbit.

afterEach(cleanup);
const at = new Date().toISOString();
const row = (id: string, name: string, state: RabbitSummary["status"]["state"], home: RabbitSummary["home"]) => RabbitSummarySchema.parse({
  rabbitId: id, handle: name.toLowerCase(), name, career: "Engineer", isMatrixRabbit: false, scope: "personal",
  look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" }, status: { state, asOf: at }, home,
  today: { kind: "unknown" }, revision: 1, createdAt: at, updatedAt: at,
});
const main = { computerId: "main", label: "Main computer", kind: "matrix" as const };
const mac = { computerId: null, label: "This computer", kind: "local" as const };
const kiki = { computerId: "kiki-staging", label: "kiki-staging", kind: "matrix" as const };
const rabbits = [
  row("bot_aaaaaaaaaaaaaaaa", "Quill", "working", main), row("bot_bbbbbbbbbbbbbbbb", "Scout", "idle", main),
  row("bot_cccccccccccccccc", "Pixel", "working", mac), row("bot_dddddddddddddddd", "Concierge", "offline", kiki),
];

describe("WorldView (R.9)", () => {
  it("draws one place per computer with the rabbits living there and what each is doing", () => {
    render(<WorldView rabbits={rabbits} onOpen={() => undefined} onBack={() => undefined} />);
    const places = screen.getAllByRole("region");
    expect(places.map((place) => place.getAttribute("aria-label"))).toEqual(["Main computer", "This computer", "kiki-staging"]);
    const mainPlace = within(places[0]!);
    expect(mainPlace.getByText("Cloud · always on")).toBeTruthy();
    expect(mainPlace.getAllByRole("button").map((button) => button.textContent)).toEqual(["Quillworking", "Scoutidle"]);
    expect(within(places[1]!).getByText("Your computer")).toBeTruthy();
  });

  it("marks a computer offline when its rabbits report it offline", () => {
    render(<WorldView rabbits={rabbits} onOpen={() => undefined} onBack={() => undefined} />);
    const kikiPlace = screen.getByRole("region", { name: "kiki-staging" });
    expect(kikiPlace.getAttribute("data-offline")).toBe("");
    expect(within(kikiPlace).getByText("Offline")).toBeTruthy();
  });

  it("says how long an offline computer has been gone, from its longest-gone rabbit", () => {
    const now = new Date("2026-12-09T12:00:00Z");
    const gone = (id: string, name: string, minutesAgo: number) => RabbitSummarySchema.parse({
      ...row(id, name, "offline", kiki), status: { state: "offline", asOf: at, offlineSince: new Date(now.getTime() - minutesAgo * 60_000).toISOString() },
    });
    render(<WorldView rabbits={[gone("bot_eeeeeeeeeeeeeeee", "Concierge", 12), gone("bot_ffffffffffffffff", "Ledger", 3)]} now={now} onOpen={() => undefined} onBack={() => undefined} />);
    expect(within(screen.getByRole("region", { name: "kiki-staging" })).getByText("Offline 12 min")).toBeTruthy();
  });

  it("reads hours past the first hour, and Asleep for a sleeping computer", () => {
    const now = new Date("2026-12-09T12:00:00Z");
    const sleepy = RabbitSummarySchema.parse({ ...row("bot_eeeeeeeeeeeeeeee", "Concierge", "offline", kiki),
      status: { state: "offline", asOf: at, asleep: true, offlineSince: new Date(now.getTime() - 5 * 60_000).toISOString() } });
    const long = RabbitSummarySchema.parse({ ...row("bot_ffffffffffffffff", "Quill", "offline", main),
      status: { state: "offline", asOf: at, offlineSince: new Date(now.getTime() - 150 * 60_000).toISOString() } });
    render(<WorldView rabbits={[sleepy, long]} now={now} onOpen={() => undefined} onBack={() => undefined} />);
    expect(within(screen.getByRole("region", { name: "kiki-staging" })).getByText("Asleep")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Main computer" })).getByText("Offline 2 h")).toBeTruthy();
  });

  it("opens a rabbit's profile from its place", () => {
    const onOpen = vi.fn();
    render(<WorldView rabbits={rabbits} onOpen={onOpen} onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: /^Pixel/ }));
    expect(onOpen).toHaveBeenCalledWith(rabbits[2]);
  });
});

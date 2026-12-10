// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MATRIX_RABBIT_ID, MATRIX_RABBIT_LOOK, RabbitSummarySchema, type RabbitSummary } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitGallery } from "../../../packages/ui/src/rabbits/RabbitGallery.js";
import { RabbitSidebar } from "../../../packages/ui/src/rabbits/RabbitSidebar.js";
import { mergeRabbitSlices, type RabbitSlice } from "../../../packages/ui/src/rabbits/use-rabbits.js";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const now = new Date();
const rabbit = (overrides: Partial<RabbitSummary>): RabbitSummary => RabbitSummarySchema.parse({
  rabbitId: "bot_0123456789abcdef", handle: "pixel", name: "Pixel", career: "Frontend engineer", isMatrixRabbit: false, scope: "personal",
  look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" },
  status: { state: "idle", asOf: now.toISOString() }, home: { computerId: null, label: "Main computer", kind: "matrix" },
  today: { kind: "unknown" }, revision: 1, createdAt: now.toISOString(), updatedAt: now.toISOString(), ...overrides,
});
const theRabbit = rabbit({ rabbitId: MATRIX_RABBIT_ID, handle: "the-rabbit", name: "The rabbit", career: "Your assistant", isMatrixRabbit: true,
  look: MATRIX_RABBIT_LOOK, home: { computerId: null, label: "Everywhere", kind: "matrix" } });
const slice = (rabbits: RabbitSummary[], extra: Partial<RabbitSlice> = {}): RabbitSlice => ({
  computerId: "main", label: "Main", state: "ready", rabbits, asOf: now.toISOString(), stale: false, ...extra,
});
const renderGallery = (slices: RabbitSlice[], props: Partial<React.ComponentProps<typeof RabbitGallery>> = {}) =>
  render(<RabbitGallery slices={slices} rabbits={mergeRabbitSlices(slices)} onRetry={props.onRetry ?? (() => undefined)} {...props} />);

describe("RabbitGallery (R.1, R.13)", () => {
  it("shows The rabbit with the normal gallery when it is the only card", () => {
    renderGallery([slice([theRabbit])], { onNewRabbit: () => undefined });
    expect(screen.queryByRole("heading", { name: "Make your first rabbit" })).toBeNull();
    expect(screen.queryByRole("region", { name: "How you make an agent" })).toBeNull();
    // Copy-pass #1 (P1): the card says the role once; "Everywhere" is the computer chip below it.
    expect(document.querySelector(".matrix-rabbit-card-role")?.textContent).toBe("Your assistant");
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText("1 rabbit")).toBeTruthy();
  });

  it("draws The rabbit's computer chip with its home kind's icon, like any cloud home (R.1)", () => {
    renderGallery([slice([theRabbit])]);
    const chip = screen.getByText("Everywhere");
    expect(chip.querySelector("svg.lucide-server")).toBeTruthy();
    expect(chip.querySelector("svg.lucide-globe")).toBeNull();
  });

  it("says 'Computer offline' and greys the computer chip when a rabbit's computer is offline (R.1)", () => {
    const concierge = rabbit({ rabbitId: "bot_cccccccccccccccc", handle: "concierge", name: "Concierge",
      status: { state: "offline", asOf: now.toISOString() }, home: { computerId: "kiki-staging", label: "kiki-staging", kind: "ssh" } });
    renderGallery([slice([concierge])]);
    expect(screen.getByRole("button", { name: /^Concierge, .*, Computer offline$/ })).toBeTruthy();
    expect(screen.getByText("kiki-staging").closest(".matrix-rabbit-chip")?.hasAttribute("data-offline")).toBe(true);
  });

  it("shows the Hatch invitation when the gallery is empty", () => {
    renderGallery([slice([])], { onNewRabbit: () => undefined });
    expect(screen.getByRole("heading", { name: "Make your first rabbit" })).toBeTruthy();
    // Live Figma R.13 copy (copy-pass #3: one short line).
    expect(screen.getByText("Describe a role to hatch your first rabbit.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "How you make an agent" })).toBeTruthy();
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("renders a card per rabbit with role, pill text, computer chip and unknown cost as a dash", () => {
    renderGallery([slice([theRabbit, rabbit({ status: { state: "needs_you", asOf: now.toISOString() } })])]);
    expect(screen.queryByText("Make your first rabbit")).toBeNull();
    const card = screen.getByRole("button", { name: /^Pixel, Frontend engineer, Needs you$/ }).closest("article")!;
    expect(card.textContent).toContain("Needs you");
    expect(card.textContent).toContain("Main computer");
    expect(card.textContent).toContain("Today —");
    expect(card.textContent).not.toContain("$0.00");
    expect(card.querySelector("[data-needs=unmeasured]")?.textContent).toBe("NeedsNot measured yet");
    expect(card.querySelector("meter, [role=meter]")).toBeNull();
  });

  it("reads the lowest need on the card as text, blocking first", () => {
    const meter = (value: number | null, blocking = false) => ({ value, blocking, asOf: now.toISOString() });
    renderGallery([slice([theRabbit, rabbit({ needs: { information: meter(70), permissions: meter(10, true), budget: { ...meter(null), note: "no_daily_limit" as const }, access: meter(100) } })])]);
    const bar = screen.getAllByRole("meter", { name: "Needs" })[0]!;
    expect(bar.getAttribute("aria-valuetext")).toBe("Needs: Permissions 10%, blocking");
    expect(bar.tagName).toBe("METER");
    expect((bar as HTMLMeterElement).value).toBe(10);
  });

  it("waits 150 ms before showing the loading skeleton", () => {
    vi.useFakeTimers();
    renderGallery([slice([], { state: "loading", asOf: null })]);
    expect(screen.queryByLabelText("Loading rabbits")).toBeNull();
    act(() => { vi.advanceTimersByTime(160); });
    expect(screen.getByLabelText("Loading rabbits")).toBeTruthy();
  });

  it("shows a generic error with Retry when every computer failed, never an empty success", () => {
    const onRetry = vi.fn();
    renderGallery([slice([], { state: "error", asOf: null, error: "unavailable" })], { onRetry });
    expect(screen.getByRole("alert").textContent).toContain("Rabbits couldn't load.");
    expect(screen.queryByText("Make your first rabbit")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("marks only the unreachable computer's rabbits stale", () => {
    const lab = rabbit({ rabbitId: "bot_fedcba9876543210", handle: "scout", name: "Scout" });
    const slices = [slice([theRabbit]), slice([lab], { computerId: "lab", label: "Lab", stale: true, error: "timeout" })];
    renderGallery(slices);
    expect(screen.getByRole("status").textContent).toContain("Lab isn't responding");
    expect(screen.getByRole("button", { name: /^Scout.*out of date$/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^The rabbit, Your assistant, Idle$/ })).toBeTruthy();
  });

  it("marks a status older than 60 s as possibly out of date", () => {
    renderGallery([slice([rabbit({ status: { state: "working", asOf: new Date(now.getTime() - 61_000).toISOString() } })])]);
    expect(screen.getByRole("button", { name: /Pixel.*out of date/ })).toBeTruthy();
  });
});

describe("RabbitSidebar (R.1)", () => {
  it("creates a warren once even when Enter is pressed twice", async () => {
    let finish: (error: string | null) => void = () => undefined;
    const onNewWarren = vi.fn(() => new Promise<string | null>((resolve) => { finish = resolve; }));
    render(<RabbitSidebar rabbits={[theRabbit]} onOpen={() => undefined} onNewWarren={onNewWarren} />);
    fireEvent.click(screen.getByRole("button", { name: "New warren" }));
    const input = screen.getByRole("textbox", { name: "Warren name" });
    fireEvent.change(input, { target: { value: "Release crew" } });
    await act(async () => { fireEvent.submit(input.closest("form")!); fireEvent.submit(input.closest("form")!); });
    expect(onNewWarren).toHaveBeenCalledTimes(1);
    await act(async () => { finish(null); });
  });

  it("lists rabbits with role line, status in text and dash for unknown cost", () => {
    render(<RabbitSidebar rabbits={[theRabbit, rabbit({ status: { state: "working", asOf: now.toISOString() } })]} onOpen={() => undefined} />);
    const row = screen.getByRole("button", { name: "Pixel, Working" });
    expect(row.textContent).toContain("Frontend engineer · Main computer");
    expect(row.textContent).toContain("—");
    expect(screen.queryByText("Org rabbits")).toBeNull();
  });

  it("shows the template catalog size next to Rabbit templates, as R.1 does", () => {
    render(<RabbitSidebar rabbits={[theRabbit]} onOpen={() => undefined} onTemplates={() => undefined} templateCount={24} />);
    expect(screen.getByRole("button", { name: /Rabbit templates/ }).textContent).toBe("Rabbit templates · 24");
  });
});

describe("plain plush heads in the gallery and sidebar (live Figma R.1, R.13)", () => {
  it("draws no status marker on card or sidebar avatars; status reads from the pill and the name dot", () => {
    const working = rabbit({ status: { state: "working", asOf: now.toISOString() } });
    const needsYou = rabbit({ rabbitId: "bot_00000000000000ab", handle: "medic", name: "Medic", status: { state: "needs_you", asOf: now.toISOString() } });
    const gallery = renderGallery([slice([theRabbit, working, needsYou])]);
    expect(gallery.container.querySelectorAll(".matrix-rabbit-avatar-dot")).toHaveLength(0);
    expect(screen.getAllByText("Needs you").length).toBeGreaterThan(0);
    cleanup();
    const sidebar = render(<RabbitSidebar rabbits={[theRabbit, working, needsYou]} onOpen={() => undefined} />);
    expect(sidebar.container.querySelectorAll(".matrix-rabbit-avatar-dot")).toHaveLength(0);
  });
});

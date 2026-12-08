// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MATRIX_RABBIT_ID, MATRIX_RABBIT_LOOK, RabbitSummarySchema, type RabbitSummary } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitsHome } from "../../../packages/ui/src/rabbits/RabbitsHome.js";
import { rabbitMenuItems } from "../../../packages/ui/src/rabbits/rabbit-menu-model.js";
import type { RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { RETIRE_UNDO_MS } from "../../../packages/ui/src/rabbits/use-retire-undo.js";

const now = new Date().toISOString();
const rabbit = (overrides: Partial<RabbitSummary>): RabbitSummary => RabbitSummarySchema.parse({
  rabbitId: "bot_0123456789abcdef", handle: "pixel", name: "Pixel", career: "Assistant", isMatrixRabbit: false, scope: "personal",
  look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" }, status: { state: "idle", asOf: now },
  home: { computerId: null, label: "Main", kind: "matrix" }, today: { kind: "unknown" }, revision: 2, createdAt: now, updatedAt: now, ...overrides,
});
const theRabbit = rabbit({ rabbitId: MATRIX_RABBIT_ID, handle: "the-rabbit", name: "The rabbit", isMatrixRabbit: true, look: MATRIX_RABBIT_LOOK });
const pixel = rabbit({});

function fakeClient(archive: RabbitsClient["archive"]) {
  return {
    list: vi.fn(async () => ({ rabbits: [theRabbit, pixel], nextCursor: null, asOf: now })),
    archive: vi.fn(archive),
    warrens: { list: vi.fn(async () => []) },
  } as unknown as RabbitsClient & { archive: ReturnType<typeof vi.fn> };
}

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

async function renderHome(client: RabbitsClient) {
  const computers = [{ id: "main", label: "Main", client }];
  render(<RabbitsHome computers={computers} />);
  await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ });
}

describe("Retire with Undo (FR-35, coyote time)", () => {
  it("hides the card at once and sends nothing if Undo comes within 5 s", async () => {
    const client = fakeClient(async () => undefined);
    await renderHome(client);
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Pixel, Assistant, Idle$/ }).closest("article")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Retire" }));
    expect(screen.queryByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    act(() => { vi.advanceTimersByTime(RETIRE_UNDO_MS + 100); });
    expect(client.archive).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeTruthy();
  });

  it("sends archive after the window, and brings the card back with an error if the server refuses", async () => {
    const client = fakeClient(async () => { throw new Error("refused"); });
    await renderHome(client);
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Pixel, Assistant, Idle$/ }).closest("article")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Retire" }));
    await act(async () => { vi.advanceTimersByTime(RETIRE_UNDO_MS + 10); });
    expect(client.archive).toHaveBeenCalledWith(pixel.rabbitId, pixel.revision);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Pixel couldn't be retired"));
    expect(screen.getByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeTruthy();
  });
});

describe("restored rabbits (Codex P1)", () => {
  it("keeps a retired rabbit hidden in stale lists, and shows it again when a fresher list still has it (restored elsewhere)", async () => {
    let restored = false;
    let respond: () => void = () => undefined;
    const client = fakeClient(async () => undefined);
    client.list = vi.fn(async () => {
      if (!restored) return { rabbits: [theRabbit, pixel], nextCursor: null, asOf: now };
      // The refresh after the retire: answered only when the test says so (a restore landed meanwhile).
      await new Promise<void>((resolve) => { respond = resolve; });
      return { rabbits: [theRabbit, pixel], nextCursor: null, asOf: now };
    }) as never;
    await renderHome(client);
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Pixel, Assistant, Idle$/ }).closest("article")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Retire" }));
    restored = true;
    await act(async () => { vi.advanceTimersByTime(RETIRE_UNDO_MS + 10); });
    expect(client.archive).toHaveBeenCalled();
    // The list fetched before the retire committed still has Pixel: it stays hidden.
    expect(screen.queryByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeNull();
    await act(async () => { respond(); });
    expect(await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeTruthy();
  });
});

describe("rabbit menu (L10.5)", () => {
  it("never offers Retire for The rabbit", () => {
    const actions = { onOpen: () => undefined, onPauseToggle: () => undefined, onRetire: () => undefined };
    expect(rabbitMenuItems(theRabbit, actions).map((item) => item.label)).toEqual(["Open", "Pause"]);
    expect(rabbitMenuItems(pixel, actions).map((item) => item.label)).toEqual(["Open", "Pause", "Retire"]);
    expect(rabbitMenuItems(rabbit({ status: { state: "paused", asOf: now, pausedUntil: "2099-01-01T00:00:00.000Z" } }), actions)[1]!.label).toBe("Resume");
  });
});

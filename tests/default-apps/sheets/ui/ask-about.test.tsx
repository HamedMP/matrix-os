// @vitest-environment jsdom
/**
 * "Ask about this" in Sheets (spec 2788 ASK-1, ASK-2, ASK-4; O5b): the chip
 * beside the name box (and Mod+Shift+A / Mod+Shift+K) opens the shared
 * inline card anchored to the active cell. The question reaches the model
 * with the cell, its formula and precedents as untrusted content, the answer
 * shows in the card, and "Continue in Assistant" carries the exchange and its
 * context chip into the panel. Renderer tests: the model is faked at the bridge.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearOfficeHomeMemory } from "../../../../home/apps/_shared/office-ui/home/office-home-client";
import { flush, gridOf, renderApp, workbookBytes, type FakeBridge } from "./harness";

afterEach(() => { vi.useRealTimers(); cleanup(); clearOfficeHomeMemory(); });

type Generate = (input: { prompt: string }) => Promise<{ text: string }>;

async function open(flag: boolean, options: { generate?: Generate; ai?: boolean } = {}) {
  const prompts: string[] = [];
  const generate: Generate = options.generate ?? (async () => ({ text: "B1 adds A1 to A3, so it is 6." }));
  const app = await renderApp((bridge: FakeBridge) => {
    Object.assign(bridge, {
      features: { office_v2: flag },
      capabilities: async () => ({ version: 1, integrations: true, ai: options.ai ?? true }),
      ai: { generate: (input: { prompt: string }) => { prompts.push(input.prompt); return generate(input); } },
    });
    return workbookBytes().then((bytes) => {
      bridge.fileStore.put("Budget.xlsx", bytes);
      bridge.pendingRequest = { path: "Budget.xlsx", requestedAt: new Date(0).toISOString(), nonce: "n1" };
    });
  });
  await flush();
  return { app, prompts };
}

const card = () => screen.getByRole("dialog", { name: "Ask about this cell" });
const shortcut = () => fireEvent.keyDown(window, { key: "K", shiftKey: true, ctrlKey: true });

async function askSuggestion(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: /^Ask about A1$/ }));
  fireEvent.click(within(card()).getByRole("button", { name: "How is this calculated?" }));
}

describe("Ask about this in Sheets", () => {
  // Fault: the chip shows with the flag off.
  it("offers no chip with the flag off", async () => {
    await open(false);
    await screen.findByRole("grid");
    expect(screen.queryByRole("button", { name: /^Ask about / })).toBeNull();
  });

  // Fault: the chip opens the side panel instead of the inline card, or the question reaches the model without the cell.
  it("opens the inline card at the cell and answers there with the cell's context", async () => {
    const { prompts } = await open(true);
    await askSuggestion();
    expect(card().style.position).toBe("fixed");
    expect(Number.parseFloat(card().style.left)).toBeGreaterThanOrEqual(8);
    await waitFor(() => expect(prompts).toHaveLength(1));
    expect(prompts[0]).toContain("How is this calculated?");
    expect(prompts[0]).toMatch(/!A1: 1/);
    expect(await within(card()).findByText(/B1 adds A1 to A3/)).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Assistant" })).toBeNull();
  });

  // Fault: Continue in Assistant opens an empty panel, or drops the cell's context chip.
  it("Continue in Assistant moves the exchange and its chip into the panel", async () => {
    await open(true);
    await askSuggestion();
    await within(card()).findByText(/B1 adds A1 to A3/);
    fireEvent.click(within(card()).getByRole("button", { name: /Continue in Assistant/ }));
    expect(screen.queryByRole("dialog", { name: "Ask about this cell" })).toBeNull();
    const panel = await screen.findByRole("complementary", { name: "Assistant" });
    expect(within(panel).getByRole("button", { name: "Remove Ask about A1" })).toBeTruthy();
    // The question as a message in the conversation, not only as a suggestion button.
    expect(within(panel).getAllByText("How is this calculated?").some((element) => element.closest("button") === null)).toBe(true);
    expect(within(panel).getByText(/B1 adds A1 to A3/)).toBeTruthy();
  });

  // Fault: Escape leaves the card open, or the answer is lost with it.
  it("closes on Escape and keeps the answer in the panel history", async () => {
    await open(true);
    await askSuggestion();
    await within(card()).findByText(/B1 adds A1 to A3/);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Ask about this cell" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Assistant" }));
    const panel = await screen.findByRole("complementary", { name: "Assistant" });
    expect(within(panel).getByText(/B1 adds A1 to A3/)).toBeTruthy();
  });

  // Fault: a click outside leaves the card over the grid.
  it("closes on a click outside", async () => {
    await open(true);
    fireEvent.click(await screen.findByRole("button", { name: /^Ask about A1$/ }));
    expect(card()).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("grid"));
    expect(screen.queryByRole("dialog", { name: "Ask about this cell" })).toBeNull();
  });

  // Fault (mirrors Docs b9607eed38): pressing the shortcut again while asking drops the pending question.
  it("keeps a pending question when the shortcut is pressed again", async () => {
    const reply = Promise.withResolvers<{ text: string }>();
    await open(true, { generate: () => reply.promise });
    shortcut();
    fireEvent.click(within(card()).getByRole("button", { name: "How is this calculated?" }));
    expect(within(card()).getByRole("button", { name: "Cancel" })).toBeTruthy();
    shortcut();
    expect(within(card()).getByRole("button", { name: "Cancel" })).toBeTruthy();
    await act(async () => reply.resolve({ text: "It sums the column." }));
    expect(await within(card()).findByText(/It sums the column/)).toBeTruthy();
  });

  // Fault: a model that never answers leaves the card waiting forever.
  it("gives up after 60 s with No answer and Retry, and Cancel shows while asking", async () => {
    await open(true, { generate: () => new Promise(() => undefined) });
    fireEvent.click(await screen.findByRole("button", { name: /^Ask about A1$/ }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(within(card()).getByRole("button", { name: "How is this calculated?" }));
    expect(within(card()).getByRole("button", { name: "Cancel" })).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(60_000); });
    vi.useRealTimers();
    await flush();
    expect(card().textContent).toContain("No answer");
    expect(within(card()).getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  // Fault (Codex r10 P1 7): the answer named the cell only as text; after moving away the owner had no
  // way back to it (ASK-1), in the inline card or the Assistant panel.
  it("jumps back to the asked cell from the inline answer and from the Assistant", async () => {
    const { app } = await open(true);
    await askSuggestion();
    await within(card()).findByText(/B1 adds A1 to A3/);
    const nameBox = () => screen.getByLabelText(/^Name box/) as HTMLInputElement;
    const away = () => {
      const grid = gridOf(app.container);
      act(() => grid.focus());
      fireEvent.keyDown(grid, { key: "ArrowDown" });
      fireEvent.keyDown(grid, { key: "ArrowDown" });
    };
    fireEvent.click(within(card()).getByRole("button", { name: /Continue in Assistant/ }));
    away();
    await waitFor(() => expect(nameBox().value).toBe("A3"));
    const panel = await screen.findByRole("complementary", { name: "Assistant" });
    fireEvent.click(within(panel).getByRole("button", { name: /^Go to .*A1$/ }));
    await waitFor(() => expect(nameBox().value).toBe("A1"));
    away();
    await waitFor(() => expect(nameBox().value).toBe("A3"));
    fireEvent.click(await screen.findByRole("button", { name: /^Ask about A3$/ }));
    fireEvent.click(within(card()).getByRole("button", { name: "How is this calculated?" }));
    await within(card()).findByText(/B1 adds A1 to A3/);
    fireEvent.click(within(card()).getByRole("button", { name: /^Go to A3$/ }));
    expect(nameBox().value).toBe("A3");
  });

  // Fault (Codex r10 P1 7, Figma O.2): the chip sat beside the formula bar instead of at the selected cell.
  it("anchors the Ask chip at the selected cell and follows the selection", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const row = Number((this as HTMLElement).dataset?.row);
      const col = Number((this as HTMLElement).dataset?.col);
      if (this.getAttribute("role") === "gridcell" && Number.isFinite(row) && Number.isFinite(col)) {
        return DOMRect.fromRect({ x: 50 + col * 64, y: 100 + row * 20, width: 64, height: 20 });
      }
      if (this.classList.contains("sheets-grid-host")) return DOMRect.fromRect({ x: 10, y: 40, width: 990, height: 760 });
      return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
    });
    const { app } = await open(true);
    const chip = await screen.findByRole("button", { name: /^Ask about A1$/ });
    // Just below and right of A1's bottom-right corner (114, 120), inside the grid host at (10, 40).
    await waitFor(() => expect({ top: chip.style.top, left: chip.style.left }).toEqual({ top: "82px", left: "106px" }));
    const grid = gridOf(app.container);
    act(() => grid.focus());
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    const moved = await screen.findByRole("button", { name: /^Ask about B2$/ });
    await waitFor(() => expect({ top: moved.style.top, left: moved.style.left }).toEqual({ top: "102px", left: "170px" }));
  });

  // Fault: with AI off for Sheets the card waits for a question before saying it cannot answer.
  it("explains at once when AI is not turned on for Sheets", async () => {
    const { prompts } = await open(true, { ai: false });
    fireEvent.click(await screen.findByRole("button", { name: /^Ask about A1$/ }));
    expect(card().textContent).toContain("AI access is not turned on for Sheets");
    expect(prompts).toHaveLength(0);
  });
});

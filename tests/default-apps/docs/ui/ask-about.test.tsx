// @vitest-environment jsdom
/**
 * "Ask about this" in Docs (spec 2788 ASK-1, ASK-4; Figma 38.6): a chip on a
 * selection with the office flag on, the shortcut, an inline answer with
 * paragraph citations from the real `askDocument`, and "Continue in
 * Assistant" carrying the selection into the panel as a context chip.
 * Renderer tests: the model is faked at the bridge.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearOfficeHomeMemory } from "../../../../home/apps/_shared/office-ui/home/office-home-client";
import { docxFromParagraphs, findSurface, installBridge, renderApp } from "./harness";

afterEach(() => { cleanup(); clearOfficeHomeMemory(); vi.restoreAllMocks(); });

const prompts: string[] = [];

async function openWith(flag: boolean, aiAllowed = true, waitForAnswer?: Promise<void>) {
  prompts.length = 0;
  const bytes = await docxFromParagraphs(["Legal wants a final answer by Friday.", "Pricing is still open."]);
  installBridge({ "Documents/plan.docx": bytes }, { pending: "Documents/plan.docx" });
  const matrix = (window as unknown as { MatrixOS: Record<string, unknown> }).MatrixOS;
  Object.assign(matrix, {
    features: { office_v2: flag },
    capabilities: async () => ({ ai: aiAllowed }),
    ai: {
      routes: async () => ({ routes: [], defaultRoute: null }),
      generate: async ({ prompt }: { prompt: string }) => {
        prompts.push(prompt);
        await waitForAnswer;
        // Cite the first paragraph the prompt showed, in its `[id] text` line.
        const id = /^\[([^\]\s]+)\] /m.exec(prompt)?.[1] ?? "none";
        return { text: `Legal needs it by Friday [${id}].` };
      },
    },
  });
  renderApp();
  return findSurface();
}

function selectFirstWords(surface: HTMLElement): void {
  const leaf = surface.querySelector("[data-s]")!.firstChild!;
  act(() => {
    document.getSelection()!.setBaseAndExtent(leaf, 0, leaf, 10);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

describe("Ask about this in Docs", () => {
  // Fault: the chip shows without the office flag.
  it("shows no chip with the flag off", async () => {
    const surface = await openWith(false);
    selectFirstWords(surface);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("button", { name: /Ask about this/ })).toBeNull();
  });

  // Fault: with AI denied for Docs the card asks anyway and fails generically.
  it("explains AI access at once when the owner has not allowed AI for Docs", async () => {
    const surface = await openWith(true, false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    selectFirstWords(surface);
    fireEvent.click(await screen.findByRole("button", { name: /Ask about this/ }));
    const card = await screen.findByRole("dialog", { name: "Ask about this sentence" });
    expect(within(card).getByText(/AI|allow|Settings/i)).toBeTruthy();
    expect(prompts).toHaveLength(0);
  });

  // Fault: a selection does not offer the chip, or the answer loses its citations.
  it("answers inline with a citation that jumps back", async () => {
    const surface = await openWith(true);
    selectFirstWords(surface);
    fireEvent.click(await screen.findByRole("button", { name: /Ask about this/ }));
    const card = await screen.findByRole("dialog", { name: "Ask about this sentence" });
    expect(within(card).getByText(/Legal want/)).toBeTruthy();
    fireEvent.change(within(card).getByLabelText("Your question"), { target: { value: "When is it due?" } });
    fireEvent.click(within(card).getByRole("button", { name: "Ask" }));
    expect(await within(card).findByText(/Legal needs it by Friday/)).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Go to source 1" })).toBeTruthy();
    // The selection reaches the model wrapped as untrusted content, with the question.
    expect(prompts.some((prompt) => prompt.includes("When is it due?"))).toBe(true);
    expect(prompts.some((prompt) => /<<<EXTERNAL_UNTRUSTED_CONTENT>>>\nSource: document \(selection\)\n---\nLegal want\n<<<END_EXTERNAL_UNTRUSTED_CONTENT>>>/.test(prompt))).toBe(true);
  });

  // Fault (Codex P3): the chip advertised Mod+Shift+A, which the browser takes on Web; Mod+Shift+K works on every host.
  it("advertises the shortcut that works on every host", async () => {
    const surface = await openWith(true);
    selectFirstWords(surface);
    const chip = await screen.findByRole("button", { name: /Ask about this/ });
    expect(chip.textContent).toMatch(/⇧K|Shift\+K/);
  });

  // Fault: the shortcut does nothing, or Escape leaves the card open.
  it("opens with Mod+Shift+K (Web) and closes on Escape", async () => {
    const surface = await openWith(true);
    selectFirstWords(surface);
    fireEvent.keyDown(window, { key: "K", shiftKey: true, ctrlKey: true });
    expect(await screen.findByRole("dialog", { name: "Ask about this sentence" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Ask about this sentence" })).toBeNull());
  });

  it("keeps the pending question when the shortcut is pressed again", async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const surface = await openWith(true, true, waiting);
    selectFirstWords(surface);
    fireEvent.click(await screen.findByRole("button", { name: /Ask about this/ }));
    const card = await screen.findByRole("dialog", { name: "Ask about this sentence" });
    fireEvent.change(within(card).getByLabelText("Your question"), { target: { value: "When is it due?" } });
    fireEvent.click(within(card).getByRole("button", { name: "Ask" }));
    fireEvent.keyDown(window, { key: "K", shiftKey: true, ctrlKey: true });
    const stillWaiting = within(card).queryByRole("button", { name: "Cancel" }) !== null;
    await act(async () => { release(); });
    expect(stillWaiting).toBe(true);
    expect(await within(card).findByText(/Legal needs it by Friday/)).toBeTruthy();
    expect(prompts).toHaveLength(1);
  });

  // Fault (Codex P1): dismissing the card loses the answer; only Continue carried it to the Assistant.
  it("keeps an answered exchange in the Assistant after the card is dismissed, once", async () => {
    const surface = await openWith(true);
    selectFirstWords(surface);
    fireEvent.click(await screen.findByRole("button", { name: /Ask about this/ }));
    const card = await screen.findByRole("dialog", { name: "Ask about this sentence" });
    fireEvent.change(within(card).getByLabelText("Your question"), { target: { value: "Who decides?" } });
    fireEvent.click(within(card).getByRole("button", { name: "Ask" }));
    await within(card).findByText(/Legal needs it by Friday/);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Ask about this sentence" })).toBeNull());
    // Ribbon › Assistant tab, then its "Assistant" toggle opens the side panel.
    fireEvent.click(screen.getByRole("tab", { name: "Assistant" }));
    fireEvent.click(await screen.findByRole("button", { name: "Assistant", pressed: false }));
    expect(await screen.findByText("Who decides?", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getAllByText("Who decides?")).toHaveLength(1);
  });

  // Fault: "Continue in Assistant" drops the exchange or the selection context.
  it("Continue in Assistant opens the panel with the context chip and the answer", async () => {
    const surface = await openWith(true);
    selectFirstWords(surface);
    fireEvent.click(await screen.findByRole("button", { name: /Ask about this/ }));
    const card = await screen.findByRole("dialog", { name: "Ask about this sentence" });
    fireEvent.change(within(card).getByLabelText("Your question"), { target: { value: "When is it due?" } });
    fireEvent.click(within(card).getByRole("button", { name: "Ask" }));
    fireEvent.click(await within(card).findByRole("button", { name: /Continue in Assistant/ }));
    expect(await screen.findByRole("button", { name: /Remove Ask about/ }, { timeout: 5000 })).toBeTruthy();
    expect(screen.getAllByText(/Legal needs it by Friday/).length).toBeGreaterThan(0);
    expect(screen.getByText("When is it due?")).toBeTruthy();
    expect(prompts).toHaveLength(1);
  });
});

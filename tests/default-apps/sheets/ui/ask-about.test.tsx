// @vitest-environment jsdom
/**
 * "Ask about this" in Sheets (spec 2788 ASK-1, ASK-2): a chip beside the name
 * box (and Mod+Shift+A / Mod+Shift+K) pins the active cell in the Assistant,
 * and a question reaches the model with the cell, its formula and precedents
 * as untrusted content. Renderer tests: the model is faked at the bridge.
 */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { clearOfficeHomeMemory } from "../../../../home/apps/_shared/office-ui/home/office-home-client";
import { renderApp, workbookBytes, type FakeBridge } from "./harness";

afterEach(() => { cleanup(); clearOfficeHomeMemory(); });

async function open(flag: boolean) {
  const prompts: string[] = [];
  const app = await renderApp((bridge: FakeBridge) => {
    Object.assign(bridge, {
      features: { office_v2: flag },
      capabilities: async () => ({ ai: true }),
      ai: { generate: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return { text: "B1 adds A1 to A3, so it is 6." }; } },
    });
    return workbookBytes().then((bytes) => {
      bridge.fileStore.put("Budget.xlsx", bytes);
      bridge.pendingRequest = { path: "Budget.xlsx", requestedAt: new Date(0).toISOString(), nonce: "n1" };
    });
  });
  return { app, prompts };
}

describe("Ask about this in Sheets", () => {
  // Fault: the chip shows with the flag off.
  it("offers no chip with the flag off", async () => {
    await open(false);
    await screen.findByRole("grid");
    expect(screen.queryByRole("button", { name: /^Ask about / })).toBeNull();
  });

  // Fault: the chip does not pin the cell, or the question reaches the model without the cell (formula context is covered in agent/ask-context.test.ts).
  it("pins the active cell and asks with its value", async () => {
    const { app, prompts } = await open(true);
    await screen.findByRole("grid");
    fireEvent.click(await screen.findByRole("button", { name: /^Ask about A1$/ }));
    expect(await screen.findByRole("button", { name: "Remove Ask about A1" })).toBeTruthy();
    const panel = screen.getByRole("complementary", { name: "Assistant" });
    fireEvent.click(within(panel).getByRole("button", { name: "How is this calculated?" }));
    await waitFor(() => expect(prompts).toHaveLength(1));
    expect(prompts[0]).toContain("How is this calculated?");
    expect(prompts[0]).toMatch(/!A1: 1/);
    expect(await within(panel).findByText(/B1 adds A1 to A3/)).toBeTruthy();
  });
});

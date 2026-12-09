// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrainPrivacyFacts } from "@matrix-os/contracts/brain";
import { PrivacyView } from "../../../packages/ui/src/brain/PrivacyView";

const facts = (overrides: Partial<BrainPrivacyFacts> = {}): BrainPrivacyFacts => ({
  computerName: "Main computer", vaultPath: "~/brain", indexLocation: "owner_database",
  askRoute: { label: "Matrix AI", maxSnippets: 8, snippetChars: 1200 }, googleDataToAskRoute: false,
  onboardingSendsSourceContent: false, paused: false, ...overrides,
});

async function lines(value: BrainPrivacyFacts): Promise<string[]> {
  render(<PrivacyView loadFacts={vi.fn().mockResolvedValue(value)} />);
  await screen.findByText(/Markdown files/);
  const items = screen.getAllByRole("listitem").map((item) => item.textContent ?? "");
  cleanup();
  return items;
}

describe("PrivacyView renders every line from a runtime fact (S-5)", () => {
  afterEach(cleanup);
  void React;

  it("names the computer, the index location, the Ask route and its limits", async () => {
    const shown = await lines(facts());
    expect(shown).toContain("Your notes are Markdown files in ~/brain on Main computer.");
    expect(shown).toContain("The index lives in your own database on this computer.");
    expect(shown).toContain("Ask sends up to 8 short snippets (1,200 characters each) to Matrix AI.");
    expect(shown).toContain("Mail and calendar snippets aren't sent to this model.");
    expect(shown).toContain("Onboarding never sends your mail or files to a model.");
  });

  it("changes each line when its fact changes", async () => {
    expect(await lines(facts({ computerName: "Studio Mac" }))).toContain("Your notes are Markdown files in ~/brain on Studio Mac.");
    expect(await lines(facts({ askRoute: { label: "Your Anthropic key", maxSnippets: 5, snippetChars: 900 } })))
      .toContain("Ask sends up to 5 short snippets (900 characters each) to Your Anthropic key.");
    const noRoute = await lines(facts({ askRoute: null }));
    expect(noRoute).toContain("Ask isn't connected to an AI route.");
    expect(noRoute.some((line) => line.startsWith("Ask sends"))).toBe(false);
    expect((await lines(facts({ googleDataToAskRoute: true }))).some((line) => line.startsWith("Mail and calendar"))).toBe(false);
  });

  it("shows a calm error with allowlisted copy when facts can't load", async () => {
    render(<PrivacyView loadFacts={vi.fn().mockRejectedValue(Object.assign(new Error("x"), { code: "unavailable" }))} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Brain isn't available right now.");
  });
});

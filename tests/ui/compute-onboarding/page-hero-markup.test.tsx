// @vitest-environment jsdom
// bugs/ws3-section-87-page-hero-tooltip-markup.md: the section 87 header put the shared InfoTip (which renders a
// <div>) inside the subtitle <p>, invalid HTML that React warns about on the signed-in Web and Electron routes. The
// subtitle keeps its look (same .cx-subtitle row) with the text and the tooltip side by side in a valid container.
// Faults: a block element inside a paragraph, or the subtitle text / info button lost.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageHero } from "@matrix-os/ui/compute-onboarding";

afterEach(cleanup);

describe("PageHero subtitle markup", () => {
  it("puts the subtitle and its info tooltip side by side without a block inside a paragraph", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { container } = render(<PageHero title="Import" subtitle="Bring your chats over." info="Only the chats you pick are copied." />);
      const subtitle = container.querySelector(".cx-subtitle")!;
      expect(subtitle).toHaveTextContent("Bring your chats over.");
      expect(subtitle.tagName).not.toBe("P");
      expect(container.querySelector("p div, p p")).toBeNull();
      expect(screen.getByRole("button", { name: /Only the chats you pick are copied|info/i })).toBeInTheDocument();
      expect(error.mock.calls.some((args) => String(args[0]).includes("cannot be a descendant") || String(args[0]).includes("validateDOMNesting"))).toBe(false);
    } finally { error.mockRestore(); }
  });
});

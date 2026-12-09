// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { ProviderDefaultsGallery } from "../../../packages/ui/src/studio/gallery/ProviderDefaultsGallery.js";
import { formatShortcut } from "../../../packages/ui/src/studio/primitives/primitive-model.js";

it("shows the four Defaults rows with platform shortcuts and independent preview switches", () => {
  render(<ProviderDefaultsGallery />);
  const card = within(screen.getByRole("region", { name: "Defaults" }));
  expect(card.getByRole("combobox", { name: "New chats use" }).textContent).toContain("Claude · Opus 5");
  expect(card.getByText("Harness and model for " + formatShortcut("Mod+N"))).toBeTruthy();
  expect(card.getByRole("combobox", { name: "New terminals start" }).textContent).toContain("Shell (zsh)");
  expect(card.getByText("What runs when you press " + formatShortcut("Mod+T"))).toBeTruthy();
  const ask = card.getByRole("switch", { name: "Ask before commands" });
  fireEvent.click(ask);
  expect(ask.getAttribute("aria-checked")).toBe("false");
  expect(card.getByRole("switch", { name: "Remember model per project" }).getAttribute("aria-checked")).toBe("true");
});

// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SecretFindingGallery } from "../../../packages/ui/src/studio/gallery/SecretFindingGallery.js";

afterEach(cleanup);

it("shows the blocked push with a masked finding and previews each action without clearing the block", () => {
  render(<SecretFindingGallery />);
  const pane = within(screen.getByRole("region", { name: "Secret detected in a commit" }));
  expect(pane.getByRole("alert").textContent).toContain("Stripe key (sk_live_…9f2c) in billing/config.ts · push blocked.");
  expect(pane.getByText(/billing\/config\.ts:14/).textContent).toContain("sk_live_••••••••9f2c");
  for (const action of ["Mark false positive", "Redact and continue", "Rotate key"]) {
    fireEvent.click(pane.getByRole("button", { name: action }));
    expect(pane.getByRole("status").textContent).toBe(`Preview action: ${action}`);
    expect(pane.getByRole("alert").textContent).toContain("Secret detected and blocked");
  }
});

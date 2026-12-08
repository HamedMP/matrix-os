import { act, fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";

// Radix Select needs these in jsdom.
Element.prototype.scrollIntoView = vi.fn();
Element.prototype.hasPointerCapture = vi.fn(() => false);
Element.prototype.releasePointerCapture = vi.fn();

/** Opens the shared Select labelled `label` and picks `option`, as a keyboard user would. */
export async function chooseOption(label: string, option: string): Promise<void> {
  await act(async () => { fireEvent.keyDown(screen.getByRole("combobox", { name: label }), { key: "Enter" }); });
  const item = await screen.findByRole("option", { name: option });
  await act(async () => { fireEvent.click(item); });
}

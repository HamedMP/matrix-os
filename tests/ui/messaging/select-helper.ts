import { fireEvent, screen } from "@testing-library/react";

/** jsdom lacks pointer capture and scrollIntoView, which Radix Select calls while opening. */
export function stubPointerCapture(): void {
  Object.assign(Element.prototype, {
    hasPointerCapture: () => false, setPointerCapture: () => undefined, releasePointerCapture: () => undefined, scrollIntoView: () => undefined,
  });
}

/** Open the shared Select named `label` and choose the option whose text is `option`. */
export async function choose(label: string, option: string): Promise<void> {
  const trigger = screen.getByRole("combobox", { name: label });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  const item = await screen.findByRole("option", { name: option });
  fireEvent.pointerUp(item, { button: 0, pointerType: "mouse" });
  fireEvent.click(item);
}

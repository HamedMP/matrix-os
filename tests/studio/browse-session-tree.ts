import { fireEvent, screen } from "@testing-library/react";

/** Library shows open tabs by default. Reach the full session tree as a user would. */
export function browseSessionTree() {
  const button = screen.queryByRole("button", { name: "Browse sessions in sidebar" });
  if (button) fireEvent.click(button);
  return screen.getByRole("tree", { name: "Sessions" });
}

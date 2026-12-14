import { fireEvent, screen, within } from "@testing-library/react";

export function librarySessions() {
  const page = screen.queryByRole("region", { name: "Sessions", exact: true });
  if (page) return within(page);
  fireEvent.click(screen.getByRole("button", { name: /^All sessions/ }));
  return within(screen.getByRole("region", { name: "Sessions", exact: true }));
}

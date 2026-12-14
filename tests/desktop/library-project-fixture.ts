import { fireEvent, screen, within } from "@testing-library/react";

export async function fillLibraryProject(path: string, name: string) {
  const sidebar = within(screen.getByRole("complementary", { name: "Library" }));
  fireEvent.click(sidebar.getByRole("button", { name: "New project", exact: true }));
  const project = within(await screen.findByRole("region", { name: "New project", exact: true }));
  fireEvent.click(project.getByRole("button", { name: "Existing folder", exact: true }));
  fireEvent.change(project.getByRole("textbox", { name: "Project name" }), { target: { value: name } });
  fireEvent.change(await project.findByRole("textbox", { name: "Project folder" }), { target: { value: path } });
  return project;
}

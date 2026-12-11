import { fireEvent, screen, within } from "@testing-library/react";
import { beforeAll } from "vitest";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
});

export async function browseThisComputer() {
  const dialog = within(await screen.findByRole("dialog", { name: "Open folder" }));
  const computer = dialog.queryByRole("button", { name: /^This computer/ });
  if (computer) {
    fireEvent.click(computer);
    fireEvent.submit(dialog.getByRole("button", { name: "Browse This computer" }).closest("form")!);
  }
  return dialog;
}

export async function chooseCurrentLocalFolder(path: string) {
  const dialog = await browseThisComputer();
  await dialog.findByRole("listbox", { name: "Folders" });
  const field = dialog.getByRole("textbox", { name: "Folder path" });
  fireEvent.change(field, { target: { value: `~/${path}` } });
  fireEvent.submit(field.closest("form")!);
  await dialog.findByRole("listbox", { name: "Folders" });
  fireEvent.click(dialog.getByRole("button", { name: "Open as project" }));
}

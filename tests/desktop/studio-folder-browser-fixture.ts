import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, expect } from "vitest";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
});

/**
 * Browse a named computer in Open folder. The dialog opens on the default computer (Hamed 2026-12-13: no computer
 * step); another one is chosen from the computer menu in the folder view, or from the list while the default is
 * still arriving.
 */
export async function browseFolderComputer(name: string) {
  const dialog = within(await screen.findByRole("dialog", { name: "Open folder" }));
  await waitFor(() => expect(dialog.queryByRole("button", { name: /^Computer: / }) ?? dialog.queryByRole("button", { name: new RegExp(`^${name}`) })).not.toBeNull());
  const current = dialog.queryByRole("button", { name: /^Computer: / });
  if (current) {
    if (current.getAttribute("aria-label") !== `Computer: ${name}`) {
      fireEvent.keyDown(current, { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("menuitemradio", { name: new RegExp(`^${name}`) }));
      await waitFor(() => expect(dialog.getByRole("button", { name: `Computer: ${name}` })).toBeInTheDocument());
    }
    return dialog;
  }
  fireEvent.click(dialog.getByRole("button", { name: new RegExp(`^${name}`) }));
  // Choosing in the list browses at once; an older list form still submits with Browse.
  const browse = dialog.queryByRole("button", { name: `Browse ${name}` });
  if (browse) fireEvent.submit(browse.closest("form")!);
  return dialog;
}

export async function browseThisComputer() {
  const dialog = within(await screen.findByRole("dialog", { name: "Open folder" }));
  if (dialog.queryByRole("button", { name: /^Computer: / }) || dialog.queryByRole("button", { name: /^This computer/ })) return browseFolderComputer("This computer");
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

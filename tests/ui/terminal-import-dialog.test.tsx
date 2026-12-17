// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImportThemesDialog } from "../../packages/ui/src/terminal-appearance";

afterEach(cleanup);
const fixture = (name: string) => readFileSync(join(__dirname, "../terminal-themes/fixtures", name), "utf8");
const file = (name: string, text: string) => new File([text], name, { type: "text/plain" });

describe("ImportThemesDialog (19.3)", () => {
  it("button disabled at 0 found", () => {
    render(<ImportThemesDialog onImport={vi.fn()} onClose={() => undefined} />);
    expect((screen.getByRole("button", { name: "Import 0 themes" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it(".itermcolors imports on Web; a bad file is listed with a reason and the rest import", async () => {
    const onImport = vi.fn(async (themes: unknown[]) => ({ imported: themes.length, skipped: [] }));
    render(<ImportThemesDialog onImport={onImport} onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText("Choose theme files"), {
      target: { files: [file("Sample Light.itermcolors", fixture("sample-light.itermcolors")), file("notes.txt", "hello")] },
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Import 1 theme" })).toBeTruthy());
    expect(screen.getByText(/notes.txt · skipped: not a theme file this importer reads/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Import 1 theme" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Imported 1 theme"));
    expect(onImport).toHaveBeenCalledWith([expect.objectContaining({ name: "Sample Light", source: "imported" })]);
  });

  it("detected apps show count, path and Found (Electron)", () => {
    render(<ImportThemesDialog onImport={vi.fn()} onClose={() => undefined}
      detected={[{ app: "ghostty", label: "Ghostty", path: "~/.config/ghostty", themes: [], skipped: [] }]} />);
    expect(screen.getByText("Ghostty · 0 themes · ~/.config/ghostty")).toBeTruthy();
    expect(screen.queryByText("Found")).toBeNull();
  });
});

// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhotoLookPanel } from "../../../packages/ui/src/rabbits/hatch/PhotoLookPanel.js";
import { PhotoReadError, readPhotoPixels } from "../../../packages/ui/src/rabbits/hatch/photo-pixels.js";

afterEach(cleanup);
beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:local-photo");
  URL.revokeObjectURL = vi.fn();
});
const ginger = () => { const px: number[] = []; for (let i = 0; i < 16; i += 1) px.push(236, 140, 60, 255); return new Uint8ClampedArray(px); };
const pick = (file: File) => {
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
};

describe("PhotoLookPanel (83.9)", () => {
  it("turns a photo into a plush look on this computer and applies it with Use this look", async () => {
    const onUse = vi.fn();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(<PhotoLookPanel onUse={onUse} readPixels={async () => ginger()} />);
    pick(new File(["x"], "pet-photo.jpg", { type: "image/jpeg" }));
    expect(await screen.findByText("Your photo, plush-styled")).toBeTruthy();
    expect(screen.getByText("Made on your computer. The photo is not uploaded or kept.")).toBeTruthy();
    expect(screen.getByAltText("pet-photo.jpg")).toBeTruthy();
    fireEvent.click(screen.getByText("Use this look"));
    expect(onUse).toHaveBeenCalledWith(expect.objectContaining({ colour: "tangerine" }));
    expect(fetchSpy).not.toHaveBeenCalled();
    // The preview is released once the card closes.
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:local-photo");
    fetchSpy.mockRestore();
  });

  it("creates no preview URL when the panel closes while a photo is decoding (Codex P1)", async () => {
    let finish: () => void = () => undefined;
    const readPixels = () => new Promise<Uint8ClampedArray>((resolve) => { finish = () => resolve(ginger()); });
    const { unmount } = render(<PhotoLookPanel onUse={vi.fn()} readPixels={readPixels} />);
    pick(new File(["x"], "pet-photo.jpg", { type: "image/jpeg" }));
    unmount();
    finish();
    await Promise.resolve(); await Promise.resolve();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("explains a file that isn't a photo and keeps Upload available", async () => {
    render(<PhotoLookPanel onUse={vi.fn()} readPixels={readPhotoPixels} />);
    pick(new File(["%PDF"], "notes.pdf", { type: "application/pdf" }));
    expect((await screen.findByRole("alert")).textContent).toContain("isn't a photo");
    expect(screen.getByText("Upload a photo")).toBeTruthy();
  });

  it("refuses an oversized photo before decoding it", async () => {
    const big = new File([new Uint8Array(1)], "huge.png", { type: "image/png" });
    Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
    await expect(readPhotoPixels(big)).rejects.toEqual(new PhotoReadError("too_large"));
  });
});

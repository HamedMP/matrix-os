// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as terminalAppearance from "../../packages/ui/src/terminal-appearance";

afterEach(cleanup);

it("previews one of four looks, imports detected themes on request, and returns the chosen settings", () => {
  const { FirstRunTerminalLook } = terminalAppearance;
  const onContinue = vi.fn(), onSkip = vi.fn(), onImport = vi.fn(), onPreview = vi.fn();
  render(<FirstRunTerminalLook initialThemeId="matrix-night" initialFollowAppTheme
    detected={[{ app: "ghostty", label: "Ghostty", count: 3 }]} onImport={onImport}
    onPreview={onPreview} onContinue={onContinue} onSkip={onSkip} />);
  const list = screen.getByRole("listbox", { name: "Terminal looks" });
  expect(within(list).getAllByRole("option")).toHaveLength(4);
  expect(within(list).getByRole("option", { name: /Matrix Night/ }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(within(list).getByRole("option", { name: /Paper/ }));
  expect(onPreview).toHaveBeenLastCalledWith("paper");
  expect(list.getAttribute("aria-description")).toMatch(/Paper.*Light/);
  fireEvent.click(screen.getByText("Follow app theme"));
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  expect(screen.getByText("3 Ghostty themes found")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  expect(onImport).toHaveBeenCalledWith("ghostty");
  expect(onContinue).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(onContinue).toHaveBeenCalledWith({ themeId: "paper", followAppTheme: false });
  expect(onSkip).not.toHaveBeenCalled();
});

it("supports keyboard selection and lets the owner skip without saving", () => {
  const { FirstRunTerminalLook } = terminalAppearance;
  const onContinue = vi.fn(), onSkip = vi.fn();
  render(<FirstRunTerminalLook initialThemeId="matrix-night" initialFollowAppTheme
    detected={[{ app: "ghostty", label: "Ghostty", count: 0 }]} onContinue={onContinue} onSkip={onSkip} />);
  expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
  const night = screen.getByRole("option", { name: /Matrix Night/ });
  night.focus();
  fireEvent.keyDown(night, { key: "ArrowRight" });
  expect(document.activeElement).toBe(screen.getByRole("option", { name: /Paper/ }));
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  expect(onSkip).toHaveBeenCalledOnce();
  expect(onContinue).not.toHaveBeenCalled();
});

it("imports the fixture themes and repaints the sample with the confirmed selection", async () => {
  const { FirstRunTerminalLookGallery } = await import("../../packages/ui/src/studio/gallery/FirstRunTerminalLookGallery");
  render(<FirstRunTerminalLookGallery />);
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  const dialog = screen.getByRole("dialog", { name: /Import a terminal theme/ });
  fireEvent.click(within(dialog).getByRole("button", { name: "Import 3 themes" }));
  expect(await within(dialog).findByText(/Imported 3 themes/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByText("3 Ghostty themes found")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("3 themes imported");
  const paper = screen.getByRole("option", { name: /Paper/ });
  const expected = paper.querySelector<HTMLElement>(".matrix-terminal-theme-sample")!.style.background;
  fireEvent.click(paper);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(document.querySelector<HTMLElement>(".matrix-terminal-theme-sample")!.style.background).toBe(expected);
  fireEvent.click(screen.getByRole("button", { name: "Change terminal look" }));
  expect(screen.getByRole("option", { name: /Paper/ }).getAttribute("aria-selected")).toBe("true");
});

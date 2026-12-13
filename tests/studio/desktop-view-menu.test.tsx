// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopViewMenu } from "../../packages/ui/src/desktop-top-bar";

afterEach(cleanup);

it("opens Studio only when the host supplies and the user selects its View action", async () => {
  const onOpenStudio = vi.fn();
  const onModeChange = vi.fn();
  render(<DesktopViewMenu mode="canvas" onModeChange={onModeChange} onShowDesktop={vi.fn()} onOpenStudio={onOpenStudio} />);

  fireEvent.pointerDown(screen.getByRole("button", { name: "Workspace view" }), { button: 0, ctrlKey: false });
  expect(onOpenStudio).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Studio view" }));

  expect(onOpenStudio).toHaveBeenCalledTimes(1);
  expect(onModeChange).not.toHaveBeenCalled();
});

it("keeps the ordinary View choices when the host omits Studio", async () => {
  const onModeChange = vi.fn();
  render(<DesktopViewMenu mode="desktop" onModeChange={onModeChange} onShowDesktop={vi.fn()} />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "Workspace view" }), { button: 0, ctrlKey: false });

  expect(screen.queryByRole("menuitem", { name: "Studio view" })).toBeNull();
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Canvas view" }));
  expect(onModeChange).toHaveBeenCalledWith("canvas");
});

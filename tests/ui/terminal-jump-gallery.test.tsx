// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { TerminalJumpGallery } from "../../packages/ui/src/studio/gallery/TerminalJumpGallery";

afterEach(cleanup);

it("opens a terminal on the selected computer beside the original and keeps its address", async () => {
  render(<TerminalJumpGallery />);
  fireEvent.click(screen.getByRole("button", { name: "Find terminal" }));
  const picker = screen.getByRole("dialog", { name: "Find terminal" });
  const input = within(picker).getByRole("combobox");
  const results = await within(picker).findByRole("listbox", { name: "Terminals" });
  expect(within(results).getAllByRole("group")).toHaveLength(4);
  const first = within(picker).getAllByRole("option")[0]!;
  expect(first.querySelector("mark")?.textContent).toBe("deploy");
  expect(first.textContent).toContain("claude");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("region", { name: "release" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "preview" }).textContent).toContain("build:site/1");
});

it("opens the address in terminal output and keeps Escape on the current terminal", async () => {
  render(<TerminalJumpGallery />);
  const link = screen.getByRole("button", { name: "main:matrix-os-site/3" });
  fireEvent.focus(link);
  const card = screen.getByRole("group", { name: "Terminal address" });
  expect(card.textContent).toContain("~/matrix-os-site");
  expect(card.textContent).not.toContain("~/~/");
  expect(card.textContent).toContain("Links attach only");
  const attach = within(card).getByRole("button", { name: "Attach", exact: true });
  fireEvent.blur(link, { relatedTarget: attach });
  fireEvent.focus(attach);
  expect(within(card).getByRole("button", { name: "Attach", exact: true })).toBe(attach);
  fireEvent.click(attach);
  expect(screen.queryByRole("region", { name: "release" })).toBeNull();
  expect(screen.getByRole("region", { name: "deploy-check" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Find terminal" }));
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("region", { name: "deploy-check" })).toBeTruthy();
});

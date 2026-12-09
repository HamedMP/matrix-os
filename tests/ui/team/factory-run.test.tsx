// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, afterEach, expect, it } from "vitest";
import { FactoryRun } from "../../../packages/ui/src/team/factory/FactoryRun.js";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
});
afterEach(cleanup);
it("opens the selected verified run's evidence and merge card", () => {
  render(<FactoryRun ticketId="ENG-812" />);
  expect(screen.getByRole("heading", { name: "Verification gate" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "Antigravity" }).getAttribute("src")).toContain("antigravity.png");
  expect(screen.queryByText("Screenshot 1")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Screenshot 1" }));
  expect(screen.getByRole("dialog", { name: "Screenshot 1" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Open merge card" }));
  expect(screen.getByRole("dialog", { name: /PR #4133/ })).toBeTruthy();
});

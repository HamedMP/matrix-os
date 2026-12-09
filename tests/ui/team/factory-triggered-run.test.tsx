// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { FactoryTriggeredRun } from "../../../packages/ui/src/team/factory/FactoryTriggeredRun.js";

afterEach(cleanup);
it("follows the run back to the same ticket and its progress entries", () => {
  render(<FactoryTriggeredRun triggerId="linear" />);
  const source = screen.getByRole("link", { name: /Started from.*ENG-812/ });
  expect(source.getAttribute("href")).toBe("#ticket-ENG-812");
  fireEvent.click(source);
  expect(screen.getByRole("heading", { name: /ENG-812 · Add CSV export to reports/ }).closest("article")?.id).toBe("ticket-ENG-812");
  expect(screen.getByText(/Verification passed/)).toBeTruthy();
});

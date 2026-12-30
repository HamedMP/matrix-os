// @vitest-environment jsdom
// Outcome: the Figma comparison page renders every board, including each sidebar variant and status
// bar state. Fault detected: a primitive or shell component that throws with fixture data.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StudioGallery } from "@matrix-os/ui/studio";

afterEach(cleanup);

describe("StudioGallery", () => {
  it("renders every primitive and shell board with fixture data", () => {
    render(<StudioGallery />);
    for (const board of ["Status", "Pill", "Button", "Machine chip", "Rail", "Titlebar", "Sidebar board", "Tab bar", "Status bar", "Toast", "Empty state", "Palette row"]) {
      expect(screen.getByRole("region", { name: board })).toBeInTheDocument();
    }
    const sidebar = screen.getByRole("region", { name: "Sidebar board" });
    expect(within(sidebar).getByText("No computers yet")).toBeInTheDocument();
    expect(within(sidebar).getByText("Add a Matrix computer")).toBeInTheDocument();
    expect(screen.getByLabelText("Status bar offline")).toHaveTextContent("Main computer offline");
    expect(screen.getByLabelText("Status bar signed out")).toHaveTextContent("2 computers · Not signed in");
  });
});

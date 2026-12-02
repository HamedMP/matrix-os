// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Dialog as ElectronDialog } from "../../desktop/src/renderer/src/design/primitives";
import { windowBoundsOf } from "../../packages/ui/src/use-window-bounds";

const rect = (left: number, top: number, width: number, height: number) => (node: HTMLElement | null) => {
  if (node) node.getBoundingClientRect = () => new DOMRect(left, top, width, height);
};
afterEach(cleanup);

describe("alert dialogs stay in their window", () => {
  it.each(["data-os-window", "data-window-id", "data-canvas-window"])("finds the %s around the dialog", (attribute) => {
    render(<div ref={rect(100, 50, 600, 400)} {...{ [attribute]: "x" }}><i data-testid="anchor" /></div>);
    expect(windowBoundsOf(screen.getByTestId("anchor"))).toMatchObject({ left: 100, top: 50, width: 600, height: 400 });
  });

  it("uses only the visible part, and the viewport when that is too small", () => {
    render(<>
      <div ref={rect(-200, 50, 600, 400)} data-os-window><i data-testid="partly" /></div>
      <div ref={rect(-500, 50, 600, 400)} data-os-window><i data-testid="mostly" /></div>
    </>);
    expect(windowBoundsOf(screen.getByTestId("partly"))).toMatchObject({ left: 0, width: 400 });
    expect(windowBoundsOf(screen.getByTestId("mostly"))).toBeNull();
  });

  it("centers an Electron alert and dims only its window", () => {
    render(<div ref={rect(100, 50, 600, 400)} data-os-window>
      <ElectronDialog open onClose={() => {}} role="alertdialog" title="Archive?">Body</ElectronDialog>
    </div>);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.style).toMatchObject({ left: "400px", top: "250px", transform: "translate(-50%, -50%)" });
    const overlay = document.querySelector<HTMLElement>("[data-alert-overlay]")!;
    expect(overlay.style).toMatchObject({ left: "100px", top: "50px", width: "600px", height: "400px" });
  });
});

// @vitest-environment jsdom
// Outcome: Web Studio has the Computers page (surface parity with Electron) and offers only what Web can add.
// Faults detected: the surface missing on Web; SSH/WSL offered on Web without a local engine; Add opening the wrong page.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { studioHost, tabSurfaces } from "@matrix-os/ui/studio";
import { useConnectionHealth } from "../../shell/src/hooks/useConnectionHealth";
import "../../shell/src/components/studio/studio-registrations";
import { WebComputersPage } from "../../shell/src/components/studio/WebComputersPage";

afterEach(cleanup);

describe("Web Computers page", () => {
  it("is registered as the __computers__ surface", () => {
    expect(tabSurfaces.get("computers")?.component).toBe(WebComputersPage);
  });

  it("lists the Main computer and offers only a Matrix computer, opening Billing", () => {
    useConnectionHealth.setState({ state: "connected" });
    const openSettings = vi.fn();
    const unbind = studioHost.bind({ openTab: vi.fn(), openSettings });
    render(<WebComputersPage tabId="t" tabRef={{ kind: "builtin", computerId: "computer:primary", path: "__computers__" }} active />);
    expect(screen.getByRole("region", { name: "Main computer" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Add a computer/ }));
    const list = screen.getByRole("list", { name: "Add a computer" });
    expect(within(list).getAllByRole("button")).toHaveLength(1);
    fireEvent.click(within(list).getByRole("button", { name: /Matrix computer/ }));
    expect(openSettings).toHaveBeenCalledWith("billing");
    unbind();
  });
});

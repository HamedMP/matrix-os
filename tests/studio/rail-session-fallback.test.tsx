// @vitest-environment jsdom
// Outcome: on a dev build with no signed-in owner id (the dev/stub owner), More still opens
// "Customize the rail" (Figma section 91) with the default rail; pin, unpin and reset change the
// rail at once and are kept for the session only. Without the fallback, no owner means no picker.
// Faults detected: More inert on dev, a dev edit that reaches the account client, the session
// copy leaking into a new session, the fallback turning on for a signed-out production rail.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Rail, railItems, registerRailItem, registerStudioBuiltins, STUDIO_RAIL_ICONS, useAccountRailPreferences, type RailSdkClient,
} from "@matrix-os/ui/studio";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  registerStudioBuiltins();
  for (const id of ["agents", "team"] as const) {
    registerRailItem({ id, label: id[0]!.toUpperCase() + id.slice(1), icon: STUDIO_RAIL_ICONS[id] });
  }
});
afterEach(() => {
  cleanup();
  railItems.clear();
});

function Host({ getClient, sessionFallback }: { getClient: () => RailSdkClient | null; sessionFallback?: boolean }) {
  const customize = useAccountRailPreferences(null, getClient, { sessionFallback });
  return <Rail activeId="studio" isFlagOn={() => true} onSelect={() => undefined} customize={customize} />;
}

const railLabels = () => within(screen.getByRole("navigation", { name: "Studio" }))
  .getAllByRole("button").map((button) => button.getAttribute("aria-label"));

describe("rail preferences without a signed-in owner", () => {
  it("with the session fallback, More opens the picker and edits apply without reaching the account", async () => {
    const getClient = vi.fn(() => null);
    render(<Host getClient={getClient} sessionFallback />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    const picker = await screen.findByRole("dialog", { name: "Customize the rail" });
    await waitFor(() => expect(within(picker).getByRole("switch", { name: "Apps" })).toBeEnabled());
    fireEvent.click(within(picker).getByRole("switch", { name: "Apps" }));
    expect(railLabels()).not.toContain("Apps");
    await waitFor(() => expect(within(picker).getByText("Not pinned")).toBeInTheDocument());
    expect(within(picker).queryByRole("alert")).toBeNull();
    expect(getClient).not.toHaveBeenCalled();
  });

  it("a new session starts from the default rail again", async () => {
    const first = render(<Host getClient={() => null} sessionFallback />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    const picker = await screen.findByRole("dialog", { name: "Customize the rail" });
    await waitFor(() => expect(within(picker).getByRole("switch", { name: "Apps" })).toBeEnabled());
    fireEvent.click(within(picker).getByRole("switch", { name: "Apps" }));
    expect(railLabels()).not.toContain("Apps");
    first.unmount();
    render(<Host getClient={() => null} sessionFallback />);
    expect(railLabels()).toContain("Apps");
  });

  it("without the fallback, no owner means no picker", () => {
    render(<Host getClient={() => null} />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("dialog", { name: "Customize the rail" })).toBeNull();
  });
});

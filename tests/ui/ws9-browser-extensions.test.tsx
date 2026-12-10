// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserApp, type BrowserAppProps, type BrowserComputer, type BrowserExtension } from "../../packages/ui/src/browser-app/BrowserApp";

/**
 * Figma 34.14 `3148:95570`: password-manager and other extensions per computer profile, switched on or
 * off from an Extensions panel, and Annotate, which sends a note about the page to an agent.
 */
const build: BrowserComputer = { id: "build", name: "build-server", kind: "ssh", status: "online", streamed: false };

const EXTENSIONS: BrowserExtension[] = [
  { id: "1password", name: "1Password", kind: "password", scope: "This computer · personal", enabled: true },
  { id: "bitwarden", name: "Bitwarden", kind: "password", scope: "build-server · build", enabled: true },
  { id: "adblock", name: "Ad blocker", kind: "blocker", scope: "All profiles", enabled: false },
];

function renderBrowser(props: Partial<BrowserAppProps> = {}) {
  return render(
    <BrowserApp computers={[build]} platform="electron" renderStreamed={() => null}
      renderPage={(tab) => <div data-testid="page">{tab.url}</div>} initialUrl="http://localhost:5173/recipes" {...props} />,
  );
}

afterEach(cleanup);

describe("Browser extensions and annotate (Figma 34.14)", () => {
  it("opens an Extensions panel listing each extension's profile with a switch", () => {
    const onToggle = vi.fn();
    renderBrowser({ extensions: { items: EXTENSIONS, onToggle } });

    const button = screen.getByRole("button", { name: "Extensions" });
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    const panel = screen.getByRole("complementary", { name: "Extensions" });
    expect(panel.textContent).toContain("Per computer profile");
    const rows = within(panel).getAllByRole("listitem");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(["1Password", "Bitwarden", "Ad blocker"]);
    expect(rows[1]!.textContent).toContain("build-server · build");
    expect(within(rows[2]!).getByRole("switch", { name: "Ad blocker" }).getAttribute("aria-checked")).toBe("false");
    expect(panel.textContent).toContain("Agents ask before using saved passwords.");

    fireEvent.click(within(rows[2]!).getByRole("switch", { name: "Ad blocker" }));
    expect(onToggle).toHaveBeenCalledWith("adblock", true);
    // The panel sits right of the page.
    expect(screen.getByTestId("page").compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("starts an annotation from the toolbar", () => {
    const onAnnotate = vi.fn();
    renderBrowser({ onAnnotate });

    fireEvent.click(screen.getByRole("button", { name: "Annotate" }));
    expect(onAnnotate).toHaveBeenCalledWith(expect.objectContaining({ url: "http://localhost:5173/recipes" }), build);
  });

  it("confirms where an annotation went", () => {
    renderBrowser({ onAnnotate: vi.fn(), annotationNotice: "“Make these cards 2 columns on mobile” → sent to ux-pass" });
    expect(screen.getByRole("status", { name: "Annotation sent" }).textContent).toBe("“Make these cards 2 columns on mobile” → sent to ux-pass");
  });

  it("offers neither tool without its source", () => {
    renderBrowser();
    expect(screen.queryByRole("button", { name: "Extensions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Annotate" })).toBeNull();
  });
});

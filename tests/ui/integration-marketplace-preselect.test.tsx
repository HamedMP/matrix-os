// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationMarketplace } from "../../packages/ui/src/integrations/IntegrationMarketplace.js";

// D29 (apps open Settings › Connect Apps with a service preselected; WS-9
// routes settings://integrations?connect=<service>). User outcome: the app
// the owner was sent for is visible, highlighted and focused, even when its
// category is collapsed. Faults caught: the card hidden behind "View all",
// focus stolen again on every render, an unknown id highlighting nothing
// but still reporting "shown".
afterEach(cleanup);

const google = Array.from({ length: 6 }, (_, index) => ({ id: `google_extra_${index}`, name: `Google tool ${index}`, category: "google", authType: "oauth" as const }));
const services = [...google, { id: "outlook", name: "Outlook", category: "google", authType: "oauth" as const }];

describe("Connect Apps preselection", () => {
  it("shows, highlights and focuses the preselected app once, then reports it shown", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const onPreselectShown = vi.fn();
    const { rerender } = render(<IntegrationMarketplace services={services} connectedIds={[]} onConnect={() => undefined} preselectId="outlook" onPreselectShown={onPreselectShown} />);
    const card = screen.getByTestId("integration-card-outlook");
    expect(card.getAttribute("data-preselected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Connect Outlook" }));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(onPreselectShown).toHaveBeenCalledWith("outlook");
    rerender(<IntegrationMarketplace services={services} connectedIds={[]} onConnect={() => undefined} preselectId="outlook" onPreselectShown={onPreselectShown} />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("highlights and focuses a host-rendered row too (Electron)", () => {
    Element.prototype.scrollIntoView = vi.fn();
    const onPreselectShown = vi.fn();
    render(<IntegrationMarketplace services={services} connectedIds={[]} onConnect={() => undefined} preselectId="outlook" onPreselectShown={onPreselectShown}
      renderService={(service) => <button type="button">Open {service.name}</button>} />);
    expect(document.querySelector('[data-integration-id="outlook"]')?.getAttribute("data-preselected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open Outlook" }));
    expect(onPreselectShown).toHaveBeenCalledWith("outlook");
  });

  it("waits for the catalog, and ignores an id that is not in it", () => {
    const onPreselectShown = vi.fn();
    const { rerender } = render(<IntegrationMarketplace services={[]} connectedIds={[]} onConnect={() => undefined} preselectId="outlook" onPreselectShown={onPreselectShown} />);
    expect(onPreselectShown).not.toHaveBeenCalled();
    rerender(<IntegrationMarketplace services={services} connectedIds={[]} onConnect={() => undefined} preselectId="gmail" onPreselectShown={onPreselectShown} />);
    expect(onPreselectShown).not.toHaveBeenCalled();
    expect(document.querySelector("[data-preselected]")).toBeNull();
  });
});

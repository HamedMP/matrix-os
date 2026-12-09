// @vitest-environment jsdom
// Outcome: Web Studio's Apps page offers the same apps as the palette and Web Desktop, and is honest
// when the catalog fails. Faults detected: built-ins (Terminal, Files) missing from the page; a failed
// /api/apps request shown as "No apps yet" with no way to retry.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const queryFn = vi.fn();
vi.mock("@/api/apps", () => ({ appsQueryOptions: () => ({ queryKey: ["apps-page-test"], queryFn }) }));

import { WebAppsPage } from "../../shell/src/components/studio/WebAppsPage";

afterEach(() => { cleanup(); queryFn.mockReset(); });

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><WebAppsPage onOpen={vi.fn()} onBack={vi.fn()} /></QueryClientProvider>);
}

describe("Web Studio Apps page", () => {
  it("lists built-ins next to installed apps", async () => {
    queryFn.mockResolvedValue([{ name: "Notes", path: "/files/apps/notes/index.html", slug: "notes" }]);
    renderPage();
    await waitFor(() => expect(screen.getByText("Notes")).toBeInTheDocument());
    expect(screen.getByText("Terminal")).toBeInTheDocument();
    expect(screen.getByText("Files")).toBeInTheDocument();
    // Figma 3b.8 cards: a built-in says "Built in"; an installed app makes no claim about its origin.
    expect(screen.getByRole("button", { name: /^Terminal/ })).toHaveTextContent("Built in");
    expect(screen.getByRole("button", { name: /^Notes/ })).toHaveTextContent(/^Notes$/);
  });

  it("a failed catalog says so with a retry, and built-ins stay launchable", async () => {
    queryFn.mockRejectedValueOnce(new Error("boom")).mockResolvedValue([{ name: "Notes", path: "/files/apps/notes/index.html", slug: "notes" }]);
    renderPage();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Installed apps couldn't load"));
    expect(screen.queryByText("No apps yet")).toBeNull();
    expect(screen.getByText("Terminal")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByText("Notes")).toBeInTheDocument());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

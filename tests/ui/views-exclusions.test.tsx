// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InstalledViews } from "../../packages/ui/src/views-plugins";

afterEach(cleanup);
const studio = { id: "studio", title: "Studio", description: "d", icon: "app", tier: "builtin", publisher: "Matrix", publisherVerified: true, version: "1.0.0", enabled: true, isDefault: true, permissions: [], state: "ready", skin: false };

// Codex P2: an app whose view was refused looked like "No installed views".
describe("excluded views in Views & plugins", () => {
  it("lists each refused view with its reason", () => {
    render(<InstalledViews views={{ items: [studio], excluded: [{ app: "agents-first", reason: "invalid_contribution" }, { app: "big", reason: "too_many" }] } as never} onToggle={vi.fn()} />);
    const list = screen.getByRole("list", { name: "Views not shown" });
    expect(list.textContent).toContain("agents-first: not shown, because its view description isn't valid.");
    expect(list.textContent).toContain("big: not shown, because it adds more views than an app may.");
    expect(screen.queryByText("No installed views from other publishers yet")).toBeNull();
  });
});

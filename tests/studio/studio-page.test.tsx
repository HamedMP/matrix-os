// @vitest-environment jsdom
// Outcome: a registered tab surface can be a full page (Figma 4.3 Agents `3064:23613`): hosts read `page` from
// its metadata, and the page draws one header row with Back to app, title, meta and actions.
// Faults detected: page metadata lost for a registered surface, a page header without Back when hosted,
// Back that does not call the host, a header showing Back when the surface is not a page.
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerTabSurface, StudioPageHeader, tabSurfaceMeta, tabSurfaces } from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); tabSurfaces.clear(); });

const Empty = () => null;

// QA receipt (fid-polish 5a15ef5): the Agents tab row jumped ~10px between Running and Activity because the
// header grew with its actions; a fixed-height header keeps everything below it in place.
it("the page header has a fixed height, not a minimum", () => {
  // jsdom gives import.meta.url an http: scheme here, so read from the repo root (Vitest's working directory).
  const css = readFileSync(join(process.cwd(), "packages/ui/src/studio/shell/shell.css"), "utf8");
  const start = css.indexOf(".st-page-header {");
  expect(start).toBeGreaterThanOrEqual(0);
  const rule = css.slice(start, css.indexOf("}", start));
  expect(rule).toMatch(/[^-]height:\s*56px;/);
  expect(rule).not.toMatch(/min-height/);
  expect(rule).toMatch(/flex:\s*none;/);
});

describe("Studio page mode", () => {
  it("a page surface's metadata says page; others do not", () => {
    registerTabSurface({ id: "builtin:__agents__", kind: "builtin", path: "__agents__", page: true, component: Empty });
    registerTabSurface({ id: "builtin:__notes-test__", kind: "builtin", path: "__notes-test__", component: Empty });
    expect(tabSurfaceMeta({ kind: "builtin", computerId: "local", path: "__agents__" }).page).toBe(true);
    expect(tabSurfaceMeta({ kind: "builtin", computerId: "local", path: "__notes-test__" }).page).toBe(false);
    expect(tabSurfaceMeta(null).page).toBe(false);
  });

  it("the header shows Back to app only when hosted as a page, and Back calls the host", () => {
    const onBack = vi.fn();
    const { rerender } = render(<StudioPageHeader title="Agents" meta="10 across 3 computers" onBack={onBack} actions={<button type="button">New agent</button>} />);
    expect(screen.getByRole("heading", { name: "Agents" })).toBeInTheDocument();
    expect(screen.getByText("10 across 3 computers")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Back to app/ }));
    expect(onBack).toHaveBeenCalledTimes(1);
    rerender(<StudioPageHeader title="Agents" />);
    expect(screen.queryByRole("button", { name: /Back to app/ })).toBeNull();
  });
});

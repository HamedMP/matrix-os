// @vitest-environment jsdom

import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExpandableFileTree, type InspectorTreeEntry } from "../../desktop/src/renderer/src/features/panels/ExpandableFileTree";
import { useInspectorFileViews } from "../../desktop/src/renderer/src/stores/files-navigation";

// The gateway listing never returns dot entries.
const LISTINGS: Record<string, InspectorTreeEntry[]> = {
  "": [{ path: "apps", kind: "directory" }, { path: "notes.md", kind: "file" }],
  ".config": [{ path: ".config/stripe", kind: "directory" }],
  ".config/stripe": [{ path: ".config/stripe/credentials.json", kind: "file" }],
};

const scrollIntoView = vi.fn();

beforeEach(() => {
  useInspectorFileViews.setState(useInspectorFileViews.getInitialState(), true);
  Element.prototype.scrollIntoView = scrollIntoView;
});

afterEach(() => {
  cleanup();
  scrollIntoView.mockReset();
});

function renderTree(selectedPath: string) {
  const loadDirectory = vi.fn(async (path: string) => LISTINGS[path] ?? []);
  render(<ExpandableFileTree rootLabel="Matrix Home" loadDirectory={loadDirectory} onOpenFile={vi.fn()} selectedPath={selectedPath} revealKey="request-1" />);
  return loadDirectory;
}

describe("ExpandableFileTree hidden-folder reveal", () => {
  it("expands a hidden folder chain to the selected file and centres it", async () => {
    renderTree(".config/stripe/credentials.json");

    const file = await screen.findByRole("button", { name: "Open file .config/stripe/credentials.json" });
    expect(file.getAttribute("aria-current")).toBe("true");
    const hidden = screen.getByRole("button", { name: "Collapse folder .config" });
    expect(hidden.getAttribute("data-hidden-entry")).toBe("true");
    expect(screen.getByRole("button", { name: "Collapse folder .config/stripe" })).toBeTruthy();
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" }));
  });

  it("reveals a hidden file at the root as a file", async () => {
    renderTree(".zshrc");

    const file = await screen.findByRole("button", { name: "Open file .zshrc" });
    expect(file.getAttribute("aria-current")).toBe("true");
  });

  it("keeps unrelated hidden entries out of the tree", async () => {
    renderTree("notes.md");

    await screen.findByRole("button", { name: "Open file notes.md" });
    expect(screen.queryByRole("button", { name: /\.config/ })).toBeNull();
  });
});

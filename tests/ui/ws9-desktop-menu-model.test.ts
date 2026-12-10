import { describe, expect, it } from "vitest";
import {
  buildAppMenuItems,
  buildDesktopBackgroundMenuItems,
  type DesktopMenuItem,
} from "../../packages/ui/src/desktop/desktop-menu-model";

const noop = () => {};

function labels(items: DesktopMenuItem[]): string[] {
  return items.map((item) => item.kind === "separator" ? "—" : item.label);
}

describe("WS-9 shared Desktop menu model", () => {
  it("lists every app item in Figma 35.2 order when all interfaces exist", () => {
    const items = buildAppMenuItems("Notes", {
      open: noop,
      openInNewWindow: noop,
      fullScreen: noop,
      installToMac: noop,
      share: noop,
      rename: noop,
      changeIcon: noop,
      getInfo: noop,
      moveToFolder: [{ kind: "action", id: "folder-a", label: "Work", onSelect: noop }],
      remove: noop,
      uninstall: noop,
    });
    expect(labels(items)).toEqual([
      "Open", "Open in new window", "Full screen", "—",
      "Install to Mac", "Share…", "—",
      "Rename", "Change icon…", "Get info", "—",
      "Move to folder", "—",
      "Remove Notes from Desktop", "Uninstall from Matrix…",
    ]);
    expect(items.find((item) => item.kind === "action" && item.id === "uninstall")).toMatchObject({ danger: true });
    // Hamed (13:0x, supersedes Decision 41): ⌘⌥N is New folder, so Open in new window is ⌘⌥O.
    expect(items.find((item) => item.kind === "action" && item.id === "open-new-window")).toMatchObject({ shortcut: "Mod+Alt+O" });
  });

  it("hides Install to Mac, Share and Uninstall without their interfaces and never leaves a dangling separator", () => {
    const items = buildAppMenuItems("Notes", { open: noop, rename: noop, getInfo: noop, remove: noop });
    expect(labels(items)).toEqual(["Open", "—", "Rename", "Get info", "—", "Remove Notes from Desktop"]);
    expect(labels(items)).not.toContain("Install to Mac");
    expect(labels(items)).not.toContain("Share…");
    expect(labels(items)).not.toContain("Uninstall from Matrix…");
  });

  it("builds the Desktop menu in Figma 35.3 order with the current choices checked", () => {
    const items = buildDesktopBackgroundMenuItems({
      newFolder: noop,
      newApp: noop,
      tidy: noop,
      preferences: { sortBy: "kind", iconSize: "l", showIcons: true, sort: noop, setIconSize: noop, setShowIcons: noop },
      changeBackground: noop,
      openInFiles: noop,
      paste: { available: false, onSelect: noop },
      displaySettings: noop,
    });
    expect(labels(items)).toEqual([
      "New folder", "New app", "—",
      "Tidy up", "Sort by", "Icon size", "—",
      "Change background…", "Hide desktop icons", "Open in Files", "—",
      "Paste", "Display settings",
    ]);
    const sort = items.find((item) => item.kind === "submenu" && item.id === "sort-by");
    expect(sort?.kind === "submenu" ? sort.items.filter((item) => item.kind === "radio" && item.checked).map((item) => item.id) : []).toEqual(["sort-kind"]);
    expect(items.find((item) => item.kind === "action" && item.id === "paste")).toMatchObject({ disabled: true });
  });

  it("offers Show desktop icons once they are hidden, and keeps only Tidy and background when preferences are off", () => {
    const hidden = buildDesktopBackgroundMenuItems({
      preferences: { sortBy: null, iconSize: "m", showIcons: false, sort: noop, setIconSize: noop, setShowIcons: noop },
    });
    expect(labels(hidden)).toContain("Show desktop icons");
    expect(labels(buildDesktopBackgroundMenuItems({ tidy: noop, changeBackground: noop }))).toEqual([
      "Tidy up", "—", "Change background…",
    ]);
  });
});

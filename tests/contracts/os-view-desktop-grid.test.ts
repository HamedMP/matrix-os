import { describe, expect, it } from "vitest";
import {
  fitOsViewDesktopIconsToViewport,
  restoreTidiedOsViewDesktopIcons,
  snapOsViewDesktopIcon,
  tidyOsViewDesktopIcons,
} from "@matrix-os/contracts";

const BOUNDS = { width: 1280, height: 640 };
const icon = (path: string, x: number, y: number) => ({ path, x, y });

describe("snapping a dropped desktop icon", () => {
  it("uses the nearest grid slot", () => {
    expect(snapOsViewDesktopIcon([icon("a", 20, 20)], "a", { x: 25, y: 118 }, BOUNDS)).toEqual({ x: 20, y: 112 });
  });

  it("uses the next nearest slot when another icon is there, and leaves that icon alone", () => {
    const icons = [icon("a", 400, 400), icon("b", 20, 112)];
    const slot = snapOsViewDesktopIcon(icons, "a", { x: 24, y: 130 }, BOUNDS);
    expect(slot).toEqual({ x: 20, y: 204 });
    expect(icons).toEqual([icon("a", 400, 400), icon("b", 20, 112)]);
  });

  it("counts the icon's own slot as free", () => {
    expect(snapOsViewDesktopIcon([icon("a", 20, 20)], "a", { x: 30, y: 26 }, BOUNDS)).toEqual({ x: 20, y: 20 });
  });

  it("finds nothing on a full desktop", () => {
    const small = { width: 84, height: 84 };
    expect(snapOsViewDesktopIcon([icon("a", 300, 300), icon("b", 20, 20)], "a", { x: 20, y: 20 }, small)).toBeNull();
  });
});

describe("tidying desktop icons", () => {
  // The approved mockup's "Today" positions.
  const messy = [
    icon("chat", 18, 22), icon("files", 24, 98), icon("vscode", 24, 170), icon("browser", 25, 248),
    icon("terminal", 106, 16), icon("editor", 110, 102), icon("settings", 112, 174), icon("notes", 109, 252),
  ];

  it("keeps two columns in their order and lines them up", () => {
    expect(tidyOsViewDesktopIcons(messy, BOUNDS)).toEqual([
      icon("chat", 20, 20), icon("files", 20, 112), icon("vscode", 20, 204), icon("browser", 20, 296),
      icon("terminal", 108, 20), icon("editor", 108, 112), icon("settings", 108, 204), icon("notes", 108, 296),
    ]);
    expect(messy[0]).toEqual(icon("chat", 18, 22));
  });

  it("gives every icon its own slot when they do not fit the screen", () => {
    const many = Array.from({ length: 100 }, (_, index) => icon(`app-${index}`, 30 + (index % 5), 40 + index));
    const tidied = tidyOsViewDesktopIcons(many, { width: 400, height: 640 });
    expect(new Set(tidied.map(({ x, y }) => `${x},${y}`)).size).toBe(100);
    expect(new Set(tidied.map(({ path }) => path)).size).toBe(100);
    expect(fitOsViewDesktopIconsToViewport(tidied, { width: 400, height: 640 })).toHaveLength(100);
  });

  it("keeps saved coordinates valid for the most icons on the shortest desktop", () => {
    const many = Array.from({ length: 512 }, (_, index) => icon(`app-${index}`, 20, 20));
    const tidied = tidyOsViewDesktopIcons(many, { width: 320, height: 90 });
    expect(new Set(tidied.map(({ x, y }) => `${x},${y}`)).size).toBe(512);
    expect(Math.max(...tidied.map(({ x }) => x))).toBeLessThanOrEqual(16_384);
  });

  it("closes empty columns, keeping the columns' order", () => {
    const at = (path: string, x: number, y: number) => ({ path, x, y });
    const tidied = tidyOsViewDesktopIcons([
      at("chat", 20, 20), at("code", 20, 204), at("editor", 108, 112),
      at("notes", 372, 664), at("files", 460, 388), at("terminal", 724, 296),
    ], { width: 1800, height: 1040 });
    expect(tidied.map(({ path, x, y }) => [path, x, y])).toEqual([
      ["chat", 20, 20], ["code", 20, 112], ["editor", 108, 20],
      ["notes", 196, 20], ["files", 284, 20], ["terminal", 372, 20],
    ]);
  });

  it("changes nothing when run again", () => {
    for (const [icons, bounds] of [
      [messy, BOUNDS],
      [Array.from({ length: 100 }, (_, index) => icon(`app-${index}`, (index * 37) % 1200, (index * 53) % 600)), BOUNDS],
      [Array.from({ length: 60 }, (_, index) => icon(`app-${index}`, 30, index)), { width: 400, height: 400 }],
    ] as const) {
      const once = tidyOsViewDesktopIcons(icons, bounds);
      const byPath = (list: typeof once) => new Map(list.map((entry) => [entry.path, entry]));
      expect(byPath(tidyOsViewDesktopIcons(once, bounds))).toEqual(byPath(once));
    }
  });
});

it("undoes a tidy only for icons still where it put them", () => {
  const previous = [icon("a", 33, 21), icon("b", 9, 150)];
  const tidied = [icon("a", 20, 20), icon("b", 20, 112)];
  const now = [icon("a", 640, 320), icon("b", 20, 112), icon("new", 108, 20)];
  expect(restoreTidiedOsViewDesktopIcons(now, previous, tidied)).toEqual([icon("a", 640, 320), icon("b", 9, 150), icon("new", 108, 20)]);
});

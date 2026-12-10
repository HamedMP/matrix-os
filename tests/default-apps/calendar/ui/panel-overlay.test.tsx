// @vitest-environment jsdom
/**
 * The composer and the agent are transient panels: they open as a sheet over
 * the calendar at every window width instead of taking a column from it, so
 * the grid keeps its width (UX guide rule 3, no layout shift). Escape closes
 * them and focus goes back to the control that opened them.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setup } from "./helpers";

afterEach(cleanup);

const css = readFileSync(resolve(process.cwd(), "home/apps/calendar/src/styles.css"), "utf8");

function toolbarButton(name: string): HTMLElement {
  return within(screen.getByRole("toolbar", { name: "Calendar" })).getByRole("button", { name });
}

function frame(): HTMLElement {
  const element = document.querySelector<HTMLElement>(".oui-frame");
  if (!element) throw new Error("No app frame");
  return element;
}

/** The parts of the layout that decide how wide the grid is. */
function gridLayout() {
  const main = document.querySelector<HTMLElement>(".oui-frame__main");
  return {
    frameClass: frame().className,
    bodyChildren: [...(document.querySelector(".oui-frame__body")?.children ?? [])].map((child) => child.className),
    gridParent: main?.querySelector(".cal-view")?.parentElement?.className,
  };
}

/** Top-level rules only: a rule inside a width media query does not apply to wide windows. */
function topLevelRule(selector: string): string {
  const topLevel = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return topLevel.match(new RegExp(`^${escaped}\\s*\\{([^}]*)\\}`, "m"))?.[1] ?? "";
}

describe("calendar transient panels overlay the grid", () => {
  it("opens the composer over the grid without adding a column", async () => {
    await setup();
    const before = gridLayout();
    fireEvent.click(toolbarButton("New event"));
    const sheet = screen.getByRole("complementary", { name: "Event composer" });
    expect(gridLayout()).toEqual(before);
    expect(frame().classList.contains("has-right")).toBe(false);
    expect(sheet.closest(".oui-frame__main")).not.toBeNull();
    expect(sheet.classList.contains("cal-sheet")).toBe(true);
  });

  it("opens the agent over the grid without adding a column", async () => {
    await setup();
    const before = gridLayout();
    fireEvent.click(toolbarButton("Agent"));
    const sheet = screen.getByRole("complementary", { name: "Agent" });
    expect(gridLayout()).toEqual(before);
    expect(sheet.classList.contains("cal-sheet")).toBe(true);
    expect(sheet.contains(document.activeElement)).toBe(true);
  });

  it("positions the sheet over the grid at every width, with its own scroll", () => {
    const sheet = topLevelRule(".cal-sheet");
    expect(sheet).toMatch(/position:\s*absolute/);
    expect(sheet).toMatch(/overflow:\s*hidden/);
    expect(topLevelRule(".cal-stage")).toMatch(/position:\s*relative/);
    expect(css).not.toMatch(/\.oui-frame__panel/);
  });

  it("closes the agent with Escape and returns focus to its toolbar button", async () => {
    await setup();
    const trigger = toolbarButton("Agent");
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.keyDown(document.activeElement ?? window, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Agent" })).toBeNull();
    expect(document.activeElement).toBe(toolbarButton("Agent"));
  });

  it("closes the composer with Escape and returns focus to the New event button", async () => {
    await setup();
    const trigger = toolbarButton("New event");
    trigger.focus();
    fireEvent.click(trigger);
    const title = within(screen.getByRole("form", { name: "New event" })).getByLabelText("Title");
    expect(document.activeElement).toBe(title);
    fireEvent.keyDown(title, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Event composer" })).toBeNull();
    expect(document.activeElement).toBe(toolbarButton("New event"));
  });
});

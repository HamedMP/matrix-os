import { expect, test } from "vitest";
import { moveTab, orderedTabs, pin } from "./order";

const original = ["agent", "shell", "review", "notes"];

test("dragging reorders sessions within the place and pins stay first", () => {
  let state = moveTab(original, { order: [], pins: [] }, "shell", "agent");
  expect(orderedTabs(original, state)).toEqual(["shell", "agent", "review", "notes"]);
  state = pin(original, state, "review");
  state = moveTab(original, state, "notes", "review");
  expect(orderedTabs(original, state)).toEqual(["review", "notes", "shell", "agent"]);
  expect(state.pins).toEqual(["review"]);
  state = pin(original, state, "review");
  expect(state.pins).toEqual([]);
  expect(orderedTabs(original.filter(id => id !== "shell"), state)).toEqual(["review", "notes", "agent"]);
});

test("dragging a pinned tab across the divider stops at the last pinned tab", () => {
  const state = { order: original, pins: ["agent", "shell"] };
  expect(orderedTabs(original, moveTab(original, state, "agent", "notes"))).toEqual([
    "shell", "agent", "review", "notes",
  ]);
});

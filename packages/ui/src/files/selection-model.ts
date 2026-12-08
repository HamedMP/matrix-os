/**
 * Multi-select for file rows (spec 2787 F-3): click selects one, ⌘/Ctrl-click
 * toggles, Shift-click selects the range from the anchor, arrow keys move the
 * focus and Shift+arrow extends. Pure, so every surface behaves the same.
 */
export interface FileSelection {
  selected: readonly string[];
  anchor: string | null;
  focus: string | null;
}

export const EMPTY_SELECTION: FileSelection = Object.freeze({ selected: [], anchor: null, focus: null });

export type SelectionGesture =
  | { kind: "click"; name: string; toggle?: boolean; range?: boolean }
  | { kind: "move"; delta: -1 | 1; extend?: boolean }
  | { kind: "all" }
  | { kind: "clear" };

function rangeBetween(order: readonly string[], from: string, to: string): string[] {
  const start = order.indexOf(from);
  const end = order.indexOf(to);
  if (start === -1 || end === -1) return [to];
  const [low, high] = start <= end ? [start, end] : [end, start];
  return order.slice(low, high + 1);
}

export function applySelectionGesture(
  selection: FileSelection,
  order: readonly string[],
  gesture: SelectionGesture,
): FileSelection {
  switch (gesture.kind) {
    case "clear":
      return EMPTY_SELECTION;
    case "all":
      return { selected: [...order], anchor: order[0] ?? null, focus: order.at(-1) ?? null };
    case "click": {
      if (gesture.range && selection.anchor) {
        return { selected: rangeBetween(order, selection.anchor, gesture.name), anchor: selection.anchor, focus: gesture.name };
      }
      if (gesture.toggle) {
        const has = selection.selected.includes(gesture.name);
        return {
          selected: has ? selection.selected.filter((name) => name !== gesture.name) : [...selection.selected, gesture.name],
          anchor: gesture.name,
          focus: gesture.name,
        };
      }
      return { selected: [gesture.name], anchor: gesture.name, focus: gesture.name };
    }
    case "move": {
      if (order.length === 0) return EMPTY_SELECTION;
      const current = selection.focus ? order.indexOf(selection.focus) : -1;
      const nextIndex = current === -1
        ? (gesture.delta > 0 ? 0 : order.length - 1)
        : Math.min(order.length - 1, Math.max(0, current + gesture.delta));
      const next = order[nextIndex]!;
      if (gesture.extend && selection.anchor) {
        return { selected: rangeBetween(order, selection.anchor, next), anchor: selection.anchor, focus: next };
      }
      return { selected: [next], anchor: next, focus: next };
    }
    default: {
      const exhaustive: never = gesture;
      return exhaustive;
    }
  }
}

/** Drops names that left the listing (after a refresh), keeping order. */
export function reconcileSelection(selection: FileSelection, order: readonly string[]): FileSelection {
  const present = new Set(order);
  const selected = selection.selected.filter((name) => present.has(name));
  return {
    selected,
    anchor: selection.anchor && present.has(selection.anchor) ? selection.anchor : selected[0] ?? null,
    focus: selection.focus && present.has(selection.focus) ? selection.focus : selected.at(-1) ?? null,
  };
}

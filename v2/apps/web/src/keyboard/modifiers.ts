export const modifiers = ["⌘", "⌥", "⌃", "⌘⌃", "⌘⌥"] as const;
export type Modifier = (typeof modifiers)[number];
export type BindingGroup = "place" | "computer";
export type Bindings = Readonly<Record<BindingGroup, Modifier>>;

export const defaultBindings: Bindings = { place: "⌘", computer: "⌘⌃" };

export const assignModifier = (
  current: Bindings,
  group: BindingGroup,
  modifier: Modifier,
): { readonly bindings: Bindings; readonly swapped: BindingGroup | null } => {
  const other: BindingGroup = group === "place" ? "computer" : "place";
  if (current[other] !== modifier) return { bindings: { ...current, [group]: modifier }, swapped: null };
  return { bindings: { ...current, [group]: modifier, [other]: current[group] }, swapped: other };
};

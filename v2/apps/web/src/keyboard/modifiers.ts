export const modifiers = ["⌘", "⌥", "⌃", "⌘⌃", "⌘⌥"] as const;
export type Modifier = (typeof modifiers)[number];
export const bindingGroups = ["place", "session", "computer"] as const;
export type BindingGroup = (typeof bindingGroups)[number];
export type Bindings = Readonly<Record<BindingGroup, Modifier>>;

export const defaultBindings: Bindings = { place: "⌘", session: "⌥", computer: "⌘⌃" };

export const assignModifier = (
  current: Bindings,
  group: BindingGroup,
  modifier: Modifier,
): { readonly bindings: Bindings; readonly swapped: BindingGroup | null } => {
  const other = bindingGroups.find((candidate) => candidate !== group && current[candidate] === modifier) ?? null;
  if (other === null) return { bindings: { ...current, [group]: modifier }, swapped: null };
  return { bindings: { ...current, [group]: modifier, [other]: current[group] }, swapped: other };
};

export interface TabOrder {
  order: readonly string[];
  pins: readonly string[];
}

export function orderedTabs(ids: readonly string[], state: TabOrder): string[] {
  const ordered = [...state.order.filter(id => ids.includes(id)), ...ids.filter(id => !state.order.includes(id))];
  return [...ordered.filter(id => state.pins.includes(id)), ...ordered.filter(id => !state.pins.includes(id))];
}

export function pin(ids: readonly string[], state: TabOrder, id: string): TabOrder {
  if (!ids.includes(id)) return state;
  const pins = state.pins.includes(id) ? state.pins.filter(item => item !== id) : [...state.pins, id];
  const rest = orderedTabs(ids, state).filter(item => item !== id);
  rest.splice(rest.filter(item => pins.includes(item)).length, 0, id);
  return { order: rest, pins };
}

export function moveTab(ids: readonly string[], state: TabOrder, id: string, dest: string): TabOrder {
  if (id === dest || !ids.includes(id) || !ids.includes(dest)) return state;
  const items = orderedTabs(ids, state);
  const rest = items.filter(item => item !== id);
  const boundary = rest.filter(item => state.pins.includes(item)).length;
  const at = items.indexOf(dest);
  rest.splice(state.pins.includes(id) ? Math.min(at, boundary) : Math.max(at, boundary), 0, id);
  return { ...state, order: rest };
}

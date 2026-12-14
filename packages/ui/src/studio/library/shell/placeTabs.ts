import { moveTab, pin, type TabOrder } from "../ui/order";
import type { LibraryLocation } from "./nav";

type PlaceLocation = Extract<LibraryLocation, { place: string }>;
interface PlaceTab { id: string; preview: boolean; pinned?: boolean; location: PlaceLocation }

export interface PlaceState {
  tabs: readonly PlaceTab[];
  active?: string;
}

const LIMIT = 100;
export const overview = (place: string): PlaceLocation => ({ kind: "overview", place });
const sessions: LibraryLocation = { kind: "sessions" };

export function remember(state: PlaceState, location: PlaceLocation): PlaceState {
  return { ...state, tabs: state.tabs.map(tab => tab.id === location.place ? { ...tab, location } : tab) };
}

export function keepPlace(state: PlaceState, location?: PlaceLocation): PlaceState {
  const saved = location ? remember(state, location) : state;
  if (!saved.tabs.some(tab => tab.id === state.active && tab.preview)) return saved;
  return { ...saved, tabs: saved.tabs.map(tab => tab.id === state.active && tab.preview ? { ...tab, preview: false } : tab) };
}

export function previewPlace(state: PlaceState, id: string): PlaceState {
  const active = { ...state, active: id };
  if (state.tabs.some(tab => tab.id === id)) return state.active === id ? keepPlace(active) : active;
  const tab = { id, preview: true, location: overview(id) };
  const reusable = state.tabs.findIndex(item => item.preview);
  if (reusable >= 0) return { ...active, tabs: state.tabs.map((item, index) => index === reusable ? tab : item) };
  const removable = state.tabs.findIndex(item => !item.pinned && item.id !== state.active);
  if (state.tabs.length >= LIMIT && removable < 0) return state;
  const tabs = state.tabs.length >= LIMIT ? state.tabs.filter((_, index) => index !== removable) : state.tabs;
  return { ...active, tabs: [...tabs, tab] };
}

export function openPlace(state: PlaceState, id: string, engage = true) {
  const tab = state.tabs.find(item => item.id === id);
  if (!tab) return { state, location: overview(id) };
  const active = { ...state, active: id };
  return { state: engage ? keepPlace(active) : active, location: tab.location };
}

export function closePlace(state: PlaceState, id: string): { state: PlaceState; location?: LibraryLocation } {
  const index = state.tabs.findIndex(tab => tab.id === id);
  if (index < 0) return { state };
  const tabs = state.tabs.filter(tab => tab.id !== id);
  if (state.active !== id) return { state: { ...state, tabs } };
  const next = tabs[index] ?? tabs[index - 1];
  if (!next) return { state: { tabs }, location: sessions };
  return openPlace({ tabs, active: next.id }, next.id, false);
}

function arrange(state: PlaceState, change: (ids: string[], order: TabOrder) => TabOrder, id: string): PlaceState {
  const ids = state.tabs.map(tab => tab.id);
  const order = change(ids, { order: ids, pins: state.tabs.filter(tab => tab.pinned).map(tab => tab.id) });
  return { ...state, tabs: order.order.flatMap(key => {
    const tab = state.tabs.find(item => item.id === key);
    return tab ? [{ ...tab, pinned: order.pins.includes(key), preview: key !== id && tab.preview }] : [];
  }) };
}

export const pinPlace = (state: PlaceState, id: string) => arrange(state, (ids, order) => pin(ids, order, id), id);
export const movePlace = (state: PlaceState, id: string, dest: string) => arrange(state, (ids, order) => moveTab(ids, order, id, dest), id);

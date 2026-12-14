import { z } from "zod/v4";
import type { TabOrder } from "../ui/order";
import type { PlaceState } from "./placeTabs";

export interface LibraryLayout {
  placesVisible: boolean;
  places: PlaceState;
  sessions: Record<string, TabOrder>;
}

const id = z.string().min(1).max(1024);
const order = z.object({ order: z.array(id).max(500), pins: z.array(id).max(500) });
const stored = z.object({
  version: z.literal(1),
  placesVisible: z.boolean(),
  active: id.optional(),
  places: z.array(z.object({ id, pinned: z.boolean().optional() })).max(100),
  sessions: z.array(z.tuple([id, order])).max(100),
});

export function readLibraryLayout(raw: string | null): LibraryLayout | undefined {
  if (!raw || raw.length > 200_000) return undefined;
  try {
    const parsed = stored.safeParse(JSON.parse(raw));
    if (!parsed.success) return undefined;
    const { placesVisible, active, sessions, places } = parsed.data;
    const tabs = places.map(({ id, pinned }) => ({ id, pinned, preview: false, location: { kind: "overview", place: id } as const }));
    return { placesVisible, places: { tabs, active }, sessions: Object.fromEntries(sessions) };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

export function writeLibraryLayout({ placesVisible, places, sessions }: LibraryLayout) {
  const saved = places.tabs.filter(tab => !tab.preview);
  const preferred = saved.find(tab => tab.id === places.active) ?? saved[0];
  return JSON.stringify({
    version: 1,
    placesVisible,
    active: preferred?.id,
    places: saved.map(({ id, pinned }) => ({ id, pinned })),
    sessions: Object.entries(sessions).slice(-100).map(([id, value]) => [id, {
      order: value.order.slice(0, 500), pins: value.pins.slice(0, 500),
    }]),
  });
}

export const domain = ["Computers", "Projects", "Spaces"] as const;
export type Directory = typeof domain[number];
export type LibraryLocation =
  | { kind: "overview"; place: string; section?: string }
  | { kind: "session"; place: string; tab: string }
  | { kind: "host"; tab?: string }
  | { kind: "sessions"; view?: "All sessions" | "Agents" | "Terminals" | "Chats" }
  | { kind: "directory"; directory: Directory }
  | { kind: "new-project" };

export interface Navigation {
  entries: readonly LibraryLocation[];
  at: number;
}

const LIMIT = 80;
export const loc = (navigation: Navigation) => navigation.entries[navigation.at];
export const initialNavigation = (location: LibraryLocation): Navigation => ({ entries: [location], at: 0 });

export function visit(navigation: Navigation, location: LibraryLocation): Navigation {
  if (JSON.stringify(loc(navigation)) === JSON.stringify(location)) return navigation;
  const entries = [...navigation.entries.slice(0, navigation.at + 1), location].slice(-LIMIT);
  return { entries, at: entries.length - 1 };
}

export function stepHistory(navigation: Navigation, direction: -1 | 1, available: (location: LibraryLocation) => boolean = () => true): Navigation {
  for (let at = navigation.at + direction; at >= 0 && at < navigation.entries.length; at += direction) {
    const candidate = navigation.entries[at];
    if (candidate && available(candidate)) return { ...navigation, at };
  }
  return navigation;
}

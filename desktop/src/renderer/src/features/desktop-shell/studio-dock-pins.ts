import type { DesktopDestination } from "./DesktopIconGrid";
import type { StudioDockPin } from "./StudioDock";

// Figma 8.3 dock order. Tasks (the "kiki" slot) is held until its destination exists.
const LEADING: readonly Omit<StudioDockPin, "open">[] = [
  { id: "work", title: "Chat", kind: "chat", surface: { kind: "work", title: "Chat" } },
  { id: "terminal", title: "Terminal", kind: "terminal", surface: { kind: "terminal", title: "Terminal" } },
  { id: "files", title: "Files", kind: "files", surface: { kind: "files", title: "Files" } },
  {
    id: "browser",
    title: "Browser",
    kind: "browser",
    surface: { kind: "app", title: "Browser", slug: "browser-lab", appIdentity: "matrix-browser" },
  },
];
const TRAILING: readonly Omit<StudioDockPin, "open">[] = [
  { id: "settings", title: "Settings", kind: "settings", surface: { kind: "settings", title: "Settings" } },
];

/** Dock pins that launch through the same Desktop destinations as the icons (analytics included). */
export function studioDockPinsFrom(destinations: readonly DesktopDestination[]): {
  leading: StudioDockPin[];
  trailing: StudioDockPin[];
} {
  const byId = new Map(destinations.map((destination) => [destination.id, destination]));
  const bind = (pins: readonly Omit<StudioDockPin, "open">[]) => pins.flatMap((pin) => {
    const destination = byId.get(pin.id);
    return destination ? [{ ...pin, open: destination.open }] : [];
  });
  return { leading: bind(LEADING), trailing: bind(TRAILING) };
}

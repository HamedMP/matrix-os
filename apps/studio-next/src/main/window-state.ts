import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";

/** The main window's size and place, restored at launch (only onto a display that still exists). */
const WindowStateSchema = z.strictObject({
  x: z.number().int().min(-100_000).max(100_000),
  y: z.number().int().min(-100_000).max(100_000),
  width: z.number().int().min(400).max(20_000),
  height: z.number().int().min(300).max(20_000),
  maximized: z.boolean(),
  fullScreen: z.boolean(),
});
export type WindowState = z.infer<typeof WindowStateSchema>;

interface Rect { x: number; y: number; width: number; height: number }

/** Keeps a saved rectangle only when most of its title bar lands on a current display's work area. */
export function restorableBounds(saved: WindowState | null, displays: Rect[]): WindowState | null {
  if (!saved) return null;
  const titleBar = { x: saved.x, y: saved.y, width: saved.width, height: 36 };
  const visible = displays.some((area) => {
    const width = Math.min(titleBar.x + titleBar.width, area.x + area.width) - Math.max(titleBar.x, area.x);
    const height = Math.min(titleBar.y + titleBar.height, area.y + area.height) - Math.max(titleBar.y, area.y);
    return width >= Math.min(200, titleBar.width / 2) && height >= 20;
  });
  return visible ? saved : null;
}

const FILE = "window-state.json";

export async function loadWindowState(userData: string): Promise<WindowState | null> {
  try {
    const parsed = WindowStateSchema.safeParse(JSON.parse(await readFile(join(userData, FILE), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[studio] window state unreadable:", error instanceof Error ? error.name : "unknown");
    return null;
  }
}

/** Writes through a temporary file, so a crash mid-write never leaves half a state behind. */
export async function saveWindowState(userData: string, state: WindowState): Promise<void> {
  const parsed = WindowStateSchema.safeParse(state);
  if (!parsed.success) return;
  const temporary = join(userData, `${FILE}.${process.pid}.tmp`);
  await writeFile(temporary, JSON.stringify(parsed.data), { mode: 0o600 });
  await rename(temporary, join(userData, FILE));
}

const APPEARANCE_FILE = "appearance.json";

/** The theme the page last showed ("light" | "dark"), or null. */
export async function loadAppearance(userData: string): Promise<"light" | "dark" | null> {
  try {
    const value = (JSON.parse(await readFile(join(userData, APPEARANCE_FILE), "utf8")) as { theme?: unknown }).theme;
    return value === "light" || value === "dark" ? value : null;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[studio] appearance unreadable:", error instanceof Error ? error.name : "unknown");
    return null;
  }
}

export async function saveAppearance(userData: string, theme: "light" | "dark"): Promise<void> {
  const temporary = join(userData, `${APPEARANCE_FILE}.${process.pid}.tmp`);
  await writeFile(temporary, JSON.stringify({ theme }), { mode: 0o600 });
  await rename(temporary, join(userData, APPEARANCE_FILE));
}

/** Debounces saves while the window moves or resizes; `flush` runs the pending one at once (on close). */
export function createStateSaver(save: () => Promise<void>, delayMs = 400) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const run = () => {
    timer = null;
    save().catch((error: unknown) => console.warn("[studio] window state not saved:", error instanceof Error ? error.name : "unknown"));
  };
  return {
    schedule(): void {
      if (timer) clearTimeout(timer);
      timer = setTimeout(run, delayMs);
    },
    flush(): void {
      if (timer) { clearTimeout(timer); run(); }
    },
    cancel(): void {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

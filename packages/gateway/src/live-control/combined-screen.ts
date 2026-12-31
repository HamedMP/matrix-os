import { LiveScreenError, type LiveScreen, type LiveSurface } from "./screen.js";

/**
 * The Matrix Browser's page and the Matrix desktop as one screen. A session
 * looks at one of them at a time and says which with `show`. A command runs
 * only on the part its reading came from, so a list from the page can never
 * be acted on against the desktop or the other way round.
 */
export function createCombinedScreen(options: { page: LiveScreen; desktop: LiveScreen }): LiveScreen {
  let surface: LiveSurface = "page";
  let latest: { id: string; surface: LiveSurface } | undefined;
  const part = (which: LiveSurface) => (which === "page" ? options.page : options.desktop);

  return {
    async observe(signal, observeOptions) {
      const shown = surface;
      latest = undefined;
      const reading = await part(shown).observe(signal, observeOptions);
      latest = { id: reading.id, surface: shown };
      return { ...reading, surface: shown };
    },
    async execute(command, target, signal) {
      const reading = latest;
      if (!reading || reading.id !== target.readingId) throw new LiveScreenError("screen_changed");
      await part(reading.surface).execute(command, target, signal);
    },
    // Pause and Take over belong to the Browser; the desktop is the owner's own client.
    phase: () => (surface === "page" ? options.page.phase() : "ready"),
    show(next) {
      if (surface === next) return false;
      surface = next;
      latest = undefined;
      return true;
    },
    receive(frame) { options.desktop.receive?.(frame); },
    async close() {
      try { await options.desktop.close(); } finally { await options.page.close(); }
    },
  };
}

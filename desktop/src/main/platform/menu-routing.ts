// Routes application-menu actions to the right window. The menu is global,
// but the Terminal window and installed-app windows must close, minimize, zoom and reload themselves; main-window
// actions chosen while it has focus bring the main window forward first.
import { nextZoomFactor, type ZoomAction } from "./zoom";

interface MenuWindow {
  isDestroyed(): boolean;
  isFocused(): boolean;
  close(): void;
  minimize(): void;
  webContents: {
    send(channel: string, payload: unknown): void;
    reload(): void;
    getZoomFactor(): number;
    setZoomFactor(factor: number): void;
  };
}

export interface FocusedAppWindow extends Pick<MenuWindow, "close" | "minimize"> {
  webContents: Omit<MenuWindow["webContents"], "send">;
}

export interface MenuRouterOptions {
  mainWindow(): MenuWindow | null;
  terminalWindow(): MenuWindow | null;
  /** The installed-app window that has focus, if any. */
  appWindow?(): FocusedAppWindow | null;
  focusMain(): void;
  /** Reopens the main window when it was closed while the Terminal window stayed open. */
  restoreMain(): void;
}

function live(win: MenuWindow | null): MenuWindow | null {
  return win && !win.isDestroyed() ? win : null;
}

function isShortcut(channel: string, payload: unknown, id: string): boolean {
  return channel === "shortcut:action" && (payload as { id?: unknown } | null)?.id === id;
}

export function createMenuRouter(options: MenuRouterOptions) {
  const focusedTerminal = (): MenuWindow | null => {
    const win = live(options.terminalWindow());
    return win?.isFocused() ? win : null;
  };
  const focusedOther = () => focusedTerminal() ?? options.appWindow?.() ?? null;
  const main = (): MenuWindow | null => live(options.mainWindow());

  return {
    send(channel: string, payload: unknown): void {
      const other = focusedOther();
      const closesApp = isShortcut(channel, payload, "app.close") && !focusedTerminal();
      if (other && (closesApp || isShortcut(channel, payload, "tabs.close"))) {
        other.close();
        return;
      }
      if (other && isShortcut(channel, payload, "app.minimize")) {
        other.minimize();
        return;
      }
      const target = main();
      if (!target) {
        // The main window was closed: bring it back, so the menu visibly
        // responds. The action itself is not replayed into a window that is
        // still loading; it has no listener yet.
        options.restoreMain();
        return;
      }
      if (other) options.focusMain();
      target.webContents.send(channel, payload);
    },

    /** For a held key's release: only the main window hears it, and it is never brought forward or reopened for it. */
    sendToMain(channel: string, payload: unknown): void {
      main()?.webContents.send(channel, payload);
    },

    // Menu zoom steps apply immediately; only the main renderer persists them.
    adjustZoom(action: ZoomAction): void {
      const other = focusedOther();
      const target = other ?? main();
      if (!target) return;
      const factor = nextZoomFactor(target.webContents.getZoomFactor(), action);
      target.webContents.setZoomFactor(factor);
      if (!other) main()?.webContents.send("app:zoom-changed", { factor });
    },

    reload(): void {
      (focusedOther() ?? main())?.webContents.reload();
    },
  };
}

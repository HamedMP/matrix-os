/** What the Electron preload exposes as `window.studioHost`. Absent when the renderer runs as a web page. */
export interface StudioHostBridge {
  kind: "electron";
  platform: "mac" | "windows" | "linux";
  /** The bearer for the dev door, minted in main. */
  bearer(): Promise<string>;
  /** Window controls for frameless (non-mac) windows. */
  window(action: "close" | "minimize" | "zoom"): void;
}

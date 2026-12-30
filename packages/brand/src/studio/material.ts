/**
 * Studio material (Figma 6.11 `3073:24697`): the translucent vibrancy sidebar
 * and inset glow apply only on macOS Electron. Every other platform uses the
 * flat tokens.
 */
export type StudioMaterial = "vibrancy" | "flat";

export interface StudioMaterialHost {
  /** `process.platform` in Electron, or `navigator.platform`-derived on Web. */
  platform: string;
  isElectron: boolean;
}

export function studioMaterialFor(host: StudioMaterialHost): StudioMaterial {
  return host.isElectron && host.platform === "darwin" ? "vibrancy" : "flat";
}

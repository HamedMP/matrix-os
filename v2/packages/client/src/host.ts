export type DesktopPlatform = "darwin" | "win32" | "linux";

export type ThemePreference = "system" | "light" | "dark";

export const themePreferences: readonly ThemePreference[] = ["system", "light", "dark"];

export type DesktopBridge = {
  readonly platform: DesktopPlatform;
  readonly appVersion: string;
  readonly setThemeSource: (preference: ThemePreference) => void;
};

export type Host = { readonly kind: "web" } | ({ readonly kind: "desktop" } & DesktopBridge);

declare global {
  interface Window {
    readonly matrixDesktop?: DesktopBridge;
  }
}

export const currentHost = (): Host =>
  window.matrixDesktop ? { kind: "desktop", ...window.matrixDesktop } : { kind: "web" };

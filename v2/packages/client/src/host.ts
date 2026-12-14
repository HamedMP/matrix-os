export type DesktopPlatform = "darwin" | "win32" | "linux";

export type DesktopBridge = {
  readonly platform: DesktopPlatform;
  readonly appVersion: string;
};

export type Host = { readonly kind: "web" } | ({ readonly kind: "desktop" } & DesktopBridge);

declare global {
  interface Window {
    readonly matrixDesktop?: DesktopBridge;
  }
}

export const currentHost = (): Host =>
  window.matrixDesktop ? { kind: "desktop", ...window.matrixDesktop } : { kind: "web" };

import type { SharedBrowserControl, SharedBrowserState } from "@matrix-os/contracts";

export type BrowserSurfaceKind = "browser" | "desktop";
export type BrowserControlAction = "restore-chrome" | "show-desktop" | "open-files" | "open-terminal";
export type BrowserAutomationAction = SharedBrowserControl["action"];
export type BrowserAutomationStatus = SharedBrowserState;
export interface BrowserSessionOptions { force?: boolean }
export interface BrowserStatus {
  available: boolean;
  chrome: { present: boolean; minimized: boolean };
  humanControlAvailable: boolean;
  automation?: BrowserAutomationStatus;
}
export interface BrowserSetupTransport {
  requiresDesktopUpdate?: boolean;
  status(signal: AbortSignal): Promise<unknown>;
  retry(signal: AbortSignal): Promise<unknown>;
}
export interface BrowserSurfaceProps {
  setup?: BrowserSetupTransport;
  gatewayUrl: string;
  surface: BrowserSurfaceKind;
  active?: boolean;
  ensureSession(signal: AbortSignal, options?: BrowserSessionOptions): Promise<void>;
  onOpenCloudDesktop?: () => void;
  onOpenBrowser?: () => void;
  /**
   * "embedded" inside another surface's toolbar (Studio's Browser preview, Figma 3b.15): no header row;
   * Reconnect moves into the placeholder. Default "full".
   */
  chrome?: "full" | "embedded";
}
export type BrowserConnection = "connecting" | "connected" | "disconnected" | "unavailable" | "inactive";
export interface BrowserSurfaceState {
  scope: string;
  status: BrowserStatus | null;
  connection: BrowserConnection;
  viewerUrl: string;
  busy: boolean;
  automationAction?: BrowserAutomationAction;
  error: string;
}

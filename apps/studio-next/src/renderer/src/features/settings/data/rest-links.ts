import { version } from "../../../../../../package.json";
import { host } from "@/platform/client";

/** Account pages live on the Matrix web app; Studio opens them in the browser (Electron routes window.open out). */
export const WEB_ACCOUNT_URL = "https://app.matrix-os.com/";
export const WEB_DELETE_ACCOUNT_URL = "https://app.matrix-os.com/account/delete";

export function openExternal(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}

/** This app's version (apps/studio-next/package.json); the packaged app reports the same. */
export const STUDIO_VERSION: string = version;

/** What this device is called in the Devices list. */
export function thisDeviceName(): { name: string; kind: "mac" | "windows" | "linux" | "web" } {
  switch (host?.platform) {
    case "mac": return { name: "This Mac", kind: "mac" };
    case "windows": return { name: "This PC", kind: "windows" };
    case "linux": return { name: "This computer", kind: "linux" };
    default: return { name: "This browser", kind: "web" };
  }
}

"use client";

import type { StudioComputer } from "@matrix-os/contracts/mobile";

import { StoreScreen } from "./ReachTabs";

/** The exact props of WS-8's `WebMobileStoreHost` (`shell/src/components/store/WebMobileStoreHost.tsx`, D32). */
export interface WebMobileStoreMountProps {
  /** The selected home computer's gateway. Every Store request goes there. */
  baseUrl: string;
  onBack(): void;
  /** Open an installed app on the selected computer. */
  onOpenApp(path: string, name: string): void;
  /** "Build it with Matrix": opens Chat. */
  onBuildWithMatrix(prompt: string): void;
}

// swarm-stub: WebMobileStoreHost from WS-8 (hamed/ws8-store 2a3b944020, requests/ws8-web-mobile-store-mount.md).
// The integrator replaces this body with `export { WebMobileStoreHost as WebMobileStoreMount } from "@/components/store/WebMobileStoreHost";`
// once WS-8 is eligible (D23). Until then it shows the browse-only Store for the same computer.
export function WebMobileStoreMount({ baseUrl, onBack }: WebMobileStoreMountProps) {
  // StoreScreen reads its catalog from the one computer it is given: this one, by its gateway.
  const home: StudioComputer = { id: `store:${baseUrl}`, handle: "home", slot: "primary", label: "Home", kind: "customer", availability: "available", baseUrl };
  return <StoreScreen computers={[home]} onBack={onBack} />;
}

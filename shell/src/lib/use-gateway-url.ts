"use client";

import { useSyncExternalStore } from "react";
import { getGatewayUrl } from "@/lib/gateway";

/** History navigation can move the tab to another computer's `/vm/<handle>` prefix. */
export function subscribeToNavigation(listener: () => void): () => void {
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  navigation?.addEventListener("currententrychange", listener);
  window.addEventListener("popstate", listener);
  return () => {
    navigation?.removeEventListener("currententrychange", listener);
    window.removeEventListener("popstate", listener);
  };
}

/**
 * The tab's gateway, re-read on every render. Use this instead of calling `getGatewayUrl()` in render: the React
 * Compiler (Next build) memoizes such a call on the component's props, so a computer switch would keep a view
 * keyed or fetching on the old gateway.
 */
export function useGatewayUrl(): string {
  return useSyncExternalStore(subscribeToNavigation, getGatewayUrl, getGatewayUrl);
}

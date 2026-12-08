import { useState } from "react";
import { connectedAppIds } from "./helpers.js";
import type { OnboardingAppCategory, OnboardingWidgetApp } from "./types.js";

export interface AppsVisit {
  filter: OnboardingAppCategory | "all";
  onFilter(filter: OnboardingAppCategory | "all"): void;
  appQuery: string;
  onAppQuery(query: string): void;
  /** Apps already connected when the list opened, so Done names only new connections. */
  appsConnectedBefore: readonly string[];
}

/** Search text and the starting connections for the app list; kept while the widget is minimized. */
export function useAppsVisit(open: boolean, apps: readonly OnboardingWidgetApp[]): AppsVisit {
  const [filter, onFilter] = useState<OnboardingAppCategory | "all">("all");
  const [appQuery, setAppQuery] = useState("");
  const [connectedBefore, setConnectedBefore] = useState<readonly string[] | null>(null);
  if (open && connectedBefore === null) setConnectedBefore(connectedAppIds(apps));
  if (!open && connectedBefore !== null) {
    setConnectedBefore(null);
    onFilter("all");
  }
  return { filter, onFilter, appQuery, onAppQuery: setAppQuery, appsConnectedBefore: connectedBefore ?? [] };
}

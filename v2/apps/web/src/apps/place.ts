import { AppCategory, AppId, AppIntegration, appsOn, type AppsPort, type InstalledApp } from "@mos/client";
import { ComputerId, type Computer } from "@mos/contracts";
import { useSyncExternalStore, type ReactElement, type RefObject } from "react";
import { z } from "zod";

import { useWorld } from "../world";

export const AppsLocation = z.object({
  view: z.enum(["mine", "store"]).optional(),
  computerId: ComputerId.optional(),
  appId: AppId.optional(),
  query: z.string().max(80).optional(),
  category: AppCategory.optional(),
  integration: AppIntegration.optional(),
  orgOnly: z.boolean().optional(),
  install: z.boolean().optional(),
});
export type AppsLocation = z.infer<typeof AppsLocation>;

export const parseAppsLocation = (search: Record<string, unknown>): AppsLocation => {
  const parsed = AppsLocation.safeParse(search);
  return parsed.success ? parsed.data : {};
};

export const SavedAppsLocation = AppsLocation.omit({ install: true });

export const appsSearchLocation = (location: AppsLocation): AppsLocation => ({
  view: "store",
  computerId: location.computerId,
  query: "",
});

export const focusAppsSearch = (
  input: HTMLInputElement | null | undefined,
  location: AppsLocation,
  navigate: AppsPlaceProps["onNavigate"],
) => {
  if (input) input.focus();
  else navigate(appsSearchLocation(location));
};

export type AppsPlaceProps = {
  readonly apps: AppsPort;
  readonly location: AppsLocation;
  readonly onNavigate: (location: AppsLocation, options?: { readonly replace: boolean }) => void;
  readonly onNewApp: (computerId: ComputerId, idea?: string) => void;
  readonly onOpenApp: (app: InstalledApp) => void;
  readonly searchRef?: RefObject<HTMLInputElement | null>;
  readonly renderStoreLink?: (location: AppsLocation) => ReactElement;
};

export const appsSearchShortcut = "⌘K";
export const appsNewShortcut = "⌘N";

export const appsComputer = (computers: readonly Computer[], id: ComputerId | undefined) =>
  computers.find((computer) => computer.id === id) ??
  computers.find((computer) => computer.isThisComputer) ??
  computers[0];

export const appsView = (location: AppsLocation) => location.view ?? "mine";

export const useAppsComputer = (location: AppsLocation) => {
  const world = useWorld();
  const computer = appsComputer(world.computers, location.computerId);
  return { computer, computers: world.computers, installed: appsOn(world.appInstallations, computer?.id) };
};

const subscribeOnline = (change: () => void) => {
  window.addEventListener("online", change);
  window.addEventListener("offline", change);
  return () => {
    window.removeEventListener("online", change);
    window.removeEventListener("offline", change);
  };
};

export const useOnline = () => useSyncExternalStore(subscribeOnline, () => navigator.onLine);

export const newAppDraft = (idea?: string) =>
  `Help me build a Matrix app${idea?.trim() ? ` for ${idea.trim()}` : ""}. Ask me what it should do and how it should look. Create a self-contained index.html with inline styles and scripts in a new folder under ~/apps so I can add it from My apps.`;

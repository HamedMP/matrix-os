"use client";

import { useCallback, useState } from "react";
import { useOrganizationDriveNavigation } from "@/stores/organization-drive-navigation";

export interface OrganizationDriveFallback {
  /** This window shows today's Files (the only surface with Organization Drives) until it closes. */
  showingDrives: boolean;
  /** Opened from the explorer's "Organization drives" entry, so today's Files starts on the drives. */
  fromSidebar: boolean;
  openDrives: () => void;
}

/**
 * WS-9: the shared explorer can't show Organization Drives yet. A drive link for this
 * window's identity, or its sidebar entry, turns the window back into today's Files for as
 * long as the window lives.
 */
export function useOrganizationDriveFallback(identity: string): OrganizationDriveFallback {
  const driveRequested = useOrganizationDriveNavigation((state) => state.request?.identity === identity);
  const [mode, setMode] = useState<false | "link" | "sidebar">(false);
  if (driveRequested && !mode) setMode("link");
  const openDrives = useCallback(() => setMode((current) => current || "sidebar"), []);
  return { showingDrives: Boolean(mode) || driveRequested, fromSidebar: mode === "sidebar", openDrives };
}

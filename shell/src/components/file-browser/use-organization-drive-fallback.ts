"use client";

import { useState } from "react";
import { useOrganizationDriveNavigation } from "@/stores/organization-drive-navigation";

/**
 * WS-9: the shared explorer can't show Organization Drives yet. A drive link for this
 * window's identity turns it back into today's Files (which takes the link and opens the
 * drive) for as long as the window lives.
 */
export function useOrganizationDriveFallback(identity: string): boolean {
  const driveRequested = useOrganizationDriveNavigation((state) => state.request?.identity === identity);
  const [showingDrives, setShowingDrives] = useState(false);
  if (driveRequested && !showingDrives) setShowingDrives(true);
  return showingDrives || driveRequested;
}

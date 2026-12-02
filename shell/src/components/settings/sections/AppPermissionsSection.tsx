"use client";

import { AppPermissionsPanel } from "@matrix-os/ui/app-os";
import { appGrantsClient } from "@/lib/app-os-approvals";

/** Web Desktop, Web Canvas and Web Mobile Settings -> App permissions. */
export function AppPermissionsSection() {
  return <div className="p-6"><AppPermissionsPanel client={appGrantsClient} /></div>;
}

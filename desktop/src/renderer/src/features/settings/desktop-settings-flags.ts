import { useMemo } from "react";
import { useSettingsFlagReader } from "@matrix-os/ui/settings";
import { useInstalledApps } from "../installed-apps/installed-apps";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";
import { INSTALLED_APPS_FLAG } from "./studio-settings-pages";

const source = createDesktopFeatureFlagSource();

/**
 * Electron Desktop's Settings flag reader (fail closed; request from WS-7):
 * Installed apps follows whether this computer can install; every other page
 * flag needs VITE_MATRIX_FLAGS capability AND its PostHog rollout.
 */
export function useDesktopSettingsFlagOn(): (flag: string) => boolean {
  const installsAvailable = useInstalledApps()?.available === true;
  const local = useMemo(() => ({ [INSTALLED_APPS_FLAG]: installsAvailable }), [installsAvailable]);
  return useSettingsFlagReader({ source, raw: import.meta.env.VITE_MATRIX_FLAGS, local });
}

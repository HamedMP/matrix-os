import { LayoutGrid } from "@renderer/lib/hugeicons";
import { OS_VIEW_FIXED_APP_APPEARANCES } from "@matrix-os/contracts";
import { MATRIX_STORE_BUILTIN_PATH, openMatrixStore } from "@matrix-os/ui/store";
import { studioHost } from "@matrix-os/ui/studio";
import type { DesktopAppConfig } from "../desktop-shell/desktop-apps";

export const MATRIX_STORE_PATH = MATRIX_STORE_BUILTIN_PATH;

export const MATRIX_STORE_DESKTOP_APP: DesktopAppConfig = {
  id: "matrix-store",
  path: MATRIX_STORE_PATH,
  kind: "studio",
  icon: LayoutGrid,
  name: "Matrix Store",
  color: OS_VIEW_FIXED_APP_APPEARANCES.plugins.background,
  iconColor: OS_VIEW_FIXED_APP_APPEARANCES.plugins.foreground,
};

/** Fixed apps plus the Store while `studio_v2 && studio_v2_store` is on (R-UI-1). */
export function withMatrixStoreApp(apps: readonly DesktopAppConfig[], enabled: boolean): readonly DesktopAppConfig[] {
  return enabled ? [...apps, MATRIX_STORE_DESKTOP_APP] : apps;
}

/** While the Store is on, the legacy App Gallery app is hidden from launchers: one place to get apps. */
export function withoutLegacyGallery<T extends { slug: string }>(apps: readonly T[], storeEnabled: boolean): readonly T[] {
  return storeEnabled ? apps.filter(app => app.slug !== "app-gallery") : apps;
}

export function openMatrixStoreFromLauncher(): void {
  openMatrixStore(studioHost.host);
}

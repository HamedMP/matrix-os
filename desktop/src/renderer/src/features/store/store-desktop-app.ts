import { LayoutGrid } from "@renderer/lib/hugeicons";
import { OS_VIEW_FIXED_APP_APPEARANCES } from "@matrix-os/contracts";
import type { DesktopAppConfig } from "../desktop-shell/desktop-apps";

export const MATRIX_STORE_PATH = "__matrix-store__";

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

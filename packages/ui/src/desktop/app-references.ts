import type { OsViewStateWithExtrasResponse, PatchOsViewStateWithExtrasRequest } from "@matrix-os/contracts";

const APP_PATH = /^(?:\/?files\/)?apps\/([a-z0-9][a-z0-9_-]{0,127})(\/|\.html$)/;

/** The saved slug of an app path (`apps/<slug>/index.html`), never derived from its display name. */
export function appSlugFromPath(path: string): string | null {
  return APP_PATH.exec(path)?.[1] ?? null;
}

/** The same app path after its folder was renamed to `newSlug`. */
export function renamedAppPath(path: string, newSlug: string): string | null {
  const match = APP_PATH.exec(path);
  if (!match) return null;
  return path.replace(`apps/${match[1]}${match[2]}`, `apps/${newSlug}${match[2]}`);
}

/**
 * After an app's folder moves (rename to a new slug), every Desktop reference
 * to it moves too: the icon, a dock pin and its icon record. Null when nothing
 * points at the old path.
 */
export function moveAppReferencesPatch(
  latest: OsViewStateWithExtrasResponse,
  from: string,
  to: string,
): PatchOsViewStateWithExtrasRequest["patch"] | null {
  if (from === to) return null;
  const icons = latest.document.desktop.icons;
  const hasIcon = icons.some((icon) => icon.path === from);
  const hasPin = latest.document.pinnedApps.includes(from);
  const meta = latest.desktopExtras.iconMeta[from];
  const inFolder = latest.desktopExtras.folders.some((folder) => folder.items.includes(from));
  if (!hasIcon && !hasPin && !meta && !inFolder) return null;
  const desktopExtras = {
    ...(meta ? { iconMeta: { [from]: null, [to]: meta } } : {}),
    ...(inFolder ? { folders: latest.desktopExtras.folders.map((folder) => ({ ...folder, items: folder.items.filter((item) => item !== to).map((item) => item === from ? to : item) })) } : {}),
  };
  return {
    ...(hasIcon ? { desktop: { icons: icons.filter((icon) => icon.path !== to).map((icon) => icon.path === from ? { ...icon, path: to } : icon) } } : {}),
    ...(hasPin ? { pinnedApps: latest.document.pinnedApps.filter((path) => path !== to).map((path) => path === from ? to : path) } : {}),
    ...(meta || inFolder ? { desktopExtras } : {}),
  };
}

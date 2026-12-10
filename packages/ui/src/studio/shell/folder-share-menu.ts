import { UserPlus } from "lucide-react";
import { STUDIO_V2_FOLDER_SHARE_FLAG } from "@matrix-os/contracts/studio";
import { openFolderPage } from "../folder-page/folder-page-surface.js";
import { registerSidebarRowMenu, sidebarRowMenus } from "../registry/registries.js";

/**
 * ENG-767 (fid-team 39c2469210): "Share…" on sidebar folder and project groups and on the scope pages' project rows
 * opens the folder page with Share… started (`openFolderPage({ computerId, path, share: true })`). Shown only while
 * team sharing AND folder share are both on, and never for home.
 */
/** Same flag as `TEAM_SHARING_FLAG` in team/studio-registration.tsx (kept here so Studio does not import Team). */
export const STUDIO_TEAM_SHARING_FLAG = "studio_v2_team_sharing";
export const STUDIO_FOLDER_SHARE_FLAGS = [STUDIO_TEAM_SHARING_FLAG, STUDIO_V2_FOLDER_SHARE_FLAG] as const;
const FOLDER_SHARE_MENU_ID = "folder.share";

/** Registers Share… for folder rows (project and folder group headers whose folder the host knows). Idempotent. */
export function registerFolderShareRowMenu(): void {
  if (sidebarRowMenus.get(FOLDER_SHARE_MENU_ID)) return;
  registerSidebarRowMenu({
    id: FOLDER_SHARE_MENU_ID, rowKinds: ["folder"], group: "share", label: "Share…", icon: UserPlus, flags: STUDIO_FOLDER_SHARE_FLAGS,
    when: (ctx) => Boolean(ctx.folder && ctx.folder.path !== ""),
    run: (ctx) => { if (ctx.folder && ctx.folder.path !== "") openFolderPage({ ...ctx.folder, share: true }); },
  });
}

type FolderTarget = { computerId: string; path: string };

/**
 * The scope pages' Share… opener for a host: present only while both flags are on. `open` is the host's folder page
 * opener (Electron also shows the tab); it receives `share: true`. Home is never shared.
 */
export function studioFolderShareOpener(
  isFlagOn: (flag: string) => boolean,
  open: (target: FolderTarget & { share: true }) => void = openFolderPage,
): ((target: FolderTarget) => void) | undefined {
  if (!STUDIO_FOLDER_SHARE_FLAGS.every((flag) => isFlagOn(flag))) return undefined;
  return (target) => { if (target.path !== "") open({ computerId: target.computerId, path: target.path, share: true }); };
}

import { Inbox } from "lucide-react";
import { StudioInboxSurface } from "../shell/StudioInbox.js";
import { STUDIO_INBOX_PATH } from "../shell/studio-inbox-navigation.js";
import { registerTabSurface, tabSurfaces } from "./registries.js";

export function registerStudioInboxSurface() {
  const id = `builtin:${STUDIO_INBOX_PATH}`;
  if (tabSurfaces.get(id)) return;
  return registerTabSurface({ id, kind: "builtin", path: STUDIO_INBOX_PATH, title: "Inbox", icon: Inbox, component: StudioInboxSurface });
}

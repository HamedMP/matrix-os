import { osViewBundledIconUrlForPath } from "@matrix-os/contracts";
import icon0 from "../../../../../../shell/public/system-app-icons/v2/chat.png";
import icon1 from "../../../../../../shell/public/system-app-icons/v2/terminal.png";
import icon2 from "../../../../../../shell/public/system-app-icons/v2/files.png";
import icon3 from "../../../../../../shell/public/system-app-icons/v2/editor.png";
import icon4 from "../../../../../../shell/public/system-app-icons/v2/settings.png";
import icon5 from "../../../../../../shell/public/system-app-icons/v2/plugins.png";
import icon6 from "../../../../../../shell/public/system-app-icons/v2/browser.png";
import icon7 from "../../../../../../shell/public/system-app-icons/v2/notes.png";
import icon8 from "../../../../../../shell/public/system-app-icons/v2/whiteboard.png";
import icon9 from "../../../../../../shell/public/system-app-icons/v3/canvas.png";
import icon10 from "../../../../../../shell/public/system-app-icons/v3/desktop.png";
import icon11 from "../../../../../../shell/public/system-app-icons/v2/create-app.png";

const icons: Readonly<Record<string,string>> = {
  "chat": icon0,
  "terminal": icon1,
  "files": icon2,
  "editor": icon3,
  "settings": icon4,
  "plugins": icon5,
  "browser": icon6,
  "notes": icon7,
  "whiteboard": icon8,
  "canvas": icon9,
  "desktop": icon10,
  "create-app": icon11,
};

export function bundledDesktopIconForPath(path: string): string | undefined {
  if (path === "__cloud-desktop__") return icons.desktop;
  const url = osViewBundledIconUrlForPath(path);
  if (!url) return undefined;
  return icons[url.slice(url.lastIndexOf("/") + 1, -4)];
}

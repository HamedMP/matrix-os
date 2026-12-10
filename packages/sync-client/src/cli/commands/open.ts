import { defineCommand } from "citty";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { launchDesktopLink } from "../desktop-link.js";
import { folderArg, reportFolderCommandError, resolveLocalFolder } from "../local-folder.js";

export const openCommand = defineCommand({
  meta: { name: "open", description: "Open a folder in the Matrix app on this computer" },
  args: { path: folderArg },
  async run({ args }) {
    try {
      const path = await resolveLocalFolder(args.path);
      const url = new URL("matrixos://open");
      url.searchParams.set("computer", STUDIO_LOCAL_COMPUTER_ID);
      url.searchParams.set("path", path);
      if (!await launchDesktopLink(url.href)) console.log(url.href);
    } catch (error: unknown) {
      reportFolderCommandError(error);
    }
  },
});

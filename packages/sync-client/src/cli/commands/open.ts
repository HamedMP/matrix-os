import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { defineCommand } from "citty";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import { launchDesktopLink } from "../desktop-link.js";
import { formatCliErrorMessage } from "../output.js";
import { API_EXIT_CODES, exitCodeFor } from "./api.js";

class FolderPathError extends Error {}

async function resolveLocalFolder(input: string | undefined): Promise<string> {
  try {
    const path = await realpath(resolve(input ?? "."));
    if (path.length <= 4_096 && (await stat(path)).isDirectory()) return path;
  } catch (error: unknown) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "EACCES" || code === "EPERM") {
      throw new FolderPathError("The folder is not accessible on this computer.");
    }
    if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "EINVAL" && code !== "ERR_INVALID_ARG_VALUE") throw error;
  }
  throw new FolderPathError("Choose an existing folder on this computer.");
}

export const openCommand = defineCommand({
  meta: { name: "open", description: "Open a folder in the Matrix app on this computer" },
  args: { path: { type: "positional", required: false, description: "Folder path (defaults to the current directory)" } },
  async run({ args }) {
    try {
      const path = await resolveLocalFolder(args.path);
      const url = new URL("matrixos://open");
      url.searchParams.set("computer", STUDIO_LOCAL_COMPUTER_ID);
      url.searchParams.set("path", path);
      if (!await launchDesktopLink(url.href)) console.log(url.href);
    } catch (error: unknown) {
      if (error instanceof FolderPathError) {
        console.error(error.message);
        process.exitCode = API_EXIT_CODES.usage;
        return;
      }
      const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "request_failed";
      console.error(formatCliErrorMessage(code));
      process.exitCode = exitCodeFor(code);
    }
  },
});

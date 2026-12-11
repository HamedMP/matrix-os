import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { basename, relative, resolve, sep } from "node:path";
import { isHomeRelativeFolderPath, StudioProjectCheckoutError } from "@matrix-os/contracts/studio";
import type { NativeCheckoutBinding } from "./port";
import { readNativeCheckoutGit, readNativeCheckoutCommonDirectory } from "./read-git";

export function createLocalCheckoutBinding({ home, profileId }: { home: string; profileId: string }): NativeCheckoutBinding {
  return {
    computerId: "local",
    authorityId: profileId,
    bindingId: profileId,
    async inspect(path, signal) {
      signal?.throwIfAborted();
      const request = resolve(home, path);
      let directory: string;
      try {
        const root = await realpath(home);
        directory = await realpath(request);
        const inside = relative(root, directory).split(sep).join("/");
        if (!inside || !isHomeRelativeFolderPath(inside) || !(await stat(directory)).isDirectory()) {
          throw new StudioProjectCheckoutError("invalid_destination");
        }
      } catch (error: unknown) {
        if (error instanceof StudioProjectCheckoutError) throw error;
        if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) {
          throw new StudioProjectCheckoutError("invalid_destination");
        }
        console.warn("[studio-projects] Local folder unavailable", error instanceof Error ? error.name : "UnknownError");
        throw new StudioProjectCheckoutError("unavailable");
      }
      const git = await readNativeCheckoutGit(directory, signal);
      const common = git.status === "clean" || git.status === "dirty"
        ? await readNativeCheckoutCommonDirectory(directory, signal) : undefined;
      if (await realpath(request) !== directory) throw new StudioProjectCheckoutError("wrong_target");
      signal?.throwIfAborted();
      return {
        path: directory, name: basename(directory), git,
        ...(common ? { worktreeFamily: createHash("sha256").update(common).digest("hex") } : {}),
      };
    },
  };
}

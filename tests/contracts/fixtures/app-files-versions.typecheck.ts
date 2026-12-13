import type { BridgeFileContent, MatrixOSFiles } from "../../../home/apps/_shared/matrix-os";
import { earlierVersions, type FilesVersionsApi } from "../../../home/apps/docs/src/ui/compare/version-sources";

// Compile the shipped declaration against the Docs consumer and the full decoded read result.
export async function readComparison(
  path: string, files: Pick<MatrixOSFiles, "versions"> = {},
): Promise<BridgeFileContent | null> {
  const versions = files.versions satisfies FilesVersionsApi | undefined;
  if (!versions) return null;
  const history = await versions.list(path, { limit: 2 });
  if (history.status === "no_history") {
    // @ts-expect-error Only the successful history reply has a versions list.
    history.versions;
    return null;
  }
  const previous = earlierVersions(history, true)[0];
  if (!previous) return null;
  return versions.read(history.path, previous.commit);
}

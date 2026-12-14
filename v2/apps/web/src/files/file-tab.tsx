import { useRouter, useSearch } from "@tanstack/react-router";

import { forceClosePlace } from "../keyboard/navigation";
import { FilesScope, useFileComputer } from "./computer";
import { FileView } from "./file-view";
import { LoadingState } from "./loading";
import { computerOf, homePath, parentOf, rememberFilesPath } from "./paths";
import { FileProblem } from "./problem";
import { useDelayed, useFileQuery, useFiles } from "./use-files";
import { rememberSelection } from "./view-state";

const FileTabBody = ({ path }: { readonly path: string }) => {
  const files = useFiles();
  const router = useRouter();
  const target = useFileQuery(`stat:${path}`, () => files.stat({ path }));
  const slow = useDelayed(target.result === undefined, 200);
  const close = () => forceClosePlace(router, { kind: "file", path });
  const reveal = () => {
    const folder = parentOf(path) ?? homePath;
    rememberSelection(folder, path);
    rememberFilesPath(folder);
    void router.navigate({ to: "/files", search: { path: folder } });
  };

  if (target.result === undefined) return slow ? <LoadingState /> : null;
  if (!target.result.ok) return <FileProblem code={target.result.error} subject="file" onRetry={target.reload} />;
  const entry = target.result.value;
  if (entry.kind !== "file")
    return <FileProblem code={entry.kind === "folder" ? "not-a-file" : "not-allowed"} subject="file" />;
  return <FileView entry={entry} layout="tab" onClose={close} onReveal={reveal} />;
};

export const FileTab = () => {
  const { path } = useSearch({ from: "/file" });
  const id = computerOf(path ?? homePath);
  const computer = useFileComputer(path ?? homePath);
  return (
    <FilesScope value={id}>
      <div className="flex size-full min-h-0 min-w-0 flex-col bg-background text-body text-foreground">
        {path === undefined ? (
          <FileProblem code="not-found" subject="file" />
        ) : (
          <FileTabBody key={path + (id ? computer?.reachability : "")} path={path} />
        )}
      </div>
    </FilesScope>
  );
};

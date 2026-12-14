import { Breadcrumb } from "@mos/ui/components/breadcrumb";
import { IconButton } from "@mos/ui/components/icon-button";
import { ArrowLeft, ArrowRight, ArrowUp, House } from "lucide-react";
import { useState, type ReactNode } from "react";

import { FileView } from "./file-view";
import { FolderView } from "./folder-view";
import { crumbsFor, parentOf } from "./paths";
import { FilesPlaces } from "./places";
import { FileProblem } from "./problem";
import { useDelayed, useFileQuery, useFiles } from "./use-files";
import { LoadingState } from "./loading";

type Trail = { readonly back: readonly string[]; readonly forward: readonly string[] };

type FilesBrowserProps = {
  readonly path: string;
  readonly onNavigate: (path: string) => void;
  readonly showPlaces?: boolean;
};

const PathBar = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex h-9.5 shrink-0 items-center gap-1 border-b border-border px-3">{children}</div>
);

export const FilesBrowser = ({ path, onNavigate, showPlaces = true }: FilesBrowserProps) => {
  const files = useFiles();
  const [trail, setTrail] = useState<Trail>({ back: [], forward: [] });
  const target = useFileQuery(`stat:${path}`, () => files.stat({ path }));
  const slow = useDelayed(target.result === undefined, 200);

  const open = (next: string) => {
    if (next === path) return;
    setTrail({ back: [...trail.back, path].slice(-50), forward: [] });
    onNavigate(next);
  };
  const back = () => {
    const previous = trail.back.at(-1);
    if (previous === undefined) return;
    setTrail({ back: trail.back.slice(0, -1), forward: [path, ...trail.forward] });
    onNavigate(previous);
  };
  const forward = () => {
    const next = trail.forward[0];
    if (next === undefined) return;
    setTrail({ back: [...trail.back, path], forward: trail.forward.slice(1) });
    onNavigate(next);
  };
  const parent = parentOf(path);
  const up = () => {
    if (parent !== null) open(parent);
  };

  const entry = target.result?.ok ? target.result.value : undefined;
  const crumbs = crumbsFor(entry?.path ?? path).map((crumb, index) => ({
    key: crumb.path,
    label: crumb.label,
    ...(index === 0 ? { icon: <House /> } : {}),
    onSelect: () => open(crumb.path),
  }));

  let body: ReactNode;
  if (target.result === undefined) body = slow ? <LoadingState /> : null;
  else if (!target.result.ok) {
    body = <FileProblem code={target.result.error} subject="folder" onRetry={target.reload} />;
  } else if (target.result.value.kind === "folder") {
    body = <FolderView folder={target.result.value} onOpen={open} onUp={up} />;
  } else if (target.result.value.kind === "symlink") {
    body = <FileProblem code="not-allowed" subject="file" />;
  } else {
    body = <FileView key={target.result.value.path} entry={target.result.value} onClose={up} />;
  }

  return (
    <div className="flex size-full min-h-0 min-w-0 flex-col bg-background text-body text-foreground">
      <PathBar>
        <IconButton size="sm" label="Back" icon={<ArrowLeft />} onClick={back} />
        <IconButton size="sm" label="Forward" icon={<ArrowRight />} onClick={forward} />
        <IconButton size="sm" label="Enclosing folder ⌘↑" icon={<ArrowUp />} onClick={up} />
        <span className="ml-1 flex min-w-0 flex-1">
          <Breadcrumb label="Folder path" items={crumbs} />
        </span>
      </PathBar>
      <div className="flex min-h-0 flex-1">
        {showPlaces && files.availability === "available" ? <FilesPlaces path={path} onOpen={open} /> : null}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{body}</div>
      </div>
    </div>
  );
};

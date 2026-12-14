import type { FileEntry } from "@mos/contracts";
import { ResizeHandle } from "@mos/ui/components/resize-handle";
import { Fragment, useEffect, useRef, useState } from "react";

import { FileView } from "./file-view";
import { LoadingState } from "./loading";
import { FileProblem } from "./problem";
import { knownEntry } from "./query-cache";
import { useDelayed, useEntry } from "./use-files";
import { OpenInTabContext } from "./viewer-bar";

export const editorGroupLimit = 3;
const minGroup = 260;

const Group = ({ path, onClose }: { readonly path: string; readonly onClose: () => void }) => {
  const stat = useEntry(path);
  const fallback = knownEntry(path);
  const entry = stat.result?.ok ? stat.result.value : fallback;
  const slow = useDelayed(entry === undefined && stat.result === undefined, 300);
  if (entry === undefined) {
    if (stat.result && !stat.result.ok)
      return <FileProblem code={stat.result.error} subject="file" onRetry={stat.reload} />;
    return slow ? <LoadingState /> : null;
  }
  if (entry.kind !== "file") return <FileProblem code="not-a-file" subject="file" />;
  return <FileView key={entry.path} entry={entry} layout="inline" onClose={onClose} />;
};

const useWidth = () => {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (node === null) return;
    const observer = new ResizeObserver(([record]) => setWidth(Math.round(record?.contentRect.width ?? 0)));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
};

type EditorGroupsProps = {
  readonly paths: readonly string[];
  readonly onClose: (path: string) => void;
  readonly onOpenInTab?: (entry: FileEntry) => void;
};

export const EditorGroups = ({ paths, onClose, onOpenInTab }: EditorGroupsProps) => {
  const { ref, width } = useWidth();
  const [weights, setWeights] = useState<Readonly<Record<string, number>>>({});
  const weight = (path: string | undefined) => (path === undefined ? 1 : (weights[path] ?? 1));
  const sum = paths.reduce((total, path) => total + weight(path), 0);
  const px = (path: string | undefined) => (width * weight(path)) / sum;

  const resize = (left: string, right: string, next: number) => {
    const pair = weight(left) + weight(right);
    const share = Math.min(pair - 0.05, Math.max(0.05, (next / width) * sum));
    setWeights((current) => ({ ...current, [left]: share, [right]: pair - share }));
  };

  return (
    <OpenInTabContext value={onOpenInTab ?? null}>
      <div ref={ref} className="flex min-h-0 min-w-0 flex-1">
        {paths.map((path, index) => {
          const next = paths[index + 1];
          return (
            <Fragment key={path}>
              <section
                aria-label={`Editor ${index + 1}`}
                className="flex min-h-0 min-w-0 flex-col border-l border-border first:border-l-0"
                style={{ flexGrow: weight(path), flexBasis: 0 }}
              >
                <Group path={path} onClose={() => onClose(path)} />
              </section>
              {next === undefined ? null : (
                <div className="relative z-10 -mx-1 flex">
                  <ResizeHandle
                    label="Resize editors"
                    value={Math.round(px(path))}
                    min={minGroup}
                    max={Math.max(minGroup, Math.round(px(path) + px(next) - minGroup))}
                    onPreview={(value) => resize(path, next, value)}
                    onCommit={(value) => resize(path, next, value)}
                    onReset={() => setWeights((current) => ({ ...current, [path]: 1, [next]: 1 }))}
                  />
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
    </OpenInTabContext>
  );
};

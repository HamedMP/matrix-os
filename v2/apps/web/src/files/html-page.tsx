import type { FileEntry } from "@mos/contracts";

import { LoadingState } from "./loading";
import { FileProblem } from "./problem";
import { useDelayed, useFileQuery, useFiles } from "./use-files";

const ScriptedPage = ({ entry }: { readonly entry: FileEntry }) => {
  const files = useFiles();
  const media = useFileQuery(`html:${entry.path}:${entry.modifiedAt}`, () => files.mediaUrl({ path: entry.path }));
  const slow = useDelayed(media.result === undefined, 200);
  if (media.result === undefined) return slow ? <LoadingState /> : null;
  if (!media.result.ok) return <FileProblem code={media.result.error} subject="file" onRetry={media.reload} />;
  return (
    <iframe
      title={entry.name}
      src={media.result.value.url}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="min-h-0 w-full flex-1 border-0"
    />
  );
};

type HtmlPageProps = { readonly entry: FileEntry; readonly source: string; readonly allowScripts: boolean };

export const HtmlPage = ({ entry, source, allowScripts }: HtmlPageProps) =>
  allowScripts ? (
    <ScriptedPage entry={entry} />
  ) : (
    <iframe
      title={entry.name}
      srcDoc={source}
      sandbox=""
      referrerPolicy="no-referrer"
      className="min-h-0 w-full flex-1 border-0"
    />
  );

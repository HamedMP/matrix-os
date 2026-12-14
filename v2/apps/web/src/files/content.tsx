import { filesLimits, viewerFor, type FileEntry } from "@mos/contracts";
import { CheckeredImage } from "@mos/ui/components/checkered-image";
import { StateMessage } from "@mos/ui/components/state-message";
import { cn } from "@mos/ui/lib/utils";
import type { ReactNode } from "react";

import { delimiterFor, parseDelimited } from "./csv";
import { CsvTable } from "./csv-table";
import { EntryIcon, formatSize, kindLabel } from "./format";
import { LoadingState } from "./loading";
import { Markdown } from "./markdown/render";
import { FileProblem } from "./problem";
import { useDelayed, useFileQuery, useFiles } from "./use-files";

export type Dimensions = { readonly width: number; readonly height: number };
type Variant = "pane" | "look";

type FilePreviewProps = {
  readonly entry: FileEntry;
  readonly variant: Variant;
  readonly onDimensions?: (dimensions: Dimensions) => void;
};

const IconBlock = ({ entry }: { readonly entry: FileEntry }) => (
  <div className="flex h-36 w-full flex-col items-center justify-center gap-2 rounded-md bg-muted text-muted-foreground [&_svg]:size-10">
    <EntryIcon entry={entry} large />
    <span className="text-small tabular-nums">{`${kindLabel(entry)} · ${formatSize(entry)}`}</span>
  </div>
);

const Page = ({ variant, children }: { readonly variant: Variant; readonly children: ReactNode }) =>
  variant === "look" ? (
    <div className="min-h-0 flex-1 overflow-y-auto p-7.5">
      <div className="min-h-full rounded-sm border border-border bg-background p-6">{children}</div>
    </div>
  ) : (
    <div className="max-h-120 w-full overflow-hidden rounded-md bg-muted p-3">{children}</div>
  );

const TextPreview = ({ entry, variant }: FilePreviewProps) => {
  const files = useFiles();
  const text = useFileQuery(`preview-text:${entry.path}:${entry.modifiedAt}`, () =>
    files.readText({ path: entry.path }),
  );
  const slow = useDelayed(text.result === undefined, 200);
  if (text.result === undefined) return variant === "look" && slow ? <LoadingState /> : null;
  if (!text.result.ok) {
    return variant === "look" ? <FileProblem code={text.result.error} subject="file" /> : <IconBlock entry={entry} />;
  }
  const source = text.result.value.text;
  const viewer = viewerFor(entry.mime);
  if (viewer === "html") {
    return (
      <iframe
        title={entry.name}
        srcDoc={source}
        sandbox=""
        referrerPolicy="no-referrer"
        className={
          variant === "look"
            ? "min-h-0 w-full flex-1 border-0 bg-background"
            : "h-96 w-full rounded-md border border-border bg-background"
        }
      />
    );
  }
  const delimiter = delimiterFor(entry.mime);
  if (delimiter !== undefined) {
    const table = parseDelimited(source, delimiter, variant === "look" ? undefined : 9);
    return variant === "look" ? (
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        <CsvTable table={table} fill />
      </div>
    ) : (
      <CsvTable table={table} limit={8} />
    );
  }
  return (
    <Page variant={variant}>
      {viewer === "markdown" ? (
        <Markdown source={source.slice(0, variant === "look" ? filesLimits.editableBytes : 4000)} size="card" />
      ) : (
        <pre className="font-mono text-mono whitespace-pre-wrap text-muted-foreground">
          {variant === "look" ? source.slice(0, 200_000) : source.split("\n").slice(0, 24).join("\n")}
        </pre>
      )}
    </Page>
  );
};

const MediaPreview = ({ entry, variant, onDimensions }: FilePreviewProps) => {
  const files = useFiles();
  const media = useFileQuery(`media:${entry.path}:${entry.modifiedAt}`, () => files.mediaUrl({ path: entry.path }));
  const slow = useDelayed(media.result === undefined, 200);
  const viewer = viewerFor(entry.mime);
  if (media.result === undefined) return variant === "look" && slow ? <LoadingState /> : null;
  if (!media.result.ok) {
    return variant === "look" ? <FileProblem code={media.result.error} subject="file" /> : <IconBlock entry={entry} />;
  }
  const src = media.result.value.url;
  if (viewer === "image") {
    return (
      <div
        className={
          variant === "look"
            ? "flex min-h-0 flex-1 items-center justify-center p-7.5"
            : "flex h-60 w-full items-center justify-center rounded-md bg-muted p-3"
        }
      >
        <CheckeredImage
          src={src}
          alt={entry.name}
          fit="contain"
          onLoad={(event) =>
            onDimensions?.({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
          }
        />
      </div>
    );
  }
  if (viewer === "pdf") {
    return (
      // oxlint-disable-next-line react/iframe-missing-sandbox -- Chromium refuses PDFs in sandboxed frames; mos-file is cross-origin to the app
      <iframe
        title={entry.name}
        src={variant === "look" ? src : `${src}#toolbar=0&navpanes=0&view=Fit`}
        className={
          variant === "look" ? "min-h-0 w-full flex-1 border-0" : "h-96 w-full rounded-md border border-border bg-muted"
        }
      />
    );
  }
  if (viewer === "video") {
    return (
      <div className={variant === "look" ? "grid min-h-0 flex-1 place-items-center p-7.5" : "w-full"}>
        <video
          src={src}
          controls
          preload="metadata"
          className={cn("w-full rounded-md bg-muted", variant === "look" ? "max-h-full" : "max-h-80")}
        >
          <track kind="captions" />
        </video>
      </div>
    );
  }
  return (
    <div className={variant === "look" ? "grid min-h-0 flex-1 place-items-center p-7.5" : "w-full"}>
      <audio src={src} controls preload="metadata" className="w-full">
        <track kind="captions" />
      </audio>
    </div>
  );
};

export const FilePreview = (props: FilePreviewProps) => {
  const { entry, variant } = props;
  const viewer = viewerFor(entry.mime);
  if (entry.kind !== "file") return null;
  if ((viewer === "markdown" || viewer === "text" || viewer === "html") && entry.size <= filesLimits.editableBytes) {
    return <TextPreview {...props} />;
  }
  if (viewer === "image" || viewer === "pdf" || viewer === "audio" || viewer === "video") {
    return <MediaPreview {...props} />;
  }
  if (variant === "pane") return <IconBlock entry={entry} />;
  return (
    <div className="grid min-h-0 flex-1 place-items-center">
      <StateMessage
        icon={<EntryIcon entry={entry} />}
        title="No preview for this file"
        body="Open it in the app your computer uses for it with ⇧⌘O."
      />
    </div>
  );
};

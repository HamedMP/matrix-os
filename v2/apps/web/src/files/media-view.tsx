import { viewerFor, type FileEntry } from "@mos/contracts";
import { IconButton } from "@mos/ui/components/icon-button";
import { SegmentedControl } from "@mos/ui/components/segmented-control";
import { ZoomIn, ZoomOut } from "lucide-react";
import { useState, type ReactNode } from "react";

import { LoadingState } from "./loading";
import { FileProblem } from "./problem";
import { useDelayed, useFileQuery, useFiles } from "./use-files";
import { ViewerBar } from "./viewer-bar";

type Streamed = { readonly entry: FileEntry; readonly onClose: () => void };

const useMediaUrl = (entry: FileEntry) => {
  const files = useFiles();
  return useFileQuery(`media:${entry.path}:${entry.modifiedAt}`, () => files.mediaUrl({ path: entry.path }));
};

const WithUrl = ({ entry, children }: { readonly entry: FileEntry; readonly children: (url: string) => ReactNode }) => {
  const media = useMediaUrl(entry);
  const slow = useDelayed(media.result === undefined, 200);
  if (media.result === undefined) return slow ? <LoadingState /> : null;
  if (!media.result.ok) return <FileProblem code={media.result.error} subject="file" onRetry={media.reload} />;
  return children(media.result.value.url);
};

const zoomSteps = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

const ImageView = ({ entry, onClose }: Streamed) => {
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const current = zoom === "fit" ? 1 : zoom;
  const step = (direction: 1 | -1) => {
    const index = zoomSteps.findIndex((value) => value >= current);
    const next = zoomSteps[Math.max(0, Math.min(zoomSteps.length - 1, (index === -1 ? 4 : index) + direction))];
    if (next !== undefined) setZoom(next);
  };
  return (
    <>
      <ViewerBar entry={entry} onClose={onClose}>
        {natural ? (
          <span className="text-small text-muted-foreground tabular-nums">{`${natural.width} × ${natural.height}`}</span>
        ) : null}
        {zoom === "fit" ? null : (
          <span className="w-10 text-right text-small text-muted-foreground tabular-nums">{`${Math.round(zoom * 100)}%`}</span>
        )}
        <IconButton size="sm" label="Zoom out" icon={<ZoomOut />} onClick={() => step(-1)} />
        <IconButton size="sm" label="Zoom in" icon={<ZoomIn />} onClick={() => step(1)} />
        <SegmentedControl
          label="Image size"
          segments={[
            { value: "fit", label: "Fit" },
            { value: "actual", label: "Actual size" },
          ]}
          value={zoom === "fit" ? "fit" : "actual"}
          onValueChange={(next) => setZoom(next === "fit" ? "fit" : 1)}
        />
      </ViewerBar>
      <WithUrl entry={entry}>
        {(url) => (
          <div className="grid min-h-0 flex-1 place-items-center overflow-auto bg-muted p-4">
            <img
              src={url}
              alt={entry.name}
              draggable={false}
              onLoad={(event) =>
                setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
              }
              style={
                zoom === "fit" || natural === null
                  ? undefined
                  : { width: natural.width * zoom, height: natural.height * zoom, maxWidth: "none" }
              }
              className={zoom === "fit" ? "max-h-full max-w-full object-contain" : "max-w-none"}
            />
          </div>
        )}
      </WithUrl>
    </>
  );
};

const PlayerView = ({ entry, onClose }: Streamed) => {
  const viewer = viewerFor(entry.mime);
  return (
    <>
      <ViewerBar entry={entry} onClose={onClose} />
      <WithUrl entry={entry}>
        {(url) =>
          viewer === "pdf" ? (
            // oxlint-disable-next-line react/iframe-missing-sandbox -- Chromium refuses PDFs in sandboxed frames; mos-file is cross-origin to the app
            <iframe title={entry.name} src={url} className="min-h-0 w-full flex-1 border-0" />
          ) : viewer === "video" ? (
            <div className="grid min-h-0 flex-1 place-items-center bg-muted p-4">
              <video src={url} controls preload="metadata" className="max-h-full max-w-full rounded-md">
                <track kind="captions" />
              </video>
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 place-items-center p-6">
              <audio src={url} controls preload="metadata" className="w-full max-w-120">
                <track kind="captions" />
              </audio>
            </div>
          )
        }
      </WithUrl>
    </>
  );
};

export const StreamedView = (props: Streamed) =>
  viewerFor(props.entry.mime) === "image" ? <ImageView {...props} /> : <PlayerView {...props} />;

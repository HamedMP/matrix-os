import { viewerFor, type FileEntry } from "@mos/contracts";
import { CheckeredImage } from "@mos/ui/components/checkered-image";
import { IconButton } from "@mos/ui/components/icon-button";
import { SegmentedControl } from "@mos/ui/components/segmented-control";
import { ZoomIn, ZoomOut } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode, type WheelEvent } from "react";

import type { Dimensions } from "./content";
import { LoadingState } from "./loading";
import { FileProblem } from "./problem";
import { useDelayed, useFileQuery, useFiles } from "./use-files";
import { ViewerBar, type ViewerLayout } from "./viewer-bar";

type Streamed = {
  readonly entry: FileEntry;
  readonly layout: ViewerLayout;
  readonly onClose: () => void;
  readonly onReveal?: () => void;
};

const WithUrl = ({ entry, children }: { readonly entry: FileEntry; readonly children: (url: string) => ReactNode }) => {
  const files = useFiles();
  const media = useFileQuery(`media:${entry.path}:${entry.modifiedAt}`, () => files.mediaUrl({ path: entry.path }));
  const slow = useDelayed(media.result === undefined, 200);
  if (media.result === undefined) return slow ? <LoadingState /> : null;
  if (!media.result.ok) return <FileProblem code={media.result.error} subject="file" onRetry={media.reload} />;
  return children(media.result.value.url);
};

const zoomSteps = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];

const stepZoom = (current: number, direction: 1 | -1) => {
  const index = zoomSteps.findIndex((value) => value >= current - 0.001);
  const from = index === -1 ? zoomSteps.length - 1 : index;
  const target = direction === 1 && zoomSteps[from] === current ? from + 1 : direction === 1 ? from : from - 1;
  return zoomSteps[Math.max(0, Math.min(zoomSteps.length - 1, target))] ?? current;
};

const ImageView = ({ entry, layout, onClose, onReveal }: Streamed) => {
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [natural, setNatural] = useState<Dimensions | null>(null);
  const [fitScale, setFitScale] = useState(1);
  const current = zoom === "fit" ? fitScale : zoom;
  const zoomBy = (direction: 1 | -1) => setZoom(stepZoom(current, direction));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "+" || event.key === "=") zoomBy(1);
    else if (event.key === "-") zoomBy(-1);
    else if (event.key === "0") setZoom(1);
    else if (event.key === "f") setZoom("fit");
    else return;
    event.preventDefault();
  };
  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey) return;
    setZoom(Math.max(0.05, Math.min(8, current * Math.exp(-event.deltaY / 200))));
  };

  return (
    <>
      <ViewerBar entry={entry} layout={layout} onClose={onClose} {...(onReveal ? { onReveal } : {})}>
        {natural ? (
          <span className="text-small text-muted-foreground tabular-nums">{`${natural.width} × ${natural.height}`}</span>
        ) : null}
        <span className="w-10 text-right text-small text-muted-foreground tabular-nums">{`${Math.round(current * 100)}%`}</span>
        <IconButton size="sm" label="Zoom out −" icon={<ZoomOut />} onClick={() => zoomBy(-1)} />
        <IconButton size="sm" label="Zoom in +" icon={<ZoomIn />} onClick={() => zoomBy(1)} />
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
          <div
            tabIndex={0}
            aria-label={`${entry.name}, ${Math.round(current * 100)}%`}
            onKeyDown={onKeyDown}
            onWheel={onWheel}
            className={
              zoom === "fit"
                ? "flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted p-6 outline-none"
                : "grid min-h-0 flex-1 place-content-center-safe place-items-center overflow-auto bg-muted p-6 outline-none"
            }
          >
            <CheckeredImage
              src={url}
              alt={entry.name}
              fit={zoom === "fit" ? "contain" : "natural"}
              scale={zoom === "fit" ? 1 : zoom}
              natural={natural}
              onLoad={(event) => {
                const image = event.currentTarget;
                setNatural({ width: image.naturalWidth, height: image.naturalHeight });
                if (image.naturalWidth > 0) setFitScale(Math.min(1, image.clientWidth / image.naturalWidth));
              }}
            />
          </div>
        )}
      </WithUrl>
    </>
  );
};

const PlayerView = ({ entry, layout, onClose, onReveal }: Streamed) => {
  const viewer = viewerFor(entry.mime);
  return (
    <>
      <ViewerBar entry={entry} layout={layout} onClose={onClose} {...(onReveal ? { onReveal } : {})} />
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

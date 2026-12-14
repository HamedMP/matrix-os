import { CircleAlert, ImageIcon, LoaderCircle, X } from "lucide-react";

import { cn } from "../lib/utils";
import { Tooltip } from "./tooltip";

type ImageThumbProps = {
  readonly name: string;
  readonly src: string | null;
  readonly state?: "ready" | "loading" | "failed";
  readonly problem?: string;
  readonly size?: "md" | "lg";
  readonly onOpen?: () => void;
  readonly onRemove?: () => void;
};

const ImageThumb = ({ name, src, state = "ready", problem, size = "md", onOpen, onRemove }: ImageThumbProps) => {
  const frame = cn(
    "relative shrink-0 overflow-hidden rounded-lg border border-border bg-muted",
    size === "lg" ? "size-28" : "size-16",
  );
  const body =
    src && state !== "failed" ? (
      <img src={src} alt={name} draggable={false} className="size-full object-cover" />
    ) : (
      <span className="grid size-full place-items-center text-muted-foreground [&_svg]:size-4">
        {state === "failed" ? <CircleAlert /> : <ImageIcon />}
      </span>
    );
  return (
    <div className={frame} data-state={state}>
      {onOpen && state === "ready" ? (
        <button
          type="button"
          aria-label={`Open ${name}`}
          onClick={onOpen}
          className="size-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {body}
        </button>
      ) : (
        body
      )}
      {state === "loading" ? (
        <span className="absolute inset-0 grid place-items-center bg-background/60 text-muted-foreground [&_svg]:size-4 [&_svg]:animate-spin">
          <LoaderCircle aria-label="Uploading" />
        </span>
      ) : null}
      {state === "failed" && problem ? (
        <span className="absolute inset-x-0 bottom-0 truncate bg-background/85 px-1 text-center text-caption text-foreground">
          {problem}
        </span>
      ) : null}
      {onRemove ? (
        <Tooltip label="Remove" side="top">
          <button
            type="button"
            aria-label={`Remove ${name}`}
            onClick={onRemove}
            className="absolute top-1 right-1 grid size-4.5 place-items-center rounded-full bg-background/85 text-foreground outline-none hover:bg-background focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3"
          >
            <X />
          </button>
        </Tooltip>
      ) : null}
    </div>
  );
};

export { ImageThumb };

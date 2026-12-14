import { ChatError } from "@mos/client/chat";
import type { ImageAttachment } from "@mos/contracts";
import { ImageThumb } from "@mos/ui/components/image-thumb";
import { QuickLook } from "@mos/ui/components/quick-look";
import { useEffect, useState } from "react";

import { blobOf, previewOf, rememberPreview } from "./attachments";
import { chats } from "./live";

type Loaded = { readonly id: string; readonly url: string | null };

const useImageUrl = (image: ImageAttachment) => {
  const cached = previewOf(image.id);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    if (previewOf(image.id)) return;
    let live = true;
    chats.readAttachment(image.id).then(
      (data) => {
        const url = URL.createObjectURL(blobOf(data.data, data.mimeType));
        rememberPreview(image.id, url);
        if (live) setLoaded({ id: image.id, url });
      },
      (error: unknown) => {
        if (!(error instanceof ChatError)) throw error;
        if (live) setLoaded({ id: image.id, url: null });
      },
    );
    return () => {
      live = false;
    };
  }, [image.id]);
  if (cached) return { url: cached, state: "ready" as const };
  if (loaded?.id !== image.id) return { url: null, state: "loading" as const };
  return loaded.url ? { url: loaded.url, state: "ready" as const } : { url: null, state: "failed" as const };
};

export const SentImage = ({ image }: { image: ImageAttachment }) => {
  const { url, state } = useImageUrl(image);
  const [open, setOpen] = useState(false);
  return (
    <>
      <ImageThumb
        name={image.name}
        src={url}
        state={state}
        size="lg"
        {...(state === "failed" ? { problem: "Not available" } : {})}
        onOpen={() => setOpen(true)}
      />
      {url ? (
        <QuickLook open={open} onOpenChange={setOpen} title={image.name}>
          <div className="grid min-h-0 flex-1 place-items-center bg-muted p-4">
            <img src={url} alt={image.name} className="max-h-full max-w-full object-contain" />
          </div>
        </QuickLook>
      ) : null}
    </>
  );
};

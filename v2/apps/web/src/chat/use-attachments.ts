import { ChatError } from "@mos/client/chat";
import { attachmentLimits, type ImageAttachment } from "@mos/contracts";
import { toast } from "@mos/ui/lib/toast";
import { useEffect, useRef, useState } from "react";

import { AttachmentProblem, prepareImage, rememberPreview } from "./attachments";
import { chats } from "./live";

export type PendingImage = {
  readonly key: string;
  readonly name: string;
  readonly url: string;
  readonly state: "loading" | "ready" | "failed";
  readonly problem?: string;
  readonly attachment?: ImageAttachment;
};

const problemOf = (error: unknown) => {
  if (error instanceof AttachmentProblem || error instanceof ChatError) return error.message;
  throw error;
};

export const useAttachments = () => {
  const [images, setImages] = useState<readonly PendingImage[]>([]);
  const owned = useRef(new Set<string>());

  useEffect(() => {
    const urls = owned.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const patch = (key: string, change: Partial<PendingImage>) =>
    setImages((current) => current.map((image) => (image.key === key ? { ...image, ...change } : image)));

  const upload = async (key: string, file: File) => {
    try {
      const attachment = await chats.uploadAttachment(await prepareImage(file));
      patch(key, { state: "ready", attachment });
    } catch (error) {
      patch(key, { state: "failed", problem: problemOf(error) });
    }
  };

  const add = (files: readonly File[]) => {
    const room = attachmentLimits.imagesPerMessage - images.length;
    if (room <= 0) {
      toast({ title: "Too many images", body: "Attach up to 8 images to one message.", tone: "info" });
      return;
    }
    if (files.length > room)
      toast({ title: "Some images were left out", body: "Attach up to 8 images to one message." });
    const added = files.slice(0, room).map((file) => {
      const url = URL.createObjectURL(file);
      owned.current.add(url);
      return {
        file,
        image: { key: crypto.randomUUID(), name: file.name || "Pasted image", url, state: "loading" as const },
      };
    });
    setImages((current) => [...current, ...added.map((entry) => entry.image)]);
    for (const entry of added) void upload(entry.image.key, entry.file);
  };

  const remove = (key: string) => {
    const image = images.find((candidate) => candidate.key === key);
    if (image && owned.current.delete(image.url)) URL.revokeObjectURL(image.url);
    setImages((current) => current.filter((candidate) => candidate.key !== key));
  };

  const handOver = () => {
    for (const image of images) {
      if (!image.attachment || !owned.current.delete(image.url)) continue;
      rememberPreview(image.attachment.id, image.url);
    }
  };

  const sent = () => {
    const delivered = new Set(images.map((image) => image.key));
    setImages((current) => current.filter((image) => !delivered.has(image.key)));
  };

  const ready = images.flatMap((image) => (image.attachment ? [image.attachment] : []));
  const uploading = images.some((image) => image.state === "loading");
  const failed = images.some((image) => image.state === "failed");
  return { images, add, remove, handOver, sent, ready, uploading, failed };
};

import { AttachmentId, type ComputerId, type ImageAttachment, type UploadAttachment } from "@mos/contracts";
import { ChatError, type ChatRouter } from "./port.ts";

type Image = {
  input: UploadAttachment;
  uploaded?: { computerId: ComputerId; meta: ImageAttachment };
};

export function draftImages(route: ChatRouter) {
  const images = new Map<AttachmentId, Image>();
  let bytes = 0;
  const drop = (id: AttachmentId) => {
    const image = images.get(id);
    if (!image) return;
    bytes -= image.input.data.length;
    images.delete(id);
  };
  const stage = async (input: UploadAttachment): Promise<ImageAttachment> => {
    const id = AttachmentId.parse("att_" + crypto.randomUUID());
    images.set(id, { input });
    bytes += input.data.length;
    for (const key of images.keys()) {
      if (bytes <= 120_000_000 && images.size <= 64) break;
      drop(key);
    }
    return { id, name: input.name, mimeType: input.mimeType, sizeBytes: atob(input.data).length };
  };
  // The draft can move between computers before Send. Only upload to its final destination.
  async function send<T>(
    computerId: ComputerId,
    ids: readonly AttachmentId[],
    submit: (ids: AttachmentId[]) => Promise<T>,
  ) {
    const uploaded: AttachmentId[] = [];
    for (const id of ids) {
      const image = images.get(id);
      if (!image) throw new ChatError("rejected", "Please attach the image again.");
      if (image.uploaded?.computerId !== computerId)
        image.uploaded = { computerId, meta: await route(computerId).uploadAttachment(image.input) };
      uploaded.push(image.uploaded.meta.id);
    }
    const result = await submit(uploaded);
    ids.forEach(drop);
    return result;
  }
  return { stage, send };
}

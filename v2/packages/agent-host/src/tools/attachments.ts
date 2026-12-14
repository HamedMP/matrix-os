import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  AttachmentId,
  attachmentLimits,
  ImageAttachment,
  type AttachmentData,
  type ImageMimeType,
  type UploadAttachment,
} from "../chat.ts";
import { HostError } from "./errors.ts";

export class AttachmentError extends HostError {}

const starts = (bytes: Buffer, signature: readonly number[], offset = 0) =>
  bytes.length >= offset + signature.length && signature.every((byte, index) => bytes[offset + index] === byte);
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

export function sniffImage(bytes: Buffer): ImageMimeType | null {
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(bytes, ascii("GIF87a")) || starts(bytes, ascii("GIF89a"))) return "image/gif";
  if (starts(bytes, ascii("RIFF")) && starts(bytes, ascii("WEBP"), 8)) return "image/webp";
  return null;
}

function missing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export class Attachments {
  private readonly dir: string;
  constructor(home: string) {
    this.dir = join(home, "attachments");
  }
  path(id: AttachmentId) {
    return join(this.dir, id);
  }
  async save(input: UploadAttachment): Promise<ImageAttachment> {
    const bytes = Buffer.from(input.data, "base64");
    if (bytes.length === 0 || bytes.length > attachmentLimits.imageBytes)
      throw new AttachmentError("Images can be up to 10 MB.");
    if (sniffImage(bytes) !== input.mimeType) throw new AttachmentError("That file is not the image it says it is.");
    const meta = ImageAttachment.parse({
      id: AttachmentId.parse("att_" + randomUUID()),
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes: bytes.length,
    });
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(this.path(meta.id), bytes, { flag: "wx", mode: 0o600 });
    await writeFile(this.path(meta.id) + ".json", JSON.stringify(meta), { flag: "wx", mode: 0o600 });
    return meta;
  }
  async meta(id: AttachmentId): Promise<ImageAttachment> {
    try {
      const meta = ImageAttachment.parse(JSON.parse(await readFile(this.path(id) + ".json", "utf8")));
      if (meta.id !== id) throw new AttachmentError("Unknown attachment.");
      return meta;
    } catch (error) {
      if (missing(error)) throw new AttachmentError("Unknown attachment.");
      throw error;
    }
  }
  async read(id: AttachmentId): Promise<AttachmentData> {
    const meta = await this.meta(id);
    const bytes = await readFile(this.path(id));
    return { mimeType: meta.mimeType, data: bytes.toString("base64") };
  }
}

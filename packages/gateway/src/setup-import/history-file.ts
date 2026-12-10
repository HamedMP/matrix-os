import { constants } from "node:fs";
import { open } from "node:fs/promises";

export const MAX_FILE_BYTES = 64 * 1024 * 1024;

export async function readHistoryFile(path: string, limit: number): Promise<Buffer | null> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) return null;
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    return bytesRead === info.size ? bytes.subarray(0, bytesRead) : null;
  } finally {
    await file.close();
  }
}

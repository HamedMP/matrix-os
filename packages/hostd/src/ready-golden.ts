import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { z } from 'zod/v4';

const ReadyGoldenSchema = z.strictObject({
  version: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export type ReadyGolden = z.infer<typeof ReadyGoldenSchema>;

/** The root-owned timer replaces this small marker only after smoke succeeds. */
export async function readReadyGolden(path: string): Promise<ReadyGolden | undefined> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) return undefined;
    const buffer = Buffer.alloc(1024);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead >= buffer.length) return undefined;
    return ReadyGoldenSchema.safeParse(JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'))).data;
  } finally {
    await file.close();
  }
}

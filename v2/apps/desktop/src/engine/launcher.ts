import { execFile } from "node:child_process";
import path from "node:path";

import { ComputerId } from "@mos/contracts";
import { z } from "zod";

import type { CoreLocation } from "./binary.ts";

const CoreInfo = z.object({
  running: z.literal(true),
  socket: z
    .string()
    .refine((value) => path.isAbsolute(value))
    .refine((value) => value.length <= 100),
  computerId: ComputerId,
  pid: z.int().min(1),
});
export type CoreInfo = z.infer<typeof CoreInfo>;

const run = (location: CoreLocation, args: readonly string[], timeout: number) =>
  new Promise<string>((resolve, reject) => {
    execFile(
      location.binary,
      args,
      { env: location.env, timeout, maxBuffer: 64 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });

export const startCore = async (location: CoreLocation): Promise<CoreInfo> => {
  await run(location, ["start"], 60_000);
  const output = await run(location, ["status", "--json"], 15_000);
  return CoreInfo.parse(JSON.parse(output));
};

export const stopCore = async (location: CoreLocation): Promise<void> => {
  await run(location, ["stop"], 45_000);
};

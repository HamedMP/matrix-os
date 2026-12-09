import { z } from "zod/v4";

const deviceId = z.uuid();
const device = z.strictObject({ id: deviceId, name: z.string().min(1).max(128), os: z.string().min(1).max(64) });
const unavailable = z.strictObject({ status: z.enum(["unsupported", "unavailable", "busy"]) });
const inventory = z.union([unavailable, z.strictObject({ status: z.literal("ready"), devices: z.array(device).max(32) })]);
const frame = z.union([unavailable, z.strictObject({
  status: z.literal("ready"),
  image: z.string().max(12 * 1024 * 1024).startsWith("data:image/png;base64,"),
})]);

export const LOCAL_SIMULATOR_INVOKE = {
  "devices:simulator-list": { request: z.strictObject({}), response: inventory },
  "devices:simulator-capture": { request: z.strictObject({ deviceId }), response: frame },
} as const;

export interface LocalSimulatorSource {
  list(): Promise<z.infer<typeof inventory>>;
  capture(id: string): Promise<z.infer<typeof frame>>;
}

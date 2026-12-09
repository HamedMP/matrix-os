import { app, net } from "electron";
import { devDeviceBearer } from "../shared/dev-auth";

/** The dev door (studio-v2 dev build). Packaged builds will sign in through the platform instead (not in this scaffold). */
export const DOOR_URL = (process.env.STUDIO_DOOR_URL ?? "http://localhost:4781").replace(/\/+$/, "");

export async function obtainBearer(): Promise<string> {
  if (app.isPackaged && !process.env.STUDIO_DOOR_URL) throw new Error("sign-in is not wired for packaged builds yet");
  return devDeviceBearer(DOOR_URL, (input, init) => net.fetch(String(input), init));
}

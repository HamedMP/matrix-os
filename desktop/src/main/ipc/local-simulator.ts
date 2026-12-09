import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod/v4";
import { LOCAL_SIMULATOR_INVOKE } from "../../shared/local-simulator-ipc";

const exec = promisify(execFile);
const deviceList = z.object({
  devices: z.record(z.string(), z.array(z.object({
    udid: z.string(), name: z.string(), state: z.string(), isAvailable: z.boolean().optional(),
  }))),
});
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxImageBytes = 8 * 1024 * 1024;
type Listener = (event: unknown, input: unknown) => Promise<unknown>;
type Run = (args: string[], maxBytes: number) => Promise<Buffer>;
class SimulatorAccessDenied extends Error {
  constructor() { super("Simulator access denied"); }
}

const runSimctl: Run = async (args, maxBuffer) => {
  const { stdout } = await exec("/usr/bin/xcrun", args, { encoding: "buffer", timeout: 5000, maxBuffer });
  return stdout;
};

async function bootedPhones(run: Run) {
  const output = await run(["simctl", "list", "devices", "booted", "--json"], 1024 * 1024);
  const { devices } = deviceList.parse(JSON.parse(output.toString("utf8")));
  const result: { id: string; name: string; os: string }[] = [];
  for (const [runtime, entries] of Object.entries(devices)) {
    const version = /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-(\d+(?:-\d+)*)$/.exec(runtime)?.[1];
    if (!version) continue;
    for (const entry of entries) {
      if (entry.state !== "Booted" || entry.isAvailable === false || !z.uuid().safeParse(entry.udid).success) continue;
      const name = entry.name.trim().slice(0, 128);
      if (name) result.push({ id: entry.udid, name, os: "iOS " + version.replaceAll("-", ".") });
      if (result.length === 32) return result;
    }
  }
  return result;
}

export function registerLocalSimulatorIpc(ipc: { handle(channel: string, handler: Listener): void }, options: {
  scope(event: unknown): number | null;
  platform?: NodeJS.Platform;
  run?: Run;
}) {
  let busy = false;
  const run = options.run ?? runSimctl;
  for (const channel of ["devices:simulator-list", "devices:simulator-capture"] as const) {
    ipc.handle(channel, async (event, input) => {
      const generation = options.scope(event);
      if (generation === null) throw new Error("Simulator access denied");
      const request = LOCAL_SIMULATOR_INVOKE[channel].request.safeParse(input);
      if (!request.success) throw new Error("Invalid simulator request");
      if ((options.platform ?? process.platform) !== "darwin") return { status: "unsupported" };
      if (busy) return { status: "busy" };
      busy = true;
      try {
        const devices = await bootedPhones(run);
        if (options.scope(event) !== generation) throw new SimulatorAccessDenied();
        if (!("deviceId" in request.data)) return { status: "ready", devices };
        const id = request.data.deviceId;
        if (!devices.some(device => device.id === id)) return { status: "unavailable" };
        const image = await run(["simctl", "io", id, "screenshot", "-"], maxImageBytes);
        if (options.scope(event) !== generation) throw new SimulatorAccessDenied();
        if (image.length > maxImageBytes || !image.subarray(0, png.length).equals(png)) return { status: "unavailable" };
        return { status: "ready", image: "data:image/png;base64," + image.toString("base64") };
      } catch (error) {
        if (error instanceof SimulatorAccessDenied) throw error;
        if (options.scope(event) !== generation) throw new SimulatorAccessDenied();
        console.warn("[simulator] preview unavailable", error instanceof Error ? error.name : "UnknownError");
        return { status: "unavailable" };
      } finally {
        busy = false;
      }
    });
  }
}

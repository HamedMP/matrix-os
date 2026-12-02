import { readFile } from "node:fs/promises";

// Spec 2731 (ENG-623): host and per-VM performance for the fleet admin
// sampler. The memory controller already samples every running VM; this
// keeps each VM's last sample in a bounded map and reads host CPU, load and
// memory from /proc on demand. Nothing here ever throws past its caller.

export const MAX_METRICS_VMS = 512;

export interface VmMemorySample {
  actualMiB: number;
  availableMiB: number;
  psiSome10: number;
  sampledAt: string;
}

export interface VmSampleCache {
  record(id: string, sample: VmMemorySample): void;
  /** Drops every VM not in `running`, so suspended or destroyed VMs never report stale samples. */
  retain(running: ReadonlySet<string>): void;
  forget(id: string): void;
  get(id: string): VmMemorySample | null;
  readonly size: number;
}

export function createVmSampleCache(maxEntries = MAX_METRICS_VMS): VmSampleCache {
  const samples = new Map<string, VmMemorySample>();
  return {
    record(id, sample) {
      samples.delete(id);
      samples.set(id, sample);
      while (samples.size > maxEntries) {
        const oldest = samples.keys().next().value;
        if (oldest === undefined) break;
        samples.delete(oldest);
      }
    },
    retain(running) {
      for (const id of samples.keys()) if (!running.has(id)) samples.delete(id);
    },
    forget(id) {
      samples.delete(id);
    },
    get(id) {
      return samples.get(id) ?? null;
    },
    get size() {
      return samples.size;
    },
  };
}

/** Matches the platform's HostdMetricsVmSchema bounds, so a cached sample is always accepted there. */
const MAX_SAMPLE_MIB = 16 * 1024 * 1024;
export function isValidVmSample(sample: VmMemorySample): boolean {
  const mib = (v: number) => Number.isFinite(v) && v >= 0 && v <= MAX_SAMPLE_MIB;
  return mib(sample.actualMiB) && mib(sample.availableMiB)
    && Number.isFinite(sample.psiSome10) && sample.psiSome10 >= 0 && sample.psiSome10 <= 100;
}

export interface CpuTimes {
  idle: number;
  total: number;
}

/** The aggregate `cpu` line of /proc/stat: idle includes iowait. */
export function parseProcStat(text: string): CpuTimes {
  const line = text.split("\n").find((l) => l.startsWith("cpu "));
  if (line === undefined) throw new RangeError("stat has no cpu line");
  const values = line.trim().split(/\s+/).slice(1).map(Number);
  if (values.length < 4 || values.some((v) => !Number.isFinite(v) || v < 0)) throw new RangeError("stat cpu line is malformed");
  const idle = values[3]! + (values[4] ?? 0);
  // Linux already counts guest and guest_nice (fields 9 and 10) inside user
  // and nice, so only the first eight fields make up the total.
  return { idle, total: values.slice(0, 8).reduce((sum, v) => sum + v, 0) };
}

export function cpuPercentBetween(previous: CpuTimes, current: CpuTimes): number | null {
  const total = current.total - previous.total;
  const idle = current.idle - previous.idle;
  if (total <= 0 || idle < 0 || idle > total) return null;
  return Math.round(((total - idle) / total) * 1000) / 10;
}

export function parseLoad1(text: string): number {
  const value = Number(text.trim().split(/\s+/)[0]);
  if (!Number.isFinite(value) || value < 0) throw new RangeError("loadavg is malformed");
  return value;
}

export function parseMemTotalMiB(text: string): number {
  const match = /^MemTotal:\s+(\d+) kB$/m.exec(text);
  if (match === null) throw new RangeError("meminfo has no MemTotal");
  return Math.floor(Number(match[1]) / 1024);
}

export interface HostMetrics {
  cpuPercent: number | null;
  load1: number | null;
  memTotalMiB: number | null;
}

export type ProcReader = (path: string, signal: AbortSignal) => Promise<string>;

const defaultReader: ProcReader = (path, signal) => readFile(path, { encoding: "utf8", signal });

/**
 * CPU use is the delta since the previous read, so the first read after
 * start reports null. Each field degrades to null on its own read failure.
 */
export function createHostMetricsReader(options: {
  read?: ProcReader;
  log?: (event: string, fields: Record<string, unknown>) => void;
} = {}) {
  const read = options.read ?? defaultReader;
  const log = options.log ?? ((event, fields) => console.error(JSON.stringify({ event, ...fields })));
  let previous: CpuTimes | null = null;

  async function field<T>(name: string, work: () => Promise<T>): Promise<T | null> {
    try {
      return await work();
    } catch (error: unknown) {
      log("metrics.host_read_failed", { field: name, error: error instanceof Error ? error.name : String(error) });
      return null;
    }
  }

  return {
    async read(signal: AbortSignal): Promise<HostMetrics> {
      const [times, load1, memTotalMiB] = await Promise.all([
        field("cpu", async () => parseProcStat(await read("/proc/stat", signal))),
        field("load", async () => parseLoad1(await read("/proc/loadavg", signal))),
        field("memory", async () => parseMemTotalMiB(await read("/proc/meminfo", signal))),
      ]);
      const cpuPercent = times !== null && previous !== null ? cpuPercentBetween(previous, times) : null;
      if (times !== null) previous = times;
      return { cpuPercent, load1, memTotalMiB };
    },
  };
}

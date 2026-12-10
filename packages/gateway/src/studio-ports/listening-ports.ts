import { execFile } from "node:child_process";
import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { Hono, type Context } from "hono";
import {
  STUDIO_PORTS_MAX,
  STUDIO_PORTS_MIN_PORT,
  StudioPortsResponseSchema,
  type StudioPort,
} from "@matrix-os/contracts/studio";
import type { RequestPrincipal } from "../request-principal.js";

/**
 * Figma 17.3 Ports: the TCP ports the gateway's own user listens on, on loopback or any address. Other users' and
 * root processes are never read (their sockets are only matched through processes owned by the gateway's uid), the
 * gateway itself is left out, ports below 1024 are system services, and everything is capped and cached briefly.
 */
const MAX_SOCKET_ROWS = 4_096;
const MAX_PIDS = 4_096;
const MAX_FDS_PER_PID = 1_024;
const MAX_PROC_FILE = 1_048_576;
const SCAN_BUDGET_MS = 1_500;
const LSOF_TIMEOUT_MS = 2_000;
const CACHE_MS = 2_000;

export interface ListeningSocket { port: number; inode: number }

/** Loopback or any-address binds only: a dev server bound to a LAN address is not "this computer's preview". */
function isLocalBind(hexAddress: string, family: 4 | 6): boolean {
  const address = hexAddress.toUpperCase();
  if (family === 4) return address === "00000000" || address.endsWith("7F"); // 0.0.0.0, 127.x (little-endian)
  if (/^0+$/.test(address)) return true; // ::
  if (address === "00000000000000000000000001000000") return true; // ::1
  return address.startsWith("0000000000000000FFFF0000") && address.endsWith("7F"); // ::ffff:127.x
}

/** LISTEN rows of /proc/net/tcp or tcp6 bound to loopback or any address. */
export function parseProcNetTcp(text: string, family: 4 | 6): ListeningSocket[] {
  const rows: ListeningSocket[] = [];
  for (const line of text.split("\n").slice(1, MAX_SOCKET_ROWS + 1)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10 || fields[3] !== "0A") continue;
    const [address, portHex] = (fields[1] ?? "").split(":");
    if (!address || !portHex || !isLocalBind(address, family)) continue;
    const port = Number.parseInt(portHex, 16);
    const inode = Number(fields[9]);
    if (Number.isInteger(port) && port > 0 && Number.isInteger(inode) && inode > 0) rows.push({ port, inode });
  }
  return rows;
}

const DEV_SERVERS: ReadonlyArray<[RegExp, string]> = [
  [/(^|\/)vite(\.js)?$/, "vite"], [/(^|\/)next(\.js)?$/, "next"], [/(^|\/)astro(\.js)?$/, "astro"], [/(^|\/)nuxi?(\.js)?$/, "nuxt"],
  [/(^|\/)remix(\.js)?$/, "remix"], [/(^|\/)webpack(-dev-server)?(\.js)?$/, "webpack"], [/(^|\/)storybook(\.js)?$/, "storybook"],
  [/(^|\/)parcel(\.js)?$/, "parcel"], [/(^|\/)expo(\.js)?$/, "expo"], [/^http\.server$/, "python http.server"], [/(^|\/)uvicorn$/, "uvicorn"],
  [/(^|\/)flask$/, "flask"], [/(^|\/)jupyter(-lab|-notebook)?$/, "jupyter"], [/(^|\/)rails$/, "rails"],
];

/** "vite", "next", … from the command line when it is a known dev server, else the process name. */
export function devServerLabel(comm: string, cmdline: string): string {
  const args = cmdline.split("\0").slice(0, 16).map((arg) => arg.trim()).filter(Boolean);
  for (const arg of args) for (const [pattern, label] of DEV_SERVERS) if (pattern.test(arg)) return label;
  if (args.includes("runserver")) return "django";
  // The program's own name: comm can be a thread name ("MainThread") or truncated to 15 characters.
  const clean = (value: string) => value.trim().replace(/[^\w .:+-]/g, "");
  const program = clean(args[0]?.split("/").pop() ?? "");
  const name = program || clean(comm);
  if (/^next-server/.test(name) || /^next-server/.test(clean(comm))) return "next";
  return name.slice(0, 40) || "process";
}

function errorLabel(error: unknown): string {
  return (error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.name : typeof error);
}

/** A process that exited (or hid its fds) between listing and reading is skipped; anything else is logged. */
function processGone<T>(error: unknown, fallback: T): T {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code !== "ENOENT" && code !== "ESRCH" && code !== "EACCES" && code !== "EPERM") console.warn("[studio-ports] process unreadable", errorLabel(error));
  return fallback;
}

/** Linux's ephemeral range (`ip_local_port_range`); tools bind these at random, so they are never a dev server. */
async function ephemeralRange(read: (path: string) => Promise<string>): Promise<[number, number]> {
  const text = await read("/proc/sys/net/ipv4/ip_local_port_range").catch((error: unknown) => {
    console.warn("[studio-ports] ephemeral range unreadable", errorLabel(error));
    return "";
  });
  const [low, high] = text.trim().split(/\s+/).map(Number);
  return low && high && low < high ? [low, high] : [32_768, 60_999];
}

/** macOS's default ephemeral range starts here. */
const DARWIN_EPHEMERAL_START = 49_152;

export interface LinuxProcReader {
  read(path: string): Promise<string>;
  pids(): Promise<string[]>;
  ownerUid(pid: string): Promise<number>;
  socketInodes(pid: string): Promise<number[]>;
  /** The process's working folder, to name the project it runs in. */
  cwd?(pid: string): Promise<string>;
}

/** A registered project and its folder, for "vite · kiki" labels. */
export interface PortsProject { name: string; path: string }

/** The project whose folder is `cwd` or a parent of it (deepest wins); never a sibling that shares a prefix. */
export function projectForFolder(cwd: string, projects: readonly PortsProject[]): string | null {
  let best: PortsProject | null = null;
  for (const project of projects) {
    const inside = cwd === project.path || cwd.startsWith(`${project.path}/`);
    if (inside && (!best || project.path.length > best.path.length)) best = project;
  }
  return best?.name ?? null;
}

export const linuxProc: LinuxProcReader = {
  async read(path) { return (await readFile(path, "utf8")).slice(0, MAX_PROC_FILE); },
  async pids() { return (await readdir("/proc")).filter((name) => /^\d+$/.test(name)).slice(0, MAX_PIDS); },
  async ownerUid(pid) { return (await stat(`/proc/${pid}`)).uid; },
  async cwd(pid) { return readlink(`/proc/${pid}/cwd`); },
  async socketInodes(pid) {
    const fds = (await readdir(`/proc/${pid}/fd`)).slice(0, MAX_FDS_PER_PID);
    const inodes: number[] = [];
    for (const fd of fds) {
      const target = await readlink(`/proc/${pid}/fd/${fd}`).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return ""; // the fd closed while reading
        throw error;
      });
      const match = /^socket:\[(\d+)\]$/.exec(target);
      if (match) inodes.push(Number(match[1]));
    }
    return inodes;
  },
};

const toStudioPort = (port: number, label: string): StudioPort => ({ port, label, url: `http://localhost:${port}` });

export async function listLinuxListeningPorts({ proc, uid, selfPid, now = () => Date.now(), projects = [] }: {
  proc: LinuxProcReader;
  uid: number;
  selfPid: number;
  now?: () => number;
  projects?: readonly PortsProject[];
}): Promise<StudioPort[]> {
  const readOptional = (path: string) => proc.read(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return "";
    throw error;
  });
  const [ephemeralLow, ephemeralHigh] = await ephemeralRange(readOptional);
  const byInode = new Map<number, number>();
  for (const socket of [...parseProcNetTcp(await readOptional("/proc/net/tcp"), 4), ...parseProcNetTcp(await readOptional("/proc/net/tcp6"), 6)]) {
    const ephemeral = socket.port >= ephemeralLow && socket.port <= ephemeralHigh;
    if (socket.port >= STUDIO_PORTS_MIN_PORT && !ephemeral && byInode.size < MAX_SOCKET_ROWS) byInode.set(socket.inode, socket.port);
  }
  if (byInode.size === 0) return [];
  const found = new Map<number, StudioPort>();
  const deadline = now() + SCAN_BUDGET_MS;
  for (const pid of await proc.pids()) {
    if (now() > deadline || found.size >= STUDIO_PORTS_MAX) break;
    if (Number(pid) === selfPid) continue;
    // Owner first: another user's or root's process is never opened.
    const owner = await proc.ownerUid(pid).catch((error: unknown) => processGone(error, -1));
    if (owner !== uid) continue;
    const inodes = await proc.socketInodes(pid).catch((error: unknown) => processGone(error, [] as number[]));
    const ports = inodes.map((inode) => byInode.get(inode)).filter((port): port is number => port !== undefined && !found.has(port));
    if (ports.length === 0) continue;
    const comm = await readOptional(`/proc/${pid}/comm`);
    const cmdline = (await readOptional(`/proc/${pid}/cmdline`)).slice(0, 4_096);
    const program = devServerLabel(comm, cmdline);
    // Only the owner's own processes reach here, so reading their working folder exposes nothing new.
    const cwd = proc.cwd && projects.length > 0 ? await proc.cwd(pid).catch((error: unknown) => processGone(error, "")) : "";
    const project = cwd ? projectForFolder(cwd, projects) : null;
    const label = project ? `${program} · ${project}`.slice(0, 40) : program;
    for (const port of ports) if (found.size < STUDIO_PORTS_MAX) found.set(port, toStudioPort(port, label));
  }
  return [...found.values()].sort((a, b) => a.port - b.port);
}

/** `lsof -nP -iTCP -sTCP:LISTEN -a -u <uid> -F pcn` output, loopback/any binds only. */
export function parseLsofListen(output: string): Array<{ pid: number; command: string; port: number }> {
  const rows: Array<{ pid: number; command: string; port: number }> = [];
  let pid = 0;
  let command = "";
  for (const line of output.split("\n").slice(0, MAX_SOCKET_ROWS * 3)) {
    if (line.startsWith("p")) { pid = Number(line.slice(1)); command = ""; }
    else if (line.startsWith("c")) command = line.slice(1, 41);
    else if (line.startsWith("n")) {
      const match = /^(\*|127\.\d+\.\d+\.\d+|\[::1?\]|localhost):(\d+)$/.exec(line.slice(1));
      if (match && pid > 0) rows.push({ pid, command, port: Number(match[2]) });
    }
  }
  return rows;
}

export async function listDarwinListeningPorts({ uid, selfPid }: { uid: number; selfPid: number }): Promise<StudioPort[]> {
  const output = await new Promise<string>((resolve, reject) => {
    execFile("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-a", "-u", String(uid), "-F", "pcn"],
      { timeout: LSOF_TIMEOUT_MS, maxBuffer: 512 * 1024 }, (error, stdout) => {
        // lsof exits 1 when nothing matches; that is an empty list, not a failure.
        // execFile's error.code is the exit code (a number) for a non-zero exit.
        if (error && (error as { code?: unknown }).code !== 1) reject(error);
        else resolve(String(stdout ?? ""));
      });
  });
  const found = new Map<number, StudioPort>();
  for (const row of parseLsofListen(output)) {
    if (row.pid === selfPid || row.port < STUDIO_PORTS_MIN_PORT || row.port >= DARWIN_EPHEMERAL_START || found.has(row.port) || found.size >= STUDIO_PORTS_MAX) continue;
    found.set(row.port, toStudioPort(row.port, devServerLabel(row.command, "")));
  }
  return [...found.values()].sort((a, b) => a.port - b.port);
}

/** This computer's lister, cached for 2 s so a status bar polling from several tabs reads /proc once. */
export function createListeningPortsLister(options: {
  platform?: NodeJS.Platform; uid?: number; selfPid?: number; now?: () => number;
  /** The owner's registered projects; a failure only drops the project names. */
  projects?: () => Promise<PortsProject[]>;
} = {}) {
  const platform = options.platform ?? process.platform;
  const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : -1);
  const selfPid = options.selfPid ?? process.pid;
  const now = options.now ?? (() => Date.now());
  let cached: { at: number; value: Promise<StudioPort[]> } | null = null;
  const loadProjects = async (): Promise<PortsProject[]> => {
    if (!options.projects) return [];
    try {
      return (await options.projects()).slice(0, 500);
    } catch (error: unknown) {
      console.warn("[studio-ports] projects unavailable", errorLabel(error));
      return [];
    }
  };
  return async (): Promise<StudioPort[]> => {
    if (cached && now() - cached.at < CACHE_MS) return cached.value;
    const value = platform === "linux" ? loadProjects().then((projects) => listLinuxListeningPorts({ proc: linuxProc, uid, selfPid, projects }))
      : platform === "darwin" ? listDarwinListeningPorts({ uid, selfPid })
      : Promise.resolve([]);
    cached = { at: now(), value };
    value.catch((error: unknown) => {
      if (cached?.value === value) cached = null;
      console.warn("[studio-ports] listing failed", errorLabel(error));
    });
    return value;
  };
}

export function createStudioPortsRoutes(options: {
  principal(c: Context): RequestPrincipal | null;
  isOwner(principal: RequestPrincipal): boolean;
  flagOn(): Promise<boolean>;
  list(): Promise<StudioPort[]>;
}) {
  const routes = new Hono();
  routes.get("/api/studio/ports", async (c) => {
    c.header("Cache-Control", "no-store");
    let on = false;
    try {
      on = await options.flagOn();
    } catch (error: unknown) {
      console.warn("[studio-ports] flag unavailable", error instanceof Error ? error.name : typeof error);
    }
    if (!on) return c.json({ error: "unavailable" }, 503);
    let principal: RequestPrincipal | null;
    try {
      principal = options.principal(c);
    } catch (error: unknown) {
      console.warn("[studio-ports] principal unavailable", error instanceof Error ? error.name : typeof error);
      return c.json({ error: "unavailable" }, 503);
    }
    if (!principal) return c.json({ error: "unauthorized" }, 401);
    if (!options.isOwner(principal)) return c.json({ error: "forbidden" }, 403);
    try {
      const body = StudioPortsResponseSchema.parse({ ports: await options.list(), observedAt: new Date().toISOString() });
      return c.json(body);
    } catch (error: unknown) {
      console.warn("[studio-ports] listing failed", error instanceof Error ? error.name : typeof error);
      return c.json({ error: "unavailable" }, 503);
    }
  });
  return routes;
}

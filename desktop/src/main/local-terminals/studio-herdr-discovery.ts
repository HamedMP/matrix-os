import { lstat, opendir, stat } from "node:fs/promises";
import { createConnection } from "node:net";
import { basename, dirname, isAbsolute, join } from "node:path";
import { z } from "zod/v4";
import { StudioNativeTerminalLaunchSchema } from "@matrix-os/contracts/studio";
import { agentWireFactsFromHc, herdrTerminalLocationFromLabels, herdrTerminalTabDisplayLabel } from "@matrix-os/contracts/terminal-agent-status";
import { LOCAL_TERMINAL_VERSION, MachineCoreIdSchema } from "../../shared/local-terminals";
import {
  STUDIO_HERDR_DISCOVERY_INVOKE, STUDIO_HERDR_MAX_FINISHED, STUDIO_HERDR_MAX_SESSIONS, STUDIO_HERDR_MAX_TERMINALS,
  StudioHerdrAdoptionOmissionSchema, StudioHerdrDiscoverySessionSchema, StudioHerdrDiscoveryTerminalSchema, StudioHerdrSessionNameSchema,
  StudioHerdrPaneRefSchema, type StudioHerdrPaneRef, type StudioHerdrAdoptionOmission, type StudioHerdrDiscovery,
} from "../../shared/studio-herdr-discovery";
import type { SenderAuthorizer } from "../ipc/sender-policy";
import { connectHc, type HcSocket } from "./hc-client";
import { safeTerminalTitle } from "./hc-sessions";

const MAX_DIRECTORY_ENTRIES = 256;
const CALL_TIMEOUT_MS = 1_000;
const CHANNEL = "studio:herdr-discover";
const Core = z.object({ core: z.object({ id: MachineCoreIdSchema }) });
const Inventory = z.object({ terminals: z.array(z.unknown()) });
const LaunchRef = z.strictObject({
  session: StudioHerdrSessionNameSchema,
  coreId: MachineCoreIdSchema,
  address: StudioHerdrDiscoveryTerminalSchema.shape.address,
  createdAtMs: StudioHerdrDiscoveryTerminalSchema.shape.createdAtMs,
});
export type StudioHerdrLaunchRef = z.infer<typeof LaunchRef>;
const LivePane = z.object({
  address: LaunchRef.shape.address,
  created_ms: LaunchRef.shape.createdAtMs,
  state: z.literal("live"),
});
const LiveLaunch = LivePane.extend({
  cwd: StudioNativeTerminalLaunchSchema.shape.cwd,
});
const RawTerminal = z.object({
  address: StudioHerdrAdoptionOmissionSchema.shape.address, state: z.enum(["live", "finished"]),
  created_ms: z.number().int().positive().nullish().catch(null),
  name: z.string().nullable().optional().catch(null), title: z.string().nullable().optional().catch(null),
  parent: StudioHerdrDiscoveryTerminalSchema.shape.address.optional().catch(undefined), labels: z.unknown().optional(),
});
type Session = z.infer<typeof StudioHerdrDiscoverySessionSchema>;
type Terminal = z.infer<typeof StudioHerdrDiscoveryTerminalSchema>;
type Endpoint = { session: string; path: string };

interface DiscoveryOptions {
  home: string;
  uid: number;
  env: NodeJS.ProcessEnv;
  loginRuntimeDir?: string;
  privateSocket?: string;
  openSocket?(path: string): HcSocket;
}

async function statIfPresent(path: string, follow = false) {
  try { return await (follow ? stat(path) : lstat(path)); }
  catch (error: unknown) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return null;
    throw error;
  }
}

async function privateDirectory(path: string, uid: number) {
  const entry = await statIfPresent(path);
  if (!entry) return null;
  if (!entry.isDirectory() || entry.uid !== uid || (entry.mode & 0o022) !== 0) throw new Error("Untrusted Herdr directory");
  return entry;
}

function reservedName(name: string) {
  return /^matrix(?:-|$)/i.test(name) || /\.holder(?:\.|$)/i.test(name);
}

async function endpoint(session: string, path: string, options: DiscoveryOptions) {
  if (!isAbsolute(path) || reservedName(session) || reservedName(basename(path).replace(/\.sock$/i, ""))) return false;
  const directory = await privateDirectory(dirname(path), options.uid);
  if (!directory) return false;
  const entry = await statIfPresent(path);
  if (!entry?.isSocket() || entry.uid !== options.uid) return false;
  const matrix = options.privateSocket && await statIfPresent(options.privateSocket, true);
  if (matrix && entry.dev === matrix.dev && entry.ino === matrix.ino) return false;
  // The pinned core lets the process umask set socket permissions inside its mode-0700 directory.
  return (directory.mode & 0o077) === 0 || (entry.mode & 0o022) === 0;
}

async function endpoints(options: DiscoveryOptions): Promise<Endpoint[]> {
  const override = options.env.HC_SOCKET?.trim();
  if (override) {
    const session = StudioHerdrSessionNameSchema.safeParse(options.env.HC_SESSION?.trim() || "default");
    return session.success && await endpoint(session.data, override, options) ? [{ session: session.data, path: override }] : [];
  }
  const login = options.loginRuntimeDir ?? `/run/user/${options.uid}`;
  const runtime = options.env.XDG_RUNTIME_DIR?.trim() || (await privateDirectory(login, options.uid) ? login : undefined);
  const state = options.env.XDG_STATE_HOME?.trim() || join(options.home, ".local", "state");
  const directory = join(runtime ?? state, "herdr-core");
  if (!isAbsolute(directory) || !await privateDirectory(directory, options.uid)) return [];
  const result: Endpoint[] = [];
  let scanned = 0;
  for await (const entry of await opendir(directory)) {
    if (++scanned > MAX_DIRECTORY_ENTRIES || result.length >= STUDIO_HERDR_MAX_SESSIONS) break;
    if (runtime ? !entry.isSocket() : !entry.isDirectory()) continue;
    const session = StudioHerdrSessionNameSchema.safeParse(runtime ? entry.name.replace(/\.sock$/, "") : entry.name);
    if (!session.success || (runtime && !entry.name.endsWith(".sock"))) continue;
    const path = runtime ? join(directory, entry.name) : join(directory, entry.name, `${entry.name}.sock`);
    if (await endpoint(session.data, path, options)) result.push({ session: session.data, path });
  }
  return result.sort((left, right) => left.session.localeCompare(right.session));
}

function terminal(raw: unknown): { pane?: Terminal; omitted?: StudioHerdrAdoptionOmission } | null {
  const parsed = RawTerminal.safeParse(raw);
  if (!parsed.success) return null;
  const { address, state, created_ms, name, title, labels, parent } = parsed.data;
  if (state !== "live") return { omitted: { address, reason: "not-live" } };
  if (address.includes("/")) return { omitted: { address, reason: "remote-source" } };
  if (!created_ms) return { omitted: { address, reason: "missing-birth" } };
  const { space, tab } = herdrTerminalLocationFromLabels(labels);
  let omitted: StudioHerdrAdoptionOmission | undefined;
  if (!space && !tab && !herdrTerminalTabDisplayLabel(labels)) omitted = { address, reason: "unlabelled" };
  else if (!space || !tab) omitted = { address, reason: "missing-membership" };
  else if (!space.name || !tab.name) omitted = { address, reason: "missing-name" };
  const { foreground } = agentWireFactsFromHc(raw, { observedAtMs: null });
  const pane = {
    address, createdAtMs: created_ms, name: safeTerminalTitle(name, title, address).slice(0, 120),
    space, tab,
    ...(parent && parent !== address ? { parentAddress: parent } : {}),
    ...(foreground?.agent ? { agent: foreground.agent } : {}),
  };
  return { pane, omitted };
}

export function createStudioHerdrDiscovery(options: DiscoveryOptions) {
  const open = options.openSocket ?? ((path: string) => createConnection(path));
  let pending: Promise<StudioHerdrDiscovery> | undefined;
  async function list({ session, path }: Endpoint): Promise<Session> {
    try {
      const core = await connectHc({ open: () => open(path), timeoutMs: CALL_TIMEOUT_MS, accepts: () => true });
      try {
        const { core: { id: coreId } } = Core.parse(await core.call("server.status", {}, CALL_TIMEOUT_MS));
        const inventory = Inventory.parse(await core.call("terminal.list", { all: true }, CALL_TIMEOUT_MS));
        const terminals: Terminal[] = [];
        const omissions: StudioHerdrAdoptionOmission[] = [];
        let unidentified = 0;
        let liveRows = 0;
        let finishedRows = 0;
        let truncated = false;
        for (const raw of inventory.terminals) {
          const finished = typeof raw === "object" && raw !== null && "state" in raw && raw.state === "finished";
          const limitReached = finished ? ++finishedRows > STUDIO_HERDR_MAX_FINISHED : ++liveRows > STUDIO_HERDR_MAX_TERMINALS;
          if (limitReached) {
            truncated = true;
            continue;
          }
          const item = terminal(raw);
          if (!item) unidentified += 1;
          if (item?.pane) terminals.push(item.pane);
          if (item?.omitted) omissions.push(item.omitted);
        }
        return { session, coreId, status: "ready", terminals,
          ...(omissions.length > 0 ? { omissions } : {}),
          ...(unidentified > 0 ? { unidentified } : {}),
          ...(truncated ? { truncated: true } : {}) };
      } finally { core.close(); }
    } catch (error: unknown) {
      console.warn("[studio-herdr] discovery source unavailable", error instanceof Error ? error.name : "UnknownError");
      return { session, status: "unavailable" };
    }
  }

  async function discover(): Promise<StudioHerdrDiscovery> {
    try {
      const sessions = await Promise.all((await endpoints(options)).map(list));
      return { status: "ready", sessions };
    } catch (error: unknown) {
      console.warn("[studio-herdr] discovery unavailable", error instanceof Error ? error.name : "UnknownError");
      return { status: "unavailable" };
    }
  }
  return () => pending ??= discover().finally(() => { pending = undefined; });
}

/** Resolve an external core once. The caller owns this one viewer's connection. */
export function createStudioHerdrAttachmentConnection(options: DiscoveryOptions & { profileId(): Promise<string> }) {
  const open = options.openSocket ?? ((path: string) => createConnection(path));
  return async (input: StudioHerdrPaneRef) => {
    const ref = StudioHerdrPaneRefSchema.parse(input);
    if (await options.profileId() !== ref.profileId) throw new Error("Herdr profile changed");
    const source = (await endpoints(options)).find((candidate) => candidate.session === ref.session);
    if (!source) throw new Error("Herdr session unavailable");
    const core = await connectHc({ open: () => open(source.path), timeoutMs: CALL_TIMEOUT_MS, expectedVersion: LOCAL_TERMINAL_VERSION });
    try {
      const status = Core.parse(await core.call("server.status", {}, CALL_TIMEOUT_MS));
      if (status.core.id !== ref.coreId) throw new Error("Herdr core changed");
      const pane = LivePane.parse(await core.call("terminal.get", { terminal: ref.address }, CALL_TIMEOUT_MS));
      if (pane.address !== ref.address || pane.created_ms !== ref.createdAtMs) throw new Error("Herdr terminal changed");
      if (await options.profileId() !== ref.profileId) throw new Error("Herdr profile changed");
      // Pinned Herdr addresses are not reused on a running core. The stream
      // must attach on this exact connection and retire without redial after loss.
      return core;
    } catch (error: unknown) {
      core.close();
      throw error;
    }
  };
}

/** Main-process lookup of an adopted local pane's original launch directory. */
export function createStudioHerdrLaunchReader(options: DiscoveryOptions) {
  const open = options.openSocket ?? ((path: string) => createConnection(path));
  return async (input: StudioHerdrLaunchRef): Promise<{ cwd: string } | null> => {
    const ref = LaunchRef.safeParse(input);
    if (!ref.success) return null;
    const { session, coreId, address, createdAtMs } = ref.data;
    try {
      const source = (await endpoints(options)).find((candidate) => candidate.session === session);
      if (!source) return null;
      const core = await connectHc({ open: () => open(source.path), timeoutMs: CALL_TIMEOUT_MS, expectedVersion: LOCAL_TERMINAL_VERSION });
      try {
        const status = Core.parse(await core.call("server.status", {}, CALL_TIMEOUT_MS));
        if (status.core.id !== coreId) return null;
        // A bare address keeps the lookup on this core. Omitting caller keeps it from marking a pane seen.
        const launch = LiveLaunch.safeParse(await core.call("terminal.get", { terminal: address }, CALL_TIMEOUT_MS));
        if (!launch.success || launch.data.address !== address || launch.data.created_ms !== createdAtMs) return null;
        return { cwd: launch.data.cwd };
      } finally { core.close(); }
    } catch (error: unknown) {
      console.warn("[studio-herdr] launch source unavailable", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  };
}

export function registerStudioHerdrDiscoveryIpc(
  ipc: { handle(channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>): void },
  discover: ReturnType<typeof createStudioHerdrDiscovery>, authorize: SenderAuthorizer,
) {
  if (typeof discover !== "function" || typeof authorize !== "function") throw new Error("Studio Herdr discovery unavailable");
  const contract = STUDIO_HERDR_DISCOVERY_INVOKE[CHANNEL];
  ipc.handle(CHANNEL, async (event, payload) => {
    if (!authorize(event, CHANNEL, payload) || !contract.request.safeParse(payload ?? {}).success) throw new Error("invalid request");
    return contract.response.parse(await discover());
  });
}

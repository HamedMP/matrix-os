import { lstat, opendir, stat } from "node:fs/promises";
import { createConnection } from "node:net";
import { basename, dirname, isAbsolute, join } from "node:path";
import { z } from "zod/v4";
import { agentWireFactsFromHc, herdrTerminalLocationFromLabels } from "@matrix-os/contracts/terminal-agent-status";
import { HcTerminalIdSchema } from "@matrix-os/herdr-core-client/terminal";
import { MachineCoreIdSchema } from "../../shared/local-terminals";
import {
  STUDIO_HERDR_DISCOVERY_INVOKE, STUDIO_HERDR_MAX_SESSIONS, STUDIO_HERDR_MAX_TERMINALS,
  StudioHerdrDiscoverySessionSchema, StudioHerdrDiscoveryTerminalSchema, StudioHerdrSessionNameSchema, type StudioHerdrDiscovery,
} from "../../shared/studio-herdr-discovery";
import type { SenderAuthorizer } from "../ipc/sender-policy";
import { connectHc, type HcSocket } from "./hc-client";
import { safeTerminalTitle } from "./hc-sessions";

const MAX_DIRECTORY_ENTRIES = 256;
const CALL_TIMEOUT_MS = 1_000;
const CHANNEL = "studio:herdr-discover";
const Core = z.object({ core: z.object({ id: MachineCoreIdSchema }) });
const Inventory = z.object({ terminals: z.array(z.unknown()) });
const RawTerminal = z.object({
  address: HcTerminalIdSchema, state: z.literal("live"), created_ms: z.number().int().positive(),
  name: z.string().nullable().optional().catch(null), title: z.string().nullable().optional().catch(null),
  parent: HcTerminalIdSchema.optional().catch(undefined), labels: z.unknown().optional(),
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

function terminal(raw: unknown): Terminal | null {
  const parsed = RawTerminal.safeParse(raw);
  if (!parsed.success) return null;
  const { address, created_ms, name, title, labels, parent } = parsed.data;
  const { foreground } = agentWireFactsFromHc(raw, { observedAtMs: null });
  return {
    address, createdAtMs: created_ms, name: safeTerminalTitle(name, title, address).slice(0, 120),
    ...herdrTerminalLocationFromLabels(labels),
    ...(parent && parent !== address ? { parentAddress: parent } : {}),
    ...(foreground?.agent ? { agent: foreground.agent } : {}),
  };
}

export function createStudioHerdrDiscovery(options: DiscoveryOptions) {
  const open = options.openSocket ?? ((path: string) => createConnection(path));
  let pending: Promise<StudioHerdrDiscovery> | undefined;
  async function list({ session, path }: Endpoint): Promise<Session> {
    try {
      const core = await connectHc({ open: () => open(path), timeoutMs: CALL_TIMEOUT_MS, accepts: () => true });
      try {
        const { core: { id: coreId } } = Core.parse(await core.call("server.status", {}, CALL_TIMEOUT_MS));
        const inventory = Inventory.parse(await core.call("terminal.list", { all: false }, CALL_TIMEOUT_MS));
        const terminals = inventory.terminals.slice(0, STUDIO_HERDR_MAX_TERMINALS).flatMap((raw) => {
          const item = terminal(raw);
          return item ? [item] : [];
        });
        return { session, coreId, status: "ready", terminals,
          ...(inventory.terminals.length > STUDIO_HERDR_MAX_TERMINALS ? { truncated: true } : {}) };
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

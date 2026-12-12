import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";
import { isAbsolute, join } from "node:path";
import { z } from "zod/v4";
import { HerdrSessionIdSchema, HostedHerdrImportSessionSchema, type HostedHerdrImportSession } from "@matrix-os/contracts/herdr-terminals";
import { connectHc, type HcConnection } from "@matrix-os/herdr-core-client/client";

const TIMEOUT_MS = 3_000;
const MAX_SESSIONS = 8;
const MAX_PANES = 256;
const MAX_INPUT_PANES = 1_024;
const SourceSession = HostedHerdrImportSessionSchema.shape.session;
const Pane = HostedHerdrImportSessionSchema.shape.terminals.element;
const Core = z.object({ core: z.object({ id: z.string().regex(/^[0-9a-f]{8,64}$/) }) });
const RawInventory = z.object({ terminals: z.array(z.unknown()).max(MAX_INPUT_PANES) });
const RawPane = z.object({
  address: HerdrSessionIdSchema, created_ms: Pane.shape.createdAtMs, state: z.literal("live"),
  labels: z.object({ "herdr.space": Pane.shape.space.shape.id, "herdr.tab": Pane.shape.tab.shape.id,
    where: z.string().max(1_024).optional().catch(undefined) }),
  foreground: z.object({ name: Pane.shape.foreground.unwrap().shape.name }).nullish().catch(null),
});

function importPane(entry: unknown) {
  const parsed = RawPane.safeParse(entry);
  if (!parsed.success) return null;
  const { address, created_ms, labels, foreground } = parsed.data;
  const parts = labels.where?.split(" / ") ?? [];
  const [spaceName, tabName] = parts.length === 2 ? parts : [];
  const name = Pane.shape.space.shape.name;
  return {
    address, createdAtMs: created_ms,
    space: { id: labels["herdr.space"], name: name.safeParse(spaceName).data ?? null },
    tab: { id: labels["herdr.tab"], name: name.safeParse(tabName).data ?? null },
    ...(foreground ? { foreground } : {}),
  };
}

/** Read candidate identities directly from each approved core. No relay or terminal writes. */
export function createHostedHerdrImportReader(options: {
  sessions: readonly string[];
  open(session: string): Promise<Pick<HcConnection, "call" | "close">>;
}): () => Promise<HostedHerdrImportSession[]> {
  const sessions = [...new Set(options.sessions.filter((name) => SourceSession.safeParse(name).success
    && !/^matrix(?:-|$)/.test(name)))].slice(0, MAX_SESSIONS);
  let pending: Promise<HostedHerdrImportSession[]> | undefined;

  async function read(session: string): Promise<HostedHerdrImportSession> {
    let core: Awaited<ReturnType<typeof options.open>> | undefined;
    try {
      core = await options.open(session);
      Core.parse(await core.call("server.status", {}, TIMEOUT_MS));
      const { terminals } = RawInventory.parse(await core.call("terminal.list", { all: false }, TIMEOUT_MS));
      const candidates = terminals.map(importPane).filter((entry) => entry !== null);
      if (new Set(candidates.map(({ address }) => address)).size !== candidates.length) throw new Error("Duplicate Herdr address");
      return {
        session, status: "ready", terminals: candidates.slice(0, MAX_PANES),
        ...(candidates.length > MAX_PANES ? { truncated: true } : {}),
      };
    } catch (error: unknown) {
      console.warn("[herdr] import source unavailable", error instanceof Error ? error.name : "unknown_error");
      return { session, status: "unavailable", terminals: [] };
    } finally { core?.close(); }
  }

  return () => pending ??= Promise.all(sessions.map(read)).finally(() => { pending = undefined; });
}

/** Only explicitly approved, same-host session sockets are eligible for import. */
export function hostedHerdrImportFromEnv(env: NodeJS.ProcessEnv) {
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim();
  const sessionList = env.MATRIX_HERDR_IMPORT_SESSIONS;
  const uid = process.getuid?.();
  if (env.MATRIX_HERDR_IMPORT !== "1" || !runtimeDir || !isAbsolute(runtimeDir)
    || !sessionList || sessionList.length > 1_024 || uid === undefined) return undefined;
  const sessions = sessionList.split(",").map((session) => session.trim());
  const parent = join(runtimeDir, "herdr-core");
  return createHostedHerdrImportReader({
    sessions,
    async open(session) {
      const runtime = await lstat(runtimeDir);
      if (!runtime.isDirectory() || runtime.uid !== uid || (runtime.mode & 0o022) !== 0) throw new Error("Herdr source is unavailable");
      const directory = await lstat(parent);
      if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o022) !== 0) throw new Error("Herdr source is unavailable");
      const path = join(parent, `${session}.sock`);
      const socket = await lstat(path);
      if (!socket.isSocket() || socket.uid !== uid) throw new Error("Herdr source is unavailable");
      return connectHc({ open: () => createConnection(path), expectedVersion: "0.1.23", timeoutMs: TIMEOUT_MS });
    },
  });
}

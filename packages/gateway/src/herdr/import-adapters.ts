import { access } from "node:fs/promises";
import { join } from "node:path";
import { createHerdrAdapter, type HerdrAdapter } from "./adapter.js";
import { createHerdrCoreTransport } from "./transport.js";

/**
 * Herdr import, phase 2 (spec 2772 herdr-import.md): one `herdr-core connect` adapter per
 * owner Herdr session, for observe-only attaches. Only sessions that exist (their socket is
 * there) and are the owner's (not Matrix's own) are opened, so a request never makes the
 * core start one. Bounded; idle adapters close.
 */
const SESSION = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MATRIX_SESSION = /^matrix(?:-|$)/;
const DEFAULT_MAX_SESSIONS = 16;
const DEFAULT_IDLE_MS = 30 * 60_000;

type CreateAdapter = (session: string, env: Record<string, string | undefined>) => Pick<HerdrAdapter, "close"> & Partial<HerdrAdapter>;

function defaultAdapter(_session: string, env: Record<string, string | undefined>): HerdrAdapter {
  const transport = createHerdrCoreTransport({ env: env as NodeJS.ProcessEnv });
  return createHerdrAdapter({ open: () => transport.open(), closeTransport: () => transport.close() });
}

export function createHerdrImportAdapters(options: {
  runtimeDir: string;
  env: Readonly<Record<string, string | undefined>>;
  maxSessions?: number;
  idleMs?: number;
  now?: () => number;
  createAdapter?: CreateAdapter;
  /** `MATRIX_HERDR_IMPORT_SESSIONS`, when set: only these sessions are opened. */
  allow?: ReadonlySet<string> | null;
}) {
  const now = options.now ?? Date.now;
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  const create = options.createAdapter ?? defaultAdapter;
  const open = new Map<string, { adapter: HerdrAdapter; lastUsed: number }>();
  // The child reaches exactly this session; no terminal identity from the gateway's own env.
  const baseEnv = Object.fromEntries(Object.entries(options.env).filter(([key]) => !key.startsWith("HC_")));

  const closeEntry = (session: string) => {
    const entry = open.get(session);
    if (!entry) return;
    open.delete(session);
    void Promise.resolve(entry.adapter.close()).catch((error: unknown) => {
      console.warn("[herdr] import adapter close failed", error instanceof Error ? error.name : "unknown_error");
    });
  };

  return {
    async get(session: string): Promise<HerdrAdapter | null> {
      if (!SESSION.test(session) || MATRIX_SESSION.test(session)) return null;
      if (options.allow && !options.allow.has(session)) return null;
      const existing = open.get(session);
      if (existing) {
        existing.lastUsed = now();
        return existing.adapter;
      }
      if (open.size >= maxSessions) return null;
      try {
        await access(join(options.runtimeDir, "herdr-core", `${session}.sock`));
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      // Another request may have opened it while this one checked the socket.
      const raced = open.get(session);
      if (raced) return raced.adapter;
      const adapter = create(session, { ...baseEnv, HC_SESSION: session }) as HerdrAdapter;
      open.set(session, { adapter, lastUsed: now() });
      return adapter;
    },
    /** Closes adapters unused for `idleMs`. */
    sweep(): void {
      for (const [session, entry] of open) if (now() - entry.lastUsed >= idleMs) closeEntry(session);
    },
    close(): void {
      for (const session of [...open.keys()]) closeEntry(session);
    },
  };
}

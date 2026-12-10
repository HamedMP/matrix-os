import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createHerdrAdoptionService } from "./herdr-adoption-service.js";
import { HerdrCoreRuntimeAdapter } from "./herdr-core-adapter.js";
import { connectHerdrCore } from "./herdr-core-service.js";
import { herdrImportAllowList, listHerdrImport } from "./herdr-import.js";
import type { TerminalWorkspaceStore } from "./workspace-store.js";

const CALL_TIMEOUT_MS = 5_000;

/**
 * Herdr import adoption (spec 2772 phase 3c) for a runtime service, only with
 * `MATRIX_HERDR_IMPORT=1`. Every connection to the owner's own core is unmanaged: Matrix never
 * starts, restarts or updates it.
 */
export function herdrAdoptionFromEnv(env: NodeJS.ProcessEnv, options: { store: TerminalWorkspaceStore; homePath: string }) {
  if (env.MATRIX_HERDR_IMPORT !== "1") return undefined;
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim() || `/run/user/${process.getuid?.() ?? 0}`;
  if (!isAbsolute(runtimeDir)) return undefined;
  const socketFor = (session: string) => join(runtimeDir, "herdr-core", `${session}.sock`);
  const allow = herdrImportAllowList(env);
  const withCore = async <T>(session: string, work: (call: (method: string, params: Record<string, unknown>) => Promise<unknown>) => Promise<T>) => {
    const connection = await connectHerdrCore({ socketPath: socketFor(session), mode: { managed: false }, timeoutMs: CALL_TIMEOUT_MS });
    try {
      return await work((method, params) => connection.call(method, params, CALL_TIMEOUT_MS));
    } finally {
      connection.close();
    }
  };
  return createHerdrAdoptionService({
    store: options.store,
    ...(allow ? { allowSession: (session: string) => allow.has(session) } : {}),
    list: async (session) => {
      const [listed] = await listHerdrImport({
        sessions: [session], homePath: homedir(), timeoutMs: CALL_TIMEOUT_MS,
        list: (name) => withCore(name, (call) => call("terminal.list", { all: false })),
      });
      return listed?.status === "ready" ? listed.terminals : [];
    },
    call: (session) => (method, params) => withCore(session, (call) => call(method, params)),
    makeAdapter: (session) => new HerdrCoreRuntimeAdapter({ socketPath: socketFor(session), homePath: options.homePath, mode: { managed: false } }),
  });
}

import { createHash, randomUUID } from "node:crypto";
import { z } from "zod/v4";
import { LOCAL_MACHINES_MAX, LocalMachineNameSchema, MachineCoreIdSchema } from "../../shared/local-terminals";
import { HcCallError, type HcConnection } from "./hc-client";

const READ_TIMEOUT_MS = 10_000;
const COMMAND_TIMEOUT_SECONDS = 4;

const InstallationProfileId = z.uuid();
const LocalCore = z.object({ core: z.object({ id: MachineCoreIdSchema, name: z.string().max(255) }) });
const Route = z.object({
  name: LocalMachineNameSchema,
  id: MachineCoreIdSchema,
  target: z.string().min(1).max(4_096),
  via: z.boolean().default(false),
  session: z.string().max(255).nullable().default(null),
  temporary: z.boolean().default(false),
  state: z.string().max(32),
});
const MachineList = z.object({ machines: z.array(z.object({
  name: LocalMachineNameSchema, id: z.string().max(64).optional(),
}).passthrough()).max(LOCAL_MACHINES_MAX) });

type SavedSshSnapshot = z.infer<typeof MachineList> & {
  localCore: z.infer<typeof LocalCore>["core"];
  profileId: string;
  connectionId: string;
};

type SavedSshCall = (method: "server.status" | "machine.list" | "machine.exec", params?: Record<string, unknown>) => Promise<unknown>;
type ReadSavedSshSnapshot = (options?: { recheckProfile: true }) => Promise<SavedSshSnapshot>;

export class SavedSshReadError extends Error {
  constructor(readonly code: "invalid_request" | "offline" | "ssh_auth_required" | "timeout" | "target_changed" | "unavailable") {
    super("Saved SSH directory read unavailable");
    this.name = "SavedSshReadError";
  }
}

export interface SavedSshReadSession {
  /** Stable checkout authority for this installation and exact saved enrollment. */
  readonly authorityId: string;
  /** The current connection and enrollment for in-flight work and paging. */
  readonly bindingId: string;
  /** One command from the trusted main-process directory reader, with optional base64 stdin. */
  run(argv: readonly string[], input?: string): Promise<unknown>;
}

function parseReply<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new SavedSshReadError("unavailable");
  return parsed.data;
}

function savedRouteBinding(snapshot: SavedSshSnapshot, name: string, expected?: string) {
  const { machines, localCore, profileId, connectionId } = snapshot;
  const candidates = machines.filter((machine) => machine.name === name);
  if (candidates.length !== 1) throw new SavedSshReadError("target_changed");
  const route = parseReply(Route, candidates[0]);
  if (route.id === localCore.id || route.id === localCore.name
    || machines.some((machine) => machine !== candidates[0] && (machine.name === route.id || machine.id === route.id))) {
    throw new SavedSshReadError("target_changed");
  }
  const computerId = `ssh:${route.name}`;
  const authorityId = createHash("sha256")
    .update(JSON.stringify(["saved-ssh-authority-v1", profileId, computerId, route.id, route.target, route.via, route.session]))
    .digest("base64url");
  const bindingId = createHash("sha256")
    .update(JSON.stringify([connectionId, authorityId]))
    .digest("base64url");
  if (expected !== undefined && bindingId !== expected) throw new SavedSshReadError("target_changed");
  if (route.temporary) throw new SavedSshReadError("unavailable");
  if (route.state === "needs_login") throw new SavedSshReadError("ssh_auth_required");
  if (route.state === "unreachable") throw new SavedSshReadError("offline");
  if (route.state !== "connected") throw new SavedSshReadError("unavailable");
  return { computerId, authorityId, bindingId, coreId: route.id };
}

/** Use the private core's existing saved route. No renderer-supplied route or credentials enter this adapter. */
export function createSavedSshRead(options: {
  ensure(): Promise<HcConnection>;
  isCurrent(core: HcConnection): boolean;
  serialize<T>(name: string, work: () => Promise<T>): Promise<T>;
  profileId?(): Promise<string>;
}) {
  const connectionIds = new WeakMap<HcConnection, string>();
  let activeReads = 0;

  async function withCoreScope<T>(work: (snapshot: ReadSavedSshSnapshot, call: SavedSshCall) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
    const scope = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const aborted = () => timeout.aborted ? new SavedSshReadError("timeout") : scope.reason;
    const assertActive = () => { if (scope.aborted) throw aborted(); };
    assertActive();
    if (activeReads >= LOCAL_MACHINES_MAX) throw new SavedSshReadError("unavailable");
    activeReads += 1;

    const request = (async () => {
      const core = await options.ensure();
      const connectionId = connectionIds.get(core) ?? randomUUID();
      connectionIds.set(core, connectionId);
      const assertCurrent = () => {
        assertActive();
        if (!options.isCurrent(core)) throw new SavedSshReadError("target_changed");
      };
      const call: SavedSshCall = async (method, params = {}) => {
        assertCurrent();
        try {
          const value = await core.call(method, params, READ_TIMEOUT_MS);
          assertCurrent();
          return value;
        } catch (error: unknown) {
          assertCurrent();
          if (error instanceof HcCallError && error.kind === "machine_unknown") throw new SavedSshReadError("target_changed");
          throw error;
        }
      };
      const { core: localCore } = parseReply(LocalCore, await call("server.status"));

      async function readProfileId() {
        assertCurrent();
        // Standalone hosts use their private core ID as the installation scope.
        return options.profileId ? parseReply(InstallationProfileId, await options.profileId()) : localCore.id;
      }

      const snapshot: ReadSavedSshSnapshot = async (request) => {
        const profileId = await readProfileId();
        const { machines } = parseReply(MachineList, await call("machine.list"));
        if (request?.recheckProfile && await readProfileId() !== profileId) throw new SavedSshReadError("target_changed");
        return { machines, localCore, profileId, connectionId };
      };

      const result = await work(snapshot, call);
      assertCurrent();
      return result;
    })();

    // Keep an admitted per-machine slot until work settles, even if the dialog has left.
    return new Promise<T>((resolve, reject) => {
      const abort = () => reject(aborted());
      scope.addEventListener("abort", abort, { once: true });
      request.then(resolve, reject).finally(() => {
        activeReads -= 1;
        scope.removeEventListener("abort", abort);
      });
      if (scope.aborted) abort();
    });
  }

  async function withSavedSshRead<T>(computerId: string, read: (session: SavedSshReadSession) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const alias = LocalMachineNameSchema.safeParse(computerId.startsWith("ssh:") ? computerId.slice(4) : undefined);
    if (!alias.success) throw new SavedSshReadError("invalid_request");
    return withCoreScope(async (snapshot, call) => {
      const readBinding = async (expected?: string) => savedRouteBinding(await snapshot(), alias.data, expected);
      // Capture the selected route before waiting behind remove/add for this alias.
      const { authorityId, bindingId, coreId } = await readBinding();
      return options.serialize(alias.data, async () => {
        await readBinding(bindingId);
        let canRun = true;
        try {
          const result = await read({ authorityId, bindingId, async run(argv, input) {
            if (!canRun) throw new SavedSshReadError("unavailable");
            canRun = false;
            await readBinding(bindingId);
            // Herdr looks up `on` by permanent core ID and verifies it on a new SSH line.
            return call("machine.exec", { on: coreId, argv, ...(input === undefined ? {} : { input }), timeout: COMMAND_TIMEOUT_SECONDS });
          } });
          await readBinding(bindingId);
          return result;
        } finally {
          canRun = false;
        }
      });
    }, signal);
  }

  function savedSshFolderBindings(): Promise<readonly { computerId: string; bindingId: string }[]> {
    return withCoreScope(async (readSnapshot) => {
      const snapshot = await readSnapshot({ recheckProfile: true });
      return snapshot.machines.flatMap(({ name }) => {
        try {
          const { computerId, bindingId } = savedRouteBinding(snapshot, name);
          return [{ computerId, bindingId }];
        } catch (error: unknown) {
          if (error instanceof SavedSshReadError) return [];
          throw error;
        }
      });
    });
  }

  return Object.assign(withSavedSshRead, { savedSshFolderBindings });
}

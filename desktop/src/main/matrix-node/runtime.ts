import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { desktopMatrixNodeSigner, stageDesktopMatrixNode } from "./artifacts";
import { hasLiveNodeBinding } from "./binding";
import { enrollDesktopMatrixNode, matrixNodeId, pairDesktopMatrixNode, type PairingSession } from "./pairing";
import { createMatrixNodeSupervisor } from "./supervisor";
import type { SetupMatrixNodeResult } from "../../shared/matrix-node";

const execute = promisify(execFile);

export function createDesktopMatrixNode(options: {
  platform: "linux" | "darwin";
  resources: string;
  userData: string;
  home: string;
  origin: string;
  session: () => PairingSession | null;
}) {
  const { platform, resources, origin, session } = options;
  const nodeData = join(options.userData, "matrix-node");
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: options.home,
    MATRIX_PLATFORM_URL: origin,
    MATRIX_NODE_CONFIG_DIR: join(nodeData, "config"),
    MATRIX_NODE_STATE_DIR: join(nodeData, "state"),
    MATRIX_NODE_BIN_DIR: join(nodeData, "bin"),
    MATRIX_NODE_DESKTOP: "1",
  };
  const supervisor = createMatrixNodeSupervisor(env);
  type Operation = { controller: AbortController; result: Promise<SetupMatrixNodeResult>; link: boolean };
  let operation: Operation | undefined;
  let draining: Promise<void> | undefined;
  let stopped = false;

  async function linkOrResume(link: boolean, signal: AbortSignal): Promise<SetupMatrixNodeResult> {
    const owner = session();
    if (!owner) return { status: "sign-in-required" };
    const ensureOwner = () => {
      signal.throwIfAborted();
      const current = session();
      if (current?.owner !== owner.owner || current.generation !== owner.generation) {
        throw new Error("Matrix Node session changed");
      }
    };
    const verifyMac = platform === "darwin" ? await desktopMatrixNodeSigner(dirname(dirname(resources))) : undefined;
    const artifact = await stageDesktopMatrixNode({
      resources, store: join(options.userData, "matrix-node-versions"), platform, arch: process.arch, verifyMac,
    });
    ensureOwner();
    let binary = artifact.current;
    let status;
    try {
      status = await readStatus(binary, env, signal);
    } catch (error) {
      ensureOwner();
      if (!artifact.previous) throw error;
      console.warn("[matrix-node] candidate status unavailable", error instanceof Error ? error.name : "UnknownError");
      binary = artifact.previous;
      status = await readStatus(binary, env, signal);
    }

    let id = pairedNodeId(status, owner.owner, origin);
    if (!id) {
      if (binary !== artifact.current) return { status: "unavailable" };
      if (status.paired) return { status: "different-pairing" };
      if (!link) return { status: "unpaired" };
      id = await pairDesktopMatrixNode({
        origin, session: owner, current: session, platform, signal,
        enroll: (code, approve) => enrollDesktopMatrixNode(binary, env, signal, code, approve),
      });
      const confirmed = await readStatus(binary, env, signal);
      if (pairedNodeId(confirmed, owner.owner, origin) !== id) {
        throw new Error("Matrix Node pairing ownership did not match");
      }
    }
    const checkLive = async (active: string): Promise<"linked" | "failed" | "revoked"> => {
      let linked = false;
      try {
        ensureOwner();
        try {
          const live = await readStatus(active, env, signal);
          ensureOwner();
          if (live.revoked === true) return "revoked";
          if (live.running !== true || pairedNodeId(live, owner.owner, origin) !== id ||
              !await hasLiveNodeBinding(env.MATRIX_NODE_CONFIG_DIR, platform, owner.owner, id, signal)) {
            return "failed";
          }
        } catch (error) {
          ensureOwner();
          console.warn("[matrix-node] live verification unavailable", error instanceof Error ? error.name : "UnknownError");
          return "failed";
        }
        ensureOwner();
        await artifact.activated(active);
        ensureOwner();
        linked = true;
        return "linked";
      } finally {
        if (!linked) await supervisor.stop();
      }
    };

    ensureOwner();
    const active = await supervisor.start(binary, artifact.previous);
    if (!active) return { status: "unavailable" };
    let result = await checkLive(active);
    if (result === "failed" && active === artifact.current && artifact.previous) {
      ensureOwner();
      const previous = await supervisor.start(artifact.previous);
      if (previous) result = await checkLive(previous);
    }
    return result === "linked" ? { status: "linked", nodeId: id } : { status: "unavailable" };
  }

  function run(link: boolean): Promise<SetupMatrixNodeResult> {
    if (stopped) return Promise.resolve({ status: "unavailable" });
    if (draining) return draining.then(() => run(link));
    if (operation) {
      if (link && !operation.link) {
        return operation.result.then(result => result.status === "unpaired" ? run(true) : result);
      }
      return operation.result;
    }
    const controller = new AbortController();
    const result = linkOrResume(link, controller.signal).catch((error: unknown): SetupMatrixNodeResult => {
      if (!controller.signal.aborted) {
        console.warn("[matrix-node] local setup unavailable", error instanceof Error ? error.name : "UnknownError");
      }
      return { status: "unavailable" };
    }).finally(() => { operation = undefined; });
    operation = { controller, result, link };
    return result;
  }

  function drain() {
    if (draining) return draining;
    const active = operation;
    active?.controller.abort();
    draining = (async () => {
      await supervisor.stop();
      await active?.result;
      await supervisor.stop();
    })().finally(() => { draining = undefined; });
    return draining;
  }

  return {
    setup: () => run(true),
    resume: () => run(false),
    async authChanged() {
      await drain();
      if (session()) await run(false);
    },
    stop() {
      stopped = true;
      return drain();
    },
  };
}

async function readStatus(binary: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const { stdout } = await execute(binary, ["status", "--json"], { env, signal, timeout: 5000, maxBuffer: 16_384 });
  const result: unknown = JSON.parse(stdout);
  if (!result || typeof result !== "object" || !("paired" in result) || typeof result.paired !== "boolean") {
    throw new Error("Invalid Matrix Node status");
  }
  return result as {
    paired: boolean; running?: unknown; ownerId?: unknown; platformUrl?: unknown; revoked?: unknown; nodeId?: unknown;
  };
}

function pairedNodeId(status: Awaited<ReturnType<typeof readStatus>>, owner: string, origin: string) {
  if (status.paired && status.ownerId === owner && status.platformUrl === origin && status.revoked !== true &&
      typeof status.nodeId === "string" && matrixNodeId.test(status.nodeId)) {
    return status.nodeId;
  }
  return null;
}

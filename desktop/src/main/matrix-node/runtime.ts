import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { desktopMatrixNodeSigner, stageDesktopMatrixNode } from "./artifacts";
import { enrollDesktopMatrixNode, matrixNodeId, pairDesktopMatrixNode, type PairingSession } from "./pairing";
import { createMatrixNodeSupervisor } from "./supervisor";
import type { SetupMatrixNodeResult } from "../../shared/matrix-node";

const execute = promisify(execFile);

export function createDesktopMatrixNode(options: {
  platform: "linux" | "darwin";
  resources: string;
  nodeData: string;
  binaryData: string;
  home: string;
  origin: string;
  session: () => PairingSession | null;
}) {
  const { platform, resources, origin, session } = options;
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: options.home,
    MATRIX_PLATFORM_URL: origin,
    MATRIX_NODE_CONFIG_DIR: join(options.nodeData, "config"),
    MATRIX_NODE_STATE_DIR: join(options.nodeData, "state"),
    MATRIX_NODE_BIN_DIR: join(options.nodeData, "bin"),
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
      resources, store: options.binaryData, platform, arch: process.arch, verifyMac,
    });
    ensureOwner();
    const status = await readStatus(artifact.current, env, signal);
    let id: string;
    if (status.paired === true) {
      if (status.ownerId !== owner.owner || status.platformUrl !== origin ||
          status.revoked === true || typeof status.nodeId !== "string" || !matrixNodeId.test(status.nodeId)) {
        return { status: "different-pairing" };
      }
      id = status.nodeId;
    } else {
      if (!link) return { status: "unpaired" };
      id = await pairDesktopMatrixNode({
        origin, session: owner, current: session, platform, signal,
        enroll: (code, approve) => enrollDesktopMatrixNode(artifact.current, env, signal, code, approve),
      });
      const confirmed = await readStatus(artifact.current, env, signal);
      if (confirmed.ownerId !== owner.owner || confirmed.platformUrl !== origin || confirmed.nodeId !== id) {
        throw new Error("Matrix Node pairing ownership did not match");
      }
    }
    ensureOwner();
    const active = await supervisor.start(artifact.current, artifact.previous);
    ensureOwner();
    if (!active) return { status: "unavailable" };
    const live = await readStatus(active, env, signal);
    ensureOwner();
    if (live.running !== true || live.ownerId !== owner.owner || live.nodeId !== id) {
      await supervisor.stop();
      return { status: "unavailable" };
    }
    await artifact.activated(active);
    ensureOwner();
    return { status: "linked", nodeId: id };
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

import type { JoinProgress, JoinRequest, JoinStep, RemoteComputer } from "@mos/contracts";

import { findCore, findEngine, platformOf, readPinName, sha256, type ArtifactRoots } from "./artifacts.ts";
import { installChat } from "./chat.ts";
import type { Registry } from "./registry.ts";
import { handshake, probe, upload } from "./remote.ts";
import { SshError, type SshOptions } from "./ssh.ts";

type JoinDeps = {
  readonly ssh: SshOptions | null;
  readonly roots: ArtifactRoots;
  readonly registry: Registry;
};

const aliasName = (host: string) => (host.includes("@") ? (host.split("@")[1] ?? host) : host).slice(0, 80);

export const joinHost = async (
  deps: JoinDeps,
  request: JoinRequest,
  report: (progress: JoinProgress) => void,
): Promise<RemoteComputer | null> => {
  let step: JoinStep = "check";
  const tell = (state: JoinProgress["state"], detail: string | null, extra: Partial<JoinProgress> = {}) =>
    report({
      joinId: request.joinId,
      host: request.host,
      step,
      state,
      detail,
      problem: null,
      computer: null,
      ...extra,
    });
  try {
    if (!deps.ssh) throw new SshError("failed", "Matrix could not find ssh on this computer.");
    const ssh = deps.ssh;
    tell("running", "Checking SSH");
    const found = await probe(ssh, request.host, await readPinName(deps.roots));
    const platform = platformOf(found.uname);
    if (!platform) throw new SshError("unsupported", `Matrix does not run on ${found.uname || "this system"} yet.`);
    tell("done", `${platform.os} · ${platform.arch}`);

    step = "install";
    tell("running", "Installing matrix-core");
    const core = await findCore(deps.roots, platform);
    const coreSum = core ? await sha256(core) : null;
    let installed = false;
    if (core && coreSum !== found.coreSum) {
      await upload(ssh, request.host, core, "matrix-core");
      installed = true;
    } else if (!core && found.coreGeneration !== 1) {
      throw new SshError(
        "missing-build",
        `No matrix-core build for ${platform.triple}. Build it with cargo build --target ${platform.triple}.`,
      );
    }
    const engine = await findEngine(deps.roots, platform);
    if (engine && (await sha256(engine.file)) !== found.engineSum) {
      await upload(ssh, request.host, engine.file, engine.name);
      installed = true;
    } else if (!engine && !found.engineSum) {
      throw new SshError("missing-build", `No terminal engine for ${platform.engine}.`);
    }
    tell("running", "Installing chat");
    installed = (await installChat(deps.roots, ssh, request.host)) || installed;
    tell("done", installed ? "Installed" : "Up to date");

    step = "join";
    tell("running", "Joining");
    const hello = await handshake(ssh, request.host);
    const existing = deps.registry.list().find((entry) => entry.id === hello.computerId);
    const computer: RemoteComputer = {
      id: hello.computerId,
      name: existing?.name ?? aliasName(request.host),
      host: request.host,
      os: platform.os,
      arch: platform.arch,
      addedAt: existing?.addedAt ?? new Date().toISOString(),
    };
    await deps.registry.add(computer);
    tell("done", "Joined", { computer });
    return computer;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const known = error instanceof SshError;
    if (!known) console.error("computers: join failed", error.message);
    tell("failed", known ? error.detail : "Something went wrong. Check the app log and retry.", {
      problem: known ? error.problem : "failed",
    });
    return null;
  }
};

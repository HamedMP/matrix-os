import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { ComputerId, type RemoteComputer, type SshTarget } from "@mos/contracts";
import { sha256, type ArtifactRoots } from "./artifacts.ts";
import { upload } from "./remote.ts";
import { runSsh, sshArgs, type SshOptions } from "./ssh.ts";

const binary = "agent-host";
const build = async (roots: ArtifactRoots) => {
  if (roots.packaged) return path.join(roots.resourcesPath, "engine", binary);
  const output = path.join(roots.cacheDir, binary);
  await mkdir(roots.cacheDir, { recursive: true, mode: 0o700 });
  const script = path.resolve(roots.appDir, "../../../packages/agent-host/bundle.ts");
  await promisify(execFile)(roots.env.MOS_NODE ?? "node", [script, output], { timeout: 60000 });
  return output;
};

let built: Promise<string> | undefined;
export async function installChat(roots: ArtifactRoots, ssh: SshOptions, host: SshTarget) {
  built ??= build(roots).catch((error: unknown) => {
    built = undefined;
    throw error;
  });
  const file = await built;
  const digest = await sha256(file);
  const stored = await runSsh(
    ssh,
    host,
    `sh -c 'f="$HOME/.matrix/bin/agent-host"; if [ -f "$f" ]; then (sha256sum "$f" 2>/dev/null || shasum -a 256 "$f") | cut -d" " -f1; fi'`,
    { timeoutMs: 20000 },
  );
  if (stored.trim() === digest) return false;
  await upload(ssh, host, file, binary);
  return true;
}

type Registry = { roots: ArtifactRoots; ssh: SshOptions | null; computers: readonly RemoteComputer[] };
let current: Registry | undefined;
const listeners = new Set<() => void>();
export function setChatComputers(next: Registry) {
  current = next;
  for (const listener of listeners) listener();
}
export function watchComputers(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const chatComputer = (id: ComputerId) => current?.computers.find((computer) => computer.id === id);

export async function remoteCommand(computer: RemoteComputer, cwd: string) {
  if (!current?.ssh) throw new Error("SSH is unavailable.");
  const { ssh, roots } = current;
  const id = ComputerId.parse(computer.id);
  await installChat(roots, ssh, computer.host);
  if (chatComputer(id)?.host !== computer.host) throw new Error("Computer was removed.");
  const script = [
    'export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
    "command -v node >/dev/null 2>&1 || exit 78",
    'node -e "process.exit(Number(process.versions.node.split(\\".\\")[0])>=24?0:1)" || exit 78',
    `MATRIX_CORE_HOME="$HOME/.matrix/home" exec node "$HOME/.matrix/bin/agent-host" connect ${id}`,
  ].join("; ");
  return { command: ssh.command, env: ssh.env, cwd, args: sshArgs(computer.host, `sh -c '${script}'`) };
}

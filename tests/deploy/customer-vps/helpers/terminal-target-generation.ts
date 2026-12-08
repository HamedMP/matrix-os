import { execFile } from "node:child_process";
import { copyFile, mkdir, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

// The historical Zellij generation uses the digests of these three files.
export async function stageTerminalTargetGeneration(root: string, generationRoot: string) {
  const verifier = join(root, "bin/matrix-terminal-generation-id");
  await copyFile(resolve("distro/customer-vps/host-bin/matrix-terminal-generation-id"), verifier);
  const staged = join(generationRoot, "staged");
  await mkdir(staged, { recursive: true });
  const assets = ["zellij", "matrix-terminal-user-keeper.mjs", "matrix-terminal-attach.mjs"];
  for (const asset of assets) await writeFile(join(staged, asset), asset + "\n");
  const { stdout } = await exec(verifier, assets.map(asset => join(staged, asset)));
  await rename(staged, join(generationRoot, stdout.trim()));
  return stdout;
}

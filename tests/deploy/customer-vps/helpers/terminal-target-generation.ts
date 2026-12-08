import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, rename, writeFile } from "node:fs/promises";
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
  await writeFile(join(staged, "zellij"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  for (const asset of assets.slice(1)) {
    await copyFile(resolve("distro/customer-vps/host-bin", asset), join(staged, asset));
    await chmod(join(staged, asset), 0o755);
  }
  const { stdout } = await exec(verifier, assets.map(asset => join(staged, asset)));
  await writeFile(join(staged, "GENERATION"), stdout);
  await rename(staged, join(generationRoot, stdout.trim()));
  return stdout;
}

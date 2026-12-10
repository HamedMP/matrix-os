import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { detectGhosttyThemes } from "@desktop/main/local-terminals/ghostty-themes";

it("detects custom Ghostty colors from the owner's theme directory without following references or symlinks", async () => {
  const root = await mkdtemp(join(tmpdir(), "matrix-ghostty-look-"));
  try {
    const home = join(root, "home");
    const themes = join(home, ".config/ghostty/themes");
    const original = await readFile("tests/terminal-themes/fixtures/sample-night.ghostty", "utf8");
    await mkdir(themes, { recursive: true });
    await writeFile(join(themes, "My-night"), original);
    await writeFile(join(root, "other-colors"), original);
    await symlink(join(root, "other-colors"), join(themes, "linked-colors"));
    await writeFile(join(themes, "reference"), `config-file = ${join(root, "other-colors")}\n`);
    await writeFile(join(themes, "oversize"), original + "x".repeat(1024 * 1024));

    await expect(detectGhosttyThemes(home)).resolves.toEqual([
      expect.objectContaining({ name: "My night", source: "imported", base: "dark" }),
    ]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

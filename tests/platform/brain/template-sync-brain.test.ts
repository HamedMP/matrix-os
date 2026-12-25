import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe("bundled home sync and the Brain vault", () => {
  it("never adds, replaces or overwrites files under ~/brain", () => {
    const root = process.cwd();
    const tempDir = mkdtempSync(join(tmpdir(), "matrix-sync-brain-"));
    const appDir = join(tempDir, "app");
    const homeDir = join(tempDir, "home");
    try {
      mkdirSync(join(appDir, "home", "brain", "Inbox"), { recursive: true });
      mkdirSync(join(homeDir, "brain", "Inbox"), { recursive: true });
      writeFileSync(join(appDir, "home", "brain", "Inbox", "note.md"), "template v2");
      writeFileSync(join(appDir, "home", "brain", "Inbox", "new.md"), "template only");
      writeFileSync(join(appDir, "home", ".template-manifest.json"), JSON.stringify({
        "brain/Inbox/note.md": sha256("template v2"), "brain/Inbox/new.md": sha256("template only"),
      }));
      writeFileSync(join(homeDir, ".template-manifest.json"), JSON.stringify({ "brain/Inbox/note.md": sha256("owner text") }));
      writeFileSync(join(homeDir, "brain", "Inbox", "note.md"), "owner text");
      const result = spawnSync("bash", [join(root, "distro/customer-vps/host-bin/matrix-sync-bundled-home-assets")], {
        cwd: root, encoding: "utf8", env: { ...process.env, APP_DIR: appDir, MATRIX_HOME: homeDir },
      });
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(readFileSync(join(homeDir, "brain", "Inbox", "note.md"), "utf8")).toBe("owner text");
      expect(existsSync(join(homeDir, "brain", "Inbox", "new.md"))).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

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

describe("bundled home sync and owner apps with a bundled slug (A-8)", () => {
  function run(appDir: string, homeDir: string) {
    return spawnSync("bash", [join(process.cwd(), "distro/customer-vps/host-bin/matrix-sync-bundled-home-assets")], {
      cwd: process.cwd(), encoding: "utf8", env: { ...process.env, APP_DIR: appDir, MATRIX_HOME: homeDir },
    });
  }
  const systemManifest = JSON.stringify({ name: "Events", author: "system", listingTrust: "first_party" });

  it("adds no files into an owner-installed app that shares a bundled slug", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "matrix-sync-slug-"));
    const appDir = join(tempDir, "app");
    const homeDir = join(tempDir, "home");
    try {
      mkdirSync(join(appDir, "home", "apps", "events", "src"), { recursive: true });
      mkdirSync(join(homeDir, "apps", "events"), { recursive: true });
      writeFileSync(join(appDir, "home", "apps", "events", "matrix.json"), systemManifest);
      writeFileSync(join(appDir, "home", "apps", "events", "src", "App.tsx"), "bundled");
      writeFileSync(join(appDir, "home", ".template-manifest.json"), JSON.stringify({
        "apps/events/matrix.json": sha256(systemManifest), "apps/events/src/App.tsx": sha256("bundled"),
      }));
      const ownerManifest = JSON.stringify({ name: "My events", author: "owner" });
      writeFileSync(join(homeDir, "apps", "events", "matrix.json"), ownerManifest);
      const result = run(appDir, homeDir);
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(existsSync(join(homeDir, "apps", "events", "src", "App.tsx"))).toBe(false);
      expect(readFileSync(join(homeDir, "apps", "events", "matrix.json"), "utf8")).toBe(ownerManifest);
      expect(readFileSync(join(homeDir, "system", "logs", "template-sync.log"), "utf8")).toContain("owner app with the same slug");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("keeps updating an untouched bundled app whose manifest has no system author (Greptile #4167)", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "matrix-sync-slug-tracked-"));
    const appDir = join(tempDir, "app");
    const homeDir = join(tempDir, "home");
    try {
      const galleryManifest = JSON.stringify({ name: "App Gallery" });
      mkdirSync(join(appDir, "home", "apps", "app-gallery", "src"), { recursive: true });
      mkdirSync(join(homeDir, "apps", "app-gallery", "src"), { recursive: true });
      writeFileSync(join(appDir, "home", "apps", "app-gallery", "matrix.json"), galleryManifest);
      writeFileSync(join(appDir, "home", "apps", "app-gallery", "src", "App.tsx"), "gallery v2");
      writeFileSync(join(appDir, "home", ".template-manifest.json"), JSON.stringify({
        "apps/app-gallery/matrix.json": sha256(galleryManifest), "apps/app-gallery/src/App.tsx": sha256("gallery v2"),
      }));
      writeFileSync(join(homeDir, "apps", "app-gallery", "matrix.json"), galleryManifest);
      writeFileSync(join(homeDir, "apps", "app-gallery", "src", "App.tsx"), "gallery v1");
      writeFileSync(join(homeDir, ".template-manifest.json"), JSON.stringify({
        "apps/app-gallery/matrix.json": sha256(galleryManifest), "apps/app-gallery/src/App.tsx": sha256("gallery v1"),
      }));
      const result = run(appDir, homeDir);
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(readFileSync(join(homeDir, "apps", "app-gallery", "src", "App.tsx"), "utf8")).toBe("gallery v2");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("still installs a bundled app into a home that does not have it", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "matrix-sync-slug-new-"));
    const appDir = join(tempDir, "app");
    const homeDir = join(tempDir, "home");
    try {
      mkdirSync(join(appDir, "home", "apps", "events", "src"), { recursive: true });
      mkdirSync(homeDir, { recursive: true });
      writeFileSync(join(appDir, "home", "apps", "events", "matrix.json"), systemManifest);
      writeFileSync(join(appDir, "home", "apps", "events", "src", "App.tsx"), "bundled");
      writeFileSync(join(appDir, "home", ".template-manifest.json"), JSON.stringify({
        "apps/events/matrix.json": sha256(systemManifest), "apps/events/src/App.tsx": sha256("bundled"),
      }));
      const result = run(appDir, homeDir);
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(readFileSync(join(homeDir, "apps", "events", "src", "App.tsx"), "utf8")).toBe("bundled");
      expect(readFileSync(join(homeDir, "apps", "events", "matrix.json"), "utf8")).toBe(systemManifest);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

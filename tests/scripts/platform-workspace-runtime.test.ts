import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = process.cwd();
const dockerfile = readFileSync(join(root, "Dockerfile.platform"), "utf8");
const dockerignore = readFileSync(join(root, ".dockerignore"), "utf8");
const cloudBuild = parse(readFileSync(join(root, "cloudbuild.platform.yaml"), "utf8"));
const previewWorkflow = readFileSync(join(root, ".github/workflows/preview-platform.yml"), "utf8");
const gateway = JSON.parse(readFileSync(join(root, "packages/gateway/package.json"), "utf8"));
const workspaces = readdirSync(join(root, "packages"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(root, "packages", entry.name, "package.json")))
  .map((entry) => ({ path: `packages/${entry.name}`, manifest: JSON.parse(readFileSync(join(root, "packages", entry.name, "package.json"), "utf8")) }));

describe("Platform image workspace closure", () => {
  it("keeps the Gateway compiler below build memory limits without changing runtime memory", () => {
    const builder = dockerfile.split("FROM deps AS builder")[1]!.split("FROM base AS prod-deps")[0]!;
    const runtime = dockerfile.split("FROM node:24-alpine AS runtime")[1]!;

    expect(builder).toContain(
      "RUN NODE_OPTIONS=--max-old-space-size=4096 pnpm --filter '@matrix-os/gateway' build",
    );
    expect(dockerfile).not.toContain("ENV NODE_OPTIONS");
    expect(runtime).not.toContain("NODE_OPTIONS");
    expect(cloudBuild.options?.machineType).toBe("E2_HIGHCPU_8");
  });

  it("keeps shell E2E sources out of the production image build context", () => {
    const ignoredPaths = dockerignore
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"));

    expect(ignoredPaths).toContain("tests");
    expect(ignoredPaths).toContain("shell/e2e");
  });

  it("makes every Gateway workspace dependency resolvable before frozen installation", () => {
    const base = dockerfile.split("FROM base AS deps")[0];
    for (const [name, version] of Object.entries(gateway.dependencies)) {
      if (version !== "workspace:*") continue;
      const workspace = workspaces.find((item) => item.manifest.name === name);
      expect(workspace, name).toBeDefined();
      expect(base, name).toContain(`COPY ${workspace!.path}/package.json ${workspace!.path}/package.json`);
    }
  });

  it("ships the scoped protocol and compiled terminal exports used by Gateway", () => {
    const runtime = dockerfile.split("FROM node:24-alpine AS runtime")[1];
    for (const [workspace, artifact] of [["scope-runtime", "src"], ["terminal-runtime", "dist"], ["terminal-themes", "src"]]) {
      expect(runtime).toContain(`/app/packages/${workspace}/package.json ./packages/${workspace}/package.json`);
      expect(runtime).toContain(`/app/packages/${workspace}/${artifact} ./packages/${workspace}/${artifact}`);
    }
  });

  it("loads terminal themes from the runtime COPY projection without repository fallback", () => {
    const image = mkdtempSync(join(tmpdir(), "platform-theme-runtime-"));
    try {
      const runtime = dockerfile.split("FROM node:24-alpine AS runtime")[1]!;
      const copies = [...runtime.matchAll(/^COPY --from=(?:prod-deps|builder) --chown=\S+ \/app\/(packages\/(?:contracts|terminal-themes)\/(?:package\.json|src)) \.\/\1$/gm)];
      for (const [, path] of copies) {
        mkdirSync(join(image, path!, ".."), { recursive: true });
        cpSync(join(root, path!), join(image, path!), { recursive: true });
      }
      const scope = join(image, "node_modules/@matrix-os");
      mkdirSync(scope, { recursive: true });
      for (const name of ["contracts", "terminal-themes"]) symlinkSync(join(image, "packages", name), join(scope, name), "dir");
      for (const name of ["tsx", "zod"]) symlinkSync(realpathSync(join(root, "node_modules", name)), join(image, "node_modules", name), "dir");
      const config = join(image, "tsconfig.json");
      writeFileSync(config, JSON.stringify({ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext" } }));
      writeFileSync(join(image, "verify.mjs"), `import { terminalThemeCatalog } from '@matrix-os/terminal-themes';
console.log(JSON.stringify({ entry: import.meta.resolve('@matrix-os/terminal-themes'), name: terminalThemeCatalog().get('matrix-light')?.name }));`);
      const load = () => spawnSync(process.execPath, ["--import=tsx", "verify.mjs"], {
        cwd: image, env: { ...process.env, TSX_TSCONFIG_PATH: config }, encoding: "utf8", timeout: 10_000,
      });
      const loaded = load();
      expect(loaded.status, loaded.stderr || loaded.error?.message).toBe(0);
      expect(JSON.parse(loaded.stdout)).toEqual({ entry: pathToFileURL(join(image, "packages/terminal-themes/src/index.ts")).href, name: "Matrix Light" });
      // Each missing runtime resource must fail in the real Node consumer.
      for (const missing of ["package.json", "src"]) {
        const path = join(image, "packages/terminal-themes", missing);
        rmSync(path, { recursive: true });
        const broken = load();
        expect(broken.status, missing).not.toBe(0);
        expect(broken.stderr, missing).toContain("ERR_MODULE_NOT_FOUND");
        cpSync(join(root, "packages/terminal-themes", missing), path, { recursive: true });
      }
    } finally { rmSync(image, { recursive: true, force: true }); }
  });

  it("stamps preview images with the exact checked-out head SHA", () => {
    expect(previewWorkflow).toContain("_MATRIX_BUILD_SHA=$head_sha");
    expect(previewWorkflow).not.toContain("_MATRIX_BUILD_SHA=$GITHUB_SHA");
  });
});

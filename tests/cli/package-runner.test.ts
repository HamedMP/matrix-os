import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  formatUnsupportedNodeError,
  isSupportedNodeVersion,
  nodeMajor,
} from "../../packages/sync-client/src/lib/node-runtime-guard.mjs";

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, "../..");

describe("published CLI package runners", () => {
  it("bundles private contracts and uses workspace-aware release packing", async () => {
    const pkg = JSON.parse(await readFile(resolve(repoRoot, "packages/sync-client/package.json"), "utf8"));
    const contractsPkg = JSON.parse(
      await readFile(resolve(repoRoot, "packages/contracts/package.json"), "utf8"),
    );
    expect(pkg.bundledDependencies).toContain("@matrix-os/contracts");
    for (const [name, version] of Object.entries(contractsPkg.dependencies ?? {})) {
      expect(pkg.dependencies, `missing bundled contracts runtime dependency ${name}`).toHaveProperty(
        name,
        version,
      );
    }
    const cliRelease = await readFile(resolve(repoRoot, ".github/workflows/cli-release.yml"), "utf8");
    expect(cliRelease).toContain('node ./scripts/pack-cli.mjs --pack-destination "$RUNNER_TEMP"');
    expect(cliRelease).not.toMatch(/^\s*[^#\s].*pnpm pack /m);
    expect(cliRelease).toContain('path: ${{ steps.pack.outputs.tarball }}');
    // npm versions are immutable, so a clean global install on macOS and Linux gates publication.
    expect(cliRelease).toContain("uses: ./.github/workflows/cli-install-smoke.yml");
    expect(cliRelease).toContain("artifact: cli-npm-package");
    expect(cliRelease).toContain("needs: [package, install-smoke]");
    const smoke = await readFile(resolve(repoRoot, ".github/workflows/cli-install-smoke.yml"), "utf8");
    expect(smoke).toContain("os: [macos-latest, ubuntu-latest]");
    expect(smoke).toContain('npm install --global --prefix "$PREFIX" "$TARBALL"');
    // Homebrew repacks the unpacked sources before installing; exercise the real formula.
    expect(smoke).toContain('cp homebrew-tap/Formula/matrix.rb "$FORMULA"');
    expect(smoke).toContain("brew install matrix-os/smoke/matrix");
    expect(smoke).toContain("brew test matrix-os/smoke/matrix");
    // npm prunes undeclared files on the next project install; the CLI must still run afterwards.
    expect(smoke).toContain("npm install is-number");
    expect(smoke).toContain('ACTUAL="$(./node_modules/.bin/matrix --version)"');
    // Packaging changes are checked on the pull request, not first at release time.
    expect(smoke).toMatch(/pull_request:\n\s+paths:[\s\S]*"homebrew-tap\/\*\*"[\s\S]*"packages\/sync-client\/scripts\/\*\*"/);
    expect(cliRelease).toContain('npm publish "${TARBALLS[0]}" --provenance --access public');
    expect(cliRelease).not.toContain("pnpm publish --config.node-linker=hoisted");

    for (const policyFile of ["AGENTS.md", "CLAUDE.md"]) {
      const policy = await readFile(resolve(repoRoot, policyFile), "utf8");
      expect(policy).toContain("npm CLI only for npm OIDC trusted publication");
    }

    const manualRelease = await readFile(resolve(repoRoot, ".github/workflows/release.yml"), "utf8");
    expect(manualRelease).toContain('node ./scripts/pack-cli.mjs --pack-destination "$RUNNER_TEMP"');
    expect(manualRelease).toContain('pnpm publish "$TARBALL" --provenance --access public --no-git-checks');
    expect(manualRelease).not.toContain("pnpm publish --config.node-linker=hoisted");
    const packer = await readFile(resolve(repoRoot, "packages/sync-client/scripts/pack-cli.mjs"), "utf8");
    expect(packer).toContain('["pack", "--config.node-linker=hoisted", "--pack-destination", destination, "--json"]');
    const validator = await readFile(resolve(repoRoot, "packages/sync-client/scripts/validate-package-runners.mjs"), "utf8");
    expect(validator).toContain("await packCli({");
    expect(validator).toContain('run("npm", ["install", "--global", "--prefix", globalPrefix, tarball]');
    expect(validator).toContain("node_modules/@matrix-os/contracts/package.json");
    const collaboration = await readFile(resolve(repoRoot, "packages/sync-client/src/cli/commands/collaboration.ts"), "utf8");
    expect(collaboration).toContain('from "@matrix-os/contracts/collaboration"');
  });

  it("declares fsevents optional so a macOS global install survives its failing build", async () => {
    const pkg = JSON.parse(await readFile(resolve(repoRoot, "packages/sync-client/package.json"), "utf8"));
    // On `npm install -g`, npm gives a package that bundles dependencies a hard
    // dependency on everything installed beside it. That makes the build
    // failure of tsx's optional fsevents fatal unless the CLI itself declares
    // fsevents optional. Do not remove this entry or the bundle declaration.
    expect(pkg.optionalDependencies).toEqual({ fsevents: "~2.3.3" });
    expect(pkg.bundledDependencies).toEqual(["@matrix-os/client", "@matrix-os/contracts"]);
    expect(pkg.dependencies).not.toHaveProperty("fsevents");
  });

  it("keeps package metadata compatible with npx and pnpm dlx", async () => {
    const packageJson = JSON.parse(
      await readFile(resolve(repoRoot, "packages/sync-client/package.json"), "utf8"),
    );

    expect(packageJson.name).toBe("@finnaai/matrix");
    expect(packageJson.engines.node).toBe(">=20");
    expect(packageJson.dependencies).not.toHaveProperty("posthog-node");
    expect(packageJson.bin).toEqual({
      matrix: "bin/matrix.mjs",
      matrixos: "bin/matrix.mjs",
      mos: "bin/matrix.mjs",
    });
    expect(packageJson.files).toEqual(expect.arrayContaining(["bin/", "src/", "README.md"]));
    expect(packageJson.publishConfig).toMatchObject({
      access: "public",
      registry: "https://registry.npmjs.org/",
    });
  });

  it("reports Node runtime prerequisites before loading the TypeScript CLI", () => {
    expect(nodeMajor("20.14.1")).toBe(20);
    expect(isSupportedNodeVersion("20.0.0")).toBe(true);
    expect(formatUnsupportedNodeError("19.11.0", false)).toContain("Matrix CLI requires Node.js 20 or newer");
  });

  it("ships the standalone binary build helper used by the release workflow", async () => {
    const script = await readFile(
      resolve(repoRoot, "packages/sync-client/scripts/build-binaries.mjs"),
      "utf8",
    );

    expect(script).toContain('run("bun", [');
    expect(script).toContain('"--define",');
    expect(script).toContain('"process.env.MATRIX_CLI_STANDALONE=\\\"1\\\"",');
  });

  it("creates isolated package-manager homes before validating package runners", async () => {
    const script = await readFile(
      resolve(repoRoot, "packages/sync-client/scripts/validate-package-runners.mjs"),
      "utf8",
    );

    expect(script).toContain("async function run(");
    expect(script).toContain('await mkdir(runHome, { recursive: true });');
    expect(script).toContain('await mkdir(pnpmHome, { recursive: true });');
    expect(script).toContain('PNPM_HOME: pnpmHome');
    expect(script).toContain('pnpmHome: join(tempRoot, "npm-pack-pnpm-home")');
    expect(script).toContain('pnpmHome: join(tempRoot, "npm-exec-pnpm-home")');
    expect(script).toContain('pnpmHome: join(tempRoot, "pnpm-dlx-pnpm-home")');
  });

  it("installs standalone binary upgrades atomically", async () => {
    const script = await readFile(resolve(repoRoot, "scripts/install.sh"), "utf8");

    expect(script).not.toContain('cp "$BIN_PATH" "$INSTALL_DIR/matrix"');
    expect(script).toContain('TMP_BIN="$INSTALL_DIR/.matrix.tmp.$$"');
    expect(script).toContain('mv -f "$TMP_BIN" "$INSTALL_DIR/matrix"');
    expect(script).toContain('sudo mv -f "$TMP_BIN" "$INSTALL_DIR/matrix"');
    expect(script).toContain('sudo rm -f "$TMP_BIN"');
    expect(script).toMatch(
      /if ! sudo mv -f "\$TMP_BIN" "\$INSTALL_DIR\/matrix"; then\n\s+sudo rm -f "\$TMP_BIN"\n\s+return 1\n\s+fi/,
    );
  });

  it("normalizes v-prefixed MATRIX_VERSION pins to CLI release tags", async () => {
    const script = await readFile(resolve(repoRoot, "scripts/install.sh"), "utf8");

    expect(script).toMatch(/v\*\)\s+printf 'cli-v%s' "\$\{MATRIX_VERSION#v\}" ;;/);
    expect(script).toContain('*)      printf \'cli-v%s\' "$MATRIX_VERSION" ;;');
  });

  it("prefers upgrading the existing matrix command path before installing elsewhere", async () => {
    const script = await readFile(resolve(repoRoot, "scripts/install.sh"), "utf8");

    expect(script).toContain("existing_matrix_install_dir()");
    expect(script).toContain('EXISTING_MATRIX="$(command -v matrix 2>/dev/null || true)"');
    expect(script).toMatch(
      /elif EXISTING_DIR="\$\(existing_matrix_install_dir\)" && \[ -n "\$EXISTING_DIR" \]; then\n\s+INSTALL_DIR="\$EXISTING_DIR"\n\s+install_binary_unprivileged "\$INSTALL_DIR" \|\| install_binary_with_sudo "\$INSTALL_DIR"/,
    );
    expect(script).toContain('PATH_MATRIX="$(command -v matrix 2>/dev/null || true)"');
  });

  it("preserves the macOS package installer when available", async () => {
    const script = await readFile(resolve(repoRoot, "scripts/install.sh"), "utf8");
    const macosInstaller = script.slice(script.indexOf("install_macos() {"));
    const installDirBranch = macosInstaller.indexOf('if [ -n "${MATRIX_INSTALL_DIR:-}" ]; then');

    expect(script).toContain('PKG_NAME="MatrixSync-$VERSION.pkg"');
    expect(installDirBranch).toBeGreaterThan(-1);
    expect(installDirBranch).toBeLessThan(macosInstaller.indexOf('PKG_PATH="$INSTALL_TMPDIR/$PKG_NAME"'));
    expect(script).toContain('pkgutil --check-signature "$PKG_PATH"');
    expect(script).toContain('sudo installer -pkg "$PKG_PATH" -target /');
    expect(script).toMatch(
      /macOS package not available for \$TAG; installing CLI-only standalone binary"\n\s+rm -rf "\$INSTALL_TMPDIR"\n\s+install_cli_binary "darwin" "\$TAG"/,
    );
  });

  it("keeps the checked-in Homebrew formula on a Node line Homebrew still installs", async () => {
    const formula = await readFile(resolve(repoRoot, "homebrew-tap/Formula/matrix.rb"), "utf8");

    // Homebrew disabled node@20 on 2026-10-28, so a formula that needs it cannot install (ENG-636).
    expect(formula).toContain('depends_on "node@24"');
    expect(formula).not.toContain('depends_on "node@20"');
  });

});

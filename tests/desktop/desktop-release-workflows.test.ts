import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";

const root = process.cwd();

describe("desktop release workflows", () => {
  it.each([
    "crates/matrix-node/src/main.rs",
    "crates/Cargo.toml",
    "crates/Cargo.lock",
    "crates/rust-toolchain.toml",
    ".github/workflows/matrix-node-release.yml",
  ])("triggers Desktop Canary when %s changes on main", (file) => {
    const canary = parse(readFileSync(join(root, ".github/workflows/desktop-release-canary.yml"), "utf8"));
    expect(canary.on.push.branches).toContain("main");
    expect(canary.on.push.paths.some((pattern: string) => matchesGlob(file, pattern))).toBe(true);
  });

  it("keeps protected Windows signing out of branch-only artifact previews", () => {
    const build = readFileSync(join(root, ".github/workflows/desktop-build.yml"), "utf8");
    const release = readFileSync(join(root, ".github/workflows/desktop-release.yml"), "utf8");
    const canary = readFileSync(join(root, ".github/workflows/desktop-release-canary.yml"), "utf8");

    expect(build).toMatch(/build_windows:\s+description:.*\s+required: false\s+type: boolean\s+default: true/);
    const windows = build.slice(build.indexOf("  windows:\n"));
    expect(windows).toMatch(/name: Windows x64\s+if: \$\{\{ inputs\.build_windows \}\}/);
    expect(windows).toContain("environment: desktop-release");
    expect(release).toContain("build_windows: ${{ inputs.mode != 'dry-run' || github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/tags/') }}");
    expect(release).toMatch(/name: Prepare channel pointer manifests\s+if: \$\{\{ needs\.prepare\.outputs\.mode != 'dry-run' \|\| github\.ref == 'refs\/heads\/main' \|\| startsWith\(github\.ref, 'refs\/tags\/'\) \}\}/);
    expect(canary).not.toContain("build_windows: false");
  });

  it("verifies the mounted DMG background through Finder at its native volume path", () => {
    const workflow = readFileSync(join(root, ".github/workflows/desktop-build.yml"), "utf8");

    expect(workflow).toContain('attach_output="$(hdiutil attach "$dmg_path" -nobrowse -readonly)"');
    expect(workflow).toContain("/^\\/Volumes\\//");
    expect(workflow).not.toContain('-mountpoint "$mount_dir"');
    expect(workflow).not.toContain('open "$mount_dir"');
    expect(workflow).toContain('tell application "Finder" to activate');
    expect(workflow).toContain("open disk volumeName");
    expect(workflow).toContain("tell disk volumeName");
    expect(workflow).toContain(
      "ELECTRON_BUILDER_CACHE: ${{ github.workspace }}/.electron-builder-cache",
    );
    expect(workflow).toContain(
      "find \"$ELECTRON_BUILDER_CACHE\" -path '*/python/bin/python3' -print -quit",
    );
    expect(workflow).toContain('[ ! -x "$dmgbuild_python" ]');
    expect(workflow).toContain("from ds_store import DSStore");
    expect(workflow).toContain("from mac_alias import Alias");
    expect(workflow).toContain('icon_view.get("backgroundImageAlias")');
    expect(workflow).toContain("Alias.from_bytes(background_alias)");
    expect(workflow).toMatch(
      /set backgroundFile to POSIX file backgroundPath as alias\s+tell application "Finder"/,
    );
    expect(workflow).not.toMatch(
      /tell application "Finder"\s+set backgroundFile to POSIX file backgroundPath/,
    );
    expect(workflow).toContain("return POSIX path of backgroundFile");
    expect(workflow).not.toContain("set viewOptionsProperties to properties of viewOptions");
    expect(workflow).toContain('background_picture="missing value"');
    expect(workflow).toContain('"$mount_dir"/.background.*');
    expect(workflow).toContain('[ ! -f "$background_picture" ]');
    expect(workflow).toContain("close container window of disk volumeName");
    expect(workflow).toContain('hdiutil detach "$mount_dir" -quiet || true');
  });

  it("verifies packaged artifacts before renaming mac update manifests", () => {
    const workflow = readFileSync(join(root, ".github/workflows/desktop-build.yml"), "utf8");

    expect(workflow).toContain("Rename mac update manifest for arch");
    expect(workflow).toContain("Resolve mac artifact metadata");
    expect(workflow).toContain('package_version="$(node -p "require(\'./desktop/package.json\').version")"');
    expect(workflow).toContain('echo "artifact_base=Matrix-OS-${package_version}-mac-${{ matrix.arch }}"');
    expect(workflow).toContain("ARTIFACT_BASE: ${{ steps.mac_artifact.outputs.artifact_base }}");
    expect(workflow).toContain("[ ! -f desktop/dist/latest-mac.yml ]");
    expect(workflow).toContain('[ ! -f "desktop/dist/${ARTIFACT_BASE}.dmg" ]');
    expect(workflow).toContain('[ ! -f "desktop/dist/${ARTIFACT_BASE}.zip" ]');
    expect(workflow).toContain('[ ! -f "desktop/dist/${ARTIFACT_BASE}.dmg.blockmap" ]');
    expect(workflow).toContain('[ ! -f "desktop/dist/${ARTIFACT_BASE}.zip.blockmap" ]');
    expect(workflow).toContain('unexpected_artifact="$(');
    expect(workflow).toContain('-name "Matrix-OS-*-mac-*.dmg"');
    expect(workflow).toContain('! -name "${ARTIFACT_BASE}.zip.blockmap"');
    expect(workflow).not.toContain('other_arch="x64"');
    expect(workflow).toContain('find desktop/dist -path "*/${DESKTOP_APP_NAME}.app/Contents/Resources/app-update.yml"');
    expect(workflow).toContain("Smoke test macOS DMG mount");
    expect(workflow).toContain("desktop-update-fixture-server.mjs");
    expect(workflow).toContain('OPERATOR_UPDATE_FEED="http://127.0.0.1:${update_port}/"');
    expect(workflow).toContain("runs-on: ${{ matrix.runner }}");
    expect(workflow).toMatch(
      /include:\n\s+- arch: arm64\n\s+runner: macos-latest\n\s+- arch: x64\n\s+runner: macos-15-intel/,
    );
    expect(workflow).toMatch(
      /launch_attempts=20\n\s+for \(\(attempt = 1; attempt <= launch_attempts; attempt \+= 1\)\); do/,
    );
    expect(workflow).not.toContain("starts through Rosetta");
    expect(workflow).toContain('grep -Fq "[updates] update check completed: up to date" "$app_log"');
    expect(workflow).toContain('grep -Fq "[updates] check failed:" "$app_log"');
    expect(workflow).toContain('attach_output="$(hdiutil attach "$dmg_path" -nobrowse -readonly)"');
    expect(workflow).toContain('[ ! -L "$mount_dir/Applications" ]');
    expect(workflow).toContain('applications_target="$(readlink "$mount_dir/Applications")"');
    expect(workflow).toContain('[ "$applications_target" != "/Applications" ]');
    expect(workflow).toContain('ditto "$mount_dir/${DESKTOP_APP_NAME}.app" "$copy_dir/${DESKTOP_APP_NAME}.app"');
    expect(workflow).toContain('find desktop/dist -maxdepth 1 -type f -name "*.AppImage" -print -quit');
    expect(workflow).toContain("[ ! -f desktop/dist/latest-linux.yml ]");
    expect(workflow).not.toContain("test -f desktop/dist/*.dmg");
    expect(workflow).not.toContain("test -f desktop/dist/*.zip");
    expect(workflow).not.toContain("test -f desktop/dist/*.AppImage");
    expect(workflow).not.toContain("test -f desktop/dist/*-mac.yml");
    expect(workflow).toContain('mv desktop/dist/latest-mac.yml "desktop/dist/${{ matrix.arch }}-mac.yml"');
    expect(workflow).toContain('mv "desktop/dist/${CHANNEL}-mac.yml" "desktop/dist/${{ matrix.arch }}-${CHANNEL}-mac.yml"');
    expect(workflow).toContain('! -name "${{ matrix.arch }}-mac.yml"');
    expect(workflow).toContain('! -name "${{ matrix.arch }}-${CHANNEL}-mac.yml"');
    expect(workflow).toContain("desktop/dist/*-mac.yml");
    expect(workflow).toContain("desktop/dist/*.blockmap");
  });

  it("gives the macOS renderer build enough heap for the release bundle", () => {
    const workflow = readFileSync(join(root, ".github/workflows/desktop-build.yml"), "utf8");

    expect(workflow).toMatch(
      /- name: Build desktop app\n\s+env:\n\s+NODE_OPTIONS: --max-old-space-size=4096\n\s+run: pnpm --filter desktop build/,
    );
  });

  it("builds shared brand assets before clean Desktop bundles", () => {
    const desktopPackage = JSON.parse(
      readFileSync(join(root, "desktop/package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    const brandBuild = "pnpm --dir .. --filter @matrix-os/brand build";

    expect(desktopPackage.scripts.dev).toBe(`${brandBuild} && install-electron --no && electron-vite dev`);
    expect(desktopPackage.scripts.build).toBe(`${brandBuild} && electron-vite build`);
    expect(desktopPackage.scripts.package).toBe("pnpm run build && electron-builder --mac --publish never");
  });

  // Electron 42+ downloads its binary on first launch, but electron-vite reads
  // the binary path directly and fails after a clean install without it.
  it("provisions the Electron binary before every electron-vite launch", () => {
    const desktopPackage = JSON.parse(
      readFileSync(join(root, "desktop/package.json"), "utf8"),
    ) as { scripts: Record<string, string> };

    for (const [name, script] of Object.entries(desktopPackage.scripts)) {
      const launch = script.search(/electron-vite (dev|preview)/);
      if (launch === -1) continue;
      const provision = script.indexOf("install-electron --no &&");
      expect(provision, `${name} provisions Electron`).toBeGreaterThanOrEqual(0);
      expect(provision, `${name} provisions Electron first`).toBeLessThan(launch);
    }
    expect(desktopPackage.scripts.preview).toBe("install-electron --no && electron-vite preview");
  });

  // Both lanes load Electron from parallel test files, and concurrent lazy
  // downloads corrupt the shared dist directory.
  it("provisions the Electron binary before E2E tests in every CI lane", () => {
    const workflow = parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as {
      jobs: Record<string, { steps?: { name?: string; if?: string; run?: string }[] }>;
    };
    const jobs = Object.values(workflow.jobs).filter((job) => job.steps?.some((step) => step.run?.includes("test:e2e:run")));
    expect(jobs).toHaveLength(1);
    const steps = jobs[0]!.steps!;
    const install = steps.findIndex((step) => step.run?.includes("install-electron --no"));
    expect(install).toBeGreaterThanOrEqual(0);
    expect(install).toBeLessThan(steps.findIndex((step) => step.run?.includes("test:e2e:run")));
    expect(steps[install]!.if).toBe("needs.changes.outputs.should_run == 'true'");
  });

  it("lets the mac matrix arch control electron-builder outputs", () => {
    const config = readFileSync(join(root, "desktop/electron-builder.yml"), "utf8");

    expect(config).toContain("- dmg");
    expect(config).toContain("- zip");
    expect(config).not.toContain("arch: [arm64, x64]");
  });

  it("falls back from an empty desktop update channel at build time", () => {
    const config = readFileSync(join(root, "desktop/electron.vite.config.ts"), "utf8");

    expect(config).toContain(
      "process.env.MATRIX_DESKTOP_UPDATE_CHANNEL || process.env.OPERATOR_UPDATE_CHANNEL || \"\"",
    );
    expect(config).not.toContain("MATRIX_DESKTOP_UPDATE_CHANNEL ?? process.env.OPERATOR_UPDATE_CHANNEL");
  });

  it("injects the public PostHog support configuration into every packaged Desktop build", () => {
    const workflow = readFileSync(join(root, ".github/workflows/desktop-build.yml"), "utf8");

    expect(workflow.match(/^\s+VITE_POSTHOG_PROJECT_TOKEN: \$\{\{/gm)).toHaveLength(3);
    expect(workflow.match(/^\s+VITE_POSTHOG_HOST: \$\{\{/gm)).toHaveLength(3);
    expect(workflow).toContain("vars.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN || vars.NEXT_PUBLIC_POSTHOG_KEY");
    expect(workflow).toContain("vars.NEXT_PUBLIC_POSTHOG_HOST || 'https://eu.posthog.com'");
  });

  it("fails packaged Desktop builds before bundling when PostHog support is unconfigured", () => {
    const workflow = readFileSync(join(root, ".github/workflows/desktop-build.yml"), "utf8");
    const validationName = "name: Validate PostHog support configuration";
    const normalizeToken = "normalized_posthog_token=\"$(printf '%s' \"${VITE_POSTHOG_PROJECT_TOKEN:-}\" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')\"";
    const missingTokenCheck = 'if [ -z "$normalized_posthog_token" ]; then';
    const missingTokenError = "Missing required public PostHog project token for Desktop Support";

    expect(workflow.match(new RegExp(validationName, "g"))).toHaveLength(3);
    expect(workflow.split(normalizeToken)).toHaveLength(4);
    expect(workflow.split(missingTokenCheck)).toHaveLength(4);
    expect(workflow.match(new RegExp(missingTokenError, "g"))).toHaveLength(3);

    const macJob = workflow.slice(workflow.indexOf("  mac:"), workflow.indexOf("  linux:"));
    const linuxJob = workflow.slice(workflow.indexOf("  linux:"), workflow.indexOf("  windows:"));
    const windowsJob = workflow.slice(workflow.indexOf("  windows:"));
    for (const job of [macJob, linuxJob, windowsJob]) {
      const checkoutIndex = job.indexOf("uses: actions/checkout@");
      expect(checkoutIndex).toBeGreaterThan(-1);
      expect(job.indexOf(validationName)).toBeGreaterThan(-1);
      expect(job.indexOf(validationName)).toBeLessThan(checkoutIndex);
    }
  });

  it("builds, signs, installs, launches, and uninstalls an exact Windows NSIS release", () => {
    const workflow = readFileSync(join(root, ".github/workflows/desktop-build.yml"), "utf8");
    const release = readFileSync(join(root, ".github/workflows/desktop-release.yml"), "utf8");
    const canary = readFileSync(
      join(root, ".github/workflows/desktop-release-canary.yml"),
      "utf8",
    );
    const windowsJob = workflow.slice(workflow.indexOf("  windows:"));

    expect(windowsJob).toContain("name: Windows x64");
    expect(windowsJob).toContain("runs-on: windows-latest");
    expect(windowsJob).toContain("id-token: write");
    expect(windowsJob).toContain("name: Validate Windows signing configuration");
    expect(windowsJob).toContain("MATRIX_DESKTOP_WINDOWS_SIGNING_MODE");
    for (const actionRepository of [
      "actions/checkout",
      "pnpm/action-setup",
      "actions/setup-node",
      "oven-sh/setup-bun",
      "azure/login",
      "actions/upload-artifact",
    ]) {
      const pinnedAction = new RegExp(`^${actionRepository.replaceAll("/", "\\/")}@[a-f0-9]{40}$`);
      const uses = [...windowsJob.matchAll(/^\s+(?:-\s+)?uses:\s+(\S+)/gm)].map((match) => match[1]);
      expect(uses).toContainEqual(expect.stringMatching(pinnedAction));
      // A mutable ref or a fork cannot satisfy the protected upstream action contract.
      expect(`${actionRepository}@v7`).not.toMatch(pinnedAction);
      expect(`untrusted/${actionRepository.split("/")[1]}@${"a".repeat(40)}`).not.toMatch(pinnedAction);
      expect(`${actionRepository}@${"a".repeat(39)}`).not.toMatch(pinnedAction);
    }
    expect(windowsJob).not.toMatch(/^\s+-?\s*uses:\s+[^\s]+@v\d+\s*$/m);
    expect(windowsJob).toContain("secrets.MATRIX_DESKTOP_WINDOWS_AZURE_CLIENT_ID");
    expect(windowsJob).toContain("secrets.MATRIX_DESKTOP_WINDOWS_AZURE_TENANT_ID");
    expect(windowsJob).toContain("secrets.MATRIX_DESKTOP_WINDOWS_AZURE_SUBSCRIPTION_ID");
    expect(windowsJob).toContain("electron-builder.windows.mjs --win nsis --x64");
    expect(windowsJob).toContain("artifact_base=Matrix-OS-${packageVersion}-win-x64");
    expect(windowsJob).toContain('"desktop/dist/$env:ARTIFACT_BASE.exe"');
    expect(windowsJob).toContain('$blockmapPath = "$installerPath.blockmap"');
    expect(windowsJob).toContain("Get-AuthenticodeSignature");
    expect(windowsJob).toContain("Status -ne [System.Management.Automation.SignatureStatus]::Valid");
    expect(windowsJob).toContain('Start-Process -FilePath $installerPath -ArgumentList "/S" -Wait');
    expect(windowsJob).toContain(
      'Registry::HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    );
    expect(windowsJob).toContain('$_.DisplayName -eq $env:DESKTOP_APP_NAME');
    expect(windowsJob).toContain('$_.DisplayVersion -eq $env:PACKAGE_VERSION');
    expect(windowsJob).toContain('$uninstallEntry.QuietUninstallString');
    expect(windowsJob).toContain(`$uninstallCommand -notmatch '^"([^"]+)"'`);
    expect(windowsJob).not.toContain('Programs/Matrix OS');
    expect(windowsJob).toContain('$appProcess = Start-Process -FilePath $installedAppPath');
    expect(windowsJob).toContain('foreach ($scheme in ($env:DESKTOP_PROTOCOL_SCHEMES -split ","))');
    expect(windowsJob.indexOf('foreach ($scheme in ($env:DESKTOP_PROTOCOL_SCHEMES -split ","))')).toBeGreaterThan(
      windowsJob.indexOf('$appProcess = Start-Process -FilePath $installedAppPath'),
    );
    expect(windowsJob).toContain("Registry::HKEY_CURRENT_USER\\Software\\Classes\\$scheme");
    expect(windowsJob).toContain("desktop-update-fixture-server.mjs");
    expect(windowsJob).toContain('"--platform", "windows"');
    expect(windowsJob).toContain("[updates] update check completed: up to date");
    expect(windowsJob).toContain('Start-Process -FilePath $uninstallerPath -ArgumentList "/S" -Wait');
    expect(windowsJob).toContain("desktop/dist/*.exe");
    expect(windowsJob).toContain("desktop/dist/*.yml");

    expect(release).toContain("id-token: write");
    expect(canary).toContain("id-token: write");
  });

  it("keeps raw workspace TypeScript out of the packaged app archive", () => {
    const builder = readFileSync(join(root, "desktop/electron-builder.yml"), "utf8");

    expect(builder).toContain('- "!**/node_modules/@matrix-os/contracts/**"');
  });

  it("bundles runtime source dependencies into the Electron main process", () => {
    const config = readFileSync(join(root, "desktop/electron.vite.config.ts"), "utf8");
    const bundledMainDependencies = config.match(/main: \{[\s\S]*?externalizeDepsPlugin\(\{ exclude: \[([^\]]+)\]/)?.[1];
    const bundledPreloadDependencies = config.match(/preload: \{[\s\S]*?externalizeDepsPlugin\(\{ exclude: \[([^\]]+)\]/)?.[1];

    for (const dependency of ["zod", "@matrix-os/contracts", "@matrix-os/herdr-core-client", "@matrix-os/ui", "@finnaai/matrix"]) {
      expect(bundledMainDependencies).toContain(`"${dependency}"`);
    }
    // The sandboxed preload reaches herdr-core-client's runtime schemas through
    // operator-bridge -> ipc-contract -> local-terminals, and cannot require it.
    for (const dependency of ["zod", "@matrix-os/contracts", "@matrix-os/herdr-core-client"]) {
      expect(bundledPreloadDependencies).toContain(`"${dependency}"`);
    }
  });

  it("keeps native macOS window controls in the reserved titlebar region", () => {
    const main = readFileSync(join(root, "desktop/src/main/index.ts"), "utf8");
    const windowChrome = readFileSync(
      join(root, "desktop/src/main/platform/window-chrome.ts"),
      "utf8",
    );

    expect(main).not.toContain("win.setWindowButtonVisibility(false)");
    expect(main).toContain("...windowChromeOptions(process.platform)");
    expect(windowChrome).toContain("trafficLightPosition: { x: 14, y: 13 }");
  });

  it("emits one self-contained sandbox preload for the shell and native apps", () => {
    const config = readFileSync(join(root, "desktop/electron.vite.config.ts"), "utf8");
    const preload = readFileSync(join(root, "desktop/src/preload/index.ts"), "utf8");
    const main = readFileSync(join(root, "desktop/src/main/index.ts"), "utf8");

    expect(config).toContain('input: resolve(__dirname, "src/preload/index.ts")');
    expect(config).toContain("inlineDynamicImports: true");
    expect(config).not.toContain('"app-bridge": resolve(');
    expect(preload).toContain('const NATIVE_APP_BRIDGE_ARG = "--matrix-app-bridge"');
    expect(preload).toContain("process.argv.includes(NATIVE_APP_BRIDGE_ARG)");
    expect(preload).toContain('contextBridge.exposeInMainWorld("__matrixNativeBridge"');
    expect(preload).toContain('contextBridge.executeInMainWorld({');
    expect(main).toContain('appPreloadPath: join(__dirname, "../preload/index.cjs")');
  });

  it("records the full canary app version in the release manifest", () => {
    const workflow = readFileSync(join(root, ".github/workflows/desktop-release-canary.yml"), "utf8");

    expect(workflow).toContain("version: ${{ steps.meta.outputs.version }}");
    expect(workflow).toContain("version: ${{ needs.prepare.outputs.version }}");
    expect(workflow).toContain("BASE_VERSION=");
    expect(workflow).toContain('echo "version=$BASE_VERSION-$SUFFIX" >> "$GITHUB_OUTPUT"');
    expect(workflow).toContain('${{ needs.prepare.outputs.version }}" canary "$GITHUB_SHA"');
    expect(workflow).not.toContain('${{ needs.prepare.outputs.suffix }}" canary "$GITHUB_SHA"');
    expect(workflow).not.toContain("version_suffix:");
  });

  it("publishes an immutable canary before advancing the channel pointer", () => {
    const workflow = readFileSync(join(root, ".github/workflows/desktop-release-canary.yml"), "utf8");
    const downloadIndex = workflow.indexOf("uses: actions/download-artifact@");
    const notesIndex = workflow.indexOf("name: Generate Desktop release notes");
    const channelManifestIndex = workflow.indexOf("name: Prepare channel pointer manifests");
    const immutablePublishIndex = workflow.indexOf("name: Publish immutable canary release");
    const channelTagIndex = workflow.indexOf("name: Advance desktop-canary tag");
    const channelPublishIndex = workflow.indexOf("name: Publish desktop-canary channel pointer");

    expect(workflow).toContain("GH_TOKEN: ${{ github.token }}");
    expect(workflow).toContain('IMMUTABLE_TAG="desktop-v${{ needs.prepare.outputs.version }}"');
    expect(workflow).toContain("previous_tag_name=desktop-canary");
    expect(workflow).toContain("scripts/release/prepare-desktop-channel-manifests.mjs");
    expect(workflow).toContain("tag_name: desktop-v${{ needs.prepare.outputs.version }}");
    expect(workflow).toContain("uses: ./.github/actions/guard-immutable-desktop-release");
    expect(workflow).toContain("overwrite_files: false");
    expect(workflow).toContain("tag_name: desktop-canary");
    expect(workflow).toContain("files: desktop-channel/**");
    expect(workflow).toContain("uses: ./.github/actions/prune-desktop-channel-assets");
    expect(workflow).not.toContain("gh release delete desktop-canary");
    expect(downloadIndex).toBeGreaterThan(-1);
    expect(notesIndex).toBeGreaterThan(downloadIndex);
    expect(channelManifestIndex).toBeGreaterThan(notesIndex);
    expect(immutablePublishIndex).toBeGreaterThan(channelManifestIndex);
    expect(channelTagIndex).toBeGreaterThan(immutablePublishIndex);
    expect(channelPublishIndex).toBeGreaterThan(channelTagIndex);
  });

  it("advances a channel pointer without taking over the repository-wide Latest release", () => {
    const workflow = readFileSync(join(root, ".github/workflows/desktop-release.yml"), "utf8");

    expect(workflow).toContain("group: desktop-release-${{ inputs.channel || 'stable' }}");
    expect(workflow).toContain('CHANNEL_TAG="desktop-$CHANNEL"');
    expect(workflow).toContain('previous_tag_name="$CHANNEL_TAG"');
    expect(workflow).toContain("scripts/release/prepare-desktop-channel-manifests.mjs");
    expect(workflow).toContain("name: Advance Desktop channel tag");
    expect(workflow).toContain("name: Publish Desktop channel pointer");
    expect(workflow).toContain("files: desktop-channel/**");
    expect(workflow).toContain("uses: ./.github/actions/guard-immutable-desktop-release");
    expect(workflow).toContain("uses: ./.github/actions/prune-desktop-channel-assets");
    expect(workflow).toContain("make_latest: false");
    expect(workflow).not.toContain("make_latest: ${{ needs.prepare.outputs.channel == 'stable' }}");
  });

  it("patches exact release versions and validates notarization inputs before packaging", () => {
    const build = readFileSync(join(root, ".github/workflows/desktop-build.yml"), "utf8");
    const release = readFileSync(join(root, ".github/workflows/desktop-release.yml"), "utf8");
    const canary = readFileSync(join(root, ".github/workflows/desktop-release-canary.yml"), "utf8");

    expect(build).toContain("Validate Apple notarization secrets");
    expect(build).toContain("Prepare mac signing environment");
    expect(build).toContain("MATRIX_DESKTOP_MAC_CERTIFICATE or CSC_LINK is required");
    expect(build).toContain("MATRIX_DESKTOP_MAC_CERTIFICATE_PASSWORD or CSC_KEY_PASSWORD is required");
    expect(build).not.toContain("CSC_IDENTITY_AUTO_DISCOVERY=false");
    expect(build).toContain("cert_delimiter=\"MATRIX_DESKTOP_CERT_$(uuidgen");
    expect(build).toContain("password_delimiter=\"MATRIX_DESKTOP_CERT_PASSWORD_$(uuidgen");
    expect(build).toContain("MAC_CERTIFICATE: ${{ secrets.MATRIX_DESKTOP_MAC_CERTIFICATE || secrets.CSC_LINK }}");
    expect(build).not.toContain("CSC_LINK: ${{ secrets.MATRIX_DESKTOP_MAC_CERTIFICATE || secrets.CSC_LINK }}");
    expect(build).toContain("Missing required Apple notarization secret");
    expect(build).toContain("Verify macOS signature and notarization");
    expect(build).toContain('codesign --verify --deep --strict --verbose=2 "$app_path"');
    expect(build).toContain('grep "Authority=Developer ID Application" >/dev/null');
    expect(build).toContain('bash scripts/release/stapler-validate-with-retry.sh "$app_path"');
    expect(build).toContain('spctl --assess --type execute --verbose=4 "$app_path"');
    expect(build).toContain("Launch smoke test macOS app");
    expect(build).toContain("ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING");
    expect(build).toContain("Apply desktop release version");
    expect(build).toContain("RELEASE_VERSION: ${{ inputs.version }}");
    expect(build).toContain("j.version = exact ||");
    expect(release).toContain("version: ${{ needs.prepare.outputs.version }}");
    const immutableRelease = release.slice(
      release.indexOf("name: Create immutable GitHub release"),
      release.indexOf("name: Advance Desktop channel tag"),
    );
    expect(immutableRelease).toContain("overwrite_files: false");
    expect(immutableRelease).not.toContain("overwrite_files: true");
    expect(release).toContain("Merge channel macOS update manifests");
    expect(release).toContain("output: ${{ needs.prepare.outputs.channel }}-mac.yml");
    expect(canary).toContain("Merge canary macOS update manifests");
    expect(canary).toContain("output: canary-mac.yml");
    const immutableCanary = canary.slice(
      canary.indexOf("name: Publish immutable canary release"),
      canary.indexOf("name: Advance desktop-canary tag"),
    );
    expect(immutableCanary).toContain("overwrite_files: false");
    expect(immutableCanary).not.toContain("overwrite_files: true");
  });

  it("fails closed before replacing an existing immutable Desktop release", () => {
    const action = readFileSync(
      join(root, ".github/actions/guard-immutable-desktop-release/action.yml"),
      "utf8",
    );

    expect(action).toContain("releases/tags/${TAG_NAME}");
    expect(action).toContain("already exists and cannot be overwritten");
    expect(action).toContain("HTTP 404");
    expect(action).toContain('refs/tags/$TAG_NAME^{}');
    expect(action).toContain('REMOTE_TAG_SHA" != "$EXPECTED_SHA"');
  });

  it("keeps only the three platform manifests on a Desktop channel pointer release", () => {
    const action = readFileSync(
      join(root, ".github/actions/prune-desktop-channel-assets/action.yml"),
      "utf8",
    );

    expect(action).toContain('ALLOWED_MAC="latest-mac.yml"');
    expect(action).toContain('ALLOWED_LINUX="latest-linux.yml"');
    expect(action).toContain('ALLOWED_WINDOWS="latest.yml"');
    expect(action).toContain('ALLOWED_MAC="${CHANNEL}-mac.yml"');
    expect(action).toContain('ALLOWED_LINUX="${CHANNEL}-linux.yml"');
    expect(action).toContain('ALLOWED_WINDOWS="${CHANNEL}.yml"');
    expect(action).toContain('gh release delete-asset "$TAG_NAME" "$asset"');
    expect(action).toContain("--yes");
  });

  it("supports a dev desktop update channel for test releases", () => {
    const release = readFileSync(join(root, ".github/workflows/desktop-release.yml"), "utf8");

    expect(release).toContain("- dev");
    expect(release).toContain("stable|beta|canary|dev");
    expect(release).toContain("Non-stable desktop channels require a prerelease semver version.");
  });

  it("publishes a Linux manifest for every prerelease channel", () => {
    const build = readFileSync(join(root, ".github/workflows/desktop-build.yml"), "utf8");

    expect(build).toContain("Create Linux channel update manifest");
    expect(build).toContain('if [ "$CHANNEL" != "stable" ]; then');
    expect(build).toContain('cp desktop/dist/latest-linux.yml "desktop/dist/${CHANNEL}-linux.yml"');
    expect(build).toContain("desktop/dist/*-linux.yml");
  });

  it("rejects prerelease desktop tags on the push release path", () => {
    const release = readFileSync(join(root, ".github/workflows/desktop-release.yml"), "utf8");

    expect(release).toContain('if [ "$EVENT_NAME" = "push" ] && [[ "$VERSION" == *-* ]]; then');
    expect(release).toContain("Prerelease desktop versions must be released with workflow_dispatch");
  });

  it("rejects stable semver versions on prerelease desktop channels", () => {
    const release = readFileSync(join(root, ".github/workflows/desktop-release.yml"), "utf8");

    expect(release).toContain('if [ "$CHANNEL" != "stable" ] && [[ "$VERSION" != *-* ]]; then');
    expect(release).toContain("Non-stable desktop channels require a prerelease semver version.");
  });

  it("merges mac manifests in deterministic filename order", () => {
    const dir = mkdtempSync(join(tmpdir(), "matrix-desktop-release-"));
    try {
      writeFileSync(
        join(dir, "x64-mac.yml"),
        "version: 1.2.3\nfiles:\n  - url: x64.zip\n    sha512: x64\n    size: 2\npath: x64.zip\nsha512: x64\n",
      );
      writeFileSync(
        join(dir, "arm64-mac.yml"),
        "version: 1.2.3\nfiles:\n  - url: arm64.zip\n    sha512: arm64\n    size: 1\npath: arm64.zip\nsha512: arm64\n",
      );

      execFileSync(process.execPath, [join(root, ".github/actions/merge-mac-manifests/merge-mac-manifests.mjs")], {
        env: { ...process.env, INPUT_DIRECTORY: dir },
      });

      const merged = readFileSync(join(dir, "latest-mac.yml"), "utf8");
      expect(merged.indexOf("url: arm64.zip")).toBeLessThan(merged.indexOf("url: x64.zip"));
      expect(merged).toContain("path: arm64.zip");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("publishes the Darwin OS floor in merged mac manifests so older macOS clients skip the update", () => {
    // Compare with the semver copy the pinned electron-updater itself uses.
    const desktopRequire = createRequire(join(root, "desktop/package.json"));
    const { lt } = createRequire(desktopRequire.resolve("electron-updater"))("semver") as { lt(a: string, b: string): boolean };
    const dir = mkdtempSync(join(tmpdir(), "matrix-desktop-release-"));
    try {
      for (const arch of ["arm64", "x64"]) {
        writeFileSync(
          join(dir, `${arch}-mac.yml`),
          `version: 1.2.3\nfiles:\n  - url: ${arch}.zip\n    sha512: ${arch}\n    size: 1\npath: ${arch}.zip\nsha512: ${arch}\n`,
        );
        writeFileSync(
          join(dir, `${arch}-canary-mac.yml`),
          `version: 1.2.4-canary.1\nfiles:\n  - url: c-${arch}.zip\n    sha512: c-${arch}\n    size: 1\npath: c-${arch}.zip\nsha512: c-${arch}\nminimumSystemVersion: 1.0.0\n`,
        );
      }
      const script = join(root, ".github/actions/merge-mac-manifests/merge-mac-manifests.mjs");
      execFileSync(process.execPath, [script], { env: { ...process.env, INPUT_DIRECTORY: dir } });
      execFileSync(process.execPath, [script], {
        env: { ...process.env, INPUT_DIRECTORY: dir, INPUT_OUTPUT: "canary-mac.yml", INPUT_CHANNEL: "canary" },
      });

      const builder = parse(readFileSync(join(root, "desktop/electron-builder.yml"), "utf8"));
      const macosMajor = Number(String(builder.mac.minimumSystemVersion).split(".")[0]);
      for (const name of ["latest-mac.yml", "canary-mac.yml"]) {
        const manifest = parse(readFileSync(join(dir, name), "utf8"));
        // electron-updater compares os.release() (the Darwin version) against this value.
        expect(manifest.minimumSystemVersion).toBe(`${macosMajor + 9}.0.0`);
        expect(lt("21.6.0", manifest.minimumSystemVersion)).toBe(true); // macOS 12 Monterey
        expect(lt("22.1.0", manifest.minimumSystemVersion)).toBe(false); // macOS 13 Ventura
        expect(manifest.files).toHaveLength(2);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ignores an existing latest-mac manifest when merging stable arch manifests", () => {
    const script = readFileSync(join(root, ".github/actions/merge-mac-manifests/merge-mac-manifests.mjs"), "utf8");

    expect(script).toContain("return /^(arm64|x64)-mac\\.yml$/.test(name);");
    expect(script).not.toContain('name === "latest-mac.yml"');
  });

  it("merges prerelease mac channel manifests separately from latest manifests", () => {
    const dir = mkdtempSync(join(tmpdir(), "matrix-desktop-release-"));
    try {
      writeFileSync(
        join(dir, "x64-mac.yml"),
        "version: 1.2.3\nfiles:\n  - url: x64.zip\n    sha512: x64\n    size: 2\npath: x64.zip\nsha512: x64\n",
      );
      writeFileSync(
        join(dir, "arm64-mac.yml"),
        "version: 1.2.3\nfiles:\n  - url: arm64.zip\n    sha512: arm64\n    size: 1\npath: arm64.zip\nsha512: arm64\n",
      );
      writeFileSync(
        join(dir, "x64-beta-mac.yml"),
        "version: 1.2.3-beta.1\nfiles:\n  - url: beta-x64.zip\n    sha512: beta-x64\n    size: 2\npath: beta-x64.zip\nsha512: beta-x64\n",
      );
      writeFileSync(
        join(dir, "arm64-beta-mac.yml"),
        "version: 1.2.3-beta.1\nfiles:\n  - url: beta-arm64.zip\n    sha512: beta-arm64\n    size: 1\npath: beta-arm64.zip\nsha512: beta-arm64\n",
      );

      execFileSync(process.execPath, [join(root, ".github/actions/merge-mac-manifests/merge-mac-manifests.mjs")], {
        env: { ...process.env, INPUT_DIRECTORY: dir },
      });
      execFileSync(process.execPath, [join(root, ".github/actions/merge-mac-manifests/merge-mac-manifests.mjs")], {
        env: { ...process.env, INPUT_DIRECTORY: dir, INPUT_OUTPUT: "beta-mac.yml", INPUT_CHANNEL: "beta" },
      });

      const latest = readFileSync(join(dir, "latest-mac.yml"), "utf8");
      const beta = readFileSync(join(dir, "beta-mac.yml"), "utf8");
      expect(latest).toContain("url: arm64.zip");
      expect(latest).toContain("url: x64.zip");
      expect(latest).not.toContain("beta-arm64.zip");
      expect(beta).toContain("url: beta-arm64.zip");
      expect(beta).toContain("url: beta-x64.zip");
      expect(beta).not.toContain("url: arm64.zip");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back to architecture mac manifests when a prerelease channel manifest is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "matrix-desktop-release-"));
    try {
      writeFileSync(
        join(dir, "x64-mac.yml"),
        "version: 1.2.3-dev.1\nfiles:\n  - url: dev-x64.zip\n    sha512: dev-x64\n    size: 2\npath: dev-x64.zip\nsha512: dev-x64\n",
      );
      writeFileSync(
        join(dir, "arm64-mac.yml"),
        "version: 1.2.3-dev.1\nfiles:\n  - url: dev-arm64.zip\n    sha512: dev-arm64\n    size: 1\npath: dev-arm64.zip\nsha512: dev-arm64\n",
      );

      execFileSync(process.execPath, [join(root, ".github/actions/merge-mac-manifests/merge-mac-manifests.mjs")], {
        env: { ...process.env, INPUT_DIRECTORY: dir, INPUT_OUTPUT: "dev-mac.yml", INPUT_CHANNEL: "dev" },
      });

      const dev = readFileSync(join(dir, "dev-mac.yml"), "utf8");
      expect(dev).toContain("url: dev-arm64.zip");
      expect(dev).toContain("url: dev-x64.zip");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Matrix OS Canary release pipeline", () => {
  const readWorkflow = (name: string) => parse(readFileSync(join(root, ".github/workflows", name), "utf8"));
  const rank = { none: 0, read: 1, write: 2 } as Record<string, number>;

  it.each(["desktop-release.yml", "desktop-release-canary.yml"])(
    "%s grants every permission the reusable desktop build requests",
    (caller) => {
      // A reusable job asking for more than its caller grants fails the run at startup.
      const build = readWorkflow("desktop-build.yml");
      const granted = readWorkflow(caller).jobs.build.permissions as Record<string, string>;
      for (const [job, definition] of Object.entries(build.jobs as Record<string, { permissions?: Record<string, string> }>)) {
        for (const [scope, level] of Object.entries(definition.permissions ?? {})) {
          expect(rank[granted[scope] ?? "none"], `${caller} build -> ${job}.${scope}`).toBeGreaterThanOrEqual(rank[level]);
        }
      }
    },
  );

  it("publishes Canary on merges that change desktop inputs instead of on a timer", () => {
    const workflow = readWorkflow("desktop-release-canary.yml");
    expect(workflow.on.schedule).toBeUndefined();
    expect(workflow.on.workflow_dispatch).toBeDefined();
    expect(workflow.on.push.branches).toEqual(["main"]);
    expect(workflow.on.push.paths).toEqual(expect.arrayContaining([
      "desktop/**", "packages/contracts/**", "packages/ui/**", "packages/brand/**", "pnpm-lock.yaml",
      "package.json", "pnpm-workspace.yaml",
    ]));
    expect(workflow.on.push.paths).not.toContain("shell/**");
    // The renderer compiles these shell and home files directly.
    const renderer = execFileSync("git", ["grep", "-hoE", String.raw`(\.\./)+(shell|home)/[A-Za-z0-9_./-]+`, "--", "desktop/src"], { cwd: root, encoding: "utf8" });
    const imported = [...new Set(renderer.split("\n").filter(Boolean).map((path) => path.replace(/^(\.\.\/)+/, "")))];
    expect(imported.length).toBeGreaterThan(0);
    for (const path of imported) {
      const covered = (workflow.on.push.paths as string[]).some((pattern) => {
        const prefix = pattern.replace(/\*\*$/, "").replace(/\*$/, "");
        return pattern.endsWith("*") ? path.startsWith(prefix) : path === pattern;
      });
      expect(covered, `${path} is built into the desktop app`).toBe(true);
    }
    expect(workflow.concurrency).toEqual({ group: "desktop-release-canary", "cancel-in-progress": false });
  });

  it("packages and verifies the Canary app under its own name and URL scheme", () => {
    const text = readFileSync(join(root, ".github/workflows/desktop-build.yml"), "utf8");
    const build = parse(text);
    for (const job of ["mac", "linux"]) {
      expect(build.jobs[job].env.DESKTOP_BUILDER_CONFIG).toBe(
        "${{ inputs.channel == 'canary' && 'electron-builder.canary.mjs' || 'electron-builder.yml' }}",
      );
    }
    for (const job of ["mac", "linux", "windows"]) {
      expect(build.jobs[job].env.DESKTOP_APP_NAME).toBe("${{ inputs.channel == 'canary' && 'Matrix OS Canary' || 'Matrix OS' }}");
    }
    expect(build.jobs.windows.env.DESKTOP_PROTOCOL_SCHEMES).toBe(
      "${{ inputs.channel == 'canary' && 'matrixos-canary' || 'matrixos,matrix-os' }}",
    );
    const releaseJobs = text.slice(text.indexOf("\n  mac:\n"));
    expect(releaseJobs).not.toContain("Matrix OS.app");
    expect(releaseJobs).not.toContain("Matrix OS.exe");
    expect(releaseJobs).not.toContain("--config electron-builder.yml");
    expect(releaseJobs).not.toContain('@("matrixos", "matrix-os")');
  });

  it("selects the Canary identity for Windows packaging only on the canary channel", async () => {
    vi.stubEnv("MATRIX_DESKTOP_WINDOWS_SIGNING_MODE", "certificate");
    vi.stubEnv("MATRIX_DESKTOP_WINDOWS_PUBLISHER_NAME", "CN=Matrix OS Test");
    vi.stubEnv("WIN_CSC_LINK", "fixture");
    vi.stubEnv("WIN_CSC_KEY_PASSWORD", "fixture");
    try {
      const load = async (channel: string) => {
        vi.stubEnv("MATRIX_DESKTOP_UPDATE_CHANNEL", channel);
        const url = new URL(`../../desktop/electron-builder.windows.mjs?channel=${channel}`, import.meta.url);
        return (await import(url.href)).default;
      };
      const canary = await load("canary");
      expect(canary).toMatchObject({ appId: "com.matrix-os.operator.canary", productName: "Matrix OS Canary", forceCodeSigning: true });
      expect(canary.win).toMatchObject({ icon: "build/icon-canary.png", verifyUpdateCodeSignature: true, signtoolOptions: { publisherName: "CN=Matrix OS Test" } });
      expect(canary.protocols).toEqual([{ name: "Matrix OS Canary", schemes: ["matrixos-canary"] }]);
      const stable = await load("stable");
      expect(stable.extends).toBe("./electron-builder.yml");
      expect(stable.appId).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

import { build } from "esbuild";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const GATEWAY_SRC = join(ROOT, "packages/gateway/src");

// Retired terminal modules (spec 2772 S0). Each was unreachable from the
// gateway entrypoint or reachable only through a re-export nobody consumed.
const RETIRED_MODULES = [
  "packages/gateway/src/user-systemd-zellij-runtime.ts",
  "packages/gateway/src/shell/user-systemd-zellij-adapter.ts",
  "packages/gateway/src/shell/session-deletion-reconciler.ts",
  "packages/gateway/src/terminal-session-routes.ts",
];

// Retired declarations inside modules that stay for their live exports.
const RETIRED_DECLARATIONS = [
  /\bclass ShellRegistry\b/,
  /\bfunction createShellWsHandler\b/,
  /\bshellThemeConfig\b/,
  /\bsetShellTheme\b/,
];

async function gatewayModuleGraph() {
  const result = await build({
    entryPoints: [join(GATEWAY_SRC, "server.ts")],
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    format: "esm",
    packages: "external",
    // Keep every declaration of every reachable module so retired code that
    // is merely unused still shows up in the output.
    treeShaking: false,
    logLevel: "silent",
    conditions: ["development"],
  });
  const inputs = Object.keys(result.metafile.inputs).map((path) => relative(ROOT, join(ROOT, path)));
  const output = result.outputFiles.map((file) => file.text).join("\n");
  return { inputs, output };
}

describe("retired terminal code", () => {
  it("no production module exports or imports a retired terminal module", async () => {
    const { inputs, output } = await gatewayModuleGraph();

    // Guard against a vacuous pass: the graph must contain the live terminal modules.
    expect(inputs).toContain("packages/gateway/src/shell/ws.ts");
    expect(inputs).toContain("packages/gateway/src/shell/registry.ts");
    expect(inputs.length).toBeGreaterThan(200);

    for (const retired of RETIRED_MODULES) {
      expect(inputs, retired).not.toContain(retired);
      expect(existsSync(join(ROOT, retired)), retired).toBe(false);
    }
    for (const declaration of RETIRED_DECLARATIONS) {
      expect(output, String(declaration)).not.toMatch(declaration);
    }
  }, 60_000);
});

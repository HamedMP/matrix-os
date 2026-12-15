import { describe, expect, it } from "vitest";
import { CODEX_VERIFIED_NPM_PACKAGE } from "../../packages/contracts/src/index.js";
import {
  TERMINAL_AGENT_OPTIONS,
  parseTerminalAgentStatuses,
  resolveTerminalAgentMenuState,
  terminalAgentCanInstall,
  terminalAgentInstallCommand,
  terminalAgentVisibleInstallCommand,
} from "../../shell/src/components/terminal/terminal-agent-options.js";
import { TERMINAL_AGENT_OPTIONS as DESKTOP_TERMINAL_AGENT_OPTIONS } from "../../desktop/src/renderer/src/features/terminal/terminal-agent-options.js";

describe("terminal agent options", () => {
  it("parses explicit install states and retains the legacy boolean during migration", () => {
    expect(parseTerminalAgentStatuses({
      agents: [
        { id: "claude", installState: "installed", installed: true },
        { id: "codex", installState: "missing", installed: false },
        { id: "opencode", installState: "unknown", installed: null },
        { id: "pi", installed: true },
        { id: "unknown", installed: true },
        null,
      ],
    })).toEqual([
      { id: "claude", installState: "installed" },
      { id: "codex", installState: "missing" },
      { id: "opencode", installState: "unknown" },
      { id: "pi", installState: "installed" },
    ]);
  });

  it("only offers installation for an explicitly missing executable", () => {
    expect(resolveTerminalAgentMenuState("installed", false, false)).toEqual({
      action: "launch",
      statusLabel: null,
    });
    expect(resolveTerminalAgentMenuState("missing", false, false)).toEqual({
      action: "install",
      statusLabel: "Install",
    });
    expect(resolveTerminalAgentMenuState("unknown", true, false)).toEqual({
      action: "launch",
      statusLabel: "Checking…",
    });
    expect(resolveTerminalAgentMenuState("unknown", false, true)).toEqual({
      action: "launch",
      statusLabel: "Status unavailable",
    });
    expect(resolveTerminalAgentMenuState("unknown", false, false)).toEqual({
      action: "launch",
      statusLabel: "Status unavailable",
    });
  });

  it("builds foreground install commands with the runtime node prefix", () => {
    const codex = TERMINAL_AGENT_OPTIONS.find((option) => option.id === "codex");
    expect(codex).toBeDefined();

    expect(terminalAgentInstallCommand(codex!)).toBe(
      `export MATRIX_NODE_PREFIX="\${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}"; export PATH="$MATRIX_NODE_PREFIX/bin:$PATH"; npm install -g --prefix "$MATRIX_NODE_PREFIX" ${CODEX_VERIFIED_NPM_PACKAGE}`,
    );
  });

  it("launches Codex inline so terminal scrollback remains selectable", () => {
    const codex = TERMINAL_AGENT_OPTIONS.find((option) => option.id === "codex");
    const desktopCodex = DESKTOP_TERMINAL_AGENT_OPTIONS.find((option) => option.id === "codex");

    expect(codex?.launchCommand).toBe("codex --no-alt-screen");
    expect(desktopCodex?.launchCommand).toBe("codex --no-alt-screen");
    expect(codex?.launchCommand).not.toMatch(/\b(?:export|exec)\b|[;&|]/);
  });

  it("returns visible installer sessions to the Matrix shell wrapper", () => {
    const pi = TERMINAL_AGENT_OPTIONS.find((option) => option.id === "pi");
    expect(pi).toBeDefined();

    const command = terminalAgentVisibleInstallCommand(pi!);
    expect(command).toContain("sh -lc ");
    expect(command).toContain("--ignore-scripts --prefix");
    expect(command).toContain("@earendil-works/pi-coding-agent@1.6.0");
    expect(command).not.toContain('exec "${SHELL:-sh}" -l');
  });

});

it("offers the same six fixed native entries in Web Canvas/Web Desktop and Electron Desktop, including Hermes without a fake npm installer", () => {
  for (const options of [TERMINAL_AGENT_OPTIONS, DESKTOP_TERMINAL_AGENT_OPTIONS]) {
    expect(options.map(option => option.id).sort()).toEqual(["antigravity", "claude", "codex", "hermes", "opencode", "pi"]);
    const hermes = options.find(option => option.id === "hermes");
    expect(hermes).toMatchObject({ launchCommand: "hermes", installPackage: null });
    expect(terminalAgentCanInstall(hermes!)).toBe(false);
  }
});

it("installs Antigravity with Google's official installer into the runtime prefix, visibly", () => {
  const antigravity = TERMINAL_AGENT_OPTIONS.find(option => option.id === "antigravity");
  expect(antigravity).toMatchObject({ label: "Antigravity", launchCommand: "agy", installPackage: null, logoSrc: "/agent-logos/antigravity.svg" });
  expect(terminalAgentCanInstall(antigravity!)).toBe(true);
  const command = terminalAgentInstallCommand(antigravity!);
  expect(command).toContain('export MATRIX_NODE_PREFIX="${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}"');
  // Download, then run: `curl | bash` would report success when the download fails.
  expect(command).toContain('curl -fsSL --connect-timeout 10 --max-time 120 -o "$installer" https://antigravity.google/cli/install.sh');
  expect(command).toContain('bash "$installer" --dir "$MATRIX_NODE_PREFIX/bin"');
  expect(command).not.toMatch(/npm install|\| *bash/);
  expect(terminalAgentVisibleInstallCommand(antigravity!)).toMatch(/^sh -lc .*printf /);
  expect(parseTerminalAgentStatuses({ agents: [{ id: "antigravity", installState: "missing" }] })).toEqual([{ id: "antigravity", installState: "missing" }]);
});

it("fails the visible Antigravity install when the installer download fails", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const antigravity = TERMINAL_AGENT_OPTIONS.find(option => option.id === "antigravity")!;
  const root = mkdtempSync(join(tmpdir(), "agy-install-")), bin = join(root, "bin");
  mkdirSync(bin);
  try {
    writeFileSync(join(bin, "curl"), "#!/bin/sh\nexit 22\n", { mode: 0o755 });
    const failed = spawnSync("sh", ["-c", terminalAgentInstallCommand(antigravity)], {
      encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, MATRIX_NODE_PREFIX: join(root, "node") }, timeout: 10_000,
    });
    expect(failed.status).not.toBe(0);
    writeFileSync(join(bin, "curl"), "#!/bin/sh\nwhile [ $# -gt 0 ]; do [ \"$1\" = -o ] && printf 'echo ran \"$@\"\\n' > \"$2\"; shift; done\n", { mode: 0o755 });
    const ok = spawnSync("sh", ["-c", terminalAgentInstallCommand(antigravity)], {
      encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, MATRIX_NODE_PREFIX: join(root, "node") }, timeout: 10_000,
    });
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain(`ran --dir ${join(root, "node")}/bin`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

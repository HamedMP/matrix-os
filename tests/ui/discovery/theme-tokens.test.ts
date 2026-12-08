import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "../../../packages/ui/src/discovery/discovery.css"), "utf8");
const rootBlock = css.slice(css.indexOf(".mdisc-root {"), css.indexOf("}", css.indexOf(".mdisc-root {")) + 1);
const rest = css.replace(rootBlock, "");

/**
 * #4202: Discover follows the host's dark mode. The --matrix-* colour tokens are fixed light
 * values in Web and Electron, so colours must come through the --mdisc-* variables, which map
 * the Web (shadcn) and Electron design tokens first.
 */
describe("Discover theme tokens", () => {
  it("maps every colour variable to the Web and Electron theme tokens before --matrix-*", () => {
    for (const [name, web, electron] of [
      ["--mdisc-bg", "--background", "--bg-app"],
      ["--mdisc-card", "--card", "--bg-surface"],
      ["--mdisc-fg", "--foreground", "--text-primary"],
      ["--mdisc-muted", "--muted-foreground", "--text-secondary"],
      ["--mdisc-border", "--border", "--border-default"],
    ] as const) {
      const line = rootBlock.split("\n").find((l) => l.trim().startsWith(`${name}:`)) ?? "";
      expect(line.indexOf(`var(${web}`)).toBeGreaterThan(-1);
      expect(line.indexOf(`var(${web}`)).toBeLessThan(line.indexOf(`var(${electron}`));
      expect(line.indexOf(`var(${electron}`)).toBeLessThan(line.indexOf("var(--matrix-"));
    }
  });

  it("reads no --matrix-* colour token outside the token block", () => {
    const direct = [...rest.matchAll(/var\(--matrix-([a-z-]+)/g)].map((m) => m[1]).filter((name) => !name.startsWith("font-"));
    expect(direct).toEqual([]);
  });
});

import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CODING_AGENT_ARTWORK } from "../../packages/ui/src/coding-agent-artwork.js";
import { isAgentLogoKind } from "../../packages/ui/src/agent-logo-kind.js";
import { TERMINAL_AGENT_OPTIONS } from "../../packages/ui/src/terminal/agent-launch.js";
import { formatTerminalAgentName } from "../../shell/src/components/terminal/terminal-agent-names.js";

describe("Antigravity artwork and names", () => {
  it("ships the official mark locally and uses it everywhere an agent logo appears", () => {
    expect(isAgentLogoKind("antigravity")).toBe(true);
    expect(CODING_AGENT_ARTWORK.antigravity.src).toBe("/agent-logos/antigravity.svg");
    expect(TERMINAL_AGENT_OPTIONS.find((option) => option.id === "antigravity")?.logoSrc).toBe(CODING_AGENT_ARTWORK.antigravity.src);
    const svg = readFileSync("shell/public/agent-logos/antigravity.svg", "utf8");
    expect(svg).toContain("<svg");
    expect(svg).not.toMatch(/<script|https?:\/\/(?!antigravity\.google\/favicon\.svg|www\.w3\.org)/);
    expect(existsSync("shell/public/agent-logos/antigravity.svg")).toBe(true);
  });

  it("names every terminal agent in the hover card instead of falling back to Pi", () => {
    expect(formatTerminalAgentName("antigravity")).toBe("Antigravity");
    expect(formatTerminalAgentName("hermes")).toBe("Hermes");
    expect(formatTerminalAgentName("pi")).toBe("Pi");
  });
});

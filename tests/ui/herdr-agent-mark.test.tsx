// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { HerdrAgentMark } from "@matrix-os/ui/terminal/herdr-agent-mark";

const PINNED_MARKS = [
  ["claude", "Claude Code", "670b3d8d749d0815ad8f7e62a59d51cb5e2053cb19403f3541a8aed7036a877f"],
  ["codex", "Codex", "4a2f43ce46b5b6e3722c95088f88d26ef91e6a8c2e598e70642a1c54367386e4"],
  ["antigravity", "Antigravity", "652128cf55a28bb958563ee372d0bd00208d9e6fd446f523f77aafd811eef8ca"],
  ["opencode", "OpenCode", "7cfa6e9d6726f7c9fa26c7d9aef0dfec52d20a137380454340f30f12ccbfd302"],
  ["pi", "Pi", "b15f913872b9ea877b02149bf9ff8bf3b853d19faed6828db944bed78aaa024a"],
  ["shell", "Shell", "1cf5b47fb3f22e371e291a7857fa1d9714d478f59ee8a38fc8b18ef415a0d725"],
] as const;

afterEach(cleanup);

describe("Herdr terminal marks", () => {
  it.each(PINNED_MARKS)("renders the exact pinned %s artwork", (agent, name, digest) => {
    render(<HerdrAgentMark agent={agent} size={20} />);
    const mark = screen.getByRole("img", { name });
    const graphic = mark.firstElementChild as HTMLElement;
    const source = graphic.getAttribute("src") ?? graphic.style.maskImage.slice(5, -2);
    const prefix = "data:image/svg+xml,";
    expect(source.startsWith(prefix)).toBe(true);
    expect(createHash("sha256").update(decodeURIComponent(source.slice(prefix.length))).digest("hex")).toBe(digest);
    expect(mark.style.width).toBe("20px");
  });

  it("respects provider aliases and falls back to shell for unknown programs", () => {
    const { rerender } = render(<HerdrAgentMark agent="claude-code" />);
    expect(screen.getByRole("img", { name: "Claude Code" })).toBeDefined();
    rerender(<HerdrAgentMark agent="agy" />);
    expect(screen.getByRole("img", { name: "Antigravity" })).toBeDefined();
    rerender(<HerdrAgentMark agent="zsh" />);
    expect(screen.getByRole("img", { name: "Shell" })).toBeDefined();
    rerender(<HerdrAgentMark decorative />);
    expect(screen.queryByRole("img")).toBeNull();
  });
});

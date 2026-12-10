// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatDiffCard } from "../../../packages/ui/src/chat/ChatDiffCard.js";
import type { SourceControlHunk } from "../../../packages/ui/src/source-control/source-control-port.js";

afterEach(cleanup);

const hunk: SourceControlHunk = {
  header: "@@ -41,4 +41,5 @@",
  lines: [
    { kind: "context", oldLine: 41, newLine: 41, text: "  const socket = connect(url);" },
    { kind: "del", oldLine: 42, newLine: null, text: "  setTimeout(reconnect, 2000);" },
    { kind: "add", oldLine: null, newLine: 42, text: "  const timer = deps.timer ?? setTimeout;" },
    { kind: "add", oldLine: null, newLine: 43, text: "  socket.once(\"close\", () => timer(reconnect, 2000));" },
    { kind: "context", oldLine: 43, newLine: 44, text: "  return socket;" },
  ],
};

describe("Chat diff card (Figma 4.2 Studio/Diff card 3064:23223)", () => {
  it("heads with the path and change counts, numbers each line by its side and opens the file", () => {
    const onOpen = vi.fn();
    render(<ChatDiffCard path="packages/gateway/src/terminal/reconnect.ts" additions={2} deletions={1} hunks={[hunk]} onOpen={onOpen} />);
    const card = screen.getByRole("group", { name: "Changes to packages/gateway/src/terminal/reconnect.ts" });
    expect(card).toHaveTextContent("+2");
    expect(card).toHaveTextContent("−1");
    const rows = [...card.querySelectorAll(".st-diff-line")];
    expect(rows.map((row) => [row.getAttribute("data-kind"), row.querySelector(".st-diff-num")?.textContent])).toEqual([
      ["context", "41"], ["del", "42"], ["add", "42"], ["add", "43"], ["context", "44"],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Open packages/gateway/src/terminal/reconnect.ts" }));
    expect(onOpen).toHaveBeenCalled();
  });

  it("folds a long diff after 12 lines and expands on request", () => {
    const long: SourceControlHunk = { header: "@@", lines: Array.from({ length: 20 }, (_, index) => ({ kind: "add" as const, oldLine: null, newLine: index + 1, text: `line ${index + 1}` })) };
    const { container } = render(<ChatDiffCard path="a.ts" additions={20} deletions={0} hunks={[long]} />);
    expect(container.querySelectorAll(".st-diff-line")).toHaveLength(12);
    fireEvent.click(screen.getByRole("button", { name: "Show 8 more lines" }));
    expect(container.querySelectorAll(".st-diff-line")).toHaveLength(20);
  });

  it("shows loading and unavailable states without inventing counts", () => {
    const view = render(<ChatDiffCard path="a.ts" state="loading" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading diff");
    expect(view.container.textContent).not.toMatch(/[+−]\d/);
    view.rerender(<ChatDiffCard path="a.ts" state="unavailable" />);
    expect(screen.getByText("Diff not available")).toBeTruthy();
  });

  it("never shows an absolute path", () => {
    render(<ChatDiffCard path="/home/matrix/home/projects/demo/src/a.ts" additions={1} deletions={0} hunks={[]} />);
    expect(screen.queryByText(/\/home\/matrix/)).toBeNull();
    expect(screen.getByText("src/a.ts")).toBeTruthy();
  });
});

// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownView } from "../../../packages/ui/src/brain/MarkdownView";
import { NoteEditor } from "../../../packages/ui/src/brain/NoteEditor";

void React;
afterEach(cleanup);

const view = (content: string, extra: Partial<React.ComponentProps<typeof MarkdownView>> = {}) => {
  const props = { onToggleTask: vi.fn(), onOpenLink: vi.fn(), onEdit: vi.fn(), ...extra };
  render(<MarkdownView content={content} {...props} />);
  return props;
};

describe("MarkdownView", () => {
  it("renders headings, lists, quotes, code and properties as elements", () => {
    view("---\nstatus: planning\n---\n# Trip\n## To book\n- one\n1. first\n> quote\n```\ncode()\n```");
    expect(screen.getByRole("heading", { level: 1, name: "Trip" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "To book" })).toBeInTheDocument();
    expect(screen.getAllByRole("list")).toHaveLength(2);
    expect(screen.getByText("quote").closest("blockquote")).not.toBeNull();
    expect(screen.getByText("code()").closest("pre")).not.toBeNull();
    expect(screen.getByLabelText("Properties")).toHaveTextContent("statusplanning");
  });

  it("never interprets HTML from the note", () => {
    view("Hello <img src=x onerror=alert(1)> <script>alert(2)</script>");
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getByTestId("markdown-view")).toHaveTextContent("<img src=x onerror=alert(1)>");
  });

  it("links only http(s) URLs, opening in a new tab without referrer", () => {
    view("[ok](https://example.com) [bad](javascript:alert(1))");
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", "https://example.com/");
    expect(links[0]).toHaveAttribute("target", "_blank");
    expect(links[0]).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByTestId("markdown-view")).toHaveTextContent("[bad](javascript:alert(1))");
  });

  it("toggles a task by its source line and opens wiki links by target", () => {
    const props = view("# T\n- [ ] Hotel [[Places/Alfama|Alfama]]\n- [x] Flights", { linkStatus: (target) => (target === "Places/Alfama" ? "unresolved" : "resolved") });
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes.map((box) => (box as HTMLInputElement).checked)).toEqual([false, true]);
    fireEvent.click(boxes[0]!);
    expect(props.onToggleTask).toHaveBeenCalledWith(1);
    const link = screen.getByRole("button", { name: "Alfama" });
    expect(link).toHaveAttribute("title", "No note yet");
    fireEvent.click(link);
    expect(props.onOpenLink).toHaveBeenCalledWith("Places/Alfama");
  });

  it("hides comment markers and enters Edit only from empty space", () => {
    const props = view("Words <!-- matrix:derived source=x -->");
    expect(screen.getByTestId("markdown-view")).not.toHaveTextContent("matrix:");
    fireEvent.click(screen.getByText("Words"));
    expect(props.onEdit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Edit note" }));
    expect(props.onEdit).toHaveBeenCalledOnce();
  });
});

describe("NoteEditor Preview/Edit", () => {
  const base = { updatedAt: null, save: "saved" as const, saveError: null, conflict: null, onSaveNow: vi.fn(), onKeepMine: vi.fn(), onUseTheirs: vi.fn(), onDelete: vi.fn() };

  it("opens a note with content rendered and a new note for writing; ⌘⇧E toggles", () => {
    const { rerender } = render(<NoteEditor {...base} path="Inbox/A.md" draft={"# A\nBody"} onChange={vi.fn()} />);
    expect(screen.queryByLabelText("Note text")).toBeNull();
    fireEvent.keyDown(screen.getByRole("heading", { level: 1 }), { key: "E", metaKey: true, shiftKey: true });
    expect(screen.getByLabelText("Note text")).toBeInTheDocument();
    rerender(<NoteEditor {...base} path="Inbox/Untitled.md" draft={"# Untitled\n\n"} onChange={vi.fn()} />);
    expect(screen.getByLabelText("Note text")).toBeInTheDocument();
  });

  it("edits the draft when a task is toggled, and switches to Edit on a conflict", () => {
    const onChange = vi.fn();
    const { rerender } = render(<NoteEditor {...base} path="Inbox/A.md" draft={"- [ ] a\n- [ ] b"} onChange={onChange} />);
    fireEvent.click(screen.getAllByRole("checkbox")[1]!);
    expect(onChange).toHaveBeenCalledWith("- [ ] a\n- [x] b");
    rerender(<NoteEditor {...base} path="Inbox/A.md" draft={"- [ ] a\n- [ ] b"} onChange={onChange} conflict={{ current: null }} />);
    expect(screen.getByLabelText("Note text")).toBeInTheDocument();
  });
});

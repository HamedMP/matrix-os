import { describe, expect, it } from "vitest";
import { breadcrumb, editedAgo, newNotePath, parseInline, parseMarkdown, titleFor, toggleTask } from "./markdown";

const NOTE = [
  "---",
  "dates: 14-21 May",
  "status: planning",
  "---",
  "# Trip to Lisbon",
  "Flights booked. [[Maya Chen]] joins on the 17th.",
  "## To book",
  "- [x] Flights: TAP",
  "- [ ] Hotel near Alfama",
  "<script>alert(1)</script>",
].join("\n");

describe("brain markdown", () => {
  it("reads headings, tasks, wikilinks and front matter as data", () => {
    const blocks = parseMarkdown(NOTE);
    const { title, body } = titleFor("Projects/Trip to Lisbon.md", blocks);
    expect(title).toBe("Trip to Lisbon");
    expect(body[0]).toEqual({ kind: "paragraph", inlines: [{ kind: "text", text: "Flights booked. " }, { kind: "wikilink", target: "Maya Chen", label: "Maya Chen" }, { kind: "text", text: " joins on the 17th." }] });
    expect(body.filter((block) => block.kind === "task").map((block) => block.kind === "task" && block.done)).toEqual([true, false]);
    expect(blocks.at(-1)).toEqual({ kind: "properties", pairs: [["dates", "14-21 May"], ["status", "planning"]] });
  });

  it("keeps HTML as plain text", () => {
    const paragraph = parseMarkdown("<script>alert(1)</script>")[0];
    expect(paragraph).toEqual({ kind: "paragraph", inlines: [{ kind: "text", text: "<script>alert(1)</script>" }] });
  });

  it("only links http(s) and mailto URLs", () => {
    expect(parseInline("[ok](https://a.dev) [no](javascript:alert(1))")).toEqual([
      { kind: "link", label: "ok", href: "https://a.dev" },
      { kind: "text", text: " [no](javascript:alert(1))" },
    ]);
  });

  it("flips one task line and leaves the rest alone", () => {
    const line = NOTE.split("\n").findIndex((text) => text.includes("Hotel"));
    const next = toggleTask(NOTE, line);
    expect(next.split("\n")[line]).toBe("- [x] Hotel near Alfama");
    expect(toggleTask(next, line)).toBe(NOTE);
  });

  it("makes safe note paths", () => {
    expect(newNotePath("Inbox", " Trip/../plan ")).toBe("Inbox/Trip .. plan.md");
    expect(newNotePath("", "..hidden")).toBeNull();
    expect(newNotePath("Projects", "   ")).toBeNull();
    expect(breadcrumb("Projects/Trip to Lisbon.md")).toBe("Projects / Trip to Lisbon");
  });

  it("says how long ago a note changed", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    expect(editedAgo("2026-12-09T10:00:00Z", now)).toBe("2h ago");
    expect(editedAgo("2026-12-09T11:59:50Z", now)).toBe("just now");
  });
});

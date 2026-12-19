import { describe, expect, it } from "vitest";
import { LIVE_CONTROL_LIMITS, LiveControlCommandSchema } from "../../../packages/contracts/src/live-control.js";
import { createCommandLineStream, parseCommandLine } from "../../../packages/gateway/src/live-control/command-lines.js";

// Outcome: what the planner writes is what runs, one command per finished line,
// and nothing outside the grammar ever reaches the screen.
describe("planner output becomes commands one finished line at a time", () => {
  it("releases a line when its newline arrives, not before", () => {
    const stream = createCommandLineStream();
    expect(stream.push("click #")).toEqual([]);
    expect(stream.push("0\ntype #0 \"Buy")).toEqual(["click #0"]);
    expect(stream.push(" milk\"\r\n\n  done \"added\"")).toEqual(['type #0 "Buy milk"']);
    expect(stream.end()).toEqual(['done "added"']);
    expect(stream.end()).toEqual([]);
  });

  it("keeps a runaway line bounded and unparseable instead of buffering it", () => {
    const stream = createCommandLineStream();
    const lines = [...stream.push("say \"" + "a".repeat(LIVE_CONTROL_LIMITS.lineMax * 3)), ...stream.push("\"\nclick #1\n")];
    expect(lines).toHaveLength(2);
    expect(lines[0]!.length).toBe(LIVE_CONTROL_LIMITS.lineMax + 1);
    expect(parseCommandLine(lines[0]!)).toBeNull();
    expect(parseCommandLine(lines[1]!)).toEqual({ kind: "click", element: 1 });
  });
});

describe("the command grammar", () => {
  it.each([
    ["click #3", { kind: "click", element: 3 }],
    ['type #0 "Buy milk"', { kind: "type", element: 0, text: "Buy milk" }],
    ['type "she said \\"hi\\" \\\\ ok"', { kind: "type", text: 'she said "hi" \\ ok' }],
    ['select #4 "United Kingdom"', { kind: "select", element: 4, option: "United Kingdom" }],
    ["press Enter", { kind: "press", keys: ["enter"] }],
    ["press cmd+shift+T", { kind: "press", keys: ["meta", "shift", "t"] }],
    ["press ctrl+ArrowDown", { kind: "press", keys: ["ctrl", "arrowdown"] }],
    ["scroll down", { kind: "scroll", direction: "down", steps: 3 }],
    ["scroll up 8", { kind: "scroll", direction: "up", steps: 8 }],
    ['open "Terminal"', { kind: "open", target: "Terminal" }],
    ['focus "Notes"', { kind: "focus", target: "Notes" }],
    ["wait 250", { kind: "wait", ms: 250 }],
    ["look", { kind: "look" }],
    ['say "Done, it is on the list."', { kind: "say", text: "Done, it is on the list." }],
    ['done "Added Buy milk"', { kind: "done", summary: "Added Buy milk" }],
    ['point #2 "Click here"', { kind: "point", element: 2, label: "Click here" }],
    ["point #2", { kind: "point", element: 2 }],
    ["circle #5", { kind: "circle", element: 5 }],
    ["clear", { kind: "clear" }],
    ["  CLICK   #7  ", { kind: "click", element: 7 }],
    ["new tab", { kind: "tab_new" }],
    ['new tab "example.com"', { kind: "tab_new", target: "example.com" }],
    ["tab 3", { kind: "tab_switch", tab: 3 }],
    ["close tab 2", { kind: "tab_close", tab: 2 }],
    ["close tab", { kind: "tab_close", tab: "current" }],
    ["close all tabs", { kind: "tab_close", tab: "all" }],
    ["show desktop", { kind: "show", surface: "desktop" }],
    ["show page", { kind: "show", surface: "page" }],
  ])("parses %s", (line, expected) => {
    const command = parseCommandLine(line);
    expect(command).toEqual(expected);
    // The parser's output must be accepted by the shared contract every client validates with.
    expect(LiveControlCommandSchema.parse(command)).toEqual(expected);
  });

  it.each([
    "click 640 400", // pixel clicks are not part of the Matrix computer grammar
    "click #100", // beyond the observation's element cap
    "click #-1",
    "click #1 and then press Enter",
    'type #0 "unterminated',
    'type #0 "a" "b"',
    `type "${"a".repeat(LIVE_CONTROL_LIMITS.typedTextMax + 1)}"`,
    "press cmd+", // a chord needs a key
    "press cmd+shift", // modifiers alone press nothing
    "press a+b", // two plain keys are not a chord
    "press ctrl+alt+shift+meta+x+y",
    "press Launch",
    "scroll sideways",
    "scroll down 0",
    `scroll down ${LIVE_CONTROL_LIMITS.scrollStepsMax + 1}`,
    "wait 0",
    `wait ${LIVE_CONTROL_LIMITS.waitMsMax + 1}`,
    'open ""',
    "done",
    "rm -rf /",
    "```",
    "Sure! I'll click the button.",
    "",
  ])("rejects %j", (line) => {
    expect(parseCommandLine(line)).toBeNull();
  });
});

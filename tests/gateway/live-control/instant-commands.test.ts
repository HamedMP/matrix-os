import { describe, expect, it } from "vitest";
import { matchInstantCommand } from "../../../packages/gateway/src/live-control/instant-commands.js";

const apps = ["Terminal", "Files", "Matrix Browser", "Notes"];

// Outcome: simple requests act with no model call, and anything that needs
// judgement is left for the planner rather than guessed at.
describe("requests that need no model", () => {
  it.each([
    ["scroll down", [{ kind: "scroll", direction: "down", steps: 3 }]],
    ["Scroll up.", [{ kind: "scroll", direction: "up", steps: 3 }]],
    ["please scroll down a bit", [{ kind: "scroll", direction: "down", steps: 1 }]],
    ["scroll down a lot", [{ kind: "scroll", direction: "down", steps: 10 }]],
    ["scroll down 6", [{ kind: "scroll", direction: "down", steps: 6 }]],
    ["press enter", [{ kind: "press", keys: ["enter"] }]],
    ["Press Cmd+T", [{ kind: "press", keys: ["meta", "t"] }]],
    ['type "see you at 5, ok"', [{ kind: "type", text: "see you at 5, ok" }]],
    ["open Terminal", [{ kind: "open", target: "Terminal" }]],
    ["Open the notes app!", [{ kind: "open", target: "Notes" }]],
    ["open matrix browser", [{ kind: "open", target: "Matrix Browser" }]],
  ])("%j runs directly", (text, expected) => {
    expect(matchInstantCommand(text, { apps })).toEqual(expected);
  });

  it.each([
    "open the browser and search for flights to Lisbon",
    "open pull request 12", // not an installed app: the planner decides what it means
    "type my name into the search box", // unquoted text reads like a task
    "scroll down until you find the pricing table",
    "press the blue button",
    "scroll",
    "delete the first task",
    "",
    "   ",
  ])("%j goes to the planner", (text) => {
    expect(matchInstantCommand(text, { apps })).toBeNull();
  });

  it("does not match an app the owner does not have", () => {
    expect(matchInstantCommand("open Terminal", { apps: ["Files"] })).toBeNull();
  });
});

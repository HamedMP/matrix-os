import { describe, expect, it } from "vitest";
import { assessCommand } from "../../../packages/gateway/src/live-control/safety-rules.js";

const el = (role: string, name: string, extra: { secure?: boolean } = {}) => ({ index: 0, role, name, ...extra });

// Outcome: the owner is asked before anything that cannot be undone, secrets are
// never typed for them, and everything else runs without a prompt.
describe("the safety gate decides from the command and its element only", () => {
  it.each([
    ["Send", "send"],
    ["Send report to team", "send"],
    ["Reply all", "send"],
    ["Publish", "publish"],
    ["Post", "publish"],
    ["Delete", "delete"],
    ["Remove member", "delete"],
    ["Empty trash", "delete"],
    ["Pay $40.00", "pay"],
    ["Place order", "pay"],
    ["Buy now", "pay"],
    ["Sign out", "sign_out"],
    ["Log out", "sign_out"],
  ])("asks before clicking %j", (name, action) => {
    expect(assessCommand({ kind: "click", element: 0 }, { element: el("button", name) })).toEqual({ decision: "review", action });
  });

  it.each(["Add", "Search", "Sender name", "Postcode", "Payment history", "Deleted items", "Resend settings", "Next"])(
    "does not interrupt for %j",
    (name) => {
      expect(assessCommand({ kind: "click", element: 0 }, { element: el("button", name) })).toEqual({ decision: "allow" });
    },
  );

  it("judges controls that trigger something, not ones that only hold a value", () => {
    // Found on a real run: ticking a task called "Buy milk" asked for a payment review.
    for (const role of ["checkbox", "textbox", "combobox", "radio"]) {
      expect(assessCommand({ kind: "click", element: 0 }, { element: el(role, "Buy milk") })).toEqual({ decision: "allow" });
      expect(assessCommand({ kind: "click", element: 0 }, { element: el(role, "Delete my account when I leave") })).toEqual({ decision: "allow" });
    }
    for (const role of ["button", "link", "menuitem", "something-new"]) {
      expect(assessCommand({ kind: "click", element: 0 }, { element: el(role, "Delete account") })).toEqual({ decision: "review", action: "delete" });
    }
    expect(assessCommand({ kind: "select", element: 0, option: "Pay later" }, { element: el("combobox", "Payment method") })).toEqual({ decision: "allow" });
  });

  it("asks before Enter submits a form whose button is a send", () => {
    expect(assessCommand({ kind: "press", keys: ["enter"] }, { submitLabel: "Send" })).toEqual({ decision: "review", action: "send" });
    expect(assessCommand({ kind: "press", keys: ["meta", "enter"] }, { submitLabel: "Send" })).toEqual({ decision: "review", action: "send" });
    expect(assessCommand({ kind: "press", keys: ["enter"] }, { submitLabel: "Search" })).toEqual({ decision: "allow" });
    expect(assessCommand({ kind: "press", keys: ["tab"] }, { submitLabel: "Send" })).toEqual({ decision: "allow" });
  });

  it("never types into a secret field, with or without a named element", () => {
    expect(assessCommand({ kind: "type", element: 0, text: "hunter2" }, { element: el("textbox", "Password", { secure: true }) }))
      .toEqual({ decision: "refuse", reason: "secret_field" });
    expect(assessCommand({ kind: "type", text: "123456" }, { focusedSecure: true })).toEqual({ decision: "refuse", reason: "secret_field" });
    expect(assessCommand({ kind: "type", element: 0, text: "hello" }, { element: el("textbox", "Message") })).toEqual({ decision: "allow" });
  });

  it("lets commands that cannot change anything through, whatever they point at", () => {
    const risky = { element: el("button", "Delete account") };
    for (const command of [
      { kind: "point", element: 0 }, { kind: "circle", element: 0 }, { kind: "clear" }, { kind: "look" },
      { kind: "say", text: "Deleting needs your yes." }, { kind: "done", summary: "ok" }, { kind: "wait", ms: 100 },
      { kind: "scroll", direction: "down", steps: 3 },
    ] as const) {
      expect(assessCommand(command, risky)).toEqual({ decision: "allow" });
    }
  });

  it("refuses to act on an element it was not shown", () => {
    expect(assessCommand({ kind: "click", element: 0 }, {})).toEqual({ decision: "refuse", reason: "unknown_element" });
    expect(assessCommand({ kind: "select", element: 0, option: "x" }, {})).toEqual({ decision: "refuse", reason: "unknown_element" });
  });
});

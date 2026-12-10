import { describe, expect, it } from "vitest";
import { parsePlanReply } from "../../../packages/ui/src/chat/plan-reply.js";

// The Plan card (Figma 83.5) shows a Plan reply as numbered steps when the reply is a plan list, and the full reply
// otherwise. Fault: a parse that drops part of the reply, or misses a plain numbered plan.
describe("parsePlanReply", () => {
  it("reads a heading as the title and a numbered list as the steps, joining continuation lines", () => {
    expect(parsePlanReply("## Reconnect fix\n\n1. Read `reconnect.ts`\n2. Add a **backoff** test\n   for the retry\n\n3) Fix the timer\n")).toEqual({
      title: "Reconnect fix",
      steps: ["Read `reconnect.ts`", "Add a backoff test for the retry", "Fix the timer"],
    });
  });

  it("drops one short intro line that ends with a colon", () => {
    expect(parsePlanReply("Here's the plan:\n\n1. One\n2. Two")).toEqual({ steps: ["One", "Two"] });
  });

  it("keeps the whole reply (no steps) when prose sits outside the list", () => {
    expect(parsePlanReply("1. One\n2. Two\n\nI'll wait for your go-ahead before editing.")).toEqual({});
    expect(parsePlanReply("I looked at the code. It needs three changes.\n\n1. One")).toEqual({});
    expect(parsePlanReply("Just a paragraph, no list.")).toEqual({});
    expect(parsePlanReply("")).toEqual({});
  });
});

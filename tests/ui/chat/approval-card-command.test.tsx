// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { supervisedToolApproval, supervisedToolApprovalSubject } from "@matrix-os/contracts";
import { SupervisedToolApprovalCard } from "../../../packages/ui/src/chat/SupervisedToolApprovalCard";
import { ChatApprovalDockProvider } from "../../../packages/ui/src/chat/chat-approval-dock";

afterEach(cleanup);

const waiting = (title: string) => supervisedToolApproval({ title, pending: true, allowedDecisions: ["approve", "decline"] })!;

// Fault: the agent-written subject (the command, path or query) is lost in prose, or its quotes are kept.
it("reads the request's subject from the approval title, without quotes", () => {
  expect(supervisedToolApprovalSubject(waiting("Run a command · “bun run test -- terminal/reconnect”"))).toBe("bun run test -- terminal/reconnect");
  expect(supervisedToolApprovalSubject(waiting("Read a file · \"src/a.ts\""))).toBe("src/a.ts");
  expect(supervisedToolApprovalSubject(waiting("Run a command"))).toBeUndefined();
});

// Fault: Figma 3b.4 shows the command itself in mono under the tool name; ours shows prose and the command in the title.
it("shows the command in a mono box under the tool name in Studio", () => {
  const approval = waiting("Run a command · “ls”");
  const { container } = render(
    <ChatApprovalDockProvider studio>
      <SupervisedToolApprovalCard approval={approval} onDecision={() => {}} />
    </ChatApprovalDockProvider>,
  );
  expect(container.querySelector(".st-approval-title-head")?.textContent).toBe("Run a command");
  const command = container.querySelector("code.st-approval-command");
  expect(command?.textContent).toBe("ls");
  expect(container.querySelector(".st-approval")?.getAttribute("data-has-subject")).toBe("true");
  expect(screen.getByRole("group", { name: "Needs your approval" })).toBeTruthy();
});

it("keeps the classic card's full title and summary", () => {
  const approval = waiting("Run a command · “ls”");
  const { container } = render(<SupervisedToolApprovalCard approval={approval} onDecision={() => {}} />);
  expect(container.querySelector(".st-approval-title")?.textContent).toBe("Run a command · “ls”");
  expect(container.querySelector(".st-approval-summary")?.textContent).toContain(approval.kind === "waiting" ? approval.summary : "");
});

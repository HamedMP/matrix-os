// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatApp } from "../../shell/src/components/ChatApp";

vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [{ id: "proj_demo", slug: "demo", name: "Demo" }], loading: false, error: false, retry: () => {} }),
}));
vi.mock("../../shell/src/components/chat/WebProjectHome", () => ({
  WebProjectHome: ({ view, onViewChange }: { view: string; onViewChange?: (view: "overview" | "board") => void }) => <div data-testid="project-home" data-view={view}>
    <button type="button" onClick={() => onViewChange?.("board")}>Board</button>
  </div>,
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.localStorage.clear(); });

// Fault detected: with Board remembered for a project, New chat stayed on the full-bleed board,
// which renders no composer, so the user had nowhere to type the new chat's first message.
it("shows the composer when the user starts a new chat from a project whose Board view is remembered", () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  window.localStorage.setItem("matrix:project-home-view:v1:web:proj_demo", "board");
  const onNewChat = vi.fn();
  render(<ChatApp busy={false} connected conversations={[]} messages={[]} onSubmit={vi.fn()} onNewChat={onNewChat} onSwitchConversation={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Demo" }));
  expect(screen.getByTestId("project-home").dataset.view).toBe("board");
  expect(screen.queryAllByRole("textbox")).toHaveLength(0);

  fireEvent.click(screen.getAllByRole("button", { name: /New chat/ })[0]!);
  expect(onNewChat).toHaveBeenLastCalledWith("proj_demo");
  expect(screen.getByTestId("project-home").dataset.view).toBe("overview");
  expect(screen.queryAllByRole("textbox").length).toBeGreaterThan(0);
  // The remembered choice is untouched, and switching back shows the board again.
  expect(window.localStorage.getItem("matrix:project-home-view:v1:web:proj_demo")).toBe("board");
  fireEvent.click(screen.getByRole("button", { name: "Board" }));
  expect(screen.getByTestId("project-home").dataset.view).toBe("board");
});

// Fault detected: a failed Chat's "New chat" recovery skipped the compose override, so a project with
// Board remembered reopened on the full-bleed board and the user had nowhere to type.
it("shows the composer when New chat recovers a failed Chat in a project whose Board view is remembered", async () => {
  const { projectCanonicalTranscript } = await import("../../shell/src/lib/canonical-chat-terminal-notices");
  const { createCanonicalChatFixture } = await import("../contracts/fixtures/canonical-chat.js");
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  window.localStorage.setItem("matrix:project-home-view:v1:web:proj_demo", "board");
  const { snapshot } = createCanonicalChatFixture("failed");
  const { project, activeRun, providerBinding, ...chat } = snapshot.chat;
  const messages = projectCanonicalTranscript({
    record: { chat, projectId: project?.projectId, activeRun, providerBinding }, messages: snapshot.messages, turns: snapshot.turns, runs: snapshot.runs,
    activities: [{ id: "act_failure", chatId: chat.id, runId: snapshot.runs[0]!.id, sequence: 1, occurredAt: chat.updatedAt, type: "run.error",
      error: { code: "run_not_resumable", safeMessage: "Conversation is too long. Start a new chat.", retryable: false, recoveryActions: ["start_new_chat"] } }],
  });
  const onNewChat = vi.fn();
  const props = { busy: false, connected: true, conversations: [], onSubmit: vi.fn(), onNewChat, onSwitchConversation: vi.fn(), chatProjectId: "proj_demo" };
  const view = render(<ChatApp {...props} messages={[]} />);
  fireEvent.click(screen.getByRole("button", { name: "Demo" }));
  expect(screen.getByTestId("project-home").dataset.view).toBe("board");

  view.rerender(<ChatApp {...props} messages={messages} sessionId={chat.id} />);
  fireEvent.click(screen.getByRole("button", { name: "New chat Codex could not finish" }));
  expect(onNewChat).toHaveBeenLastCalledWith("proj_demo");
  view.rerender(<ChatApp {...props} messages={[]} />);
  expect(screen.getByTestId("project-home").dataset.view).toBe("overview");
  expect(screen.queryAllByRole("textbox").length).toBeGreaterThan(0);
  expect(window.localStorage.getItem("matrix:project-home-view:v1:web:proj_demo")).toBe("board");
});

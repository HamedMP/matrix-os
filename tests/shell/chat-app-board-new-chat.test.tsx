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

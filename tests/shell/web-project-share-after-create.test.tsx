// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatApp } from "../../shell/src/components/ChatApp";
import { OrganizationStateProvider } from "../../shell/src/lib/collaboration-organization-state";

const sharing = vi.hoisted(() => ({ start: vi.fn(), projectId: null as string | null }));

vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: "user_owner", sessionId: "session_owner" }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/ChatInput", () => ({ ChatInput: () => null }));
vi.mock("@matrix-os/ui", async original => ({ ...await original<typeof import("@matrix-os/ui")>(),
  useBotConversationSummaries: () => ({ conversations: [], unresolvedChatIds: [], loading: false, error: null }),
  ChatAgentsRailSection: () => null,
}));
// The shared ProjectSharingHost imports the hook from its module, so mock it there.
vi.mock("../../packages/ui/src/collaboration/useProjectSharing", async original => ({
  ...await original<typeof import("../../packages/ui/src/collaboration/useProjectSharing")>(),
  useProjectSharing: (options: { projectId: string }) => {
    sharing.projectId = options.projectId;
    return { pending: false, open: false, error: false, errorMessage: null, start: sharing.start, close: vi.fn(), dialogs: <div data-testid="project-sharing-dialogs" /> };
  },
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); sharing.start.mockClear(); sharing.projectId = null; });

it("keeps sharing a newly created project after the rail opens that project", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const france = { id: "proj_france", slug: "france", name: "France", kind: "scratch" };
  let projects: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, window.location.origin);
    if (url.pathname.endsWith("/api/workspace/projects")) return Response.json({ projects, nextCursor: null });
    if (url.pathname.endsWith("/api/system/info")) return Response.json({
      runtime: { handle: "owner", runtimeSlot: "primary", machineId: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b" }, capabilities: { collaboration: true },
    });
    if (url.pathname.endsWith("/api/projects") && init?.method === "POST") { projects = [france]; return Response.json({ project: france }, { status: 201 }); }
    return Response.json({});
  }));
  render(<OrganizationStateProvider value={{ status: "member", organizationId: "org_team" }}><ChatApp messages={[]} busy={false} connected conversations={[]}
    onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()} authorityKey="user_owner/runtime/main" /></OrganizationStateProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Create project" }));
  fireEvent.change(screen.getByLabelText("What are you working on?"), { target: { value: "France" } });
  fireEvent.click(screen.getByRole("button", { name: /New folder/ }));
  const share = await screen.findByRole("checkbox", { name: "Share project after creating" });
  await waitFor(() => expect(share).toHaveProperty("disabled", false));
  fireEvent.click(share);
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(sharing.start).toHaveBeenCalledOnce());
  expect(sharing.projectId).toBe("proj_france");
  // The rail now shows the new project's page; the sharing flow must still be mounted.
  expect(await screen.findByRole("heading", { name: "France" })).toBeTruthy();
  expect(screen.getByTestId("project-sharing-dialogs")).toBeTruthy();
});

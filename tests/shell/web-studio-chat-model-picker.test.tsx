// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanonicalProviderCatalogSchema } from "@matrix-os/contracts";
import type { ChatState } from "../../shell/src/hooks/useChatState";

// Figma M5.4 `3223:6297` in the Web Studio Chat tab: the model menu is the Studio picker content (Choose model ·
// harness chips · models · Effort · Paid through), 380 px, with no footer and no settings gear. Classic Chat keeps its menu.
const flag = vi.hoisted(() => ({ value: true as boolean | null }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => flag.value }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [], loading: false, error: false, retry: () => {} }),
}));
const { WebChatTabSurface } = await import("../../shell/src/components/chat/WebChatTabSurface");
const { ChatApp } = await import("../../shell/src/components/ChatApp");

const model = (id: string, displayName: string) => ({ id, displayName, availability: "available", capabilities: ["tools"], supportsVision: false, supportsToolUse: true });
const catalog = CanonicalProviderCatalogSchema.parse({
  revision: "web_studio_picker",
  drivers: [{ kind: "claude_code", displayName: "Claude", adapterVersion: "1.0.0", capabilityClass: "coding_agent" }],
  instances: [{
    id: "claude_default", driverKind: "claude_code", displayName: "Claude", availability: "available", connectionLabel: "Claude Max",
    workspaceRequirement: "project_optional", models: [model("opus-5", "Opus 5"), model("sonnet-5", "Sonnet 5")],
    options: [{ id: "effort", label: "Effort", kind: "enum", placement: "composer",
      values: [{ value: "low", label: "Low" }, { value: "high", label: "High" }], defaultValue: "high" }],
    skills: [], commands: [], setupActions: [],
    supports: { rootChat: true, resume: true, cancellation: true, attachments: ["file"], tools: [], approvals: true, userInput: false,
      worktrees: "optional", resources: ["project"], interactionModes: ["default"], permissionModes: ["supervised", "full_access"] },
    defaultSelection: { instanceId: "claude_default", model: "opus-5" },
    catalogRevision: "web_studio_picker",
  }],
});

function chatState(): ChatState {
  return {
    messages: [], conversations: [], busy: false, connected: true, sessionId: null,
    newChat: vi.fn(), switchConversation: vi.fn(), submitMessage: vi.fn(async () => true), setChatProject: vi.fn(),
  } as unknown as ChatState;
}

function trigger() {
  return screen.getByRole("button", { name: "Choose model and provider" });
}

beforeEach(() => {
  flag.value = true;
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json(catalog)));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Web Studio Chat model picker (Figma M5.4)", () => {
  // Fault: the Studio tab kept the classic two-pane menu (effort footer, gear) instead of M5.4's content.
  it("opens the Studio picker content at 380 px with the computer, effort and paid-through, and no gear", async () => {
    render(<WebChatTabSurface chat={chatState()} active visible computerLabel="Main computer" />);
    await waitFor(() => expect(trigger().querySelector('[data-slot="provider-model-label"]')).toHaveTextContent("Opus 5High"));
    expect(screen.queryByRole("button", { name: "Open Agents & providers settings" })).toBeNull();
    fireEvent.click(trigger());
    const heading = await screen.findByRole("heading", { name: "Choose model" });
    const menu = heading.closest<HTMLElement>('[data-slot="provider-model-picker"]')!;
    expect(menu.className).toContain("w-[380px]");
    expect(within(menu).getByText("For this chat · Main computer")).toBeInTheDocument();
    expect(within(menu).queryByRole("button", { name: "Open Agents & providers settings" })).toBeNull();
    expect(within(menu).getByText("Paid through").nextElementSibling).toHaveTextContent("Claude Max");
    fireEvent.click(within(within(menu).getByRole("radiogroup", { name: "Effort" })).getByRole("radio", { name: "Low" }));
    await waitFor(() => expect(trigger().querySelector('[data-slot="provider-model-label"]')).toHaveTextContent("Opus 5Low"));
  });

  // Fault: the Studio switch leaked into the classic Chat composer.
  it("keeps the classic menu, its effort footer and the toolbar gear outside the Studio tab", async () => {
    render(<ChatApp busy={false} connected conversations={[]} sessionId={null} onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()}
      messages={[{ id: "msg_1", role: "user", content: "hi", timestamp: 1 }]} />);
    await waitFor(() => expect(trigger().querySelector('[data-slot="provider-model-label"]')).toHaveTextContent("Opus 5High"));
    expect(screen.getByRole("button", { name: "Open Agents & providers settings" })).toBeInTheDocument();
    fireEvent.click(trigger());
    const menu = await waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-slot="provider-model-picker"]');
      expect(element).not.toBeNull();
      return element!;
    });
    expect(menu).not.toHaveAttribute("data-variant", "studio");
    expect(within(menu).queryByRole("heading", { name: "Choose model" })).toBeNull();
    expect(within(menu).getByRole("radio", { name: "Low" })).toBeInTheDocument();
  });
});

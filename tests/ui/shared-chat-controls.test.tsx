// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi } from "vitest";
import { SharedChatControls } from "../../packages/ui/src/collaboration/SharedChatControls";

const scopeId = "10000000-0000-4000-8000-000000000001";
const chatId = "chat_one";
const baseScope = {
  id: scopeId,
  ownerId: "user_owner",
  kind: "chat" as const,
  resourceId: chatId,
  membershipMode: "direct" as const,
  lifecycle: "shared" as const,
  revision: "1",
  authEpoch: "1",
  authorityGeneration: "1",
  role: "editor" as const,
  capabilities: { read: true, discuss: true, manageMembers: false, requestAi: true },
};
const ownerScope = { ...baseScope, role: "owner" as const,
  capabilities: { read: true, discuss: true, manageMembers: true, requestAi: true } };
const defaultSelection = { instanceId: "claude_shared", model: "claude-opus-4-6" };
const capability = { status: "available" as const, effectiveSelection: defaultSelection };
const UNAVAILABLE = "Asking the agent is unavailable right now. Messages to the team still work.";

function request(overrides: Record<string, unknown> = {}) {
  return {
    id: "qturn_one",
    chatId,
    acceptedSequence: "1",
    actor: { actorId: "user_editor", displayName: "Ada" },
    state: "queued",
    text: "Ship the release",
    selection: defaultSelection,
    acceptedAt: "2026-09-10T00:00:00.000Z",
    updatedAt: "2026-09-10T00:00:00.000Z",
    ...overrides,
  };
}

function statusApi(status: string = "available", requests: unknown[] = []) {
  return {
    baseUrl: "https://app.matrix-os.com",
    get: vi.fn(async () => ({ requests, approvals: [], capability: { status, effectiveSelection: defaultSelection }, resourceRevision: "4" })),
    post: vi.fn(async () => ({ request: request(), resourceRevision: "5" })),
    delete: vi.fn(),
  };
}

type ControlsProps = React.ComponentProps<typeof SharedChatControls>;
function controls(overrides: Partial<ControlsProps> & Pick<ControlsProps, "api">) {
  return <SharedChatControls scope={baseScope} actorId="user_editor" resourceRevision="4"
    draft={{ text: "", mode: "discussion" }} updateDraft={vi.fn()} changeDraftMode={vi.fn()}
    discussionSending={false} discussionError={false} sendDiscussion={vi.fn(async () => undefined)} refreshVersion={0}
    {...overrides} />;
}

describe("shared Chat composer: Message team and Ask the agent", () => {
  it("gives a Viewer a read-only conversation with no composer, send or target choice", async () => {
    const api = statusApi("available", [request()]);
    render(controls({ api, actorId: "user_viewer", scope: { ...baseScope, role: "viewer",
      capabilities: { read: true, discuss: false, manageMembers: false, requestAi: false } } }));

    expect(await screen.findByText("You are a viewer. You can read this chat and the team discussion.")).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByLabelText("Message Chat")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Message team" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask the agent" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Cancel request/i })).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("sends Message team as human discussion and never calls the AI request route", async () => {
    const api = statusApi();
    const sendDiscussion = vi.fn(async () => undefined);
    render(controls({ api, draft: { text: "Same on my iMac", mode: "discussion" }, sendDiscussion }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Ask the agent" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Message team" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Message Chat")).toHaveAttribute("placeholder", "Message the team…");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(sendDiscussion).toHaveBeenCalledOnce());
    expect(api.post).not.toHaveBeenCalled();
  });

  it("switches to Ask the agent only on an explicit choice, then posts only to the AI request route", async () => {
    const api = statusApi();
    const changeDraftMode = vi.fn();
    const sendDiscussion = vi.fn(async () => undefined);
    const { rerender } = render(controls({ api, changeDraftMode, sendDiscussion,
      draft: { text: "Run the test 20 times", mode: "discussion" } }));
    const askAgent = screen.getByRole("button", { name: "Ask the agent" });
    await waitFor(() => expect(askAgent).toBeEnabled());
    fireEvent.click(askAgent);
    expect(changeDraftMode).toHaveBeenCalledWith("ai");

    rerender(controls({ api, changeDraftMode, sendDiscussion, draft: { text: "Run the test 20 times", mode: "ai" } }));
    expect(screen.getByRole("button", { name: "Ask the agent" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Message Chat")).toHaveAttribute("placeholder", "Ask the agent…");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`/api/collaboration/scopes/${scopeId}/chat/requests`,
      expect.objectContaining({ text: "Run the test 20 times", expectedRevision: "4" })));
    expect(api.post).toHaveBeenCalledOnce();
    expect(sendDiscussion).not.toHaveBeenCalled();
  });

  it("keeps Message team usable and disables Ask the agent with the generic reason when the agent is unavailable", async () => {
    const api = statusApi("unavailable");
    const sendDiscussion = vi.fn(async () => undefined);
    render(controls({ api, sendDiscussion, draft: { text: "Human update", mode: "discussion" } }));

    expect(await screen.findByText(UNAVAILABLE)).toBeVisible();
    expect(screen.getByRole("button", { name: "Ask the agent" })).toBeDisabled();
    expect(screen.getByLabelText("Message Chat")).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendDiscussion).toHaveBeenCalledOnce());
    expect(api.post).not.toHaveBeenCalled();
  });

  it("does not send a draft aimed at the agent to the team when the agent becomes unavailable", async () => {
    const api = statusApi("unavailable");
    const sendDiscussion = vi.fn(async () => undefined);
    const changeDraftMode = vi.fn();
    render(controls({ api, sendDiscussion, changeDraftMode, draft: { text: "Fix it", mode: "ai" } }));

    expect(await screen.findByText(UNAVAILABLE)).toBeVisible();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    fireEvent.keyDown(screen.getByLabelText("Message Chat"), { key: "Enter" });
    expect(sendDiscussion).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Message team" }));
    expect(changeDraftMode).toHaveBeenCalledWith("discussion");
  });

  it("says a collaborator is waiting for the owner when the Chat has no shared binding yet", async () => {
    render(controls({ api: statusApi("owner_binding_required") }));
    expect(await screen.findByText("Waiting for the owner’s first turn. Messages to the team still work.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Ask the agent" })).toBeDisabled();
  });

  it("offers only Message team when the scope does not advertise AI requests", async () => {
    const api = statusApi();
    const sendDiscussion = vi.fn(async () => undefined);
    render(controls({ api, sendDiscussion, scope: { ...baseScope, capabilities: { ...baseScope.capabilities, requestAi: false } },
      draft: { text: "Private draft", mode: "ai" } }));

    expect(await screen.findByLabelText("Message Chat")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Ask the agent" })).toBeNull();
    expect(screen.getByText("Message team does not start the agent. Your draft stays private.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendDiscussion).toHaveBeenCalledOnce());
    expect(api.get).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("shows reconnect guidance only to the owner, and the owner can still message the team", async () => {
    const api = statusApi("owner_reconnect_required");
    const sendDiscussion = vi.fn(async () => undefined);
    render(controls({ api, sendDiscussion, scope: ownerScope, actorId: "user_owner",
      draft: { text: "Human update", mode: "discussion" } }));

    expect(await screen.findByText(
      "Reconnect your Claude account or API key in Settings → Agents & providers to resume AI requests.",
    )).toBeVisible();
    expect(screen.getByRole("button", { name: "Ask the agent" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendDiscussion).toHaveBeenCalledOnce());
    expect(api.post).not.toHaveBeenCalled();
  });

  it("keeps the owner reconnect guidance when a later refresh fails", async () => {
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn()
        .mockResolvedValueOnce({ requests: [], approvals: [],
          capability: { status: "owner_reconnect_required", effectiveSelection: defaultSelection }, resourceRevision: "4" })
        .mockRejectedValueOnce(new Error("offline")),
      post: vi.fn(), delete: vi.fn(),
    };
    const { rerender } = render(controls({ api, scope: ownerScope, actorId: "user_owner" }));
    expect(await screen.findByText(/Agents & providers/)).toBeVisible();

    rerender(controls({ api, scope: ownerScope, actorId: "user_owner", refreshVersion: 1 }));
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/Agents & providers/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Ask the agent" })).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("never shows a collaborator the owner reconnect copy", async () => {
    render(controls({ api: statusApi("owner_reconnect_required") }));
    expect(await screen.findByText(UNAVAILABLE)).toBeVisible();
    expect(screen.queryByText(/Agents & providers/)).toBeNull();
  });

  it("shows a generic alert and keeps the draft when Message team fails", () => {
    render(controls({ api: statusApi(), discussionError: true, draft: { text: "Keep me", mode: "discussion" } }));
    expect(screen.getByRole("alert")).toHaveTextContent("Message was not sent. Your draft is still here—try again.");
    expect(screen.getByLabelText("Message Chat")).toHaveValue("Keep me");
  });
});

describe("shared Chat AI controls", () => {
  it("places a historical failure and its retry beside the original prompt, outside the composer", async () => {
    const api = { baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async () => ({ requests: [request({ state: "interrupted", messageId: "msg_original" })],
        approvals: [], capability, resourceRevision: "4" })),
      post: vi.fn(async () => ({})), delete: vi.fn() };
    const { container } = render(controls({ api, draft: { text: "", mode: "ai" },
      renderedMessageIds: ["msg_original"],
      renderHistory: (status: (messageId: string) => React.ReactNode) => <article data-testid="original-prompt">
        <p>Ship the release</p>{status("msg_original")}
      </article> }));
    const prompt = await screen.findByTestId("original-prompt");
    expect(await within(prompt).findByRole("button", { name: "Retry request 1" })).toBeVisible();
    expect(container.querySelector("footer")).not.toHaveTextContent("interrupted");
    expect(screen.getAllByText("Ship the release")).toHaveLength(1);
    fireEvent.click(within(prompt).getByRole("button", { name: "Retry request 1" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      `/api/collaboration/scopes/${scopeId}/chat/requests/qturn_one/retry`, expect.objectContaining({ expectedRevision: "4" }),
    ));
  });

  it("does not send or clear a prompt when Enter confirms an IME composition", async () => {
    const updateDraft = vi.fn();
    const api = statusApi();
    render(controls({ api, updateDraft, draft: { text: "你好", mode: "ai" } }));
    const input = await screen.findByLabelText("Message Chat");
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(api.post).not.toHaveBeenCalled();
    expect(updateDraft).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce());
  });

  it("lets project members ask the agent immediately while status refresh is pending or offline", async () => {
    let reject!: (error: Error) => void;
    const api = { baseUrl: "https://app.matrix-os.com", get: vi.fn(() => new Promise((_, fail) => { reject = fail; })),
      post: vi.fn(async () => ({ request: request(), resourceRevision: "5" })), delete: vi.fn() };
    const { container } = render(controls({ api, scope: { ...baseScope, membershipMode: "inherited" },
      draft: { text: "Hello", mode: "ai" } }));
    expect(screen.getByRole("button", { name: "Ask the agent" })).toBeEnabled();
    expect(container.querySelector('[data-slot="prompt-input-toolbar"]')).not.toBeNull();
    expect(screen.queryByText("Checking the agent…")).toBeNull();
    reject(new Error("offline"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce());
    expect(screen.queryByRole("region", { name: "Shared AI queue" })).toBeNull();
  });

  it("describes project inheritance separately from legacy standalone Chat access", async () => {
    const api = statusApi();
    const { rerender } = render(controls({ api }));
    expect(await screen.findByLabelText("Message Chat")).toBeEnabled();
    expect(screen.getByText("People with access see this Chat · AI uses this Chat’s shared context")).toBeVisible();
    expect(screen.queryByText(/Project members see this Chat/)).toBeNull();

    rerender(controls({ api, scope: { ...baseScope, membershipMode: "inherited" } }));
    expect(screen.getByText("Project members see this Chat · AI uses the project’s files")).toBeVisible();
  });

  it("keeps AI text private after failure, then submits it as a distinct request", async () => {
    let fail = true;
    const updateDraft = vi.fn();
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async () => ({ requests: [], approvals: [], capability, resourceRevision: "4" })),
      post: vi.fn(async () => {
        if (fail) throw new Error("private provider detail");
        return { request: request(), resourceRevision: "5" };
      }),
      delete: vi.fn(),
    };
    render(controls({ api, updateDraft, draft: { text: "Summarize decisions", mode: "ai" } }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("AI request was not accepted");
    expect(screen.queryByText(/private provider detail/)).toBeNull();
    expect(updateDraft).not.toHaveBeenCalledWith("", "ai");

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      `/api/collaboration/scopes/${scopeId}/chat/requests`,
      expect.objectContaining({ expectedRevision: "4", text: "Summarize decisions" }),
    ));
    expect(api.post.mock.calls.find(([path]) => path.endsWith("/chat/requests"))?.[1])
      .not.toHaveProperty("selection");
    await waitFor(() => expect(updateDraft).toHaveBeenCalledWith("", "ai"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel request 1" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      `/api/collaboration/scopes/${scopeId}/chat/requests/qturn_one/cancel`,
      expect.objectContaining({ expectedRevision: "5" }),
    ));
  });

  it("uses the ordinary Chat prompt component and explains its audience", async () => {
    const api = statusApi();
    const { container } = render(controls({ api, scope: { ...baseScope, membershipMode: "inherited" }, draft: { text: "", mode: "ai" } }));
    expect(await screen.findByLabelText("Message Chat")).toBeEnabled();
    expect(screen.getByText("Project members see this Chat · AI uses the project’s files")).toBeVisible();
    expect(container.querySelector('[data-slot="prompt-input-toolbar"]')).not.toBeNull();
    expect(await screen.findByLabelText("Configured agent")).toHaveTextContent("Claude · claude-opus-4-6");
    expect(screen.getByRole("button", { name: "Send" })).toHaveAttribute("data-slot", "prompt-input-send");
  });

  it("renders immutable queue order and scopes editor controls to their own requests", async () => {
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async () => ({
        capability,
        resourceRevision: "8",
        approvals: [],
        requests: [
          request(),
          request({ id: "qturn_two", acceptedSequence: "2", actor: { actorId: "user_owner", displayName: "Nima" },
            state: "interrupted", text: "Check deployment" }),
        ],
      })),
      post: vi.fn(async () => ({})),
      delete: vi.fn(),
    };
    render(controls({ api, draft: { text: "", mode: "ai" } }));
    expect(await screen.findByText("Ada")).toBeVisible();
    expect(screen.getByText("Nima")).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel request 1" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Retry request 2" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel request 1" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      `/api/collaboration/scopes/${scopeId}/chat/requests/qturn_one/cancel`,
      expect.objectContaining({ expectedRevision: "8" }),
    ));
  });

  it("keeps completed history out of the progressive queue disclosure", async () => {
    const api = statusApi("available", [request({ id: "done_one", state: "completed" }),
      request({ id: "done_two", acceptedSequence: "2", state: "completed" })]);
    render(controls({ api }));
    expect(await screen.findByLabelText("Message Chat")).toBeEnabled();
    expect(screen.queryByRole("region", { name: "Shared AI queue" })).toBeNull();
  });

  it("shows pending approvals only to owners and submits one attributed decision", async () => {
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async () => ({
        requests: [request({ runId: "run_one", state: "waiting_for_approval" })],
        approvals: [{ approvalId: "approval_one", runId: "run_one", requestId: "qturn_one",
          title: "Publish release", risk: "high", allowedDecisions: ["approve", "decline"], state: "pending" }],
        capability,
        resourceRevision: "4",
      })),
      post: vi.fn(async () => ({ state: "completed" })), delete: vi.fn(),
    };
    render(controls({ api, scope: ownerScope, actorId: "user_owner" }));
    expect(await screen.findByText("Approval needed: Publish release")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Approve Publish release" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      `/api/collaboration/scopes/${scopeId}/chat/approvals/approval_one/decision`,
      expect.objectContaining({ runId: "run_one", decision: "approve", expectedRevision: "4" }),
    ));
  });
});
